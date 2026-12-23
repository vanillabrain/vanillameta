import { AiSettingsError, configFromSaved, parseAiSettingsInput } from './ai-settings-config';

const KEY = 'sk-test-secret-value-1234';
const base = { provider: 'anthropic', model: 'claude-test', monthlyTokenLimit: 1000, apiKey: KEY };

const refused = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error as AiSettingsError;
  }
  throw new Error('expected a refusal');
};

describe('parseAiSettingsInput', () => {
  it.each(['anthropic', 'openai', 'openai-compatible'])('requires a model for %s', provider => {
    const url = provider === 'openai-compatible' ? { baseUrl: 'https://llm.example.test/v1' } : {};
    const error = refused(() =>
      parseAiSettingsInput({ ...base, ...url, provider, model: '   ' }, null),
    );
    expect(error.code).toBe('AI_SETTINGS_INVALID');
    expect(error.reason).toBe('model');
  });

  it('never substitutes a model or provider', () => {
    expect(refused(() => parseAiSettingsInput({ ...base, provider: 'codex' }, null)).reason).toBe(
      'provider',
    );
    expect(refused(() => parseAiSettingsInput({ ...base, provider: 'gemini' }, null)).reason).toBe(
      'provider',
    );
  });

  it('requires a monthly token limit that is a positive integer', () => {
    for (const monthlyTokenLimit of [undefined, 0, -5, 1.5, 2_000_000_001, '1000'])
      expect(refused(() => parseAiSettingsInput({ ...base, monthlyTokenLimit }, null)).reason).toBe(
        'monthly_limit',
      );
  });

  it('needs the key again when the provider or the address changes', () => {
    const existing = { provider: 'anthropic', baseUrl: null, keySaved: true };
    const keep = parseAiSettingsInput({ ...base, apiKey: undefined }, existing);
    expect(keep.apiKey).toBeUndefined();
    expect(keep.addressChanged).toBe(false);
    expect(
      refused(() =>
        parseAiSettingsInput({ ...base, provider: 'openai', apiKey: undefined }, existing),
      ).reason,
    ).toBe('api_key_required');
    expect(
      refused(() =>
        parseAiSettingsInput(
          {
            ...base,
            provider: 'openai-compatible',
            baseUrl: 'https://other.example.test/v1',
            apiKey: undefined,
          },
          { provider: 'openai-compatible', baseUrl: 'https://llm.example.test/v1', keySaved: true },
        ),
      ).reason,
    ).toBe('api_key_required');
  });

  it('requires a key when none is saved yet, even with the same provider', () => {
    expect(
      refused(() =>
        parseAiSettingsInput(
          { ...base, apiKey: undefined },
          { provider: 'anthropic', baseUrl: null, keySaved: false },
        ),
      ).reason,
    ).toBe('api_key_required');
  });

  it('takes an address only for the OpenAI-compatible provider, and only as http(s)', () => {
    expect(
      refused(() => parseAiSettingsInput({ ...base, baseUrl: 'https://x.example.test' }, null))
        .reason,
    ).toBe('base_url_not_allowed');
    const compatible = { ...base, provider: 'openai-compatible', model: 'm' };
    expect(refused(() => parseAiSettingsInput({ ...compatible }, null)).reason).toBe('base_url');
    expect(
      refused(() => parseAiSettingsInput({ ...compatible, baseUrl: 'ftp://x.example.test' }, null))
        .reason,
    ).toBe('base_url');
    expect(
      refused(() =>
        parseAiSettingsInput({ ...compatible, baseUrl: 'https://user:pw@x.example.test' }, null),
      ).reason,
    ).toBe('base_url');
    // A private address is a legitimate on-premises API and is accepted (see the PR decision log).
    expect(
      parseAiSettingsInput({ ...compatible, baseUrl: 'http://10.0.0.5:8000/v1/' }, null).baseUrl,
    ).toBe('http://10.0.0.5:8000/v1');
  });

  it('never echoes the key in a refusal', () => {
    const error = refused(() => parseAiSettingsInput({ ...base, model: '', apiKey: KEY }, null));
    expect(
      JSON.stringify({ code: error.code, reason: error.reason, message: error.message }),
    ).not.toContain(KEY);
  });
});

describe('configFromSaved', () => {
  const saved = { provider: 'openai', model: 'gpt-test', baseUrl: null, monthlyTokenLimit: 10 };

  it('refuses an empty model on read, instead of a default', () => {
    expect(() => configFromSaved({ ...saved, model: '  ' }, KEY)).toThrow(AiSettingsError);
  });

  it('refuses the environment-only codex provider from saved settings', () => {
    expect(() => configFromSaved({ ...saved, provider: 'codex' }, KEY)).toThrow(AiSettingsError);
  });

  it('builds a configuration that does not follow redirects', () => {
    expect(configFromSaved(saved, KEY)).toEqual({
      provider: 'openai',
      model: 'gpt-test',
      apiKey: KEY,
      noRedirects: true,
    });
  });
});
