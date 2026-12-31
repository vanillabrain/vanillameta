import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { aiArtifactService } from '@/api/aiArtifactService';
import { dropDraft, keptDraft } from '../keptDrafts';
import { readAttachedFile } from '../files/attachedFile';
import DocumentEditor from './DocumentEditor';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/api/aiArtifactService', () => ({ aiArtifactService: { update: vi.fn(), detail: vi.fn() } }));
vi.mock('@/api/personalLibraryService', () => ({ personalLibrarySessionScope: () => 'me' }));
vi.mock('../files/attachedFile', () => ({ readAttachedFile: vi.fn(), MAX_FILE_MB: 30 }));

const KEY = 'me|doc';
const artifact = {
  id: 'doc',
  kind: 'document',
  title: '보고서',
  revision: 3,
  content: { markdown: '# 요약\n\n* 하나\n* 둘\n' },
  images: {},
} as any;
const onClose = vi.fn();
const onReload = vi.fn(async () => undefined);
const open = async (more = {}) => {
  render(
    <MemoryRouter>
      <DocumentEditor
        artifact={{ ...artifact, ...more }}
        keepAs={KEY}
        actions={null}
        onReload={onReload}
        onClose={onClose}
      />
    </MemoryRouter>,
  );
  return screen.findByRole('textbox', { name: 'aiArtifact.document.body' });
};
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const sent = () => vi.mocked(aiArtifactService.update).mock.calls.map(call => (call[3] as any).markdown);

beforeEach(() => {
  vi.mocked(aiArtifactService.update).mockReset().mockResolvedValue(4);
  onClose.mockReset();
  // jsdom measures nothing.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => document.body.getBoundingClientRect();
});
afterEach(() => {
  cleanup();
  dropDraft(KEY);
});

it('shows the document as it is read and saves only what changed', async () => {
  const body = await open();
  expect(body.querySelector('[data-depth="1"]')?.textContent).toBe('요약');
  expect(body.querySelectorAll('li')).toHaveLength(2);
  fireEvent.change(screen.getByLabelText('aiArtifact.document.block'), { target: { value: '2' } });
  press('aiArtifact.slides.done');
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(sent()).toEqual(['## 요약\n\n* 하나\n* 둘\n']);
});

it('sends nothing when nothing changed', async () => {
  await open();
  press('aiArtifact.slides.done');
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(aiArtifactService.update).not.toHaveBeenCalled();
});

it('goes to Markdown and back with the same text', async () => {
  await open();
  press('aiArtifact.document.asMarkdown');
  const box = screen.getByLabelText('aiArtifact.edit.markdown') as HTMLTextAreaElement;
  expect(box.value).toBe(artifact.content.markdown);
  fireEvent.change(box, { target: { value: '새 글' } });
  press('aiArtifact.document.asPage');
  expect((await screen.findByRole('textbox', { name: 'aiArtifact.document.body' })).textContent).toBe('새 글');
  press('aiArtifact.slides.done');
  await waitFor(() => expect(sent()).toEqual(['새 글']));
});

it('undoes and does again', async () => {
  const body = await open();
  press('aiArtifact.slides.addTable');
  expect(body.querySelector('table')).toBeTruthy();
  press('aiArtifact.slides.undo');
  expect(body.querySelector('table')).toBeNull();
  press('aiArtifact.slides.redo');
  expect(body.querySelector('table')).toBeTruthy();
});

it('keeps what is written when it may not be saved', async () => {
  vi.mocked(aiArtifactService.update).mockRejectedValue({ response: { status: 403 } });
  await open();
  fireEvent.change(screen.getByLabelText('aiArtifact.edit.title'), { target: { value: '새 제목' } });
  press('aiArtifact.slides.done');
  expect((await screen.findByRole('alert')).textContent).toContain('aiArtifact.document.state.refusedWhy');
  expect(onClose).not.toHaveBeenCalled();
  expect(keptDraft(KEY)?.title).toBe('새 제목');
});

it('puts a picture into the text and sends it along', async () => {
  const id = '0123456789abcdef';
  const url = 'data:image/png;base64,AAAA';
  vi.mocked(readAttachedFile).mockResolvedValue({ image: { id, name: '그림.png', url } } as never);
  const body = await open({ content: { markdown: '' } });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('aiArtifact.edit.addImage', { selector: 'input' }), {
      target: { files: [new File(['x'], '그림.png', { type: 'image/png' })] },
    });
  });
  await waitFor(() => expect(body.innerHTML).toContain(`src="${url}"`));
  press('aiArtifact.slides.done');
  await waitFor(() => expect(sent()).toEqual([`![그림](vm-image:${id})`]));
  expect(vi.mocked(aiArtifactService.update).mock.calls[0][4]).toEqual([{ id, name: '그림.png', url }]);
});

it('keeps the page busy until every picture that is being read is read', async () => {
  const reads: ((value: unknown) => void)[] = [];
  vi.mocked(readAttachedFile).mockImplementation(() => new Promise(resolve => reads.push(resolve)) as never);
  await open({ content: { markdown: '' } });
  const picker = screen.getByLabelText('aiArtifact.edit.addImage', { selector: 'input' });
  const pick = (name: string) =>
    act(async () => {
      fireEvent.change(picker, { target: { files: [new File(['x'], name, { type: 'image/png' })] } });
    });
  await pick('a.png');
  await pick('b.png');
  expect(reads).toHaveLength(2);
  await act(async () => reads[0]({ image: { id: 'a', name: 'a.png', url: 'data:image/png;base64,AA' } }));
  expect(screen.getByRole('button', { name: 'aiArtifact.slides.done' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'aiArtifact.document.asMarkdown' })).toBeDisabled();
  await act(async () => reads[1]({ image: { id: 'b', name: 'b.png', url: 'data:image/png;base64,BB' } }));
  expect(screen.getByRole('button', { name: 'aiArtifact.slides.done' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'aiArtifact.document.asMarkdown' })).toBeEnabled();
});
