jest.mock('./providers/provider-registry', () => ({ resolveLanguageModel: jest.fn() }));
jest.mock('ai', () => ({
  APICallError: class {},
  NoObjectGeneratedError: class {},
  Output: { json: jest.fn() },
  generateText: jest.fn(async () => ({ text: 'answer', usage: {} })),
}));

import { generateText } from 'ai';
import { DataSource } from 'typeorm';
import { AiQuotaService } from '../usage/ai-quota.service';
import { AiUsageLedger } from '../usage/entities/ai-usage-ledger.entity';
import { UserQuota } from '../usage/entities/user-quota.entity';
import { User } from '../user/entities/user.entity';
import { AiSettingsService } from './ai-settings.service';
import { AiModel } from './entities/ai-model.entity';
import { AiSettings } from './entities/ai-settings.entity';
import { LlmGateway } from './llm-gateway.service';
import { thinksByItself } from './providers/ai-config';
import { aiChoicesNow, resetSavedAiForTests } from './providers/ai-resolve';

const KEY = 'sk-default-do-not-leak';
const OTHER_KEY = 'sk-other-do-not-leak';
const claude = {
  provider: 'anthropic',
  model: 'claude-opus-5-6',
  monthlyTokenLimit: 1_000_000,
  apiKey: KEY,
};
const gpt = { name: 'GPT', provider: 'openai', model: 'gpt-4o', apiKey: OTHER_KEY };

describe('AIs people may pick', () => {
  const saved = { ...process.env };
  let db: DataSource;
  let settings: AiSettingsService;
  let gateway: LlmGateway;
  let userId: number;
  const asked = jest.fn();

  beforeEach(async () => {
    for (const name of Object.keys(process.env))
      if (name.startsWith('AI_')) delete process.env[name];
    process.env.CONFIG_SECRET_KEY = 'unit-config-secret';
    resetSavedAiForTests();
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [AiModel, AiSettings, User, AiUsageLedger, UserQuota],
    }).initialize();
    settings = new AiSettingsService(db.getRepository(AiSettings), db.getRepository(AiModel));
    userId = (await db.getRepository(User).save({ userId: 'g', email: 'g@x.test', password: 'x' }))
      .id;
    gateway = new LlmGateway(new AiQuotaService(db));
    asked.mockReset();
    gateway.modelFor = config => asked(config) as never;
    (generateText as unknown as jest.Mock).mockClear();
  });
  afterEach(async () => {
    settings.onModuleDestroy();
    await db.destroy();
    process.env = { ...saved };
    resetSavedAiForTests();
  });

  const ask = (modelId?: string) =>
    gateway.generate({
      system: 's',
      prompt: 'p',
      caller: { userId, epoch: 0, feature: 'artifact-create' },
      modelId,
    });
  const refusal = (promise: Promise<unknown>) =>
    promise.then(
      () => 'not refused',
      error => error.reason ?? error.code,
    );

  it('asks the AI a person picked with its own key, and the default when none is picked', async () => {
    await settings.save(claude, 'admin');
    const { models } = await settings.addModel(gpt, 'admin');
    await ask(models[0].id);
    await ask();
    await ask(aiChoicesNow()[0].id);
    expect(asked.mock.calls.map(([config]) => [config.model, config.apiKey])).toEqual([
      ['gpt-4o', OTHER_KEY],
      ['claude-opus-5-6', KEY],
      ['claude-opus-5-6', KEY],
    ]);
    const rows = await db.getRepository(AiUsageLedger).find({ order: { id: 'ASC' } });
    expect(rows.map(row => row.model)).toEqual(['gpt-4o', 'claude-opus-5-6', 'claude-opus-5-6']);
  });

  it('refuses an AI that was removed instead of asking another, and takes no slot', async () => {
    await settings.save(claude, 'admin');
    const { models } = await settings.addModel(gpt, 'admin');
    await settings.removeModel(models[0].id);
    await expect(ask(models[0].id)).rejects.toMatchObject({
      response: { error: 'AI_MODEL_UNAVAILABLE' },
    });
    expect(generateText).not.toHaveBeenCalled();
    expect(await db.getRepository(AiUsageLedger).count()).toBe(0);
  });

  it('refuses the default a screen still names after the administrator saved another', async () => {
    await settings.save(claude, 'admin');
    const shown = aiChoicesNow()[0].id;
    await new Promise(resolve => setTimeout(resolve, 5));
    await settings.save({ ...gpt, monthlyTokenLimit: 1000 }, 'admin');
    await expect(ask(shown)).rejects.toMatchObject({ response: { error: 'AI_MODEL_UNAVAILABLE' } });
    expect(asked).not.toHaveBeenCalled();
  });

  it('gives a replaced default key to the AIs that share it, and to no other', async () => {
    await settings.save(claude, 'admin');
    await settings.addModel(
      { name: 'Sonnet', provider: 'anthropic', model: 'claude-sonnet-5-6' },
      'a',
    );
    await settings.addModel(gpt, 'admin');
    await settings.save({ ...claude, apiKey: 'sk-new' }, 'admin');
    for (const choice of aiChoicesNow()) await ask(choice.id);
    const keys = Object.fromEntries(
      asked.mock.calls.map(([config]) => [config.model, config.apiKey]),
    );
    expect(keys).toEqual({
      'claude-opus-5-6': 'sk-new',
      'claude-sonnet-5-6': 'sk-new',
      'gpt-4o': OTHER_KEY,
    });
  });

  it('tells people names and models only, and the administrator no key', async () => {
    await settings.save(claude, 'admin');
    const view = await settings.addModel(
      { ...gpt, provider: 'openai-compatible', baseUrl: 'http://10.0.0.5:8000/v1' },
      'admin',
    );
    expect(aiChoicesNow()).toEqual([
      {
        id: expect.stringMatching(/^default-/),
        name: null,
        provider: 'anthropic',
        model: 'claude-opus-5-6',
      },
      { id: view.models[0].id, name: 'GPT', provider: 'openai-compatible', model: 'gpt-4o' },
    ]);
    expect(JSON.stringify(view)).not.toMatch(/do-not-leak|enc:v1/);
    const [row] = await db.getRepository(AiModel).find();
    expect(row.apiKeyEncrypted).toMatch(/^enc:v1:/);
  });

  it('uses the key of the default only for the same provider and address', async () => {
    await settings.save(claude, 'admin');
    const sonnet = { name: 'Sonnet', provider: 'anthropic', model: 'claude-sonnet-5-6' };
    const { models } = await settings.addModel(sonnet, 'admin');
    await ask(models[0].id);
    expect(asked.mock.calls[0][0]).toMatchObject({ model: 'claude-sonnet-5-6', apiKey: KEY });
    expect(await refusal(settings.addModel({ ...gpt, apiKey: '' }, 'admin'))).toBe(
      'api_key_required',
    );
  });

  it('needs a default first, a name of its own, and leaves no key behind', async () => {
    expect(await refusal(settings.addModel(gpt, 'admin'))).toBe('default_required');
    await settings.save(claude, 'admin');
    expect(await refusal(settings.addModel({ ...gpt, name: ' ' }, 'admin'))).toBe('name');
    await settings.addModel(gpt, 'admin');
    expect(await refusal(settings.addModel({ ...gpt, name: 'gpt' }, 'admin'))).toBe('name_taken');
    expect(await refusal(settings.clear())).toBe('others_remain');
  });

  it('keeps the others when the default changes, and leaves out one whose key cannot be read', async () => {
    await settings.save(claude, 'admin');
    const { models } = await settings.addModel(gpt, 'admin');
    await settings.save({ ...claude, model: 'claude-sonnet-5-6' }, 'admin');
    expect(aiChoicesNow().map(choice => choice.model)).toEqual(['claude-sonnet-5-6', 'gpt-4o']);
    await db
      .getRepository(AiModel)
      .update({ id: models[0].id }, { apiKeyEncrypted: 'enc:v1:broken' });
    const view = await settings.save(claude, 'admin');
    expect(view.models[0].usable).toBe(false);
    expect(aiChoicesNow()).toHaveLength(1);
  });

  it('offers only the AI of the environment when the operator set one', async () => {
    await settings.save(claude, 'admin');
    await settings.addModel(gpt, 'admin');
    process.env.AI_API_KEY = 'test-key-not-real';
    expect(aiChoicesNow().map(choice => choice.model)).toEqual(['gpt-4o-mini']);
    expect(await refusal(settings.addModel({ ...gpt, name: 'x' }, 'admin'))).toBe(
      'AI_ENV_CONFIGURED',
    );
  });

  it('tests an AI with the output limit an artifact needs', async () => {
    await settings.test({ ...gpt, monthlyTokenLimit: 1 });
    const [call] = (generateText as unknown as jest.Mock).mock.calls[0];
    expect(call.maxOutputTokens).toBe(16_000);
  });

  it('gives a model that always thinks room for its thinking', async () => {
    await settings.save(claude, 'admin');
    const { models } = await settings.addModel(gpt, 'admin');
    await ask();
    await ask(models[0].id);
    const limits = (generateText as unknown as jest.Mock).mock.calls.map(
      ([call]) => call.maxOutputTokens,
    );
    expect(limits).toEqual([2048 + 12_288, 2048]);
  });
});

it.each([
  ['anthropic', 'claude-opus-5-6', true],
  ['anthropic', 'claude-fable-5-2', true],
  ['anthropic', 'claude-haiku-4-5', false],
  ['anthropic', 'claude-3-5-sonnet-latest', false],
  ['openai', 'gpt-6-sol', true],
  ['openai', 'gpt-5.1', true],
  ['openai', 'o4-mini', true],
  ['openai', 'gpt-5-chat-latest', false],
  ['openai', 'gpt-4o-mini', false],
  ['openai-compatible', 'gpt-6-sol', false],
] as const)('%s %s thinks by itself: %s', (provider, model, expected) => {
  expect(thinksByItself({ provider, model })).toBe(expected);
});
