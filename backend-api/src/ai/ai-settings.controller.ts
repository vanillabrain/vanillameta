import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  HttpStatus,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { UserThrottle, UserThrottleGuard } from '../common/throttle/user-throttle.guard';
import { ResponseStatus } from '../common/enum/response-status.enum';
import { AiSettingsAdminGuard } from './ai-settings-admin.guard';
import { AiSettingsError } from './providers/ai-settings-config';
import { AiSettingsService } from './ai-settings.service';

/** Maps a settings refusal to its status. The body carries the fixed code and reason only. */
function refusal(error: unknown): never {
  if (!(error instanceof AiSettingsError)) throw error;
  const status =
    error.code === 'AI_ENV_CONFIGURED'
      ? HttpStatus.CONFLICT
      : error.code === 'AI_KEY_STORAGE_UNAVAILABLE'
      ? HttpStatus.SERVICE_UNAVAILABLE
      : HttpStatus.BAD_REQUEST;
  throw new HttpException({ error: error.code, reason: error.reason ?? null }, status);
}

@UseGuards(JwtAuthGuard, AiSettingsAdminGuard, UserThrottleGuard)
@Controller('ai/settings')
@ApiTags('ai')
export class AiSettingsController {
  constructor(private readonly settings: AiSettingsService) {}

  /** The saved configuration and what is in effect. The key is never in the answer. */
  @Get()
  async read() {
    return { status: ResponseStatus.SUCCESS, data: await this.settings.view() };
  }

  @Put()
  async save(@Body() body: unknown, @Req() req) {
    try {
      return {
        status: ResponseStatus.SUCCESS,
        data: await this.settings.save(body, String(req.user.accessKeyData.userId)),
      };
    } catch (error) {
      return refusal(error);
    }
  }

  @Delete()
  async clear() {
    try {
      return { status: ResponseStatus.SUCCESS, data: await this.settings.clear() };
    } catch (error) {
      return refusal(error);
    }
  }

  /** Checks a draft against its provider. Answers success or a fixed category only. */
  @UserThrottle('ai')
  @Post('test')
  async test(@Body() body: unknown) {
    try {
      return { status: ResponseStatus.SUCCESS, data: await this.settings.test(body) };
    } catch (error) {
      return refusal(error);
    }
  }
}
