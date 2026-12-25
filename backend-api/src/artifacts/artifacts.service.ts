import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { constants } from 'fs';
import { mkdir, open, rename, rm, unlink } from 'fs/promises';
import { resolve } from 'path';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { deniedAccess } from '../auth/capability-policy';
import { metadataTransaction } from '../common/metadata-work';
import { User } from '../user/entities/user.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { isManagedMode } from '../enterprise/organization-mode';
import { ArtifactFile, ArtifactFileVersion } from './artifact.entity';
import {
  ArtifactUpload,
  artifactTitle,
  positiveInteger,
  validateArtifactUpload,
} from './artifact-upload';

export type ArtifactActor = { id: number; authVersion?: number };

const artifactStorageRoot = () => resolve(process.env.FILE_UPLOAD_DIR || 'uploads', 'artifacts');
const ARTIFACT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function deleteOwnerArtifactFiles(manager: EntityManager, ownerId: number) {
  const owned = await manager.find(ArtifactFile, {
    select: { id: true },
    where: { ownerId },
    ...(manager.connection.options.type === 'sqlite'
      ? {}
      : { lock: { mode: 'pessimistic_write' as const } }),
  });
  const ids = owned.map(file => file.id);
  for (let at = 0; at < ids.length; at += 500)
    await manager.delete(ArtifactFileVersion, { artifactId: In(ids.slice(at, at + 500)) });
  await manager.delete(ArtifactFile, { ownerId });
  return ids;
}

export async function removeArtifactFileBlobs(ids: string[]) {
  const valid = ids.filter(id => ARTIFACT_ID.test(id));
  const outcomes = await Promise.allSettled(
    valid.map(id => rm(resolve(artifactStorageRoot(), id), { recursive: true, force: true })),
  );
  return outcomes.flatMap((outcome, at) =>
    outcome.status === 'rejected' ? [{ id: valid[at], reason: String(outcome.reason) }] : [],
  );
}

/** Closes the links of this owner. They stay closed when the grade comes back. */
export async function closeOwnerArtifactLinks(manager: EntityManager, ownerId: number) {
  // Every file, not only those with a link: a link being made holds its row, and this waits for it.
  await manager.update(ArtifactFile, { ownerId }, { shareHash: null, shareExpiresAt: null });
}

@Injectable()
export class ArtifactsService {
  constructor(private readonly db: DataSource) {}

  private async actor(manager: EntityManager, actor: ArtifactActor) {
    if (!Number.isSafeInteger(actor?.id) || actor.id < 1) throw new UnauthorizedException();
    const user = await manager.findOne(User, {
      where: { id: actor.id },
      ...(this.db.options.type === 'sqlite'
        ? {}
        : { lock: { mode: 'pessimistic_write' as const } }),
    });
    if (!user || user.active === false || (actor.authVersion ?? 0) !== user.authVersion)
      throw new UnauthorizedException();
    return user;
  }

  private async owned(manager: EntityManager, id: string, actor: ArtifactActor) {
    await this.actor(manager, actor);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))
      throw new NotFoundException();
    const file = await manager.findOne(ArtifactFile, {
      where: { id, ownerId: actor.id, deletedAt: IsNull() },
      ...(this.db.options.type === 'sqlite'
        ? {}
        : { lock: { mode: 'pessimistic_write' as const } }),
    });
    if (!file) throw new NotFoundException();
    return file;
  }

  /** The session epoch whose links open now, or null for an owner who could not make one. */
  private async linkEpoch(manager: EntityManager, ownerId: number) {
    // A plain read avoids locking user after artifact_file, the reverse of deleteUser's order.
    const owner = await manager.findOneBy(User, { id: ownerId });
    if (!owner || owner.active === false) return null;
    const membership = await manager.findOneBy(EnterpriseMembership, { userId: ownerId });
    const denied = deniedAccess({
      managed: isManagedMode(),
      controller: 'ArtifactsController',
      handler: 'share',
      method: 'POST',
      membership: membership ?? undefined,
    });
    return denied ? null : owner.authVersion;
  }

  private shareActive(file: ArtifactFile, epoch: number | null) {
    return (
      !!file.shareHash &&
      !file.deletedAt &&
      epoch !== null &&
      file.shareAuthVersion === epoch &&
      (!file.shareExpiresAt || Date.parse(file.shareExpiresAt) > Date.now())
    );
  }

  private summary(file: ArtifactFile, version: ArtifactFileVersion, epoch: number | null) {
    return {
      id: file.id,
      kind: file.kind,
      title: file.title,
      headVersion: file.headVersion,
      revision: file.revision,
      size: version.byteSize,
      mimeType: version.mimeType,
      updatedAt: file.updatedAt,
      shareActive: this.shareActive(file, epoch),
      safePreview: file.kind !== 'pptx',
    };
  }

  private async detail(manager: EntityManager, file: ArtifactFile) {
    const versions = await manager.find(ArtifactFileVersion, {
      where: { artifactId: file.id },
      order: { version: 'DESC' },
    });
    const head = versions.find(version => version.version === file.headVersion);
    if (!head) throw new NotFoundException();
    return {
      ...this.summary(file, head, await this.linkEpoch(manager, file.ownerId)),
      versions: versions.map(
        ({ version, originalName, mimeType, byteSize, sha256, createdAt }) => ({
          version,
          originalName,
          mimeType,
          byteSize,
          sha256,
          createdAt,
        }),
      ),
    };
  }

  list(actor: ArtifactActor) {
    return metadataTransaction(this.db, async manager => {
      await this.actor(manager, actor);
      const files = await manager.find(ArtifactFile, {
        where: { ownerId: actor.id, deletedAt: IsNull() },
        order: { updatedAt: 'DESC', id: 'ASC' },
      });
      const epoch = await this.linkEpoch(manager, actor.id);
      const items = [];
      for (const file of files) {
        const head = await manager.findOneByOrFail(ArtifactFileVersion, {
          artifactId: file.id,
          version: file.headVersion,
        });
        items.push(this.summary(file, head, epoch));
      }
      return { items };
    });
  }

  get(id: string, actor: ArtifactActor) {
    return metadataTransaction(this.db, async manager =>
      this.detail(manager, await this.owned(manager, id, actor)),
    );
  }

  async upload(actor: ArtifactActor, raw: ArtifactUpload, title?: unknown) {
    const upload = validateArtifactUpload(raw);
    const name = artifactTitle(title, upload.originalName);
    return this.saveUpload(actor, upload, undefined, undefined, name);
  }

  async replace(id: string, actor: ArtifactActor, raw: ArtifactUpload, expectedVersion: unknown) {
    const upload = validateArtifactUpload(raw);
    return this.saveUpload(actor, upload, id, positiveInteger(expectedVersion));
  }

  private async saveUpload(
    actor: ArtifactActor,
    upload: ReturnType<typeof validateArtifactUpload>,
    id?: string,
    expectedVersion?: number,
    title?: string,
  ) {
    let written: string | undefined;
    let temporary: string | undefined;
    try {
      return await metadataTransaction(this.db, async manager => {
        let file: ArtifactFile;
        if (id) {
          file = await this.owned(manager, id, actor);
          if (file.headVersion !== expectedVersion)
            throw new ConflictException('Artifact version changed');
          if (file.kind !== upload.kind)
            throw new BadRequestException('Replacement must keep the artifact kind');
          file.headVersion++;
          file.revision++;
          file.updatedAt = new Date().toISOString();
        } else {
          await this.actor(manager, actor);
          const membership = await manager.findOneBy(EnterpriseMembership, { userId: actor.id });
          file = manager.create(ArtifactFile, {
            id: randomUUID(),
            ownerId: actor.id,
            organizationId: membership?.organizationId ?? null,
            kind: upload.kind,
            title,
            headVersion: 1,
            revision: 1,
            updatedAt: new Date().toISOString(),
            deletedAt: null,
            shareHash: null,
            shareExpiresAt: null,
            shareAuthVersion: null,
          });
        }
        const storageKey = `${file.id}/v${file.headVersion}.${upload.extension}`;
        const destination = this.storagePath(storageKey);
        await mkdir(resolve(destination, '..'), { recursive: true, mode: 0o700 });
        temporary = `${destination}.${randomUUID()}.tmp`;
        await (await open(temporary, 'wx', 0o600)).close();
        const handle = await open(temporary, 'r+');
        try {
          await handle.writeFile(upload.buffer);
        } finally {
          await handle.close();
        }
        await rename(temporary, destination);
        temporary = undefined;
        written = destination;
        await manager.save(ArtifactFile, file);
        await manager.insert(ArtifactFileVersion, {
          artifactId: file.id,
          version: file.headVersion,
          originalName: upload.originalName,
          mimeType: upload.mimeType,
          extension: upload.extension,
          byteSize: upload.byteSize,
          sha256: upload.sha256,
          storageKey,
          createdAt: file.updatedAt,
        });
        return this.detail(manager, file);
      });
    } catch (error) {
      if (temporary) await unlink(temporary);
      if (written) await unlink(written);
      throw error;
    }
  }

  private storagePath(key: string) {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/v[1-9]\d*\.(html|htm|pdf|pptx)$/.test(
        key,
      )
    )
      throw new NotFoundException();
    return resolve(artifactStorageRoot(), key);
  }

  private async bytes(manager: EntityManager, file: ArtifactFile, version: number) {
    const row = await manager.findOneBy(ArtifactFileVersion, { artifactId: file.id, version });
    if (!row) throw new NotFoundException();
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(
        this.storagePath(row.storageKey),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
    } catch (error) {
      if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes(error.code)) throw new NotFoundException();
      throw error;
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== row.byteSize) throw new NotFoundException();
      const buffer = await handle.readFile();
      if (createHash('sha256').update(buffer).digest('hex') !== row.sha256)
        throw new NotFoundException();
      return { buffer, mimeType: row.mimeType, originalName: row.originalName, kind: file.kind };
    } finally {
      await handle.close();
    }
  }

  content(id: string, version: unknown, actor: ArtifactActor) {
    const parsed = positiveInteger(version);
    return metadataTransaction(this.db, async manager =>
      this.bytes(manager, await this.owned(manager, id, actor), parsed),
    );
  }

  createShare(id: string, actor: ArtifactActor, body: unknown) {
    if (body === undefined) body = {};
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException();
    const expires = (body as { expiresAt?: unknown }).expiresAt;
    if (
      expires !== undefined &&
      (typeof expires !== 'string' ||
        !/^\d{4}-\d\d-\d\dT/.test(expires) ||
        !Number.isFinite(Date.parse(expires)) ||
        Date.parse(expires) <= Date.now())
    )
      throw new BadRequestException('Expiry must be a future ISO timestamp');
    return metadataTransaction(this.db, async manager => {
      const file = await this.owned(manager, id, actor);
      // Read after the file is locked, so a change of grade under way is either seen here or closes this link.
      const epoch = await this.linkEpoch(manager, actor.id);
      if (epoch === null) throw new ForbiddenException('현재 등급으로는 이 작업을 할 수 없습니다.');
      const token = randomBytes(32).toString('base64url');
      file.shareHash = createHash('sha256').update(token).digest('hex');
      file.shareExpiresAt = typeof expires === 'string' ? new Date(expires).toISOString() : null;
      file.shareAuthVersion = epoch;
      file.revision++;
      file.updatedAt = new Date().toISOString();
      await manager.save(file);
      return { token, expiresAt: file.shareExpiresAt };
    });
  }

  revokeShare(id: string, actor: ArtifactActor) {
    return metadataTransaction(this.db, async manager => {
      const file = await this.owned(manager, id, actor);
      file.shareHash = null;
      file.shareExpiresAt = null;
      file.revision++;
      file.updatedAt = new Date().toISOString();
      await manager.save(file);
    });
  }

  private async shared(manager: EntityManager, token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new NotFoundException();
    const file = await manager.findOne(ArtifactFile, {
      where: { shareHash: createHash('sha256').update(token).digest('hex'), deletedAt: IsNull() },
      ...(this.db.options.type === 'sqlite' ? {} : { lock: { mode: 'pessimistic_read' as const } }),
    });
    if (!file) throw new NotFoundException();
    const epoch = await this.linkEpoch(manager, file.ownerId);
    if (!this.shareActive(file, epoch)) throw new NotFoundException();
    return { file, epoch };
  }

  sharedDetail(token: string) {
    return metadataTransaction(this.db, async manager => {
      const { file, epoch } = await this.shared(manager, token);
      const version = await manager.findOneByOrFail(ArtifactFileVersion, {
        artifactId: file.id,
        version: file.headVersion,
      });
      return this.summary(file, version, epoch);
    });
  }

  sharedContent(token: string) {
    return metadataTransaction(this.db, async manager => {
      const { file } = await this.shared(manager, token);
      const result = await this.bytes(manager, file, file.headVersion);
      await this.shared(manager, token);
      return result;
    });
  }

  remove(id: string, actor: ArtifactActor, expectedRevision: unknown) {
    const revision = positiveInteger(expectedRevision);
    return metadataTransaction(this.db, async manager => {
      const file = await this.owned(manager, id, actor);
      if (file.revision !== revision) throw new ConflictException('Artifact revision changed');
      file.deletedAt = new Date().toISOString();
      file.updatedAt = file.deletedAt;
      file.shareHash = null;
      file.shareExpiresAt = null;
      file.revision++;
      await manager.save(file);
    });
  }
}
