/** The routes that open something for whoever knows the address. frontend-web/nginx.access-log.conf has the same words. */
const KEYED =
  /(\/(?:shared|share-dashboard|publications|reuse(?:-links)?\/[^/?]+)\/)[^/?]+([^?]*)(?:\?.*)?/i;

/** An address as it may be reported: without the key of a public link. */
export const withoutLinkKey = (address: string) => address.replace(KEYED, '$1:key$2');
