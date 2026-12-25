import { expect, it, vi } from 'vitest';
import { get } from '@/helpers/apiHelper';
import { aiArtifactService } from './aiArtifactService';

vi.mock('@/helpers/apiHelper', () => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() }));
const id = '11111111-1111-4111-8111-111111111111';
const savedAt = '2026-12-25T00:00:00.000Z';

it('reads who saved each version from the list, and opens a version, which names nobody', async () => {
  const listed = { revision: 1, title: 'Plan', savedAt, writer: { name: 'mate' } };
  vi.mocked(get).mockResolvedValueOnce({ data: { items: [listed], limit: 100 } } as never);
  expect((await aiArtifactService.versions(id)).items).toEqual([listed]);

  const opened = { revision: 1, kind: 'document', title: 'Plan', content: { markdown: '# Plan' }, savedAt };
  vi.mocked(get).mockResolvedValueOnce({ data: opened } as never);
  expect(await aiArtifactService.version(id, 1)).toEqual(opened);
});
