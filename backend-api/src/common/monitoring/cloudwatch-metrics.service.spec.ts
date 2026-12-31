import { ConfigService } from '@nestjs/config';
import { CloudWatchMetricsService } from './cloudwatch-metrics.service';
import { SlowQueryMonitorService } from './slow-query-monitor.service';

jest.mock('aws-sdk', () => {
  const call = jest.fn(() => ({ promise: () => Promise.resolve({}) }));
  return { CloudWatch: jest.fn(() => ({ putMetricData: call, putMetricAlarm: call })), call };
});
const awsCall: jest.Mock = jest.requireMock('aws-sdk').call;

describe('CloudWatchMetricsService enabled parsing', () => {
  afterEach(() => jest.restoreAllMocks());
  it.each([false, 'false', ' FALSE ', '0', ''])(
    'does not schedule or buffer metrics for %s',
    async value => {
      const interval = jest.spyOn(global, 'setInterval').mockImplementation(() => ({} as any));
      const service = new CloudWatchMetricsService({
        get: (key: string, fallback: any) =>
          key === 'CLOUDWATCH_METRICS_ENABLED' ? value : fallback,
      } as any);
      await service.putMetric('Test', 'Metric', 1);
      expect(interval).not.toHaveBeenCalled();
      expect((service as any).metricsBuffer).toEqual([]);
    },
  );
  it.each([true, 'true', ' TRUE '])('retains enabled collection for %s', value => {
    const interval = jest.spyOn(global, 'setInterval').mockImplementation(() => ({} as any));
    new CloudWatchMetricsService({
      get: (key: string, fallback: any) =>
        key === 'CLOUDWATCH_METRICS_ENABLED' ? value : fallback,
    } as any);
    expect(interval).toHaveBeenCalledTimes(1);
  });
});

describe('what is sent to AWS', () => {
  const environment = { ...process.env };
  beforeEach(() => awsCall.mockClear());
  afterEach(() => {
    process.env = { ...environment };
  });

  it.each([
    ['nothing is told, on a computer', undefined, undefined, 0],
    ['nothing is told, in AWS Lambda', undefined, 'api', 3],
    ['it is told to, on a computer', 'true', undefined, 3],
    ['it is told not to, in AWS Lambda', 'false', 'api', 0],
  ])('when %s', async (_when, told, lambda, calls) => {
    delete process.env.CLOUDWATCH_METRICS_ENABLED;
    delete process.env.AWS_LAMBDA_FUNCTION_NAME;
    if (told) process.env.CLOUDWATCH_METRICS_ENABLED = told;
    if (lambda) process.env.AWS_LAMBDA_FUNCTION_NAME = lambda;

    const metrics = new CloudWatchMetricsService(new ConfigService());
    await metrics.putMetric('Test', 'Metric', 1);
    await metrics.createAlarm('Alarm', 'Test', 'Metric', 1, 'GreaterThanThreshold');
    await metrics.onModuleDestroy();
    const slow = new SlowQueryMonitorService({ save: jest.fn(), count: () => 0 } as any);
    await slow.logSlowQuery({ query: 'SELECT 1', executionTime: 1500 });

    expect(awsCall).toHaveBeenCalledTimes(calls);
  });
});
