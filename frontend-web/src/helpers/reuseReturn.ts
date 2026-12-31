/** The link to a proposed metric, which is all behind the #. */
const METRIC_PATH = '/data/metric';

/** Only reviewed internal destinations can survive login. */
export function reuseReturn(search: string, hash = '') {
  const params = new URLSearchParams(search),
    path = params.get('returnTo') ?? '';
  return params.getAll('returnTo').length === 1 && isLoginReturnPath(path)
    ? path + (path === METRIC_PATH ? hash : '')
    : '/dashboard';
}

export function isLoginReturnPath(path: string): boolean {
  if (/[\r\n]/.test(path)) return false;
  return (
    path === METRIC_PATH ||
    /^\/reuse\/(share|publication)\/[a-f0-9-]{36}$/i.test(path) ||
    /^\/ai-connections\/approve\/[a-f0-9]{64}$/.test(path) ||
    /^\/ai-artifacts\/[a-f0-9-]{36}$/i.test(path)
  );
}
