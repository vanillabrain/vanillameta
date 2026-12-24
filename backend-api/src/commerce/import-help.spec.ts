import { randomUUID } from 'crypto';
import { ConflictException } from '@nestjs/common';
import { CommerceService } from './commerce.service';
jest.mock('../ai/ai.service', () => ({ AiService: class {} }));

describe('opt-in import error help', () => {
  let service: CommerceService;
  let ai: any;
  let install: jest.SpyInstance;
  const oldProvider = process.env.AI_PROVIDER;
  beforeEach(() => {
    process.env.AI_PROVIDER = 'codex';
    ai = {
      callLlm: jest
        .fn()
        .mockResolvedValue(
          JSON.stringify({ explanation: '原因は未確認です。再試行してください。' }),
        ),
    };
    service = new CommerceService({} as any, {} as any, {} as any, ai);
    install = jest
      .spyOn(service as any, 'importBundleOwned')
      .mockResolvedValue({ status: 'SUCCESS' });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (oldProvider === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = oldProvider;
  });
  const fail = async (owner = 7) => {
    const requestId = randomUUID();
    (service as any).importFailures.set(owner, {
      requestId,
      expiresAt: Date.now() + 600000,
      pending: false,
      errorCode: 'IMPORT_INVALID_DATE',
    });
    return {
      diagnostic: {
        requestId,
        errorCode: 'IMPORT_INVALID_DATE',
        stage: 'commerce-import',
        version: 1,
        target: 'commerce-bundle',
        dataHealth: 'unverified',
      },
    };
  };

  it('sends static facts only and caches help without claiming or applying recovery', async () => {
    const { diagnostic } = await fail();
    const body = { requestId: diagnostic.requestId };
    const signal = new AbortController().signal;
    const answer = await service.importHelp(7, body, signal, 0);
    expect(answer.data).toMatchObject({
      requestId: body.requestId,
      dataHealth: 'unverified',
      actions: ['reselect-files'],
    });
    expect(ai.callLlm.mock.calls[0][2]).toBe(true);
    expect(ai.callLlm.mock.calls[0][3]).toBe(signal);
    expect(ai.callLlm.mock.calls[0][1]).not.toMatch(
      /requestId|ownerId|password|private|token|customer/,
    );
    expect(install).not.toHaveBeenCalled();
    expect(await service.importHelp(7, body, undefined, 0)).toEqual(answer);
    expect(ai.callLlm).toHaveBeenCalledTimes(1);
  });

  it('rejects foreign, expired and injected context before invoking AI', async () => {
    const { diagnostic } = await fail();
    const body = { requestId: diagnostic.requestId };
    await expect(service.importHelp(8, body, undefined, 0)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(
      service.importHelp(7, { ...body, error: 'secret', target: 123 }, undefined, 0),
    ).rejects.toThrow('오류 도움 요청');
    await expect(
      service.importHelp(7, { requestId: '/private/path' }, undefined, 0),
    ).rejects.toThrow('오류 도움 요청');
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 600001);
    await expect(service.importHelp(7, body, undefined, 0)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(ai.callLlm).not.toHaveBeenCalled();
  });

  it('keeps manual retry usable when no AI is configured', async () => {
    const { diagnostic } = await fail();
    delete process.env.AI_PROVIDER;
    delete process.env.AI_API_KEY;
    await expect(
      service.importHelp(7, { requestId: diagnostic.requestId }, undefined, 0),
    ).rejects.toThrow('AI 도움을 사용할 수 없습니다.');
    expect(ai.callLlm).not.toHaveBeenCalled();
    install.mockResolvedValueOnce({ status: 'SUCCESS', data: { projectId: 42 } });
    expect((await service.importBundle(7, 1, {})).data.projectId).toBe(42);
    await expect(
      service.importHelp(7, { requestId: diagnostic.requestId }, undefined, 0),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('blocks duplicate help and discards an old answer after a new import attempt', async () => {
    const { diagnostic } = await fail();
    let resolve: (value: string) => void;
    ai.callLlm.mockImplementationOnce(
      () =>
        new Promise(r => {
          resolve = r;
        }),
    );
    const help = service.importHelp(7, { requestId: diagnostic.requestId }, undefined, 0);
    await expect(
      service.importHelp(7, { requestId: diagnostic.requestId }, undefined, 0),
    ).rejects.toThrow('준비하고 있습니다');
    const next = await fail();
    expect(next.diagnostic.requestId).not.toBe(diagnostic.requestId);
    resolve!(JSON.stringify({ explanation: 'obsolete answer' }));
    await expect(help).rejects.toBeInstanceOf(ConflictException);
    expect(ai.callLlm).toHaveBeenCalledTimes(1);
  });

  it('does not restore diagnostics when an older import rejects after a newer successful attempt', async () => {
    install.mockRestore();
    const source = { id: 1, ownerId: 7, currentVersion: 1, publishedDigest: 'same' };
    let rejectOld: (value: any) => void = () => undefined;
    const worker = {
      importCommerce: jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise(resolve => {
              rejectOld = resolve;
            }),
        )
        .mockResolvedValueOnce({ filename: 'new', validation: { valid: true } }),
      removeImport: jest.fn(),
    };
    const manager: any = {
      connection: { options: { type: 'postgres' } },
      transaction: (_isolation, run) => run(manager),
      findOne: jest.fn().mockResolvedValue({ id: 7 }),
      existsBy: jest.fn().mockResolvedValue(true),
      save: jest.fn(async value => ({ ...value, id: 1 })),
    };
    service = new CommerceService(
      { findOne: jest.fn().mockResolvedValue(source), manager } as any,
      {
        create: jest.fn(value => value),
        update: jest.fn(),
        findOne: jest.fn().mockResolvedValue({ status: 'rejected' }),
      } as any,
      worker as any,
      ai,
    );
    jest.spyOn(service as any, 'digestBundle').mockResolvedValue('same');
    const files = { orders: [{}], payments: [{}], refunds: [{}] };
    const old = service.importBundle(7, 1, files);
    while (!worker.importCommerce.mock.calls.length) await Promise.resolve();
    expect((await service.importBundle(7, 1, files)).data.state).toBe('noop');
    rejectOld({
      filename: 'old',
      validation: { valid: false, helpErrorCode: 'IMPORT_INVALID_DATE' },
    });
    await expect(old).rejects.toMatchObject({
      response: expect.not.objectContaining({ diagnostic: expect.anything() }),
    });
    expect((service as any).importFailures.has(7)).toBe(false);
    expect((service as any).importAttempts.size).toBe(0);
  });

  it.each([
    'not json',
    '{"explanation":""}',
    JSON.stringify({ explanation: 'x'.repeat(1001) }),
    '{"explanation":"ok","command":"delete"}',
  ])('fails safely for invalid output %s', async raw => {
    const { diagnostic } = await fail();
    ai.callLlm.mockResolvedValueOnce(raw);
    await expect(
      service.importHelp(7, { requestId: diagnostic.requestId }, undefined, 0),
    ).rejects.toThrow('AI 설명을 준비하지 못했습니다.');
    expect(install).not.toHaveBeenCalled();
  });

  it('sanitizes provider failures and honours cancellation without caching an answer', async () => {
    const { diagnostic } = await fail();
    const body = { requestId: diagnostic.requestId };
    ai.callLlm.mockRejectedValueOnce(new Error('token=secret provider log /private/path'));
    await expect(service.importHelp(7, body, undefined, 0)).rejects.toThrow(
      'AI 설명을 준비하지 못했습니다.',
    );
    const controller = new AbortController();
    controller.abort();
    await expect(service.importHelp(7, body, controller.signal, 0)).rejects.toThrow(
      '중단됐습니다.',
    );
    expect(ai.callLlm).toHaveBeenCalledTimes(1);
    expect((await service.importHelp(7, body, undefined, 0)).data.explanation).toBeTruthy();
  });
});
