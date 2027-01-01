import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { SettingsCard, SettingsSection } from '@/components/settings/SettingsPage';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { TextField } from '@/components/ui/text-field';
import {
  AI_PROVIDERS,
  AiSettingsProvider,
  AiSettingsView,
  addAiModel,
  removeAiModel,
  testAiSettings,
} from '@/api/aiSettingsService';
import { ModelPicker } from './pickers';
import ProviderMark from './ProviderMark';

/** As the server allows. */
const LONGEST_NAME = 80;
const EMPTY = { name: '', named: false, provider: 'openai' as AiSettingsProvider, model: '', baseUrl: '', apiKey: '' };

/** The AIs people may pick besides the default: a list to remove from, and a form to add one. */
export default function AddedAis({
  view,
  onChange,
  refusalText,
}: {
  view: AiSettingsView;
  onChange: (view: AiSettingsView) => void;
  refusalText: (error: unknown) => string;
}) {
  const { t } = useTranslation();
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState<'add' | 'test' | 'remove' | null>(null);
  const [notice, setNotice] = useState<{ severity: 'success' | 'error'; text: string } | null>(null);
  const { saved } = view;
  if (!saved) return null;

  const compatible = form.provider === 'openai-compatible';
  const draft = () => ({
    provider: form.provider,
    model: form.model.trim(),
    baseUrl: compatible ? form.baseUrl.trim() : null,
    monthlyTokenLimit: saved.monthlyTokenLimit,
    ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
  });
  // The key of the default is only ever sent to the address it was saved for.
  const sharesKey = form.provider === saved.provider && (!compatible || form.baseUrl.trim() === saved.baseUrl);

  const run = async (kind: 'add' | 'test' | 'remove', action: () => Promise<{ ok: boolean; text: string }>) => {
    setBusy(kind);
    setNotice(null);
    try {
      const { ok, text } = await action();
      setNotice({ severity: ok ? 'success' : 'error', text });
    } catch (error) {
      setNotice({ severity: 'error', text: refusalText(error) });
    } finally {
      setBusy(null);
    }
  };
  const add = () =>
    run('add', async () => {
      onChange(await addAiModel({ ...draft(), name: form.name.trim() }));
      setForm(EMPTY);
      setAdding(false);
      return { ok: true, text: t('adminAi.others.added') };
    });
  const test = () =>
    run('test', async () => {
      const result = await testAiSettings(draft());
      return 'category' in result
        ? { ok: false, text: t(`adminAi.testCategory.${result.category}`) }
        : { ok: true, text: t('adminAi.testOk') };
    });
  const remove = (id: string) =>
    run('remove', async () => {
      onChange(await removeAiModel(id));
      return { ok: true, text: t('adminAi.others.removed') };
    });

  return (
    <SettingsSection
      title={t('adminAi.others.title')}
      description={t('adminAi.others.intro')}
      action={
        !view.readOnly &&
        !adding && (
          <Button type="button" variant="outline" onClick={() => setAdding(true)}>
            <Plus aria-hidden="true" />
            {t('adminAi.others.add')}
          </Button>
        )
      }
    >
      {view.models.length === 0 && !adding && (
        <SettingsCard className="px-5 py-8 text-center text-muted-foreground">{t('adminAi.others.none')}</SettingsCard>
      )}
      {view.models.length > 0 && (
        <SettingsCard>
          <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
            {view.models.map(item => (
              <li key={item.id} className="flex items-center gap-4 px-5 py-4 text-sm">
                <ProviderMark provider={item.provider} />
                <div className="min-w-0 flex-1">
                  <p className="m-0 font-medium break-words">{item.name}</p>
                  <p className="m-0 mt-0.5 text-xs break-all text-muted-foreground">
                    {t(`adminAi.providers.${item.provider}`)} · {item.model}
                    {item.baseUrl && ` · ${item.baseUrl}`}
                  </p>
                  {view.source === 'settings' && !item.usable && (
                    <p className="m-0 mt-0.5 text-xs text-destructive">{t('adminAi.others.unusable')}</p>
                  )}
                </div>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button type="button" variant="outline" size="sm" disabled={view.readOnly || busy !== null}>
                      {t('adminAi.others.remove')}
                      <span className="sr-only">{item.name}</span>
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{t('adminAi.others.removeTitle', { name: item.name })}</AlertDialogTitle>
                      <AlertDialogDescription>{t('adminAi.others.removeText')}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>{t('adminAi.others.cancel')}</AlertDialogCancel>
                      <AlertDialogAction onClick={() => void remove(item.id)}>
                        {t('adminAi.others.remove')}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </li>
            ))}
          </ul>
        </SettingsCard>
      )}
      {!view.readOnly && adding && (
        <SettingsCard>
          <form
            aria-label={t('adminAi.others.add')}
            className="flex flex-col"
            onSubmit={event => {
              event.preventDefault();
              if (busy === null) void add();
            }}
          >
            <div className="grid min-w-0 items-start gap-x-5 gap-y-6 p-5 sm:grid-cols-2">
              <TextField
                select
                label={t('adminAi.providerLabel')}
                value={form.provider}
                disabled={busy !== null}
                onChange={event =>
                  setForm({
                    ...form,
                    provider: event.target.value as AiSettingsProvider,
                    apiKey: '',
                    model: '',
                    name: form.named ? form.name : '',
                  })
                }
              >
                {AI_PROVIDERS.map(provider => (
                  <option key={provider} value={provider}>
                    {t(`adminAi.providers.${provider}`)}
                  </option>
                ))}
              </TextField>
              {compatible && (
                <TextField
                  label={t('adminAi.baseUrlLabel')}
                  helperText={t('adminAi.baseUrlHelper')}
                  value={form.baseUrl}
                  disabled={busy !== null}
                  onChange={event => setForm({ ...form, baseUrl: event.target.value, apiKey: '' })}
                />
              )}
              <TextField
                type="password"
                autoComplete="off"
                label={t('adminAi.keyLabel')}
                helperText={t(sharesKey ? 'adminAi.others.keyShared' : 'adminAi.keyNewHelper')}
                value={form.apiKey}
                disabled={busy !== null}
                onChange={event => setForm({ ...form, apiKey: event.target.value })}
              />
              <ModelPicker
                provider={form.provider}
                baseUrl={form.baseUrl}
                apiKey={form.apiKey}
                keySaved={saved.apiKeySaved && sharesKey}
                value={form.model}
                helperText={t('adminAi.others.modelHelper')}
                disabled={busy !== null}
                onChange={(model, name) =>
                  setForm(now => ({ ...now, model, name: now.named ? now.name : name.slice(0, LONGEST_NAME) }))
                }
              />
              <TextField
                label={t('adminAi.others.name')}
                helperText={t('adminAi.others.nameHelper')}
                value={form.name}
                disabled={busy !== null}
                onChange={event => setForm({ ...form, name: event.target.value, named: event.target.value !== '' })}
              />
            </div>
            <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-4">
              <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void test()}>
                {t(busy === 'test' ? 'adminAi.testing' : 'adminAi.test')}
              </Button>
              <Button type="submit" disabled={busy !== null}>
                {t(busy === 'add' ? 'adminAi.saving' : 'adminAi.others.add')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={busy !== null}
                onClick={() => {
                  setForm(EMPTY);
                  setAdding(false);
                }}
              >
                {t('adminAi.others.cancel')}
              </Button>
            </div>
          </form>
        </SettingsCard>
      )}
      {notice && (
        <Notice severity={notice.severity} role="status">
          {notice.text}
        </Notice>
      )}
    </SettingsSection>
  );
}
