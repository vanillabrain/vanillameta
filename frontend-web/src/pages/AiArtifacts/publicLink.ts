export const PUBLIC_LINK_PATH = '/share/ai-artifacts';

/**
 * Sentry and Google Analytics report the whole address, and here it holds the token, so neither starts.
 * The router opens the page with a trailing slash, encoded letters and any letter case too.
 */
export const onPublicLink = () => {
  try {
    return decodeURIComponent(window.location.pathname).toLowerCase().replace(/\/+$/, '') === PUBLIC_LINK_PATH;
  } catch {
    return true;
  }
};
