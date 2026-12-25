import { sanitizeStudioSnapshot } from './studio-snapshot';
import { rejectPivotRemix, isStudioPivot } from './studio-pivot.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { lockDashboardWrite } from '../dashboard/dashboard-write-lock';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { SourceAccessService } from '../ownership/source-access.service';
import { sourceWriteTransaction } from '../database/source-write-lock';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import { ConnectionService } from '../connection/connection.service';
import { captureRemixTemplate } from './studio-remix-template';
import { StudioPublication, StudioPublicationRequest } from './entities/studio-publication.entity';
import { StudioService } from './studio.service';
import { studioDigest } from './studio-legacy';
import {
  PUBLICATION_MAX_DAYS,
  defaultPublicationExpiry,
  latestPublicationExpiry,
} from './studio-publication-expiry';
import { studioKeys } from './studio-document';
import { PublicationMetadata, PublicationSnapshot } from './studio-publication-contract';
import { StudioDocumentV1 } from './studio-contract';

/**
 * UC-051: a link needs the current publish authority of its publisher. A private publication is only
 * ever used by the person who made it, who needs read authority alone.
 */
const rightToUse = (row: Pick<StudioPublication, 'visibility'>) =>
  row.visibility === 'private' ? 'read' : 'publish';

@Injectable()
export class StudioPublicationService {
  constructor(
    private readonly db: DataSource,
    private readonly studio: StudioService,
    private readonly access: SourceAccessService,
    private readonly connection?: ConnectionService,
  ) {}
  private metadata(row: StudioPublication): PublicationMetadata {
    return {
      token: row.token,
      version: row.version,
      visibility: row.visibility,
      allowRemix: row.allowRemix,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      asOf: row.asOf,
      dataVersion: row.dataVersion,
      dashboardId: row.dashboardId,
    };
  }
  private validate(id: number, body: any) {
    try {
      studioKeys(body, ['requestId', 'expectedRevision', 'visibility', 'allowRemix', 'expiresAt']);
      if (
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        typeof body.requestId !== 'string' ||
        !/^[-a-zA-Z0-9_]{1,128}$/.test(body.requestId) ||
        typeof body.expectedRevision !== 'string' ||
        !/^[a-f0-9]{64}$/.test(body.expectedRevision) ||
        typeof body.visibility !== 'string' ||
        !['private', 'link'].includes(body.visibility) ||
        typeof body.allowRemix !== 'boolean' ||
        (body.expiresAt !== undefined &&
          (typeof body.expiresAt !== 'string' ||
            !/^\d{4}-\d\d-\d\dT/.test(body.expiresAt) ||
            !Number.isFinite(Date.parse(body.expiresAt))))
      )
        throw new Error();
    } catch {
      throw new BadRequestException('게시 범위와 만료 시간을 확인해 주세요.');
    }
  }
  /** What this person published themselves, so read authority is enough: the link checks its own right. */
  async ownerMetadata(id: number, actor: number) {
    await this.studio.assertPublicationOwner(id, actor, 'read');
    return this.studio.serializeWrite(async () => {
      const row = await this.db.manager.findOne(StudioPublication, {
        where: { dashboardId: id, actorId: actor, revokedAt: IsNull() },
        order: { createdAt: 'DESC', token: 'DESC' },
      });
      return row ? this.metadata(row) : null;
    });
  }
  /** Durable outcome lookup for coordinator recovery, including historical request result after republish. */
  async committed(
    requestId: string,
    actor: number,
    serialize = true,
  ): Promise<PublicationMetadata | undefined> {
    const read = async () => {
      const row = await this.db.manager.findOne(StudioPublicationRequest, {
        where: { actorId: actor, requestId },
      });
      if (!row) return undefined;
      const result = JSON.parse(row.result);
      // Current revoke status must never imply an old successful request reactivated a token.
      const current = await this.db.manager.findOne(StudioPublication, {
        where: { token: result.token },
      });
      return { ...result, revokedAt: current?.revokedAt ?? result.revokedAt };
    };
    return serialize ? this.studio.serializeWrite(read) : read();
  }
  async publish(
    id: number,
    body: any,
    actor: number,
    signal?: AbortSignal,
    expectedPublication?: { token: string; version: number } | null,
  ): Promise<PublicationMetadata> {
    this.validate(id, body);
    await this.studio.assertPublicationOwner(id, actor);
    if (
      body.visibility === 'link' &&
      (await this.db.manager.findOne(Dashboard, { where: { id } }))?.governed
    )
      throw new ForbiddenException('조직 정책이 적용된 분석은 공개 게시할 수 없습니다.');
    const payloadHash = studioDigest({ dashboardId: id, ...body });
    const hasReceipt = await this.studio.serializeWrite(async () =>
      Boolean(
        await this.db.manager.findOne(StudioPublicationRequest, {
          where: { actorId: actor, requestId: body.requestId },
        }),
      ),
    );
    if (!hasReceipt)
      await this.studio.preflightPublicationConditions(id, actor, body.expectedRevision);
    return this.studio.serializeWrite(async () => {
      await this.studio.assertPublicationOwner(id, actor);
      const prior = await this.db.manager.findOne(StudioPublicationRequest, {
        where: { actorId: actor, requestId: body.requestId },
      });
      if (prior) {
        if (prior.payloadHash !== payloadHash)
          throw new ConflictException('같은 게시 요청 ID에 다른 내용을 보낼 수 없습니다.');
        return this.committed(body.requestId, actor, false);
      }
      if (body.expiresAt !== undefined && Date.parse(body.expiresAt) <= Date.now())
        throw new BadRequestException('만료 시간은 현재보다 뒤로 지정해 주세요.');
      // Checked here, after the receipt lookup, so replaying an earlier request never trips it later.
      if (body.expiresAt !== undefined && Date.parse(body.expiresAt) > latestPublicationExpiry())
        throw new BadRequestException(
          `만료 시간은 게시 시점부터 최대 ${PUBLICATION_MAX_DAYS}일까지 지정할 수 있습니다.`,
        );
      const check = () => {
        if (signal?.aborted) throw new BadRequestException('게시 요청을 취소했습니다.');
      };
      check();
      return this.studio.publicationSnapshot(
        id,
        body.expectedRevision,
        actor,
        async ({ document, preview, dataVersion, schema, items, analysis }, manager) => {
          if (
            body.visibility === 'link' &&
            (await manager.findOne(Dashboard, { where: { id } }))?.governed
          )
            throw new ForbiddenException('조직 정책이 적용된 분석은 공개 게시할 수 없습니다.');
          // Another process may have committed this request while aggregation was running.
          const receipt = await manager.findOne(StudioPublicationRequest, {
            where: { actorId: actor, requestId: body.requestId },
          });
          if (receipt) {
            if (receipt.payloadHash !== payloadHash)
              throw new ConflictException('같은 게시 요청 ID에 다른 내용을 보낼 수 없습니다.');
            const result = JSON.parse(receipt.result);
            const current = await manager.findOne(StudioPublication, {
              where: { token: result.token },
            });
            return { ...result, revokedAt: current?.revokedAt ?? result.revokedAt };
          }
          // Coordinator-only CAS, inside the same database lock as the snapshot.
          // A committed request above remains a read-only receipt even after later republish.
          if (expectedPublication !== undefined) {
            const current = await manager.findOne(StudioPublication, {
              where: { dashboardId: id, actorId: actor, revokedAt: IsNull() },
              order: { createdAt: 'DESC', token: 'DESC' },
            });
            if (
              current
                ? !expectedPublication ||
                  current.token !== expectedPublication.token ||
                  current.version !== expectedPublication.version
                : expectedPublication !== null
            )
              throw new ConflictException(
                '게시 상태가 다른 곳에서 변경되었습니다. 최신 공개 범위를 확인하고 새 요청으로 게시해 주세요.',
              );
          }
          const snapshot = this.sanitize(document, preview);
          let remixTemplate: string | null = null;
          if (body.allowRemix) {
            if (document.blocks.some(isStudioPivot)) throw rejectPivotRemix();
            remixTemplate = JSON.stringify(
              captureRemixTemplate(document, items, schema, analysis.widgets),
            );
          }
          const encoded = JSON.stringify(snapshot);
          if (
            Buffer.byteLength(encoded, 'utf8') + Buffer.byteLength(remixTemplate ?? '', 'utf8') >
            2 * 1024 * 1024
          )
            throw new PayloadTooLargeException(
              '게시 데이터가 2MiB를 초과합니다. 차트나 표시 그룹을 줄여 주세요. 이전 게시 내용은 유지됩니다.',
            );
          check();
          await this.studio.assertPublicationOwner(id, actor);
          const old = await manager.findOne(StudioPublication, {
            where: { dashboardId: id, actorId: actor, revokedAt: IsNull() },
            order: { createdAt: 'DESC', token: 'DESC' },
          });
          const row = await manager.save(StudioPublication, {
            ...(old ?? {}),
            token: old?.token ?? randomBytes(32).toString('hex'),
            actorId: actor,
            dashboardId: id,
            sourceId: document.sourceId,
            version: (old?.version ?? 0) + 1,
            visibility: body.visibility,
            allowRemix: body.allowRemix,
            // The default is applied here and never written into `body`, which feeds payloadHash:
            // a retry of the same request a day later must still match its receipt.
            expiresAt: body.expiresAt
              ? new Date(body.expiresAt).toISOString()
              : body.visibility === 'link'
              ? defaultPublicationExpiry().toISOString()
              : null,
            revokedAt: null,
            asOf: new Date().toISOString(),
            dataVersion,
            snapshot: encoded,
            remixTemplate,
          });
          const result = this.metadata(row);
          await manager.insert(StudioPublicationRequest, {
            actorId: actor,
            requestId: body.requestId,
            payloadHash,
            result: JSON.stringify(result),
          });
          check();
          return result;
        },
      );
    });
  }
  private async find(token: string) {
    if (!/^[a-f0-9]{64}$/.test(token)) throw new NotFoundException('공유 링크를 찾을 수 없습니다.');
    const row = await this.db.manager.findOne(StudioPublication, { where: { token } });
    if (!row) throw new NotFoundException('공유 링크를 찾을 수 없습니다.');
    return row;
  }
  /** Caller holds the shared write queue; never enqueue recursively. */
  async requireRemix(
    token: string,
    actor: number,
    expectedVersion?: number,
    manager: EntityManager = this.db.manager,
  ) {
    if (!Number.isSafeInteger(actor) || actor <= 0)
      throw new ForbiddenException('로그인이 필요합니다.');
    if (!/^[a-f0-9]{64}$/.test(token)) throw new NotFoundException('공유 링크를 찾을 수 없습니다.');
    // This unlocked hint only identifies the parent; never retain its publication state across a wait.
    const hint = await manager.findOne(StudioPublication, { where: { token } });
    if (!hint) throw new NotFoundException('공유 링크를 찾을 수 없습니다.');
    const dashboard = manager.queryRunner?.isTransactionActive
      ? await lockDashboardWrite(manager, hint.dashboardId)
      : await manager.findOne(Dashboard, { where: { id: hint.dashboardId } });
    const row = await manager.findOne(StudioPublication, { where: { token } });
    if (!row) throw new NotFoundException('공유 링크를 찾을 수 없습니다.');
    if (row.token !== hint.token || row.dashboardId !== hint.dashboardId)
      throw new ConflictException('게시 대상이 변경되었습니다. 다시 확인해 주세요.');
    if (row.revokedAt || (row.expiresAt && Date.parse(row.expiresAt) <= Date.now()))
      throw new GoneException('공유가 중지되었거나 만료되었습니다.');
    if (row.visibility === 'private' && row.actorId !== actor)
      throw new ForbiddenException('소유자만 볼 수 있는 비공개 게시입니다.');
    if (
      row.actorId !== actor &&
      (await manager.findOne(Dashboard, { where: { id: row.dashboardId } }))?.governed
    )
      throw new ForbiddenException('로그인한 조직 보기에서 확인해 주세요.');
    if (!row.allowRemix) throw new ForbiddenException('내 데이터로 복제가 허용되지 않았습니다.');
    if (expectedVersion !== undefined && row.version !== expectedVersion)
      throw new ConflictException('게시 버전이 변경되었습니다. 다시 확인해 주세요.');
    if (!row.remixTemplate)
      throw new ConflictException('소유자가 복제 허용을 선택하여 다시 게시해야 합니다.');
    // UC-051: a revoke of the publisher's publish grant must close reuse, not only editing.
    await this.studio.assertExecutionAccess(
      row.dashboardId,
      row.sourceId,
      row.actorId,
      rightToUse(row),
      manager,
    );
    if (!dashboard || dashboard.assetActive === false)
      throw new ForbiddenException('Dashboard unavailable.');
    return {
      ...row,
      lifecycleRevision: studioDigest({
        dashboardId: row.dashboardId,
        assetVersion: dashboard.assetVersion ?? 0,
      }),
    };
  }
  async read(token: string, actor?: number) {
    return this.studio.serializeWrite(async () => {
      const row = await this.find(token);
      if (row.revokedAt || (row.expiresAt && Date.parse(row.expiresAt) <= Date.now()))
        throw new GoneException('공유가 중지되었거나 만료되었습니다.');
      if (row.visibility === 'private' && row.actorId !== actor)
        throw new ForbiddenException('소유자만 볼 수 있는 비공개 게시입니다.');
      if (
        row.actorId !== actor &&
        (await this.db.manager.findOne(Dashboard, { where: { id: row.dashboardId } }))?.governed
      )
        throw new ForbiddenException('로그인한 조직 보기에서 확인해 주세요.');
      await this.studio.assertExecutionAccess(
        row.dashboardId,
        row.sourceId,
        row.actorId,
        rightToUse(row),
      );
      const metadata: Partial<PublicationMetadata> = this.metadata(row);
      delete metadata.dashboardId;
      delete metadata.revokedAt;
      return { ...metadata, snapshot: JSON.parse(row.snapshot) as PublicationSnapshot };
    });
  }
  async revoke(token: string, actor: number): Promise<PublicationMetadata> {
    return this.studio.serializeWrite(() =>
      sourceWriteTransaction(this.db, async manager => {
        if (!/^[a-f0-9]{64}$/.test(token))
          throw new NotFoundException('공유 링크를 찾을 수 없습니다.');
        const hint = await manager.findOne(StudioPublication, { where: { token } });
        if (!hint) throw new NotFoundException('공유 링크를 찾을 수 없습니다.');
        const dashboard = await lockDashboardWrite(manager, hint.dashboardId, {
          allowInactive: true,
        });
        const row = await manager.findOne(StudioPublication, { where: { token } });
        if (!row) throw new NotFoundException('공유 링크를 찾을 수 없습니다.');
        if (row.token !== hint.token || row.dashboardId !== hint.dashboardId)
          throw new ConflictException('게시 대상이 변경되었습니다. 다시 확인해 주세요.');
        await this.access.dashboardRevocation(row.dashboardId, actor, 'publish', manager);
        if (dashboard.assetActive !== false && row.actorId !== actor)
          throw new ForbiddenException('소유자만 공유를 중지할 수 있습니다.');
        if (!row.revokedAt) {
          row.revokedAt = new Date().toISOString();
          await manager.update(StudioPublication, { token }, { revokedAt: row.revokedAt });
        }
        return this.metadata(row);
      }),
    );
  }
  private sanitize(document: StudioDocumentV1, preview: any): PublicationSnapshot {
    return sanitizeStudioSnapshot(document, preview);
  }
}
