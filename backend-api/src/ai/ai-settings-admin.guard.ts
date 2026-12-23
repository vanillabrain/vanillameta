import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { EnterpriseOrganization } from '../enterprise/entities/enterprise-organization.entity';
import { isManagedMode } from '../enterprise/organization-mode';
import { normalizeRole } from '../enterprise/role-capabilities';

/**
 * The settings belong to the whole server, so only the administrator of its one organization may read
 * or change them. In the open mode anyone may create an organization and administer it, so there the
 * environment is the only way to configure AI. Runs after `JwtAuthGuard` has proven the token.
 */
@Injectable()
export class AiSettingsAdminGuard implements CanActivate {
  constructor(private readonly dataSource: DataSource) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const accountId = request.user?.accessKeyData?.id;
    const membership = Number.isSafeInteger(accountId)
      ? await this.dataSource
          .getRepository(EnterpriseMembership)
          .findOne({ where: { userId: accountId }, select: ['userId', 'role'] })
      : null;
    if (normalizeRole(membership?.role) !== 'admin')
      throw new HttpException(
        {
          statusCode: HttpStatus.FORBIDDEN,
          code: 'ROLE_FORBIDDEN',
          message: '관리자만 AI 설정을 볼 수 있고 바꿀 수 있습니다.',
        },
        HttpStatus.FORBIDDEN,
      );
    const oneOrganization =
      isManagedMode() &&
      (await this.dataSource.getRepository(EnterpriseOrganization).count()) === 1;
    if (!oneOrganization)
      throw new HttpException(
        {
          statusCode: HttpStatus.FORBIDDEN,
          code: 'AI_SETTINGS_NEED_MANAGED_ORGANIZATION',
          message: 'AI 설정 화면은 조직 하나를 관리하는 서버에서만 쓸 수 있습니다.',
        },
        HttpStatus.FORBIDDEN,
      );
    return true;
  }
}
