import React, { createContext, Suspense, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeftRight,
  Bell,
  Building2,
  Inbox,
  KeyRound,
  LucideIcon,
  Plug,
  Share2,
  Sparkles,
  Tags,
  UserRound,
  Users,
  UsersRound,
} from 'lucide-react';
import { EnterpriseContext, fetchContext } from '@/api/enterpriseService';
import { NativeSelect } from '@/components/ui/native-select';
import { LayoutContext } from '@/contexts/LayoutContext';
import { cn } from '@/lib/utils';
import { useConnectionScope } from '@/pages/AiConnections/shared';

const BACKGROUND = '#f5f7fa';

/**
 * `operator`: the administrator of a server that one company runs for itself.
 * `served`: everybody but a person whom such a server has not added yet; it refuses them.
 */
type Reader = 'anyone' | 'member' | 'admin' | 'operator' | 'served';
type Item = { to: string; key: string; icon: LucideIcon; reader: Reader };
const GROUPS: { key: string; items: Item[] }[] = [
  {
    key: 'mine',
    items: [
      { to: '/account', key: 'account', icon: UserRound, reader: 'anyone' },
      { to: '/organization/notifications', key: 'notifications', icon: Bell, reader: 'member' },
      { to: '/organization/received', key: 'received', icon: Inbox, reader: 'member' },
      { to: '/ai-connections', key: 'connections', icon: Plug, reader: 'served' },
    ],
  },
  {
    key: 'organization',
    items: [
      { to: '/organization', key: 'overview', icon: Building2, reader: 'anyone' },
      { to: '/organization/members', key: 'members', icon: Users, reader: 'admin' },
      { to: '/organization/groups', key: 'groupsOfPeople', icon: UsersRound, reader: 'admin' },
      { to: '/organization/access', key: 'access', icon: KeyRound, reader: 'admin' },
      { to: '/organization/sharing', key: 'sharing', icon: Share2, reader: 'admin' },
      { to: '/organization/classifications', key: 'classifications', icon: Tags, reader: 'member' },
      { to: '/ai-settings', key: 'ai', icon: Sparkles, reader: 'operator' },
      { to: '/organization/handover', key: 'handover', icon: ArrowLeftRight, reader: 'anyone' },
    ],
  },
];

/** The organization page tells the menu what it read, so both always show the same membership. */
export const SettingsMenuContext = createContext<(context: EnterpriseContext) => void>(() => undefined);

export default function SettingsLayout() {
  const session = useConnectionScope();
  return <Settings key={session ?? 'signed-out'} />;
}

function Settings() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { changeFooterBg } = useContext(LayoutContext);
  const [organization, setOrganization] = useState<EnterpriseContext | null>(null);
  const tellMenu = useCallback((context: EnterpriseContext) => setOrganization(context), []);

  useEffect(() => {
    changeFooterBg?.(BACKGROUND);
    return () => changeFooterBg?.(null);
  }, [changeFooterBg]);

  const onOrganizationPage = /^\/organization(\/|$)/.test(pathname);
  useEffect(() => {
    if (onOrganizationPage || organization) return undefined;
    const abort = new AbortController();
    // Without an answer the menu keeps to the entries that everybody has.
    fetchContext({ signal: abort.signal }).then(
      context => {
        if (!abort.signal.aborted) setOrganization(context);
      },
      () => undefined,
    );
    return () => abort.abort();
  }, [onOrganizationPage, organization]);

  const membership = organization?.membership;
  const groups = useMemo(
    () =>
      GROUPS.map(group => ({
        ...group,
        items: group.items.filter(({ reader }) => {
          if (reader === 'anyone') return true;
          if (reader === 'served') return !!membership || organization?.mode !== 'managed';
          if (!membership) return false;
          if (reader === 'member') return true;
          return membership.role === 'admin' && (reader === 'admin' || organization?.mode === 'managed');
        }),
      })),
    [membership, organization?.mode],
  );
  const here = pathname.startsWith('/account') ? '/account' : pathname;
  const known = groups.some(group => group.items.some(item => item.to === here));

  return (
    <SettingsMenuContext.Provider value={tellMenu}>
      <div className="flex w-full flex-1 flex-col" style={{ backgroundColor: BACKGROUND }}>
        <div className="mx-auto grid w-full max-w-[1160px] gap-6 px-4 py-6 md:grid-cols-[216px_minmax(0,1fr)] md:gap-12 md:px-8 md:py-10">
          <NativeSelect
            aria-label={t('settingsMenu.title')}
            className="w-full md:hidden"
            value={known ? here : ''}
            onChange={event => navigate(event.target.value)}
          >
            {!known && <option value="">{t('settingsMenu.title')}</option>}
            {groups.map(group => (
              <optgroup key={group.key} label={t(`settingsMenu.groups.${group.key}`)}>
                {group.items.map(item => (
                  <option key={item.key} value={item.to}>
                    {t(`settingsMenu.${item.key}`)}
                  </option>
                ))}
              </optgroup>
            ))}
          </NativeSelect>
          <nav
            aria-label={t('settingsMenu.title')}
            className="hidden self-start md:sticky md:top-24 md:flex md:max-h-[calc(100dvh-120px)] md:flex-col md:gap-6 md:overflow-y-auto"
          >
            {groups.map(group => (
              <div key={group.key} className="flex flex-col gap-1">
                <p className="m-0 px-3 pb-1 text-xs font-medium text-muted-foreground">
                  {t(`settingsMenu.groups.${group.key}`)}
                </p>
                <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                  {group.items.map(({ to, key, icon: Icon }) => (
                    <li key={key}>
                      <NavLink
                        to={to}
                        end={to === '/organization'}
                        className={({ isActive }) =>
                          cn(
                            'flex h-9 items-center gap-2.5 rounded-lg px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                            isActive
                              ? 'bg-primary/10 font-semibold text-primary'
                              : 'text-foreground/80 hover:bg-foreground/5 hover:text-foreground',
                          )
                        }
                      >
                        <Icon aria-hidden="true" className="size-4 shrink-0" />
                        <span className="truncate">{t(`settingsMenu.${key}`)}</span>
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <main className="min-w-0">
            <Suspense fallback={null}>
              <Outlet />
            </Suspense>
          </main>
        </div>
      </div>
    </SettingsMenuContext.Provider>
  );
}
