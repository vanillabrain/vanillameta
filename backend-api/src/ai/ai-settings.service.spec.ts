jest.mock('./providers/provider-registry', () => ({ resolveLanguageModel: jest.fn() }));
jest.mock('ai', () => {
  class APICallError extends Error {
    statusCode?: number;
    constructor(options: { message: string; statusCode?: number }) {
      super(options.message);
      this.statusCode = options.statusCode;
    }
    static isInstance(error: unknown) {
      return error instanceof APICallError;
    }
  }
  return { APICallError, generateText: jest.fn() };
});

import { APICallError } from 'ai';
import { AiSettings } from './entities/ai-settings.entity';
import { AiSettingsService, classifyAiFailure } from './ai-settings.service';
import { AiSettingsError } from './providers/ai-settings-config';
import { AI_SETTINGS_TTL_MS, resetSavedAiForTests, resolveAi } from './providers/ai-resolve';
import { resolveLanguageModel } from './providers/provider-registry';

const KEY = 'sk-live-do-not-leak-9f8e7d';
const ENV_KEYS = [
  'AI_PROVIDER',
  'AI_API_KEY',
  'AI_MODEL',
  'AI_GLOBAL_MONTHLY_TOKENS',
  'AI_API_BASE_URL',
];

function fakeRepo(initial?: AiSettings) {
  let row: AiSettings | undefined = initial ? { ...initial } : undefined;
  return {
    get row() {
      return row;
    },
    findOne: jest.fn(async () => (row ? { ...row } : null)),
    create: (value: Partial<AiSettings>) => value as AiSettings,
    save: jest.fn(async (value: AiSettings) => {
      row = { ...value };
      return value;
    }),
    delete: jest.fn(async () => {
      row = undefined;
    }),
  };
}

const noModels = { find: async () => [], count: async () => 0 };
const claude = {
  provider: 'anthropic',
  model: 'claude-test',
  monthlyTokenLimit: 1000,
  apiKey: KEY,
};

describe('AiSettingsService', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    for (const name of ENV_KEYS) delete process.env[name];
    process.env.CONFIG_SECRET_KEY = 'unit-config-secret';
    resetSavedAiForTests();
  });
  afterEach(() => {
    process.env = { ...saved };
    resetSavedAiForTests();
  });

  it('stores the key encrypted, never returns it, and uses the new row without a restart', async () => {
    const repo = fakeRepo();
    const service = new AiSettingsService(repo as never, noModels as never);

    const view = await service.save(claude, 'guest');

    expect(repo.row?.apiKeyEncrypted).toMatch(/^enc:v1:/);
    expect(JSON.stringify(repo.row)).not.toContain(KEY);
    expect(JSON.stringify(view)).not.toContain(KEY);
    expect(view.saved).toMatchObject({ apiKeySaved: true, usable: true, updatedBy: 'guest' });
    expect(resolveAi()?.config).toMatchObject({
      provider: 'anthropic',
      model: 'claude-test',
      apiKey: KEY,
    });
    expect(resolveAi()?.monthlyTokenLimit).toBe(1000);
  });

  it('switches the provider on the next read with no restart', async () => {
    const repo = fakeRepo();
    const service = new AiSettingsService(repo as never, noModels as never);
    await service.save(claude, 'guest');
    await service.save(
      { provider: 'openai', model: 'gpt-test', monthlyTokenLimit: 1000, apiKey: 'sk-gpt' },
      'guest',
    );
    expect(resolveAi()?.config).toMatchObject({ provider: 'openai', model: 'gpt-test' });
  });

  it('keeps the saved key when only the model changes', async () => {
    const repo = fakeRepo();
    const service = new AiSettingsService(repo as never, noModels as never);
    await service.save(claude, 'guest');
    const before = repo.row?.apiKeyEncrypted;
    await service.save(
      { provider: 'anthropic', model: 'claude-other', monthlyTokenLimit: 1000 },
      'guest',
    );
    expect(repo.row?.apiKeyEncrypted).toBe(before);
    expect(resolveAi()?.config.model).toBe('claude-other');
  });

  it('refuses to save over an environment configuration, and changes nothing', async () => {
    process.env.AI_PROVIDER = 'anthropic';
    process.env.AI_API_KEY = 'k-env';
    process.env.AI_MODEL = 'claude-env';
    const repo = fakeRepo();
    const service = new AiSettingsService(repo as never, noModels as never);
    const error = await service.save(claude, 'guest').catch(e => e);
    expect(error).toBeInstanceOf(AiSettingsError);
    expect(error.code).toBe('AI_ENV_CONFIGURED');
    expect(repo.save).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown provider', { AI_PROVIDER: 'gemini', AI_API_KEY: 'k-env' }],
    ['no model', { AI_PROVIDER: 'anthropic', AI_API_KEY: 'k-env' }],
    [
      'a malformed ceiling',
      { AI_PROVIDER: 'openai', AI_API_KEY: 'k-env', AI_GLOBAL_MONTHLY_TOKENS: '12x' },
    ],
  ])('is read-only and says so when the environment has %s', async (_label, env) => {
    Object.assign(process.env, env);
    const service = new AiSettingsService(fakeRepo() as never, noModels as never);
    expect(await service.view()).toMatchObject({
      readOnly: true,
      environmentInvalid: true,
      configured: false,
    });
    expect((await service.save(claude, 'guest').catch(e => e)).code).toBe('AI_ENV_CONFIGURED');
  });

  it('drops a key removed by another process without waiting for an AI call', async () => {
    const every = jest.spyOn(global, 'setInterval');
    const repo = fakeRepo();
    const service = new AiSettingsService(repo as never, noModels as never);
    try {
      await service.save(claude, 'guest');
      await service.onModuleInit();
      await repo.delete();
      const [tick, period] = every.mock.calls[0];
      expect(period).toBe(AI_SETTINGS_TTL_MS);
      (tick as () => void)();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(resolveAi()).toBeNull();
    } finally {
      service.onModuleDestroy();
      every.mockRestore();
    }
  });

  it('refuses to store a key when no cipher secret is configured', async () => {
    delete process.env.CONFIG_SECRET_KEY;
    delete process.env.ACCESS_SECRET;
    const repo = fakeRepo();
    const service = new AiSettingsService(repo as never, noModels as never);
    const error = await service.save(claude, 'guest').catch(e => e);
    expect(error.code).toBe('AI_KEY_STORAGE_UNAVAILABLE');
    expect(JSON.stringify(error)).not.toContain(KEY);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('refuses a submission with no model and keeps the row as it was', async () => {
    const repo = fakeRepo();
    const service = new AiSettingsService(repo as never, noModels as never);
    const error = await service.save({ ...claude, model: '' }, 'guest').catch(e => e);
    expect(error.reason).toBe('model');
    expect(JSON.stringify(error)).not.toContain(KEY);
    expect(repo.row).toBeUndefined();
  });

  it('does not use a row whose key is not encrypted, and says so in the view', async () => {
    const repo = fakeRepo({
      id: 1,
      provider: 'anthropic',
      model: 'claude-test',
      baseUrl: null,
      apiKeyEncrypted: KEY,
      monthlyTokenLimit: 1000,
      updatedBy: 'guest',
      updatedAt: '2026-12-24T00:00:00.000Z',
    } as AiSettings);
    const service = new AiSettingsService(repo as never, noModels as never);
    await service.onModuleInit();
    expect(resolveAi()).toBeNull();
    const view = await service.view();
    expect(view.configured).toBe(false);
    expect(view.saved).toMatchObject({ apiKeySaved: true, usable: false });
    expect(JSON.stringify(view)).not.toContain(KEY);
  });

  it('tests a draft without following redirects, like a saved configuration', async () => {
    const service = new AiSettingsService(fakeRepo() as any, noModels as any);
    await expect(service.test(claude)).resolves.toEqual({ ok: true });
    expect(resolveLanguageModel).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: 'anthropic', apiKey: KEY, noRedirects: true }),
    );
  });

  it('lists models with the saved key, and never sends that key to another provider', async () => {
    const service = new AiSettingsService(fakeRepo() as never, noModels as never);
    await service.save(claude, 'guest');
    const fetched = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response(JSON.stringify({ data: [{ id: 'claude-a' }] })));
    try {
      expect(await service.modelOptions({ provider: 'anthropic' })).toEqual({
        ok: true,
        models: [{ id: 'claude-a', name: 'claude-a' }],
      });
      expect(fetched.mock.calls[0][0]).toBe('https://api.anthropic.com/v1/models?limit=1000');
      expect(fetched.mock.calls[0][1].headers).toMatchObject({ 'x-api-key': KEY });

      await expect(service.modelOptions({ provider: 'openai' })).rejects.toMatchObject({
        reason: 'api_key_required',
      });
      expect(fetched).toHaveBeenCalledTimes(1);

      fetched.mockImplementation(async () => new Response('{}', { status: 401 }));
      expect(await service.modelOptions({ provider: 'openai', apiKey: 'sk-new' })).toEqual({
        ok: false,
        category: 'auth',
      });
    } finally {
      fetched.mockRestore();
    }
  });

  it('clears the saved row', async () => {
    const repo = fakeRepo();
    const service = new AiSettingsService(repo as never, noModels as never);
    await service.save(claude, 'guest');
    const view = await service.clear();
    expect(repo.delete).toHaveBeenCalled();
    expect(view.source).toBe('none');
    expect(resolveAi()).toBeNull();
  });
});

describe('classifyAiFailure', () => {
  const failure = (statusCode: number | undefined) =>
    new APICallError({
      message: `provider said ${KEY}`,
      url: 'https://provider.example.test/v1/messages',
      requestBodyValues: {},
      statusCode,
      responseBody: KEY,
    });

  it.each([
    [401, 'auth'],
    [403, 'auth'],
    [404, 'not_found'],
    [429, 'rate_limited'],
    [302, 'redirect'],
    [400, 'rejected'],
    [503, 'provider_error'],
  ])('maps status %i to %s without the provider text', (status, category) => {
    const result = classifyAiFailure(failure(status));
    expect(result).toBe(category);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it('maps a timeout and a network failure', () => {
    expect(classifyAiFailure(Object.assign(new Error('x'), { name: 'TimeoutError' }))).toBe(
      'timeout',
    );
    expect(classifyAiFailure(new TypeError('fetch failed'))).toBe('network');
    expect(classifyAiFailure(failure(undefined))).toBe('network');
  });
});
