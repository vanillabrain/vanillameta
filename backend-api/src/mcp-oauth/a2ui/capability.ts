import { BASIC_CATALOG_ID } from './screen';

type Capabilities = { '1.0'?: { supportedCatalogIds?: string[] } };
type Entry = { rendererCapabilities?: Capabilities };
type Envelope = {
  'io.modelcontextprotocol/clientCapabilities'?: { extensions?: { 'org.a2ui/ui'?: Entry } };
};

/**
 * Whether this one request says its client draws our catalog. The server keeps no session, so what a
 * client says at `initialize` is never seen here.
 */
export function drawsA2ui(meta: unknown, envelope: unknown) {
  const extension = (envelope as Envelope)?.['io.modelcontextprotocol/clientCapabilities']
    ?.extensions?.['org.a2ui/ui'];
  const capabilities = [
    extension?.rendererCapabilities,
    (meta as { a2ui?: Entry })?.a2ui?.rendererCapabilities,
  ].find(entry => entry && Object.keys(entry).length > 0);
  if (!capabilities) return Boolean(extension);
  const catalogs = capabilities['1.0']?.supportedCatalogIds;
  return Array.isArray(catalogs) && catalogs.includes(BASIC_CATALOG_ID);
}
