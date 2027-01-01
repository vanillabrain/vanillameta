import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmDelete from '@/components/ConfirmDelete';
import { Pill, SettingsCard, SettingsPage, SettingsRow, SettingsSection } from '@/components/settings/SettingsPage';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { TextField } from '@/components/ui/text-field';
import { refreshAiStatus } from '@/api/aiStatus';
import {
  AI_PROVIDERS as PROVIDERS,
  AiSettingsDraft,
  AiSettingsProvider,
  AiSettingsView,
  aiSettingsRefusal,
  clearAiSettings,
  fetchAiSettings,
  saveAiSettings,
  testAiSettings,
} from '@/api/aiSettingsService';
import { useConnectionScope } from '@/pages/AiConnections/shared';
import AddedAis from './AddedAis';
import ProviderMark from './ProviderMark';
import { DEFAULT_LIMIT, LimitPicker, ModelPicker } from './pickers';

type Form = { provider: AiSettingsProvider; model: string; baseUrl: string; limit: string; apiKey: string };
type Banner = { severity: 'success' | 'error'; text: string } | null;

const formFrom = (view: AiSettingsView): Form => {
  const shown = view.readOnly ? view.effective : view.saved;
  const limit = shown?.monthlyTokenLimit;
  return {
    provider: (PROVIDERS as readonly string[]).includes(shown?.provider ?? '')
      ? (shown?.provider as AiSettingsProvider)
      : 'anthropic',
    model: shown?.model ?? '',
    baseUrl: shown?.baseUrl ?? '',
    limit: limit ? String(limit) : view.readOnly ? '' : DEFAULT_LIMIT,
    apiKey: '',
  };
};

const savedTime = (at: string, language: string) =>
  new Date(at).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });

export default function AdminAiSettings() {
  const session = useConnectionScope();
  return <SettingsForm key={session ?? 'signed-out'} />;
}

function SettingsForm() {
  const { t, i18n } = useTranslation();
  const [view, setView] = useState<AiSettingsView | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'forbidden' | 'unmanaged' | 'error'>('loading');
  const [form, setForm] = useState<Form>({ provider: 'anthropic', model: '', baseUrl: '', limit: '', apiKey: '' });
  const [busy, setBusy] = useState<'save' | 'test' | 'clear' | null>(null);
  const [notice, setNotice] = useState<Banner>(null);

  useEffect(() => {
    let alive = true;
    fetchAiSettings()
      .then(next => {
        if (!alive) return;
        setView(next);
        setForm(formFrom(next));
        setLoadState('ready');
      })
      .catch(error => {
        if (!alive) return;
        const refusal = aiSettingsRefusal(error);
        if (refusal.code === 'AI_SETTINGS_NEED_MANAGED_ORGANIZATION') setLoadState('unmanaged');
        else setLoadState(refusal.status === 403 ? 'forbidden' : 'error');
      });
    return () => {
      alive = false;
    };
  }, []);

  if (loadState !== 'ready' || !view)
    return (
      <SettingsPage title={t('adminAi.title')} description={t('adminAi.intro')}>
        {loadState === 'loading' ? (
          <p role="status" className="m-0 text-sm text-muted-foreground">
            {t('adminAi.loading')}
          </p>
        ) : loadState === 'forbidden' || loadState === 'unmanaged' ? (
          <Notice severity="warning" role="status">
            {t(loadState === 'forbidden' ? 'adminAi.forbidden' : 'adminAi.unmanaged')}
          </Notice>
        ) : (
          <Notice severity="error" role="status">
            {t('adminAi.loadFailed')}
          </Notice>
        )}
      </SettingsPage>
    );

  const readOnly = view.readOnly;
  const saved = view.saved;
  const addressNow = form.provider === 'openai-compatible' ? form.baseUrl.trim() : '';
  const addressSaved = saved?.provider === 'openai-compatible' ? saved.baseUrl ?? '' : '';
  const keyNeeded = form.provider !== saved?.provider || addressNow !== addressSaved;

  const draft = (): AiSettingsDraft => ({
    provider: form.provider,
    model: form.model.trim(),
    baseUrl: form.provider === 'openai-compatible' ? form.baseUrl.trim() : null,
    monthlyTokenLimit: Number(form.limit),
    ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
  });

  const refusalText = (error: unknown): string => {
    const refusal = aiSettingsRefusal(error);
    if (refusal.code === 'AI_SETTINGS_NEED_MANAGED_ORGANIZATION') return t('adminAi.unmanaged');
    if (refusal.status === 403) return t('adminAi.forbidden');
    if (refusal.code === 'AI_SETTINGS_INVALID' && refusal.reason)
      return t(`adminAi.refusal.${refusal.reason}`, { defaultValue: t('adminAi.refusalCode.AI_SETTINGS_INVALID') });
    if (refusal.code)
      return t(`adminAi.refusalCode.${refusal.code}`, { defaultValue: t('adminAi.refusalCode.AI_SETTINGS_INVALID') });
    return t('adminAi.requestFailed');
  };

  const run = async (kind: 'save' | 'test' | 'clear') => {
    setBusy(kind);
    setNotice(null);
    try {
      if (kind === 'save') {
        const next = await saveAiSettings(draft());
        setView(next);
        setForm(formFrom(next));
        void refreshAiStatus();
        setNotice({ severity: 'success', text: t('adminAi.saved') });
      } else if (kind === 'clear') {
        const next = await clearAiSettings();
        setView(next);
        setForm(formFrom(next));
        void refreshAiStatus();
        setNotice({ severity: 'success', text: t('adminAi.cleared') });
      } else {
        const result = await testAiSettings(draft());
        if ('category' in result) setNotice({ severity: 'error', text: t(`adminAi.testCategory.${result.category}`) });
        else setNotice({ severity: 'success', text: t('adminAi.testOk') });
      }
    } catch (error) {
      setNotice({ severity: 'error', text: refusalText(error) });
    } finally {
      setBusy(null);
    }
  };

  const effective = view.effective;
  const inUse = view.configured && effective.provider;
  const savedBy = saved && t('adminAi.updatedBy', { by: saved.updatedBy, at: savedTime(saved.updatedAt, i18n.language) });
  return (
    <SettingsPage title={t('adminAi.title')} description={t('adminAi.intro')}>
      {readOnly && (
        <Notice severity={view.environmentInvalid ? 'warning' : 'info'} role="status">
          {t(view.environmentInvalid ? 'adminAi.envInvalid' : 'adminAi.envReadOnly')}
        </Notice>
      )}
      {!readOnly && !view.configured && (
        <Notice severity={saved ? 'warning' : 'info'} role="status">
          {t(saved ? 'adminAi.unusable' : 'adminAi.notConfigured')}
        </Notice>
      )}
      {savedBy && !(inUse && view.source === 'settings') && (
        <p className="m-0 text-[13px] text-muted-foreground">{savedBy}</p>
      )}
      {inUse && (
        <SettingsCard className="flex min-w-0 flex-wrap items-center gap-4 p-5">
          <ProviderMark provider={effective.provider} className="size-12" />
          <div className="min-w-0 flex-1">
            <p className="m-0 text-base leading-6 font-semibold wrap-anywhere text-foreground">{effective.model}</p>
            <p className="m-0 text-[13px] text-muted-foreground">
              {t(`adminAi.providers.${effective.provider}`, { defaultValue: effective.provider })}
              {view.source === 'settings' && savedBy && ` · ${savedBy}`}
            </p>
          </div>
          <Pill tone="good" role="status">
            {t('adminAi.inUse')}
          </Pill>
        </SettingsCard>
      )}

      <SettingsSection title={t('adminAi.defaultTitle')} description={t('adminAi.defaultHint')}>
        <SettingsCard>
          <form
            className="flex flex-col"
            onSubmit={event => {
              event.preventDefault();
              if (!readOnly && busy === null) void run('save');
            }}
          >
            <div className="grid min-w-0 items-start gap-x-5 gap-y-6 p-5 sm:grid-cols-2">
              <TextField
                select
                label={t('adminAi.providerLabel')}
                value={form.provider}
                disabled={readOnly || busy !== null}
                onChange={event => {
                  const provider = event.target.value as AiSettingsProvider;
                  // A key and a model belong to one provider.
                  setForm({ ...form, provider, apiKey: '', model: provider === saved?.provider ? saved.model : '' });
                }}
              >
                {PROVIDERS.map(provider => (
                  <option key={provider} value={provider}>
                    {t(`adminAi.providers.${provider}`)}
                  </option>
                ))}
              </TextField>
              {form.provider === 'openai-compatible' && (
                <TextField
                  label={t('adminAi.baseUrlLabel')}
                  helperText={t('adminAi.baseUrlHelper')}
                  value={form.baseUrl}
                  disabled={readOnly || busy !== null}
                  // The model list is asked for as soon as there is a key, so none may be there for a half-typed address.
                  onChange={event => setForm({ ...form, baseUrl: event.target.value, apiKey: '' })}
                />
              )}
              <TextField
                type="password"
                autoComplete="off"
                label={t('adminAi.keyLabel')}
                helperText={
                  !saved?.apiKeySaved
                    ? t('adminAi.keyNewHelper')
                    : keyNeeded
                    ? t('adminAi.keyNeededHelper')
                    : t('adminAi.keyKeepHelper')
                }
                value={form.apiKey}
                disabled={readOnly || busy !== null}
                onChange={event => setForm({ ...form, apiKey: event.target.value })}
              />
              <ModelPicker
                provider={form.provider}
                baseUrl={form.baseUrl}
                apiKey={form.apiKey}
                keySaved={Boolean(saved?.apiKeySaved) && !keyNeeded && !readOnly}
                value={form.model}
                helperText={t('adminAi.modelHelper')}
                disabled={readOnly || busy !== null}
                onChange={model => setForm(now => ({ ...now, model }))}
              />
              <LimitPicker
                value={form.limit}
                disabled={readOnly || busy !== null}
                onChange={limit => setForm(now => ({ ...now, limit }))}
              />
            </div>
            {notice && (
              <div className="px-5 pb-5">
                <Notice severity={notice.severity === 'error' ? 'error' : 'success'} role="status">
                  {notice.text}
                </Notice>
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-4">
              <Button type="button" variant="outline" disabled={readOnly || busy !== null} onClick={() => void run('test')}>
                {busy === 'test' ? t('adminAi.testing') : t('adminAi.test')}
              </Button>
              <Button type="submit" disabled={readOnly || busy !== null}>
                {busy === 'save' ? t('adminAi.saving') : t('adminAi.save')}
              </Button>
            </div>
          </form>
        </SettingsCard>
      </SettingsSection>

      <AddedAis
        view={view}
        refusalText={refusalText}
        onChange={next => {
          setView(next);
          void refreshAiStatus();
        }}
      />
      {saved && !readOnly && (
        <SettingsSection title={t('adminAi.clear')}>
          <SettingsCard>
            <SettingsRow title={t('adminAi.clear')} description={t('adminAi.clearHint')}>
              <ConfirmDelete
                label={t('adminAi.clear')}
                title={t('adminAi.clearTitle')}
                description={t('adminAi.clearHint')}
                busy={busy !== null}
                onConfirm={() => void run('clear')}
              >
                {t('adminAi.others.remove')}
              </ConfirmDelete>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      )}
    </SettingsPage>
  );
}
