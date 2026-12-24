import React, { useContext, useEffect, useLayoutEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AuthContext } from '@/contexts/AuthContext';
import { getToken } from '@/helpers/authHelper';

/** The account id the stored token names. Decoding only decides what to forget; the server authorizes. */
function signedInAccount(): number | null {
  try {
    const encoded = getToken()?.split('.')[1] ?? '';
    const id = JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')))?.accessKeyData?.id;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

/** Whose answers the query cache holds. It outlives this component: a logout and login keep the page loaded. */
let cachedFor: number | null = null;

/**
 * Drops every signed-in screen and cached answer when another account signs in, also from another tab.
 * The same account signing in again, or a renewed token, keeps the screen and its unsaved edits.
 */
export function AccountBoundary({ children }: React.PropsWithChildren) {
  const client = useQueryClient();
  const { forgetUserState } = useContext(AuthContext);
  const [account, setAccount] = useState(() => {
    const now = signedInAccount();
    if (now !== null && now !== cachedFor) {
      if (cachedFor !== null) client.clear();
      cachedFor = now;
    }
    return now;
  });

  // The name shown for whoever used the page before; the screens below read their own again.
  useLayoutEffect(() => forgetUserState(), [forgetUserState]);

  useEffect(() => {
    const check = () => {
      const now = signedInAccount();
      if (now === null || now === account) return;
      if (now !== cachedFor) client.clear();
      cachedFor = now;
      forgetUserState();
      setAccount(now);
    };
    window.addEventListener('storage', check);
    window.addEventListener('focus', check);
    const timer = window.setInterval(check, 1000);
    return () => {
      window.removeEventListener('storage', check);
      window.removeEventListener('focus', check);
      window.clearInterval(timer);
    };
  }, [client, account, forgetUserState]);

  return <React.Fragment key={account ?? 'unknown'}>{children}</React.Fragment>;
}
