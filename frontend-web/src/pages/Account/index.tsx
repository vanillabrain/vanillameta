import React, { useContext } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Monogram, SettingsCard, SettingsPage, SettingsRow, SettingsSection } from '@/components/settings/SettingsPage';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import Logout from '@/components/user/Logout';
import ProfileModify from '@/components/user/ProfileModify';
import { AuthContext } from '@/contexts/AuthContext';

const ROW_BUTTON =
  'h-8 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground no-underline hover:bg-muted hover:no-underline';

/** The signed-in person's own account. */
export default function Account() {
  const { t, i18n } = useTranslation();
  const { userState } = useContext(AuthContext);
  return (
    <SettingsPage title={t('settingsMenu.account')} description={t('account.intro')}>
      <SettingsCard className="flex items-center gap-4 p-5">
        <Monogram name={userState.userId ?? ''} className="size-14 text-xl" />
        <div className="min-w-0">
          <p className="m-0 text-lg leading-7 font-semibold wrap-anywhere text-foreground">{userState.userId}</p>
          <p className="m-0 wrap-anywhere text-muted-foreground">{userState.userEmail}</p>
        </div>
      </SettingsCard>
      <SettingsSection title={t('account.signIn')}>
        <SettingsCard>
          <SettingsRow title={t('account.profile')} description={t('account.profileHint')}>
            {/* The form starts from the saved address, which arrives after the first paint. */}
            <ProfileModify key={userState.userEmail ?? ''} className={ROW_BUTTON} />
          </SettingsRow>
          <SettingsRow title={t('common.language')} description={t('account.languageHint')}>
            <NativeSelect
              aria-label={t('common.language')}
              value={i18n.language?.startsWith('en') ? 'en' : 'ko'}
              onChange={event => void i18n.changeLanguage(event.target.value)}
            >
              <option value="ko">한국어</option>
              <option value="en">English</option>
            </NativeSelect>
          </SettingsRow>
          <SettingsRow title={t('user.logout')} description={t('account.logoutHint')}>
            <Logout className={ROW_BUTTON} />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t('deleteAccount.title')}>
        <SettingsCard>
          <SettingsRow title={t('deleteAccount.title')} description={t('account.deleteHint')}>
            <Button asChild variant="destructive" size="sm">
              <Link to="/account/delete">{t('account.deleteOpen')}</Link>
            </Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </SettingsPage>
  );
}
