import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { aiArtifactService } from '@/api/aiArtifactService';
import { dropDraft, keepDraft } from '../keptDrafts';
import SlidesEditor from './SlidesEditor';
import SlidesView from './SlidesView';

vi.mock('@/api/aiArtifactService', () => ({ aiArtifactService: { update: vi.fn(), detail: vi.fn() } }));
const key = 'slides-editor-test';
const two = '<section id="s1"><h1>하나</h1></section>\n\n<section id="s2"><p>둘</p><aside>메모 둘</aside></section>';
const artifact = { id: 'one', kind: 'slides', title: '보고', content: { html: two }, revision: 3, images: {} } as any;
const onClose = vi.fn();
const open = () =>
  render(
    <MemoryRouter>
      <SlidesEditor artifact={artifact} keepAs={key} actions={null} onReload={async () => undefined} onClose={onClose} />
    </MemoryRouter>,
  );
const button = (name: string) => screen.getByRole('button', { name });
const names = () =>
  within(screen.getByRole('list', { name: 'aiArtifact.slides.list' }))
    .getAllByRole('listitem')
    .map(item => item.querySelector('button'));
const saved = () => String(vi.mocked(aiArtifactService.update).mock.calls.slice(-1)[0][3].html);
const menu = async (slide: number, item: string) => {
  const trigger = screen.getAllByRole('button', { name: 'aiArtifact.slides.menu' })[slide];
  fireEvent.keyDown(trigger, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
};
const done = async () => {
  await act(async () => void fireEvent.click(button('aiArtifact.slides.done')));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
};

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  let revision = 3;
  onClose.mockReset();
  vi.mocked(aiArtifactService.update)
    .mockReset()
    .mockImplementation(async () => (revision += 1));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  dropDraft(key);
});

it('adds, copies, orders, skips and removes slides, and saves them when it closes', async () => {
  open();
  fireEvent.keyDown(button('aiArtifact.slides.add'), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'aiArtifact.slides.layout.quote' }));
  expect(names()).toHaveLength(3);
  expect(names()[1].getAttribute('aria-current')).toBe('true');
  await menu(0, 'aiArtifact.slides.duplicate');
  await menu(3, 'aiArtifact.slides.up');
  await menu(0, 'aiArtifact.slides.skip');
  await menu(1, 'aiArtifact.slides.remove');
  await done();
  const slides = Array.from(new DOMParser().parseFromString(saved(), 'text/html').querySelectorAll('section'));
  expect(slides.map(slide => [slide.id, slide.hidden, slide.textContent.includes('둘')])).toEqual([
    ['s1', true, false],
    ['s2', false, true],
    ['s3', false, false],
  ]);
});

it('takes steps back and forth, from the keyboard too', async () => {
  open();
  await menu(0, 'aiArtifact.slides.remove');
  expect(names()).toHaveLength(1);
  fireEvent.keyDown(document.body, { key: 'z', metaKey: true });
  expect(names()).toHaveLength(2);
  fireEvent.click(button('aiArtifact.slides.redo'));
  expect(names()).toHaveLength(1);
  // The undo of a field is its own.
  fireEvent.keyDown(screen.getByLabelText('aiArtifact.edit.title'), { key: 'z', metaKey: true });
  expect(names()).toHaveLength(1);
  fireEvent.click(button('aiArtifact.slides.undo'));
  await done();
  // Everything is as it was: there is nothing to save.
  expect(aiArtifactService.update).not.toHaveBeenCalled();
});

it('brings back what an earlier visit could not save', async () => {
  const html = two.replace('하나', '저장 못 한 글');
  keepDraft(key, {
    title: '새 제목',
    draft: { kind: 'slides', text: html },
    start: { title: '보고', draft: { kind: 'slides', text: two } },
    base: 3,
    images: [],
  });
  open();
  expect((screen.getByLabelText('aiArtifact.edit.title') as HTMLInputElement).value).toBe('새 제목');
  await waitFor(() => expect(aiArtifactService.update).toHaveBeenCalledTimes(1));
  expect(vi.mocked(aiArtifactService.update).mock.calls[0].slice(1, 3)).toEqual([3, '새 제목']);
  expect(saved()).toBe(html);
});

it('says why nothing is saved without a title and stays open', async () => {
  open();
  fireEvent.change(screen.getByLabelText('aiArtifact.edit.title'), { target: { value: '' } });
  await act(async () => void fireEvent.click(button('aiArtifact.slides.done')));
  expect((await screen.findByRole('alert')).textContent).toContain('aiArtifact.slides.state.noTitleWhy');
  expect(onClose).not.toHaveBeenCalled();
});

it('reads through slides by button and key, and presents without the skipped ones', () => {
  const three = `${two}\n<section id="s3" hidden><p>셋</p></section>`;
  render(<SlidesView html={three} />);
  const place = () => screen.getAllByRole('status').map(item => item.textContent);
  fireEvent.click(button('aiArtifact.slides.next'));
  expect(screen.getByText('메모 둘')).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('list'), { key: 'ArrowRight' });
  expect(names()[2].getAttribute('aria-current')).toBe('true');
  expect(screen.getByText('aiArtifact.slides.skipped')).toBeTruthy();
  fireEvent.click(names()[0]);
  fireEvent.click(button('aiArtifact.slides.present'));
  fireEvent.click(button('aiArtifact.slides.leave'));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(button('aiArtifact.slides.present'));
  const screenOf = screen.getByRole('dialog');
  for (let step = 0; step < 5; step += 1) fireEvent.keyDown(screenOf, { key: 'ArrowRight' });
  fireEvent.keyDown(screenOf, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  // The last slide that was presented, not the skipped one after it.
  expect(names()[1].getAttribute('aria-current')).toBe('true');
  expect(place()).toHaveLength(1);
});

it('never lets a slide run anything', () => {
  render(<SlidesView html={two} />);
  for (const frame of Array.from(document.querySelectorAll('iframe'))) {
    expect(frame.getAttribute('sandbox')).toBe('allow-same-origin');
    expect(frame.getAttribute('srcdoc')).toContain("default-src 'none'; img-src data:;");
  }
});

it('shows the notes of the slide that took the place of another', async () => {
  open();
  const notes = () => (screen.getByLabelText('aiArtifact.slides.notes') as HTMLTextAreaElement).value;
  expect(notes()).toBe('');
  await menu(0, 'aiArtifact.slides.remove');
  expect(notes()).toBe('메모 둘');
});
