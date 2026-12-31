import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { EnterpriseService } from './enterprise.service';

@Controller('enterprise')
@UseGuards(JwtAuthGuard)
export class EnterpriseController {
  constructor(private readonly service: EnterpriseService) {}

  @Post('enrollment')
  enrollment(@Req() request: any, @Body() body: unknown) {
    return this.service.enrollment(request.user.accessKeyData.id, body);
  }

  @Delete('enrollment')
  revokeEnrollment(@Req() request: any) {
    return this.service.revokeEnrollment(request.user.accessKeyData.id);
  }

  @Get('context')
  context(@Req() request: any) {
    return this.service.context(request.user.accessKeyData.id);
  }

  @Post('organizations')
  create(@Req() request: any, @Body() body: unknown) {
    return this.service.create(request.user.accessKeyData.id, body);
  }

  @Get('settings')
  settings(@Req() request: any) {
    return this.service.settings(request.user.accessKeyData.id);
  }

  @Put('settings')
  saveSettings(@Req() request: any, @Body() body: unknown) {
    return this.service.saveSettings(request.user.accessKeyData.id, body);
  }

  @Get('members')
  members(@Req() request: any, @Query('afterId') afterId?: unknown, @Query('q') q?: unknown) {
    return this.service.members(request.user.accessKeyData.id, afterId, q);
  }

  @Post('members')
  add(@Req() request: any, @Body() body: unknown) {
    return this.service.add(request.user.accessKeyData.id, body);
  }

  /** The public links a change of this member's grade (`loss=grade`) or account (`loss=account`) would close. */
  @Get('members/:id/links')
  @Header('Cache-Control', 'no-store')
  memberLinks(@Req() request: any, @Param('id') id: string, @Query('loss') loss?: unknown) {
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))
      throw new BadRequestException('잘못된 직원 번호입니다.');
    return this.service.links(request.user.accessKeyData.id, Number(id), loss);
  }

  @Patch('members/:id')
  update(@Req() request: any, @Param('id') id: string, @Body() body: unknown) {
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))
      throw new BadRequestException('잘못된 직원 번호입니다.');
    return this.service.update(request.user.accessKeyData.id, Number(id), body);
  }
}
