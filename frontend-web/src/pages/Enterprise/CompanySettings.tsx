import React, { useEffect, useId, useState } from 'react';
import { SettingsCard, SettingsSection } from '@/components/settings/SettingsPage';
import { useTranslation } from 'react-i18next';
import { CompanySettingsView, enterpriseError, fetchCompanySettings, saveCompanySettings } from '@/api/enterpriseService';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { Switch } from '@/components/ui/switch';
import { TextField } from '@/components/ui/text-field';

const zones = () => ['UTC', ...Intl.supportedValuesOf('timeZone').filter(zone => zone !== 'UTC')];

/** Null for a name the browser does not know, such as one that is still being typed. */
const timeIn = (timeZone: string, language: string) => {
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: 'full', timeStyle: 'short', timeZone }).format(new Date());
  } catch {
    return null;
  }
};

/** Settings of the whole server. Only a managed server has them, so the page shows this only there. */
export default function CompanySettings() {
  const { t } = useTranslation();
  return (
    <SettingsSection title={t('companySettings.title')}>
      <SettingsForm />
    </SettingsSection>
  );
}

function SettingsForm() {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [saved, setSaved] = useState<CompanySettingsView | null>(null);
  const [zone, setZone] = useState('');
  const [mcp, setMcp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ severity: 'success' | 'error'; key: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [, tick] = useState(0);

  const show = (next: CompanySettingsView) => {
    setSaved(next);
    setZone(next.timeZone ?? '');
    setMcp(next.mcpReportedNumbers);
  };
  useEffect(() => {
    let alive = true;
    fetchCompanySettings()
      .then(next => alive && show(next))
      .catch(error => {
        if (!alive) return;
        const forbidden = enterpriseError(error).kind === 'forbidden';
        setMessage({ severity: 'error', key: forbidden ? 'forbidden' : 'loadFailed' });
      });
    const clock = setInterval(() => tick(value => value + 1), 5000);
    return () => {
      alive = false;
      clearInterval(clock);
    };
  }, [attempt]);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      show(
        await saveCompanySettings({
          timeZone: zone.trim() || null,
          mcpReportedNumbers: mcp,
          expectedVersion: saved.version,
        }),
      );
      setMessage({ severity: 'success', key: 'saved' });
    } catch (error) {
      const { kind, status } = enterpriseError(error);
      const refused = status >= 400 && status < 500;
      const reason =
        kind === 'conflict' || kind === 'forbidden'
          ? kind
          : status === 400
          ? 'zoneRefused'
          : refused
          ? 'saveFailed'
          : 'saveUnknown';
      // What the server holds replaces the draft, so nothing is saved over it unseen.
      if (kind === 'conflict' || !refused) await fetchCompanySettings().then(show, () => setSaved(null));
      setMessage({ severity: 'error', key: reason });
    } finally {
      setBusy(false);
    }
  };

  const typed = zone.trim();
  const now = timeIn(typed || 'UTC', i18n.language);
  const zoneChanged = saved && typed !== (saved.timeZone ?? '');
  const zoneUsable = !!now || !zoneChanged;
  const changed = saved && (zoneChanged || mcp !== saved.mcpReportedNumbers);
  return (
    <SettingsCard>
      <form
        className="flex flex-col gap-6 p-5"
        onSubmit={event => {
          event.preventDefault();
          if (changed && zoneUsable && !busy) void save();
        }}
      >
        {!saved && !message && <p role="status">{t('companySettings.loading')}</p>}
        {saved && (
          <>
            <div className="flex max-w-md flex-col gap-2">
              <TextField
                label={t('companySettings.zoneLabel')}
                helperText={t('companySettings.zoneHint')}
                placeholder={t('companySettings.zonePlaceholder')}
                list={`${id}-zones`}
                autoComplete="off"
                value={zone}
                error={!zoneUsable}
                disabled={busy}
                onChange={event => {
                  setZone(event.target.value);
                  setMessage(shown => (shown?.key === 'zoneRefused' ? null : shown));
                }}
              />
              <datalist id={`${id}-zones`}>
                {zones().map(name => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              {!typed && (
                <p className="m-0 text-[13px]">
                  {t(`companySettings.${saved.timeZone ? 'zoneCleared' : 'zoneUnset'}`, { zone: saved.timeZone })}
                </p>
              )}
              <p className="m-0 text-[13px] text-muted-foreground">
                {now
                  ? t('companySettings.now', { zone: typed || 'UTC', time: now })
                  : t(`companySettings.${zoneChanged ? 'zoneUnknown' : 'zoneNoClock'}`, { zone: typed })}
              </p>
            </div>
            <div className="flex items-start justify-between gap-6 border-t border-border pt-5">
              <div className="min-w-0">
                <label htmlFor={`${id}-mcp`} className="font-medium">
                  {t('companySettings.mcpLabel')}
                </label>
                <p id={`${id}-mcp-hint`} className="m-0 mt-1 text-[13px] leading-5 break-keep text-muted-foreground">
                  {t('companySettings.mcpHint')}
                </p>
              </div>
              <Switch
                id={`${id}-mcp`}
                aria-describedby={`${id}-mcp-hint`}
                checked={mcp}
                disabled={busy}
                onCheckedChange={setMcp}
              />
            </div>
            <Button type="submit" className="self-start" disabled={!changed || !zoneUsable || busy}>
              {t('companySettings.save')}
            </Button>
          </>
        )}
        {message && !(message.key === 'saved' && changed) && (
          <Notice severity={message.severity} role={message.severity === 'error' ? 'alert' : 'status'}>
            {t(`companySettings.${message.key}`)}
          </Notice>
        )}
        {!saved && message && message.key !== 'forbidden' && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="self-start"
            onClick={() => {
              setMessage(null);
              setAttempt(value => value + 1);
            }}
          >
            {t('companySettings.reload')}
          </Button>
        )}
      </form>
    </SettingsCard>
  );
}
