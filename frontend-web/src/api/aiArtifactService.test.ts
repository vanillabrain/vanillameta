import { expect, it, vi } from 'vitest';
import { get, post } from '@/helpers/apiHelper';
import { UnknownKindError } from './aiArtifactKinds';
import { AiArtifactDraft, aiArtifactService } from './aiArtifactService';
import { postNdjson } from './ndjsonClient';

vi.mock('@/helpers/apiHelper', () => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() }));
vi.mock('./ndjsonClient', () => ({ postNdjson: vi.fn() }));
const id = '11111111-1111-4111-8111-111111111111';
const savedAt = '2026-12-25T00:00:00.000Z';

it('reads who saved each version from the list, and opens a version, which names nobody', async () => {
  const listed = { revision: 1, title: 'Plan', savedAt, writer: { name: 'mate' } };
  vi.mocked(get).mockResolvedValueOnce({ data: { items: [listed], limit: 100 } } as never);
  expect((await aiArtifactService.versions(id, true)).items).toEqual([listed]);

  const opened = { revision: 1, kind: 'document', title: 'Plan', content: { markdown: '# Plan' }, images: {}, savedAt };
  vi.mocked(get).mockResolvedValueOnce({ data: opened } as never);
  expect(await aiArtifactService.version(id, 1, true)).toEqual(opened);
});

it('asks to change an open share only, so a closed one is not shared again', async () => {
  await aiArtifactService.changePermission(id, 5, 'view');
  expect(vi.mocked(post).mock.calls[0].slice(0, 2)).toEqual([
    expect.stringContaining(`${id}/shares`),
    { recipientId: 5, permission: 'view', onlyIfOpen: true },
  ]);
});

const metric = {
  sourceId: 3,
  label: '매출',
  aggregation: 'SUM',
  column: '__',
  columnLabel: '금액',
  unit: '',
  decimalPlaces: 0,
};
const turn = {
  id: 7,
  instruction: '설문',
  reply: null,
  ai: 'GPT',
  revision: 1,
  undone: false,
  files: null,
  selected: null,
  metric,
};
const saved = { id, kind: 'html', title: '설문', revision: 1, updatedAt: savedAt, turn };

it('hands over the text so far with each piece, and returns what was saved', async () => {
  const drafts: AiArtifactDraft[] = [];
  vi.mocked(postNdjson).mockImplementationOnce(async (_path, _body, options) => {
    options?.onEvent?.({ type: 'start' } as never);
    options?.onEvent?.({ type: 'draft', kind: 'html', title: '설문' });
    options?.onEvent?.({ type: 'text', text: '<p>' });
    options?.onEvent?.({ type: 'text', text: '가</p>' });
    return saved;
  });
  const onDraft = (draft: AiArtifactDraft) => drafts.push(draft);
  const files = [{ name: 'a.csv', text: '1' }];
  expect(await aiArtifactService.createByAi('설문', undefined, { modelId: 'm', files, onDraft })).toEqual(saved);
  expect(drafts.map(draft => draft.text)).toEqual(['', '<p>', '<p>가</p>']);
  expect(vi.mocked(postNdjson).mock.calls[0][1]).toEqual({ instruction: '설문', modelId: 'm', files });
});

it('shows nothing of a kind it does not know, and still returns the result', async () => {
  const onDraft = vi.fn();
  vi.mocked(postNdjson).mockImplementationOnce(async (_path, _body, options) => {
    options?.onEvent?.({ type: 'draft', kind: 'video', title: 'x' });
    options?.onEvent?.({ type: 'text', text: 'x' });
    return saved;
  });
  expect(await aiArtifactService.editByAi(id, 1, '고쳐', undefined, { onDraft })).toEqual(saved);
  expect(onDraft).not.toHaveBeenCalled();
});

it.each(['list', 'shared'] as const)('leaves out what is of a newer kind from %s and says how many', async name => {
  const known = { id, kind: 'chart', title: '매출', revision: 1, updatedAt: savedAt };
  const answer = name === 'shared' ? { ...known, ownerName: 'kim' } : known;
  vi.mocked(get).mockResolvedValueOnce({
    data: { items: [{ kind: 'video' }, answer, { ...known, kind: 'video' }] },
  } as never);
  expect(await aiArtifactService[name]()).toEqual({ items: [answer], unknown: 2 });

  // A known kind that is broken is still an error, not one that is left out.
  vi.mocked(get).mockResolvedValueOnce({ data: { items: [{ ...known, revision: 0 }] } } as never);
  await expect(aiArtifactService[name]()).rejects.toThrow();
});

it('tells an artifact of a newer kind from one that cannot be read, also right after the AI made it', async () => {
  vi.mocked(get).mockResolvedValueOnce({ data: { id, kind: 'video' } } as never);
  await expect(aiArtifactService.detail(id)).rejects.toBeInstanceOf(UnknownKindError);
  vi.mocked(get).mockResolvedValueOnce({ data: { id } } as never);
  await expect(aiArtifactService.detail(id)).rejects.not.toBeInstanceOf(UnknownKindError);

  vi.mocked(postNdjson).mockResolvedValueOnce({ ...saved, kind: 'video' });
  expect((await aiArtifactService.createByAi('영상')).id).toBe(id);
});
