import {
  SavedAi,
  environmentOwnsAi,
  rememberSavedAi,
  reloadSavedAi,
  resetSavedAiForTests,
  resolveAi,
  setSavedAiLoader,
  AI_SETTINGS_TTL_MS,
} from './ai-resolve';

const saved = (model = 'claude-saved', limit = 500): SavedAi => ({
  fields: { provider: 'anthropic', model, baseUrl: null, monthlyTokenLimit: limit },
  config: { provider: 'anthropic', model, apiKey: 'k-saved', noRedirects: true },
  updatedAt: '2026-12-24T00:00:00.000Z',
  updatedBy: 'guest',
});
const envAnthropic = {
  AI_PROVIDER: 'anthropic',
  AI_API_KEY: 'k-env',
  AI_MODEL: 'claude-env',
  AI_GLOBAL_MONTHLY_TOKENS: '900',
};
const neverConsulted = () => {
  throw new Error('the saved row must not be read when the environment configures AI');
};

describe('resolveAi', () => {
  beforeEach(() => resetSavedAiForTests());

  it('lets the environment win and never reads the saved row', () => {
    const resolved = resolveAi(envAnthropic, neverConsulted);
    expect(resolved).toEqual({
      id: expect.stringMatching(/^default-[0-9a-f]{16}$/),
      others: [],
      source: 'env',
      config: { provider: 'anthropic', model: 'claude-env', apiKey: 'k-env', baseUrl: undefined },
      monthlyTokenLimit: 900,
    });
  });

  it('treats a malformed environment configuration as not configured, with no fallback', () => {
    expect(resolveAi({ AI_PROVIDER: 'gemini', AI_API_KEY: 'k' }, neverConsulted)).toBeNull();
    expect(resolveAi({ AI_PROVIDER: 'anthropic', AI_API_KEY: 'k' }, neverConsulted)).toBeNull();
    expect(environmentOwnsAi({ AI_PROVIDER: 'gemini', AI_API_KEY: 'k' })).toBe(true);
  });

  it('gives the AI of the environment another id once the operator changes it', () => {
    const id = (env: NodeJS.ProcessEnv) => resolveAi(env, neverConsulted)?.id;
    expect(id(envAnthropic)).toBe(id({ ...envAnthropic }));
    expect(id({ ...envAnthropic, AI_MODEL: 'claude-other' })).not.toBe(id(envAnthropic));
  });

  it('uses the saved row when the environment is silent', () => {
    expect(resolveAi({}, () => saved())).toEqual({
      id: expect.stringMatching(/^default-/),
      others: [],
      source: 'settings',
      config: {
        provider: 'anthropic',
        model: 'claude-saved',
        apiKey: 'k-saved',
        noRedirects: true,
      },
      monthlyTokenLimit: 500,
    });
    expect(environmentOwnsAi({})).toBe(false);
  });

  it('returns nothing when neither source configures AI', () => {
    expect(resolveAi({}, () => null)).toBeNull();
  });

  it('refuses a malformed environment ceiling instead of ignoring it', () => {
    expect(
      resolveAi({ ...envAnthropic, AI_GLOBAL_MONTHLY_TOKENS: '12x' }, neverConsulted),
    ).toBeNull();
  });
});

describe('saved row cache', () => {
  beforeEach(() => resetSavedAiForTests());

  it('reloads in the background once the cache is older than the TTL, and the read does not wait', async () => {
    const clock = jest.spyOn(Date, 'now');
    const t0 = 1_800_000_000_000;
    clock.mockReturnValue(t0);
    const load = jest.fn(async () => saved('claude-v2'));
    setSavedAiLoader(load);
    await reloadSavedAi();
    expect(load).toHaveBeenCalledTimes(1);

    clock.mockReturnValue(t0 + 1000);
    expect(resolveAi({}, () => saved('claude-v2'))).not.toBeNull();
    expect(load).toHaveBeenCalledTimes(1);

    clock.mockReturnValue(t0 + AI_SETTINGS_TTL_MS + 1000);
    setSavedAiLoader(async () => saved('claude-v3'));
    expect(resolveAi({})?.config.model).toBe('claude-v2');
    expect(resolveAi({})?.config.model).toBe('claude-v2');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(resolveAi({})?.config.model).toBe('claude-v3');
    clock.mockRestore();
  });

  it('abandons a read that never answers, so later reloads still run', async () => {
    rememberSavedAi(saved('claude-kept'), 0);
    setSavedAiLoader(() => new Promise<SavedAi>(() => undefined));
    await reloadSavedAi(20);
    expect(resolveAi({})?.config.model).toBe('claude-kept');
    setSavedAiLoader(async () => saved('claude-later'));
    await reloadSavedAi();
    expect(resolveAi({})?.config.model).toBe('claude-later');
  });

  it('stops starting reads while two abandoned ones still hold a connection, then resumes', async () => {
    rememberSavedAi(saved('claude-kept'), 0);
    const finish: Array<(value: SavedAi) => void> = [];
    const load = jest.fn(() => new Promise<SavedAi>(resolve => finish.push(resolve)));
    setSavedAiLoader(load);
    for (let attempt = 0; attempt < 5; attempt += 1) await reloadSavedAi(5);
    expect(load).toHaveBeenCalledTimes(2);
    expect(resolveAi({})?.config.model).toBe('claude-kept');

    finish.forEach(done => done(saved('claude-late')));
    await new Promise(resolve => setTimeout(resolve, 0));
    setSavedAiLoader(async () => saved('claude-back'));
    await reloadSavedAi();
    expect(resolveAi({})?.config.model).toBe('claude-back');
  });

  it('keeps the last value when a reload fails', async () => {
    rememberSavedAi(saved('claude-kept'));
    setSavedAiLoader(async () => {
      throw new Error('connection refused');
    });
    await reloadSavedAi();
    expect(resolveAi({}, () => null)).toBeNull();
    expect(resolveAi({})?.config.model).toBe('claude-kept');
  });

  it('does not let a reload that began before a save overwrite the save', async () => {
    let finish: (value: SavedAi) => void = () => undefined;
    setSavedAiLoader(() => new Promise<SavedAi>(resolve => (finish = resolve)));
    const pending = reloadSavedAi();
    rememberSavedAi(saved('claude-new'));
    finish(saved('claude-old'));
    await pending;
    expect(resolveAi({})?.config.model).toBe('claude-new');
  });
});
