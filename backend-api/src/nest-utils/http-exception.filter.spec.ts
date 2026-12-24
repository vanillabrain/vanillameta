import { ArgumentsHost, HttpException } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { HttpExceptionFilter } from './http-exception.filter';

jest.mock('@sentry/nestjs', () => ({ captureException: jest.fn() }));

const host = (correlationId: string) => {
  const response = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
  return {
    switchToHttp: () => ({ getRequest: () => ({ correlationId }), getResponse: () => response }),
  } as unknown as ArgumentsHost;
};

describe('HttpExceptionFilter error reports', () => {
  const dsn = process.env.SENTRY_DSN;
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.SENTRY_DSN = 'http://k@localhost/1';
  });
  afterEach(() => {
    if (dsn === undefined) delete process.env.SENTRY_DSN;
    else process.env.SENTRY_DSN = dsn;
  });

  it('names the correlation id of the request, so a report leads to its log lines', async () => {
    const failure = new HttpException('down', 503);
    new HttpExceptionFilter().catch(failure, host('corr-1'));
    await new Promise(setImmediate);
    expect(Sentry.captureException).toHaveBeenCalledWith(failure, {
      tags: { correlationId: 'corr-1' },
    });
  });

  it('reports no refused request', async () => {
    new HttpExceptionFilter().catch(new HttpException('no', 404), host('corr-2'));
    await new Promise(setImmediate);
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});
