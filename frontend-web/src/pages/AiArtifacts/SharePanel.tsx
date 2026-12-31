import React, { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { aiArtifactService, AiArtifactOwnData, AiArtifactPeer, AiArtifactPermission } from '@/api/aiArtifactService';
import { sourceReadersService } from '@/api/sourceReadersService';
import { commentFailure } from '@/components/comments/commentModel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { PUBLIC_LINK_PATH } from '@/utils/publicLink';
import MissingData from './MissingData';

type Found = { query: string; items: AiArtifactPeer[]; nextCursor: number | null };
const DAY = 24 * 60 * 60 * 1000;

/** The owner's list of recipients. Sharing more needs a sharing grade; revoking never does. */
export default function SharePanel({
  id,
  revision,
  hidden,
  canShare,
  scope,
  onReload,
}: {
  id: string;
  /** The current revision as this page last read it: the only one the owner can publish from here. */
  revision: number;
  /** Something else covers that revision, such as what the AI is writing: nothing can be published then. */
  hidden: boolean;
  canShare: boolean;
  scope: string | null;
  onReload: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<'share.failed' | 'link.changed' | 'share.data.changed' | null>(null);
  // What became of someone's right to the data behind the numbers.
  const [said, setSaid] = useState<string | null>(null);
  const [period, setPeriod] = useState('30');
  const [made, setMade] = useState('');
  const [copied, setCopied] = useState<'done' | 'failed' | null>(null);
  // The grade chosen for each person found by a search, before the share is made.
  const [grants, setGrants] = useState<Record<number, AiArtifactPermission>>({});
  const periodId = useId();
  const copyableId = useId();
  const shares = useQuery({
    queryKey: ['ai-artifact', scope, id, 'shares'],
    queryFn: ({ signal }) => aiArtifactService.shares(id, signal),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    setSaid(null);
    try {
      await work();
    } catch {
      setFailed('share.failed');
    } finally {
      setBusy(false);
    }
  };
  const change = (write: () => Promise<void>) =>
    run(async () => {
      try {
        await write();
      } finally {
        await shares.refetch();
      }
    });
  const giveData = (recipientId: number, user: string, own: AiArtifactOwnData[]) =>
    change(async () => {
      try {
        for (const { sourceId, version } of own) await sourceReadersService.give(sourceId, recipientId, version);
        const names = own.map(({ name }) => t('aiArtifact.share.data.name', { name })).join(', ');
        setSaid(t('aiArtifact.share.data.given', { user, names }));
      } catch (error) {
        if (commentFailure(error).status !== 409) throw error;
        setFailed('share.data.changed');
      }
    });
  const search = (text: string, afterId: number) =>
    run(async () => {
      const page = await aiArtifactService.peers(id, text, afterId);
      setFound(previous => ({
        query: text,
        items: afterId && previous ? [...previous.items, ...page.items] : page.items,
        nextCursor: page.nextCursor,
      }));
    });
  /** The page says which revision the link shows, so it is read again too. */
  const changeLink = (write: () => Promise<void>) =>
    change(async () => {
      try {
        await write();
      } catch (error) {
        if (commentFailure(error).status !== 409) throw error;
        setFailed('link.changed');
      } finally {
        await onReload();
      }
    });
  const createLink = () =>
    changeLink(async () => {
      const expiresAt = period === 'forever' ? null : new Date(Date.now() + Number(period) * DAY).toISOString();
      const link = await aiArtifactService.createLink(id, expiresAt, revision);
      setMade(`${window.location.origin}${PUBLIC_LINK_PATH}#${link.token}`);
      setCopied(null);
    });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(made);
      setCopied('done');
    } catch {
      setCopied('failed');
    }
  };
  const link = shares.data?.link;
  const active = shares.data?.items.filter(item => item.status === 'active') ?? [];
  const shared = new Set(active.map(item => item.recipientId));
  const outdated = link?.status === 'active' && link.revision !== revision;
  const grantChoice = (
    label: string,
    value: AiArtifactPermission,
    onChange: (value: AiArtifactPermission) => void,
    disabled: boolean,
  ) => (
    <NativeSelect
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={event => onChange(event.target.value as AiArtifactPermission)}
    >
      <NativeSelectOption value="view">{t('aiArtifact.share.view')}</NativeSelectOption>
      <NativeSelectOption value="edit">{t('aiArtifact.share.edit')}</NativeSelectOption>
    </NativeSelect>
  );
  return (
    <section aria-label={t('aiArtifact.share.title')} className="flex flex-col gap-3">
      <h2 className="pr-10 text-base leading-8 font-semibold">{t('aiArtifact.share.title')}</h2>
      {shares.isError && <p role="alert">{t('aiArtifact.share.loadFailed')}</p>}
      {failed && (
        <p role="alert" className="text-destructive">
          {t(`aiArtifact.${failed}`)}
        </p>
      )}
      {said && (
        <p role="status" className="text-sm break-words">
          {said}
        </p>
      )}
      {shares.data?.items.length === 0 && <p className="text-sm text-muted-foreground">{t('aiArtifact.share.none')}</p>}
      <ul className="flex flex-col gap-2">
        {shares.data?.items.map(item => (
          <li key={item.recipientId} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0 flex-1 break-words">
              {item.userId}
              {item.team ? ` · ${item.team}` : ''}
            </span>
            {item.status === 'active' &&
              grantChoice(
                `${item.userId} ${t('aiArtifact.share.grant')}`,
                item.permission,
                permission => void change(() => aiArtifactService.changePermission(id, item.recipientId, permission)),
                busy || !canShare,
              )}
            {item.status === 'suspended' && (
              <>
                <span className="text-sm font-medium">{t('aiArtifact.share.suspended')}</span>
                <span className="text-sm text-muted-foreground">{t('aiArtifact.share.suspendedHint')}</span>
              </>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              aria-label={`${item.userId} ${t('aiArtifact.share.revoke')}`}
              onClick={() =>
                void change(async () => {
                  await aiArtifactService.revoke(id, item.recipientId);
                  if (item.metrics && item.metrics !== 'none')
                    setSaid(
                      t(`aiArtifact.share.data.${item.metrics === 'unchecked' ? 'mayKeep' : 'kept'}`, { user: item.userId }),
                    );
                })
              }
            >
              {t('aiArtifact.share.revoke')}
            </Button>
            {item.status === 'active' && item.metrics && (
              <p className="w-full text-sm text-muted-foreground">
                {t(`aiArtifact.share.metrics.${item.metrics}`)}
                {item.deleted && ` ${t('aiArtifact.share.metrics.deleted')}`}
              </p>
            )}
            {item.status === 'active' && (
              <MissingData
                userId={item.userId}
                missing={item.missing}
                choices={item.choices}
                canShare={canShare}
                busy={busy}
                onGive={own => giveData(item.recipientId, item.userId, own)}
              />
            )}
          </li>
        ))}
      </ul>
      {canShare ? (
        <>
          <form
            className="flex min-w-0 items-center gap-2"
            onSubmit={event => {
              event.preventDefault();
              void search(query, 0);
            }}
          >
            <Input
              className="min-w-0 flex-1"
              maxLength={100}
              aria-label={t('aiArtifact.share.search')}
              placeholder={t('aiArtifact.share.search')}
              value={query}
              onChange={event => setQuery(event.target.value)}
            />
            <Button type="submit" variant="outline" disabled={busy}>
              {t('aiArtifact.share.find')}
            </Button>
          </form>
          {found?.items.length === 0 && <p className="text-sm">{t('aiArtifact.share.noPeers')}</p>}
          <ul className="flex flex-col gap-2">
            {found?.items
              .filter(peer => !shared.has(peer.id))
              .map(peer => (
                <li key={peer.id} className="flex min-w-0 items-center gap-3">
                  <span className="min-w-0 flex-1 break-words">
                    {peer.userId}
                    {peer.team ? ` · ${peer.team}` : ''}
                  </span>
                  {grantChoice(
                    `${peer.userId} ${t('aiArtifact.share.grant')}`,
                    grants[peer.id] ?? 'view',
                    permission => setGrants(current => ({ ...current, [peer.id]: permission })),
                    busy,
                  )}
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    aria-label={`${peer.userId} ${t('aiArtifact.share.add')}`}
                    onClick={() => void change(() => aiArtifactService.share(id, peer.id, grants[peer.id] ?? 'view'))}
                  >
                    {t('aiArtifact.share.add')}
                  </Button>
                </li>
              ))}
          </ul>
          {found && found.nextCursor !== null && (
            <Button
              type="button"
              variant="ghost"
              className="self-start"
              disabled={busy}
              onClick={() => void search(found.query, found.nextCursor as number)}
            >
              {t('aiArtifact.share.more')}
            </Button>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{t('aiArtifact.share.notAllowed')}</p>
      )}
      {shares.data && (
        <div className="flex items-start gap-3 border-t border-border pt-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <label htmlFor={copyableId} className="text-sm font-semibold">
              {t('aiArtifact.copy.allow')}
            </label>
            <p id={`${copyableId}-hint`} className="text-sm text-muted-foreground">
              {t('aiArtifact.copy.allowHint')}
            </p>
          </div>
          <Switch
            id={copyableId}
            aria-describedby={`${copyableId}-hint`}
            checked={shares.data.copyable}
            // Turning it off needs no sharing grade, like revoking.
            disabled={busy || (!canShare && !shares.data.copyable)}
            onCheckedChange={copyable => void change(() => aiArtifactService.setCopyable(id, copyable))}
          />
        </div>
      )}
      <div className="flex flex-col gap-3 border-t border-border pt-4">
        <h3 className="text-sm font-semibold">{t('aiArtifact.link.title')}</h3>
        <p className="text-sm text-muted-foreground">{t('aiArtifact.link.hint')}</p>
        {shares.data?.readsMetrics && <p className="text-sm text-muted-foreground">{t('aiArtifact.link.metricsHint')}</p>}
        {link && (
          <p className="text-sm">
            {t(`aiArtifact.link.${link.status}`)}
            {link.status === 'active' &&
              ` · ${
                link.expiresAt
                  ? t('aiArtifact.link.until', { date: new Date(link.expiresAt).toLocaleDateString() })
                  : t('aiArtifact.link.forever')
              }`}
          </p>
        )}
        {outdated && (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm font-medium">
              {t('aiArtifact.link.outdated', { shown: link.revision, current: revision })}
            </p>
            {canShare && (
              <Button
                type="button"
                disabled={busy || hidden}
                onClick={() => void changeLink(() => aiArtifactService.publishLink(id, revision))}
              >
                {t('aiArtifact.link.publish', { revision })}
              </Button>
            )}
          </div>
        )}
        {link?.status === 'suspended' && (
          <p className="text-sm text-muted-foreground">{t('aiArtifact.link.suspendedHint')}</p>
        )}
        {made && (
          <div className="flex flex-col gap-2">
            <p role="status" className="text-sm font-medium">
              {t('aiArtifact.link.once')}
            </p>
            <div className="flex min-w-0 items-center gap-2">
              <Input
                readOnly
                className="min-w-0 flex-1"
                aria-label={t('aiArtifact.link.title')}
                value={made}
                onFocus={event => event.target.select()}
              />
              <Button type="button" variant="outline" onClick={() => void copy()}>
                {t('aiArtifact.link.copy')}
              </Button>
            </div>
            {copied && (
              <p role="status" className="text-sm">
                {t(copied === 'done' ? 'aiArtifact.link.copied' : 'aiArtifact.link.copyFailed')}
              </p>
            )}
          </div>
        )}
        {canShare && (
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={periodId} className="text-sm">
              {t('aiArtifact.link.period')}
            </label>
            <NativeSelect id={periodId} value={period} disabled={busy} onChange={event => setPeriod(event.target.value)}>
              <NativeSelectOption value="7">{t('aiArtifact.link.days', { count: 7 })}</NativeSelectOption>
              <NativeSelectOption value="30">{t('aiArtifact.link.days', { count: 30 })}</NativeSelectOption>
              <NativeSelectOption value="90">{t('aiArtifact.link.days', { count: 90 })}</NativeSelectOption>
              <NativeSelectOption value="forever">{t('aiArtifact.link.forever')}</NativeSelectOption>
            </NativeSelect>
            <Button
              type="button"
              variant={link ? 'outline' : 'default'}
              disabled={busy || hidden}
              onClick={() => void createLink()}
            >
              {link ? t('aiArtifact.link.replace') : t('aiArtifact.link.create')}
            </Button>
          </div>
        )}
        {canShare && (
          <p className="text-sm text-muted-foreground">
            {t('aiArtifact.link.publishes', { revision })}
            {link && ` ${t('aiArtifact.link.replaceHint')}`}
            {hidden && ` ${t('aiArtifact.link.waitForAi')}`}
          </p>
        )}
        {link && (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={busy}
            onClick={() =>
              void changeLink(async () => {
                await aiArtifactService.revokeLink(id);
                setMade('');
              })
            }
          >
            {t('aiArtifact.link.revoke')}
          </Button>
        )}
      </div>
    </section>
  );
}
