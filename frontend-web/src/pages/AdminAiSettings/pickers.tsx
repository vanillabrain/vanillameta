import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TextField } from '@/components/ui/text-field';
import { AiModelOption, AiSettingsProvider, fetchAiModelOptions } from '@/api/aiSettingsService';

/** No model ID or amount is this long, so the choice cannot be mistaken for one. */
const TYPE_IT = 'type-it:'.padEnd(220, '-');
const KEY_SETTLED_MS = 600;

type ListState =
  | { status: 'needs-key' | 'loading' }
  | { status: 'failed'; category: string | null }
  | { status: 'ready'; models: AiModelOption[] };

/** The models the entered key can call, or a box to type one when the provider offers no list. */
export function ModelPicker({
  provider,
  baseUrl,
  apiKey,
  keySaved,
  value,
  helperText,
  disabled,
  onChange,
}: {
  provider: AiSettingsProvider;
  baseUrl: string;
  apiKey: string;
  /** The server holds a key for this provider and address. */
  keySaved: boolean;
  value: string;
  helperText: string;
  disabled: boolean;
  onChange: (model: string, name: string) => void;
}) {
  const { t } = useTranslation();
  const [list, setList] = useState<ListState>({ status: 'needs-key' });
  const [typing, setTyping] = useState(false);
  const key = apiKey.trim();
  const address = provider === 'openai-compatible' ? baseUrl.trim() : null;
  const canAsk = (key !== '' || keySaved) && address !== '';

  useEffect(() => {
    setTyping(false);
    if (!canAsk) {
      setList({ status: 'needs-key' });
      return undefined;
    }
    setList({ status: 'loading' });
    let alive = true;
    const timer = setTimeout(
      () => {
        fetchAiModelOptions({ provider, baseUrl: address, ...(key ? { apiKey: key } : {}) })
          .then(
            (result): ListState =>
              'category' in result
                ? { status: 'failed', category: result.category }
                : { status: 'ready', models: result.models },
          )
          .catch((): ListState => ({ status: 'failed', category: null }))
          .then(next => {
            if (alive) setList(next);
          });
      },
      key ? KEY_SETTLED_MS : 0,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [provider, address, key, canAsk]);

  const typed = (label: string, help: string) => (
    <TextField
      label={label}
      helperText={help}
      value={value}
      disabled={disabled}
      onChange={event => onChange(event.target.value, event.target.value.trim())}
    />
  );
  if (list.status === 'failed')
    return typed(
      t('adminAi.modelLabel'),
      t('adminAi.modelListFailed', {
        reason: t(list.category ? `adminAi.testCategory.${list.category}` : 'adminAi.requestFailed'),
      }),
    );
  if (list.status === 'ready' && list.models.length === 0)
    return typed(t('adminAi.modelLabel'), t('adminAi.modelListEmpty'));

  const models = list.status === 'ready' ? list.models : [];
  const placeholder =
    list.status === 'loading' ? 'adminAi.modelLoading' : canAsk ? 'adminAi.modelChoose' : 'adminAi.modelNeedsKey';
  return (
    <>
      <TextField
        select
        label={t('adminAi.modelLabel')}
        helperText={helperText}
        value={typing ? TYPE_IT : value}
        disabled={disabled || list.status !== 'ready'}
        onChange={event => {
          const id = event.target.value;
          setTyping(id === TYPE_IT);
          if (id === TYPE_IT) onChange('', '');
          else onChange(id, models.find(model => model.id === id)?.name ?? id);
        }}
      >
        <option value="" disabled>
          {t(placeholder)}
        </option>
        {!typing && value && !models.some(model => model.id === value) && <option value={value}>{value}</option>}
        {models.map(({ id, name }) => (
          <option key={id} value={id}>
            {name === id ? id : `${name} (${id})`}
          </option>
        ))}
        {list.status === 'ready' && <option value={TYPE_IT}>{t('adminAi.modelType')}</option>}
      </TextField>
      {typing && typed(t('adminAi.modelTyped'), t('adminAi.modelHelper'))}
    </>
  );
}

const LIMITS = ['500000', '1000000', '2000000', '5000000', '10000000'];
export const DEFAULT_LIMIT = '1000000';

export function LimitPicker({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (limit: string) => void;
}) {
  const { t } = useTranslation();
  const [typing, setTyping] = useState(false);
  const choices = LIMITS.includes(value) || typing || !value ? LIMITS : [value, ...LIMITS];
  return (
    <>
      <TextField
        select
        label={t('adminAi.limitLabel')}
        helperText={t('adminAi.limitHelper')}
        value={typing ? TYPE_IT : value}
        disabled={disabled}
        onChange={event => {
          const type = event.target.value === TYPE_IT;
          setTyping(type);
          onChange(type ? '' : event.target.value);
        }}
      >
        {!value && <option value="" />}
        {choices.map(limit => (
          <option key={limit} value={limit}>
            {t('adminAi.limitOption', { amount: Number(limit).toLocaleString() })}
          </option>
        ))}
        <option value={TYPE_IT}>{t('adminAi.limitType')}</option>
      </TextField>
      {typing && (
        <TextField
          inputMode="numeric"
          label={t('adminAi.limitTyped')}
          value={value}
          disabled={disabled}
          onChange={event => onChange(event.target.value)}
        />
      )}
    </>
  );
}
