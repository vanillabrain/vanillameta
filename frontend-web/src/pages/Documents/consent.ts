import { signedInAccount } from '@/helpers/signedInAccount';

/** What a consent request needs again when the provider sends the person back. */
type Kept = { state: string; verifier: string };

export type ConsentAnswer<T> = { request: T; code: string } | { request: T | null; error: string };

export const newVerifier = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...Array.from(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
};

export const isConsentAnswer = () => {
  const params = new URLSearchParams(window.location.search);
  return params.has('code') || params.has('error');
};

/** Keeps the request in this tab for the account that asked. Another tab can sign in as someone else meanwhile. */
export const keepConsentRequest = <T extends Kept>(key: string, request: T) =>
  sessionStorage.setItem(key, JSON.stringify({ account: signedInAccount(), request }));

/**
 * Takes the provider's answer out of the address and the request out of this tab, because a code works once.
 * A reload then shows the form at `path`.
 */
export function takeConsentAnswer<T extends Kept>(key: string, path: string): ConsentAnswer<T> {
  const params = new URLSearchParams(window.location.search);
  const raw = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  window.history.replaceState(window.history.state, '', path);
  const kept = raw ? (JSON.parse(raw) as { account: number | null; request: T }) : null;
  if (!kept || kept.account !== signedInAccount() || kept.request.state !== params.get('state'))
    return { request: null, error: '승인 요청을 찾지 못했습니다. 처음부터 다시 시도해 주세요.' };
  const { request } = kept;
  const code = params.get('code');
  return code ? { request, code } : { request, error: '승인을 받지 못했습니다. 다시 시도해 주세요.' };
}
