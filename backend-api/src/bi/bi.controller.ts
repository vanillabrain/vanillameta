import { UserThrottle, UserThrottleGuard } from '../common/throttle/user-throttle.guard';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BiService } from './bi.service';
import { requestEpoch } from '../ai/ai-caller';
@UseGuards(JwtAuthGuard, UserThrottleGuard)
@Controller('bi')
export class BiController {
  constructor(private readonly bi: BiService) {}
  private actor(req: any) {
    return req.user.accessKeyData.id;
  }
  private success(data: any) {
    return { status: 'SUCCESS', data };
  }
  @Get('sources') async sources(@Req() req, @Query('catalog') catalog?: string) {
    if (catalog !== undefined && catalog !== '1')
      throw new BadRequestException('Invalid catalog flag');
    return this.success(await this.bi.sources(this.actor(req), catalog === '1'));
  }
  @Get('sources/:id/profile') async profile(@Param('id') id: string, @Req() req) {
    return this.success(await this.bi.profile(id, this.actor(req)));
  }
  @Get('metrics') async metrics(@Query('sourceId') sourceId: string, @Req() req) {
    return this.success(await this.bi.metrics(sourceId, this.actor(req)));
  }
  @Get('metric-sources') async metricSources(@Req() req) {
    return this.success(await this.bi.metricSources(this.actor(req)));
  }
  @Get('sources/:id/metric-making') async metricMaking(@Param('id') id: string, @Req() req) {
    return this.success(await this.bi.metricMaking(id, this.actor(req)));
  }
  @Get('sources/:id/tables') async databaseTables(@Param('id') id: string, @Req() req) {
    return this.success(await this.bi.databaseTables(id, this.actor(req)));
  }
  @Get('sources/:id/tables/columns') async databaseColumns(
    @Param('id') id: string,
    @Query('schemaName') schemaName: string,
    @Query('tableName') tableName: string,
    @Req() req,
  ) {
    return this.success(
      await this.bi.databaseColumns(id, { schemaName, tableName }, this.actor(req)),
    );
  }
  @Header('Cache-Control', 'no-store')
  // All of it is in the body: the address goes to the access log, and what a page asks may hold what it has read.
  @HttpCode(200)
  @Post('metrics/values')
  async metricValues(@Body() body: { id?: unknown; by?: unknown; per?: unknown }, @Req() req) {
    return this.success(
      await this.bi.metricValues(
        body?.id,
        { by: body?.by, per: body?.per },
        this.actor(req),
        req.user.accessKeyData.authVersion ?? 0,
      ),
    );
  }
  @Header('Cache-Control', 'no-store')
  @Post('business-basis')
  async businessBasis(@Body() body: unknown, @Req() req) {
    return this.success(
      await this.bi.businessBasis(body, this.actor(req), req.user.accessKeyData.authVersion ?? 0),
    );
  }
  @Post('metrics') async createMetric(@Body() body: any, @Req() req) {
    return this.success(
      await this.bi.createMetric(body, this.actor(req), req.user.accessKeyData.authVersion ?? 0),
    );
  }
  @Put('metrics/:id') async changeMetric(@Param('id') id: string, @Body() body: any, @Req() req) {
    return this.success(
      await this.bi.changeMetric(
        id,
        body,
        this.actor(req),
        req.user.accessKeyData.authVersion ?? 0,
      ),
    );
  }
  @Post('formulas/preview') async previewFormula(@Body() body: any, @Req() req) {
    return this.success(await this.bi.previewFormula(body, this.actor(req)));
  }
  @Post('preview') async preview(@Body() body: any, @Req() req) {
    return this.success(
      await this.bi.preview(body, this.actor(req), req.user.accessKeyData.authVersion ?? 0),
    );
  }
  @Post('dashboards') async save(@Body() body: any, @Req() req) {
    return this.success(
      await this.bi.save(body, this.actor(req), req.user.accessKeyData.authVersion ?? 0),
    );
  }
  @Get('dashboards/:id/editor') async editor(@Param('id') id: string, @Req() req) {
    return this.success(await this.bi.editor(id, this.actor(req)));
  }
  @Post('dashboards/:id/editor/preview') async editorPreview(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req,
  ) {
    return this.success(await this.bi.editorPreview(id, body, this.actor(req)));
  }
  @UserThrottle('ai')
  @Post('dashboards/:id/editor/ai')
  async editorAi(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req,
    @Res({ passthrough: true }) res,
  ) {
    const controller = new AbortController();
    const aborted = () => controller.abort();
    const closed = () => {
      if (!res.writableFinished) controller.abort();
    };
    req.once('aborted', aborted);
    res.once('close', closed);
    if (req.aborted) controller.abort();
    try {
      return this.success(
        await this.bi.editorAi(id, body, this.actor(req), controller.signal, requestEpoch(req)),
      );
    } finally {
      req.off('aborted', aborted);
      res.off('close', closed);
    }
  }
  @Post('dashboards/:id/editor') async saveEditor(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req,
  ) {
    return this.success(await this.bi.saveEditor(id, body, this.actor(req)));
  }
}
