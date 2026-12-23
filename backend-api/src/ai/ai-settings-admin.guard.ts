import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { normalizeRole } from '../enterprise/role-capabilities';

/**
 * Only an organization administrator may read or change the AI settings. Runs after `JwtAuthGuard`
 * has proven the token. An account with no organization membership is refused here too, even in the
 * open mode, where the grade table alone would let it through.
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
    return true;
  }
}
