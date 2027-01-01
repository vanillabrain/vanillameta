import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, Copy, RefreshCw, Unplug } from 'lucide-react';
import { aiConnectionsService, AiConnection, AiConnectionList } from '@/api/aiConnectionsService';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { Monogram, Pill, SettingsCard, SettingsPage, SettingsSection } from '@/components/settings/SettingsPage';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/notice';
import { scopeLabelKey, useConnectionScope } from './shared';

function Disconnect({ connection, scope, onRevoked }: { connection: AiConnection; scope: string; onRevoked: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<'idle' | 'busy' | 'error'>('idle');
  const lock = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const disconnect = async () => {
    if (lock.current || scope !== personalLibrarySessionScope()) return;
    lock.current = true;
    setStatus('busy');
    try {
      await aiConnectionsService.disconnect(connection.id);
      if (mounted.current && scope === personalLibrarySessionScope()) {
        setOpen(false);
        onRevoked();
      }
    } catch {
      if (mounted.current && scope === personalLibrarySessionScope()) setStatus('error');
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={value => {
        if (status !== 'busy') setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={connection.revoked}>
          <Unplug />
          {t('aiConnections.disconnect')}
        </Button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={status !== 'busy'}
        onCloseAutoFocus={event => {
          if (connection.revoked) {
            event.preventDefault();
            document.getElementById('ai-connections-reload')?.focus();
          }
        }}
        onOpenAutoFocus={event => {
          event.preventDefault();
          document.getElementById(`keep-${connection.id}`)?.focus();
        }}
        onEscapeKeyDown={event => {
          if (status === 'busy') event.preventDefault();
        }}
        onPointerDownOutside={event => {
          if (status === 'busy') event.preventDefault();
        }}
      >
        <DialogTitle>{t('aiConnections.disconnectTitle', { client: connection.clientName })}</DialogTitle>
        <DialogDescription>{t('aiConnections.disconnectHint')}</DialogDescription>
        {status === 'error' && <p role="alert">{t('aiConnections.disconnectError')}</p>}
        <DialogFooter>
          <Button
            id={`keep-${connection.id}`}
            variant="outline"
            className="h-10"
            disabled={status === 'busy'}
            onClick={() => setOpen(false)}
          >
            {t('aiConnections.keep')}
          </Button>
          <Button className="h-10" disabled={status !== 'idle'} onClick={() => void disconnect()}>
            {t(status === 'busy' ? 'aiConnections.working' : 'aiConnections.confirmDisconnect')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type State = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; data: AiConnectionList };
function Connections({ scope }: { scope: string | null }) {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [read, setRead] = useState(0);
  const reloadButton = useRef<HTMLButtonElement>(null);
  const restoreReloadFocus = useRef(false);
  const reload = () => {
    restoreReloadFocus.current = true;
    setRead(value => value + 1);
  };
  useLayoutEffect(() => {
    if (state.kind !== 'loading' && restoreReloadFocus.current) {
      restoreReloadFocus.current = false;
      if (document.activeElement === document.body || document.activeElement === document.documentElement)
        reloadButton.current?.focus();
    }
  }, [state.kind]);
  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: 'loading' });
    if (!scope) setState({ kind: 'error' });
    else
      aiConnectionsService
        .list(controller.signal)
        .then(data => {
          if (!controller.signal.aborted && scope === personalLibrarySessionScope()) setState({ kind: 'ready', data });
        })
        .catch(() => {
          if (!controller.signal.aborted) setState({ kind: 'error' });
        });
    return () => controller.abort();
  }, [scope, read]);
  if (scope === null || scope !== personalLibrarySessionScope() || state.kind === 'error')
    return (
      <>
        <p role="alert">{t('aiConnections.loadError')}</p>
        <Button ref={reloadButton} className="h-10 self-start" variant="outline" onClick={reload}>
          {t('aiConnections.reload')}
        </Button>
      </>
    );
  if (state.kind === 'loading') return <p role="status">{t('aiConnections.loading')}</p>;
  const { configured, organization, resourceUrl, connections } = state.data;
  return (
    <>
      {!configured && (
        <Notice severity="warning" role="status">
          {t('aiConnections.notConfigured')}
        </Notice>
      )}
      {!organization && (
        <Notice severity="warning" role="status">
          {t('aiConnections.membershipRequired')}
        </Notice>
      )}
      {resourceUrl && (
        <SettingsSection title={t('aiConnections.howTitle')} description={t('aiConnections.startHint')}>
          <SettingsCard className="flex min-w-0 items-center gap-3 p-4">
            <code className="min-w-0 flex-1 rounded-lg bg-muted px-3 py-2 text-[13px] break-all">{resourceUrl}</code>
            <CopyAddress address={resourceUrl} />
          </SettingsCard>
        </SettingsSection>
      )}
      <SettingsSection
        title={t('aiConnections.listTitle')}
        description={t('aiConnections.tokenLifetime')}
        action={
          <Button ref={reloadButton} id="ai-connections-reload" variant="ghost" onClick={reload}>
            <RefreshCw aria-hidden="true" />
            {t('aiConnections.reload')}
          </Button>
        }
      >
        <SettingsCard>
          {connections.length === 0 && (
            <p className="m-0 px-5 py-10 text-center text-muted-foreground">{t('aiConnections.empty')}</p>
          )}
          <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
            {connections.map(connection => {
              const ended = connection.revoked
                ? 'revoked'
                : Date.parse(connection.expiresAt) <= Date.now()
                ? 'lapsed'
                : null;
              return (
                <li key={connection.id} className="flex min-w-0 flex-wrap items-start gap-4 px-5 py-4">
                  <Monogram name={connection.clientName} square />
                  <div className="min-w-0 flex-1 basis-60">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h3 className="m-0 text-sm font-semibold wrap-anywhere">{connection.clientName}</h3>
                      {ended ? (
                        <Pill role="status">{t(`aiConnections.${ended}`)}</Pill>
                      ) : (
                        <Pill tone="good">{t('aiConnections.connected')}</Pill>
                      )}
                    </div>
                    <p className="m-0 mt-0.5 text-[13px] text-muted-foreground">
                      {t('aiConnections.created')} {when(connection.createdAt, i18n.language)} ·{' '}
                      {t('aiConnections.grantExpires')} {when(connection.expiresAt, i18n.language)}
                    </p>
                    <details className="group mt-2">
                      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded text-[13px] font-medium text-foreground/80 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                        {t('aiConnections.scopeCount', { count: connection.scopes.length })}
                        <ChevronDown aria-hidden="true" className="size-4 transition-transform group-open:rotate-180" />
                      </summary>
                      <ul className="m-0 mt-2 flex list-none flex-col gap-1.5 p-0 text-[13px] text-muted-foreground">
                        {connection.scopes.map(scopeName => (
                          <li key={scopeName} className="flex gap-2">
                            <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-primary" />
                            <span>{scopeLabelKey(scopeName) ? t(scopeLabelKey(scopeName)) : scopeName}</span>
                          </li>
                        ))}
                      </ul>
                      <p className="m-0 mt-2 text-xs break-all text-muted-foreground">{connection.clientId}</p>
                    </details>
                  </div>
                  <Disconnect
                    key={`${connection.id}-${read}`}
                    connection={connection}
                    scope={scope}
                    onRevoked={() =>
                      setState(previous =>
                        previous.kind === 'ready'
                          ? {
                              kind: 'ready',
                              data: {
                                ...previous.data,
                                connections: previous.data.connections.map(item =>
                                  item.id === connection.id ? { ...item, revoked: true } : item,
                                ),
                              },
                            }
                          : previous,
                      )
                    }
                  />
                </li>
              );
            })}
          </ul>
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

function CopyAddress({ address }: { address: string }) {
  const { t } = useTranslation();
  const [said, setSaid] = useState<'copied' | 'copyFailed' | null>(null);
  const copy = () =>
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(address))
      .then(
        () => setSaid('copied'),
        () => setSaid('copyFailed'),
      );
  return (
    <div className="flex shrink-0 items-center gap-2">
      <span role="status" className="text-xs text-muted-foreground">
        {said && t(`aiConnections.${said}`)}
      </span>
      <Button variant="outline" onClick={() => void copy()}>
        <Copy aria-hidden="true" />
        {t('aiConnections.copy')}
      </Button>
    </div>
  );
}

const when = (at: string, language: string) =>
  new Date(at).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });

export default function AiConnections() {
  const { t } = useTranslation();
  const scope = useConnectionScope();
  return (
    <SettingsPage title={t('aiConnections.title')} description={t('aiConnections.privacy')}>
      <Connections key={scope ?? 'signed-out'} scope={scope} />
    </SettingsPage>
  );
}
