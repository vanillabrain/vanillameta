import { reportWithoutLinkKey, withoutLinkKey } from './public-link-key';

it.each([
  ['/v1/artifacts/shared/KEY', '/v1/artifacts/shared/:key'],
  ['/v1/artifacts/shared/KEY/content?x=KEY', '/v1/artifacts/shared/:key/content'],
  ['GET /v1/publications/KEY', 'GET /v1/publications/:key'],
  ['/v1/studio/publications/KEY/remix-template', '/v1/studio/publications/:key/remix-template'],
  ['http://host/v1/share-url/share-dashboard/KEY', 'http://host/v1/share-url/share-dashboard/:key'],
  ['/v1/bi/reuse/share/KEY', '/v1/bi/reuse/share/:key'],
  ['/v1/reuse-links/publication/KEY', '/v1/reuse-links/publication/:key'],
  ['/v1/ai-artifacts/12/shares/3?page=2', '/v1/ai-artifacts/12/shares/3?page=2'],
  ['/v1/bi/dashboards/3/publication', '/v1/bi/dashboards/3/publication'],
])('reports %s as %s', (address, reported) => {
  expect(withoutLinkKey(address)).toBe(reported);
});

it('takes the query out of a report on a public link only', () => {
  const report = (path: string) => ({
    transaction: `GET ${path}`,
    request: { url: `http://host${path}?again=KEY`, query_string: 'again=KEY' },
  });

  expect(reportWithoutLinkKey(report('/v1/artifacts/shared/KEY/content'))).toEqual({
    transaction: 'GET /v1/artifacts/shared/:key/content',
    request: { url: 'http://host/v1/artifacts/shared/:key/content' },
  });
  expect(reportWithoutLinkKey(report('/v1/reports'))).toEqual(report('/v1/reports'));
});
