import { getToken } from './authHelper';

/** The account id the stored token names. Decoding only decides what to forget; the server authorizes. */
export function signedInAccount(): number | null {
  try {
    const encoded = getToken()?.split('.')[1] ?? '';
    const id = JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')))?.accessKeyData?.id;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}
