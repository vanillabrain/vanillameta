export const PUBLIC_LINK_PATH = '/share/ai-artifacts';

/** The addresses that open something for whoever knows them, and the pages that copy such a thing. */
const KEYED = /^\/(share|embed|published|artifacts\/shared|reuse\/[^/]+)\/[^/]+/i;

/** The router also opens a path with encoded letters. A path that cannot be decoded counts as one with a key. */
const decoded = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return '/share/unreadable';
  }
};

/**
 * Whether the address holds the key of a public link, also as the page to return to after sign-in.
 * Sentry and Google Analytics report the whole address, so neither starts there.
 */
export const onPublicLink = () => {
  const { pathname, search } = window.location;
  return KEYED.test(decoded(pathname)) || KEYED.test(new URLSearchParams(search).get('returnTo') ?? '');
};

/** The path as it may be reported or stored. */
export const pathWithoutKey = (path: string) => decoded(path).replace(KEYED, '/$1/:reference');

/** An address as it may be reported or stored: the query and the part after '#' can hold a key on any page. */
export const addressWithoutKey = (address: string) => {
  if (!address) return '';
  const { origin, pathname } = new URL(address);
  return origin + pathWithoutKey(pathname);
};
