import { isLoginReturnPath } from '@/helpers/reuseReturn';
import { useTranslation } from 'react-i18next';
import { useContext, useEffect } from 'react';
import { AuthContext } from '@/contexts/AuthContext';
import { LoadingContext } from '@/contexts/LoadingContext';
import { useLocation, useNavigate } from 'react-router-dom';
import { getToken, removeToken } from '@/helpers/authHelper';
import { useAlert } from 'react-alert';
import { AccountBoundary } from './AccountBoundary';

const SignedIn = ({ children }) => {
  const { t } = useTranslation();
  const { getUserState } = useContext(AuthContext);
  const { showLoading, hideLoading } = useContext(LoadingContext);
  const navigate = useNavigate();
  const location = useLocation();
  const loginPath = isLoginReturnPath(location.pathname)
    ? `/login?returnTo=${encodeURIComponent(location.pathname)}${location.hash}`
    : '/login';
  const alert = useAlert();
  const token = getToken();

  useEffect(() => {
    if (token) {
      showLoading();
      getUserState()
        .catch(error => {
          // refresh token 만료
          console.log(error);
          if (error.response.status === 401) {
            alert.error(t('profile.expired'), {
              onClose: () => {
                removeToken();
                navigate(loginPath, { replace: true });
              },
            });
          } else {
            alert.error(t('common.genericError'));
          }
        })
        .finally(() => {
          hideLoading();
        });
    } else {
      navigate(loginPath, { replace: true });
    }
  }, [token]);

  if (token) {
    return children;
  }
  return null;
};

/** The boundary is outside, so another account also asks again who is signed in. */
export const ProtectedRoute = ({ children }) => (
  <AccountBoundary>
    <SignedIn>{children}</SignedIn>
  </AccountBoundary>
);
