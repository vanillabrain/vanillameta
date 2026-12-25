/** The routes that open something for whoever knows the address. frontend-web/nginx.access-log.conf has the same words. */
const KEYED =
  /(\/(?:shared|share-dashboard|publications|reuse(?:-links)?\/[^/?]+)\/)[^/?]+([^?]*)(?:\?.*)?/i;

/** An address as it may be reported: without the key of a public link. */
export const withoutLinkKey = (address: string) => address.replace(KEYED, '$1:key$2');

/** An error report as it may be sent. */
export function reportWithoutLinkKey<
  T extends { transaction?: string; request?: { url?: string; query_string?: unknown } },
>(report: T): T {
  const { request } = report;
  if (report.transaction) report.transaction = withoutLinkKey(report.transaction);
  if (request?.url && withoutLinkKey(request.url) !== request.url) {
    request.url = withoutLinkKey(request.url);
    delete request.query_string;
  }
  return report;
}
