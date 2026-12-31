import { ConflictException } from '@nestjs/common';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { AiArtifact } from '../ai-artifacts/ai-artifact.entity';
import {
  AI_ARTIFACT_COMMENT_KIND,
  deleteArtifactComments,
} from '../reports/artifact-comment-cleanup';
import { ArtifactCommentNotification } from '../reports/report-comment.entity';
import { AiArtifactLink } from '../ai-artifacts/ai-artifact-link.entity';
import { AiArtifactEntry } from '../ai-artifacts/ai-artifact-entry.entity';
import { AiArtifactImage } from '../ai-artifacts/ai-artifact-image.entity';
import { AiArtifactShare } from '../ai-artifacts/ai-artifact-share.entity';
import { AiArtifactTurn } from '../ai-artifacts/ai-artifact-turn.entity';
import { AiArtifactVersion } from '../ai-artifacts/ai-artifact-version.entity';
import { AiArtifactWeek } from '../ai-artifacts/ai-artifact-week.entity';
import {
  deleteWeekReports,
  forgetWeekReporter,
} from '../ai-artifacts/ai-artifact-week-report.entity';
import { deleteOwnerArtifactFiles, removeArtifactFileBlobs } from '../artifacts/artifacts.service';
import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { AuthService } from '../auth/auth.service.js';
import { EntityManager, In, QueryFailedError, Repository } from 'typeorm';
import { UpdateUserDto } from './dto/update-user.dto';
import { sourceWriteTransaction } from '../database/source-write-lock';
import { assertNoHoldings, countHoldings } from './account-holdings';
import { AccountSample, deleteSample, removeSampleFile, untouchedSample } from './account-sample';
import { isManagedMode } from '../enterprise/organization-mode';
import { deleteAccountRows, lockAccountGrants } from './account-rows';
import { User } from './entities/user.entity';
import { UserMapping } from './entities/user-mapping.entity.js';
import { hashPassword, verifyPassword } from '../utils/password.util';
import { metadataTransaction, serializeMetadataWork } from '../common/metadata-work';

@Injectable()
export class UserService {
  private readonly logger = new Logger(UserService.name);

  constructor(
    @InjectRepository(User) private readonly userRepository: Repository<User>,
    @InjectRepository(UserMapping) private readonly userMappingRepository: Repository<UserMapping>,
    private authService: AuthService,
  ) {}

  async findOne(userId: number) {
    return serializeMetadataWork(this.userRepository.manager.connection, async () => {
      const userData = await this.userRepository.findOne({
        where: { id: userId },
      });
      if (!userData) {
        return 'Bad Request';
      } else {
        delete userData.password;
        return { data: userData, message: 'success' };
      }
    });
  }

  private async lockedAccount(manager: EntityManager, userId: string, password: string) {
    const user = await manager.findOne(User, {
      where: { userId },
      ...(manager.connection.options.type !== 'sqlite'
        ? { lock: { mode: 'pessimistic_write' as const } }
        : {}),
    });
    return user && user.active !== false && verifyPassword(password, user.password).ok
      ? user
      : null;
  }

  async updateUserInfo(userId: string, updateUserDto: UpdateUserDto) {
    try {
      return await metadataTransaction(this.userRepository.manager, async manager => {
        const current = await this.lockedAccount(manager, userId, String(updateUserDto.password));
        if (!current) throw new HttpException('not exist user', HttpStatus.CONFLICT);
        // Update only the requested fields; a profile write cannot restore a stale active/epoch state.
        await manager.update(User, current.id, {
          email: String(updateUserDto.email),
          password: hashPassword(String(updateUserDto.new_password)),
        });
        return 'success';
      });
    } catch (error) {
      const code = error instanceof QueryFailedError && (error.driverError as any)?.code;
      if (
        code === '23505' ||
        code === 'ER_DUP_ENTRY' ||
        (code === 'SQLITE_CONSTRAINT' && /UNIQUE/i.test((error as any).driverError.message))
      )
        throw new ConflictException('이미 사용 중인 이메일입니다.');
      throw error;
    }
  }

  /** What has to be cleared before deleteUser accepts. A preview: deleteUser decides again. */
  async deletionBlockers(id: number) {
    return serializeMetadataWork(this.userRepository.manager.connection, async () => {
      const { manager } = this.userRepository;
      const inOrganization = (await manager.countBy(EnterpriseMembership, { userId: id })) > 0;
      return {
        inOrganization,
        // Then the screens for dashboards and sources are closed to this person.
        needsOrganization: !inOrganization && isManagedMode(),
        holdings: await countHoldings(manager, id, await untouchedSample(manager, id)),
      };
    });
  }

  async deleteUser(userId: string, password: string) {
    let artifactFiles: string[] = [];
    let sample: AccountSample | null = null;
    let result: 'Unauthorized' | 'success';
    try {
      // READ COMMITTED: MySQL would otherwise count the holdings as they were before the wait for the lock.
      result = await sourceWriteTransaction(this.userRepository.manager, async manager => {
        await lockAccountGrants(manager, userId);
        const current = await this.lockedAccount(manager, userId, password);
        if (!current) return 'Unauthorized';
        if (await manager.findOneBy(EnterpriseMembership, { userId: current.id }))
          throw new ConflictException('조직 소속 계정은 조직 탈퇴 처리 후 삭제할 수 있습니다.');
        sample = await untouchedSample(manager, current.id);
        await assertNoHoldings(manager, current.id, sample);
        // ai_artifact, its shares, earlier revisions, AI conversations, saved entries, images, week reports and comments, and artifact_file have no foreign key to the user, so the database would not remove these rows.
        await manager.delete(AiArtifactShare, { recipientId: current.id });
        await manager.delete(AiArtifactTurn, { userId: current.id });
        await manager.delete(AiArtifactEntry, { authorId: current.id });
        await manager.delete(ArtifactCommentNotification, {
          recipientId: current.id,
          artifactKind: AI_ARTIFACT_COMMENT_KIND,
        });
        const owned = await manager.find(AiArtifact, {
          where: { ownerId: current.id },
          select: { id: true },
        });
        // The artifacts go first, so an update running alongside cannot add a revision after its removal.
        await manager.delete(AiArtifact, { ownerId: current.id });
        // In batches: one statement takes a limited number of parameters.
        for (let start = 0; start < owned.length; start += 500) {
          const ids = owned.slice(start, start + 500).map(row => row.id);
          await manager.delete(AiArtifactShare, { artifactId: In(ids) });
          await manager.delete(AiArtifactLink, { artifactId: In(ids) });
          await manager.delete(AiArtifactVersion, { artifactId: In(ids) });
          await manager.delete(AiArtifactTurn, { artifactId: In(ids) });
          await manager.delete(AiArtifactEntry, { artifactId: In(ids) });
          await manager.delete(AiArtifactImage, { artifactId: In(ids) });
          await manager.delete(AiArtifactWeek, { artifactId: In(ids) });
          await deleteWeekReports(manager, { artifactId: In(ids) });
          await deleteArtifactComments(manager, AI_ARTIFACT_COMMENT_KIND, ids);
        }
        // After the artifacts, as a report that is being saved holds its artifact and then writes its row.
        await forgetWeekReporter(manager, current.id);
        artifactFiles = await deleteOwnerArtifactFiles(manager, current.id);
        await deleteAccountRows(manager, current);
        // Afterwards: a batch job of the person may still point at the sample's dataset.
        if (sample) await deleteSample(manager, sample);
        await manager.delete(User, current.id);
        return 'success';
      });
    } catch (error) {
      const code = error instanceof QueryFailedError && (error.driverError as any)?.code;
      if (
        [
          'ER_ROW_IS_REFERENCED',
          'ER_ROW_IS_REFERENCED_2',
          '23503',
          'ER_LOCK_DEADLOCK',
          'ER_LOCK_WAIT_TIMEOUT',
          '40001',
          '40P01',
          '55P03',
        ].includes(code) ||
        (code === 'SQLITE_CONSTRAINT' && /FOREIGN KEY/i.test((error as any).driverError.message))
      )
        throw new ConflictException('계정 연결이 변경되었습니다. 최신 소속을 확인해 주세요.');
      throw error;
    }
    // The account and its rows are already committed as deleted, so a failed byte removal only leaves unreachable files.
    for (const failure of await removeArtifactFileBlobs(artifactFiles))
      this.logger.error(`artifact file ${failure.id} left on disk: ${failure.reason}`);
    if (sample && result === 'success')
      await removeSampleFile(sample).catch(() =>
        this.logger.error(`sample file of source ${sample.source.id} left on disk`),
      );
    return result;
  }

  async reissuanceAccessToken(userId: string, authVersion = 0) {
    const payload = await serializeMetadataWork(this.userRepository.manager.connection, () =>
      this.userRepository.findOne({ where: { userId: userId } }),
    );
    if (
      !payload ||
      payload.active === false ||
      !Number.isSafeInteger(authVersion) ||
      authVersion !== (payload.authVersion ?? 0)
    )
      throw new UnauthorizedException('refreshTokenExpired');
    return await this.authService.generateAccessToken(payload);
  }
  // AccessToken 만료시 재발급 코드

  async saveDashboard(dashboardId: number, userInfoId: number) {
    const saveObj = {
      dashboardId: dashboardId,
      userInfoId: userInfoId,
    };
    await serializeMetadataWork(this.userMappingRepository.manager.connection, () =>
      this.userMappingRepository.save(saveObj),
    );
  }
  // mapping table 대시보드id, 유저id 저장

  async findDashboardId(id: number) {
    return serializeMetadataWork(this.userMappingRepository.manager.connection, async () => {
      const findDashboard = await this.userMappingRepository
        .createQueryBuilder('user_mapping')
        // Explicit alias: callers read `dashboardId`; the default raw key is `user_mapping_dashboardId`.
        .select('user_mapping.dashboardId', 'dashboardId')
        .where('user_mapping.userInfoId = :userInfoId', { userInfoId: id })
        .getRawMany();
      return findDashboard;
    });
  }
}
