import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useAlert } from 'react-alert';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import authService from '@/api/authService';
import ConfirmDelete from '@/components/ConfirmDelete';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { TextField } from '@/components/ui/text-field';
import { AuthContext } from '@/contexts/AuthContext';
import { removeToken } from '@/helpers/authHelper';
import { useConnectionScope } from '@/pages/AiConnections/shared';

/** Where each kind the server counts is cleared. Leaving the organization comes last: it needs the first two gone. */
const PLACES = {
  dashboards: '/dashboard',
  sources: '/data',
  commerceSources: '/commerce',
  reports: '/reports',
  publicLinks: '/dashboard',
  organization: '/organization',
};
/** Screens the server closes to a person without an organization, in an installation that manages one. */
const CLOSED_OUTSIDE = ['dashboards', 'sources', 'publicLinks'];
type Blockers = { inOrganization: boolean; needsOrganization: boolean; holdings: Record<string, number> };

export default function DeleteAccount() {
  const session = useConnectionScope();
  return <DeleteAccountForm key={session ?? 'signed-out'} />;
}

function DeleteAccountForm() {
  const { t } = useTranslation();
  const { userState, forgetUserState } = useContext(AuthContext);
  const navigate = useNavigate();
  const alert = useAlert();
  const [blockers, setBlockers] = useState<Blockers | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const reads = useRef(0);

  const load = useCallback(async () => {
    reads.current += 1;
    const read = reads.current;
    setLoadFailed(false);
    try {
      const { data } = await authService.getDeletionBlockers();
      if (read === reads.current) setBlockers(data);
    } catch {
      if (read === reads.current) setLoadFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
    return () => {
      reads.current += 1;
    };
  }, [load]);

  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      const { data } = await authService.deleteUser({ password });
      // A wrong password is answered with 200 and another word.
      if (data !== 'success') {
        setPassword('');
        setError(t('deleteAccount.wrongPassword'));
        return;
      }
      removeToken();
      forgetUserState();
      navigate('/login', { replace: true });
      alert.success(t('deleteAccount.done'));
    } catch (cause) {
      const { response, message } = cause as { response?: { status?: number }; message?: string };
      if (!response) setError(t('deleteAccount.unknown'));
      else if (response.status === 409) {
        // Something was added since the page was opened.
        setError(message || t('deleteAccount.failed'));
        void load();
      } else setError(t('deleteAccount.failed'));
    } finally {
      setBusy(false);
    }
  };

  const left = blockers
    ? [...Object.entries(blockers.holdings), ...(blockers.inOrganization ? [['organization', 0] as const] : [])]
    : [];

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-8 sm:px-6">
      <header className="flex flex-col gap-2">
        <h1 className="m-0 text-2xl font-semibold">{t('deleteAccount.title')}</h1>
        {userState.userId && (
          <p className="m-0 text-sm text-muted-foreground">{t('deleteAccount.account', { userId: userState.userId })}</p>
        )}
      </header>
      {error && (
        <Notice severity="error" role="alert">
          {error}
        </Notice>
      )}
      {loadFailed ? (
        <Notice severity="error" role="alert">
          {t('deleteAccount.loadFailed')}
        </Notice>
      ) : (
        !blockers && (
          <p role="status" className="m-0 text-sm text-muted-foreground">
            {t('deleteAccount.loading')}
          </p>
        )
      )}
      {!loadFailed && left.length > 0 && (
        <section aria-labelledby="delete-account-blocked" className="flex flex-col gap-3">
          <h2 id="delete-account-blocked" className="m-0 text-lg font-semibold">
            {t('deleteAccount.blockedTitle')}
          </h2>
          <p className="m-0 text-sm text-muted-foreground">{t('deleteAccount.blockedIntro')}</p>
          <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-lg border border-border p-0">
            {left.map(([name, count]) => {
              const known = name in PLACES;
              const closed = blockers?.needsOrganization && CLOSED_OUTSIDE.includes(name);
              const label = known ? t(`deleteAccount.holdings.${name}`) : name;
              return (
                <li key={name} className="flex items-center gap-4 p-4">
                  <div className="min-w-0 flex-1">
                    <p className="m-0 text-sm font-semibold">
                      {label}
                      {count > 0 && (
                        <span className="ml-2 font-normal text-muted-foreground">{t('deleteAccount.count', { count })}</span>
                      )}
                    </p>
                    {known && (
                      <p className="m-0 mt-1 text-sm text-muted-foreground">
                        {t(`deleteAccount.hints.${closed ? 'needsOrganization' : name}`)}
                      </p>
                    )}
                  </div>
                  {known && !closed && (
                    <Button asChild variant="outline" size="sm">
                      <Link to={PLACES[name as keyof typeof PLACES]} aria-label={`${label} ${t('deleteAccount.openLink')}`}>
                        {t('deleteAccount.openLink')}
                      </Link>
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {(loadFailed || left.length > 0) && (
        <Button type="button" variant="outline" className="self-start" onClick={() => void load()}>
          {t('deleteAccount.recheck')}
        </Button>
      )}
      {!loadFailed && blockers && left.length === 0 && (
        <section aria-labelledby="delete-account-ready" className="flex flex-col gap-4">
          <h2 id="delete-account-ready" className="m-0 text-lg font-semibold">
            {t('deleteAccount.readyTitle')}
          </h2>
          <Notice severity="warning">{t('deleteAccount.removed')}</Notice>
          <TextField
            label={t('deleteAccount.password')}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={event => setPassword(event.target.value)}
          />
          <div>
            <ConfirmDelete
              label={t('deleteAccount.submit')}
              title={t('deleteAccount.confirmTitle', { userId: userState.userId ?? '' })}
              description={t('deleteAccount.confirmText')}
              busy={busy || !password}
              onConfirm={() => void remove()}
            >
              {t(busy ? 'deleteAccount.submitting' : 'deleteAccount.submit')}
            </ConfirmDelete>
          </div>
        </section>
      )}
    </main>
  );
}
