import { createContext, useCallback, useRef, useState, useContext } from 'react';
import authService from '@/api/authService';

export const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const initUserState = {
    userId: null,
    userEmail: null,
  };
  const [userState, setUserState] = useState(initUserState);
  const latest = useRef(0);

  /** For when another account signs in. An answer still on its way for the previous one is ignored. */
  const forgetUserState = useCallback(() => {
    latest.current += 1;
    setUserState({ userId: null, userEmail: null });
  }, []);

  const getUserState = (): Promise<any> =>
    new Promise((resolve, reject) => {
      latest.current += 1;
      const asked = latest.current;
      authService
        .getUserInfo()
        .then(response => {
          // The server answers { data: account, message }.
          const account = response.data?.data;
          if (account && asked === latest.current) setUserState({ userId: account.userId, userEmail: account.email });
          return resolve(response);
        })
        .catch(error => {
          console.log(error);
          return reject(error);
        });
    });

  const value = {
    userState,
    getUserState,
    forgetUserState,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
};
