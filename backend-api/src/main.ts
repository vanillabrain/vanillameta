import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { RequestMethod } from '@nestjs/common';
import express from 'express';
import { config } from 'dotenv';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { ApiExceptionFilter } from './nest-utils/api-exception.filter';
import { HttpExceptionFilter } from './nest-utils/http-exception.filter';
import { RequestLoggingInterceptor } from './nest-utils/request-logging.interceptor';
import { setupSwagger } from './utils/swagger';
import { CustomLoggerService } from './common/logger/logger.service';
import { LoggingMiddleware } from './middleware/logging.middleware';
import { ResponseTimeInterceptor } from './common/interceptors/response-time.interceptor';
import { CloudWatchMetricsService } from './common/monitoring/cloudwatch-metrics.service';
import { BusinessMetricsService } from './common/monitoring/business-metrics.service';
import * as v8 from 'v8';
import { existsSync } from 'fs';
import { DataSource } from 'typeorm';
import { assertProductionConfig, parseTrustProxyHops } from './config/production-guard';
import { assertOrganizationMode, bootstrapAdminLoginId } from './enterprise/organization-mode';
import { resolveCorsOrigins } from './config/cors-origins';
import { User } from './user/entities/user.entity';
import { assertMetadataDatabaseVersion } from './database/assert-metadata-database';
import { withoutLinkKey } from './common/utils/public-link-key';

// 환경 변수 로드
config({ path: '.env.local' });

// 메모리 최적화 설정
function configureMemoryOptimization() {
  // V8 힙 크기 설정 (Lambda 3GB 환경 기준)
  const maxOldSpaceSize = 2560; // 2.5GB (여유분 확보)

  // V8 옵션 설정
  v8.setFlagsFromString('--max-old-space-size=' + maxOldSpaceSize);
  v8.setFlagsFromString('--optimize-for-size'); // 메모리 최적화
  v8.setFlagsFromString('--gc-interval=100'); // GC 주기 설정

  // 메모리 정보 로깅
  const heapStats = v8.getHeapStatistics();
  console.log('Memory configuration:', {
    heapSizeLimit: (heapStats.heap_size_limit / 1024 / 1024).toFixed(2) + ' MB',
    totalAvailableSize: (heapStats.total_available_size / 1024 / 1024).toFixed(2) + ' MB',
    maxOldSpaceSize: maxOldSpaceSize + ' MB',
  });
}

async function bootstrap() {
  // 메모리 최적화 설정 적용
  configureMemoryOptimization();
  // 환경변수 검사: 안전하지 않은 운영 설정이면 DB 연결 전에 중단한다. (guest 계정 검사는 DB 연결 후 아래에서 한다.)
  const localEnvFileExists = existsSync('.env.local');
  assertProductionConfig(process.env, { localEnvFileExists });
  assertOrganizationMode(process.env);
  if (process.env.SENTRY_DSN) {
    const Sentry = await import('@sentry/nestjs');
    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      environment: process.env.NODE_ENV || 'development',
      tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE || 0),
      // Headers and cookies hold session tokens and the tokens of public links, and a sign-in body the password.
      integrations: [
        Sentry.requestDataIntegration({ include: { headers: false, cookies: false, data: false } }),
        // A trace takes its name from the address, so a request for a public link has none.
        Sentry.httpIntegration({ ignoreIncomingRequests: url => withoutLinkKey(url) !== url }),
      ],
      beforeSend: event => {
        if (event.transaction) event.transaction = withoutLinkKey(event.transaction);
        if (event.request?.url) event.request.url = withoutLinkKey(event.request.url);
        return event;
      },
    });
  }

  const expressApp = express();
  expressApp.use(helmet({ contentSecurityPolicy: false }));
  // Private reports can contain encoded image blocks larger than Express's 100 KiB
  // default. Parse this API family first; the following global parser skips the body.
  expressApp.use('/v1/reports', express.json({ limit: '3mb' }));
  // An HTML or document artifact holds up to 200,000 characters, about 600 KB of Korean text.
  expressApp.use('/v1/mcp', express.json({ limit: '1mb' }));
  expressApp.use('/v1/ai-artifacts', express.json({ limit: '1mb' }));
  expressApp.use(express.json({ limit: '100kb' }));
  expressApp.use(express.urlencoded({ limit: '100kb', extended: true }));

  // Express 메모리 최적화 설정. 신뢰할 프록시 홉 수는 배포 구성(Caddy→nginx→API 등)에 맞춘다.
  expressApp.set('trust proxy', parseTrustProxyHops(process.env.TRUST_PROXY_HOPS));
  expressApp.disable('x-powered-by');

  const nestApp = await NestFactory.create(AppModule, new ExpressAdapter(expressApp), {
    logger: new CustomLoggerService(),
    cors: {
      origin: resolveCorsOrigins(process.env.CORS_ORIGIN, process.env.NODE_ENV),
      preflightContinue: false,
      credentials: true,
      optionsSuccessStatus: 200,
      exposedHeaders: ['Content-Disposition'],
    },
    // The explicit parsers above keep the default 100 KiB boundary for every other
    // route while allowing the private-report image and MCP artifact payloads.
    bodyParser: false,
  });
  await assertMetadataDatabaseVersion(nestApp.get(DataSource));

  // Global middleware
  nestApp.use(
    new LoggingMiddleware(nestApp.get(CustomLoggerService)).use.bind(
      new LoggingMiddleware(nestApp.get(CustomLoggerService)),
    ),
  );

  if (process.env.NODE_ENV === 'prod') {
    // 시드된 데모 계정이 남아 있으면 운영 부팅을 거부한다.
    const guestUserExists = await nestApp
      .get(DataSource)
      .getRepository(User)
      .exists({ where: { userId: 'guest' } });
    assertProductionConfig(process.env, { localEnvFileExists, guestUserExists });
  }

  // Managed mode (BOOTSTRAP_ADMIN_USER_ID set): refuse to boot when anyone could register the
  // administrator's login id first. A missing account is otherwise normal on a new install.
  const bootstrapLoginId = bootstrapAdminLoginId();
  if (bootstrapLoginId !== undefined) {
    const bootstrapUserExists = await nestApp
      .get(DataSource)
      .getRepository(User)
      .exists({ where: { userId: bootstrapLoginId } });
    assertOrganizationMode(process.env, { bootstrapUserExists });
    if (!bootstrapUserExists)
      nestApp
        .get(CustomLoggerService)
        .warn(
          'BOOTSTRAP_ADMIN_USER_ID names an account that does not exist yet; create it, then sign in to create the organization',
        );
  }

  nestApp.setGlobalPrefix('v1', {
    exclude: [
      { path: '.well-known/oauth-authorization-server/v1/mcp-oauth', method: RequestMethod.GET },
      { path: '.well-known/oauth-protected-resource/v1/mcp', method: RequestMethod.GET },
    ],
  });
  nestApp.use(cookieParser());
  nestApp.useGlobalFilters(
    new ApiExceptionFilter(nestApp.get(HttpAdapterHost).httpAdapter, new HttpExceptionFilter()),
  );
  nestApp.useGlobalInterceptors(new RequestLoggingInterceptor());
  // 운영에서는 API 문서를 명시적으로 켠 경우에만 노출한다.
  if (process.env.NODE_ENV !== 'prod' || process.env.SWAGGER_ENABLED === 'true')
    setupSwagger(nestApp);
  await nestApp.listen(parseInt(process.env.PORT) || 4000, process.env.HOST);
}

bootstrap();
