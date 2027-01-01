import { useContext, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Building2, LucideIcon, Plug, UserRound } from 'lucide-react';
import { Monogram } from '@/components/settings/SettingsPage';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import IconUser from '@/assets/images/icon/ic-user.svg?react';
import { AuthContext } from '@/contexts/AuthContext';
import Logout from '@/components/user/Logout';

const LINKS: { to: string; key: string; icon: LucideIcon }[] = [
  { to: '/account', key: 'account', icon: UserRound },
  { to: '/organization', key: 'overview', icon: Building2 },
  { to: '/ai-connections', key: 'connections', icon: Plug },
];

const ProfileViewButton = () => {
  const { t } = useTranslation();
  const { userState } = useContext(AuthContext);
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          aria-label={t('profile.menu')}
          aria-haspopup="dialog"
          className="min-w-0 p-0 hover:bg-transparent"
        >
          <IconUser className="size-9 p-[7.5px]" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        role="dialog"
        aria-modal="true"
        aria-label={t('profile.menu')}
        align="end"
        className="w-[272px] gap-0 rounded-xl border border-border p-0 shadow-[0_12px_32px_rgb(16_24_40/0.12)]"
      >
        <div className="flex min-w-0 items-center gap-3 border-b border-border p-4">
          <Monogram name={userState.userId ?? ''} />
          <div className="min-w-0">
            <p className="m-0 truncate text-sm font-semibold text-foreground">{userState.userId}</p>
            <p className="m-0 truncate text-[13px] text-muted-foreground">{userState.userEmail}</p>
          </div>
        </div>
        <nav aria-label={t('settingsMenu.title')} className="flex flex-col p-1.5">
          {LINKS.map(({ to, key, icon: Icon }) => (
            <Link
              key={key}
              to={to}
              onClick={() => setOpen(false)}
              className="flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm text-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
              {t(`settingsMenu.${key}`)}
            </Link>
          ))}
        </nav>
        <div className="border-t border-border p-1.5">
          <Logout className="h-9 w-full justify-start rounded-lg px-2.5 text-foreground hover:bg-muted hover:text-foreground" />
        </div>
      </PopoverContent>
    </Popover>
  );
};

export default ProfileViewButton;
