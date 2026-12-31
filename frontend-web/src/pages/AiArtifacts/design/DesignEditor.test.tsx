import React from 'react';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { aiArtifactService } from '@/api/aiArtifactService';
import { dropDraft, keepDraft } from '../keptDrafts';
import { readDesign } from './boards';
import DesignEditor from './DesignEditor';

vi.mock('@/api/aiArtifactService', () => ({ aiArtifactService: { update: vi.fn(), detail: vi.fn() } }));
const key = 'design-editor-test';
const board = (id: string, name: string, inner: string) =>
  `<section id="${id}" data-name="${name}" data-width="390" data-height="844">${inner}</section>`;
const html = [
  board('b1', '가안', '<style>#b1 h1{color:red}</style><h1>하나</h1>'),
  board(
    'b2',
    '나안',
    '<h1>둘</h1><label>이름<input value="홍"></label><table><caption>표 제목</caption><tbody><tr><td>칸</td><td>옆 칸</td></tr></tbody></table>',
  ),
].join('\n\n');
const artifact = { id: 'one', kind: 'design', title: '포스터', content: { html }, revision: 3, images: {} } as any;
const onBoard = vi.fn();
const onClose = vi.fn();

const frames = () => Array.from(document.querySelectorAll('iframe'));
const pageOf = (at: number) => frames()[at].contentDocument;
/** jsdom does not load the page of a frame and lays nothing out: every press is told what it lands on. */
let pressed: Element[] = [];
const load = () =>
  act(async () => {
    for (const frame of frames()) {
      const page = frame.contentDocument;
      if (page.querySelector('section')) continue;
      page.open();
      page.write(frame.srcdoc);
      page.close();
      Object.defineProperty(page, 'fonts', { value: Object.assign([], { ready: Promise.resolve() }), configurable: true });
      page.elementsFromPoint = () => pressed.filter(item => item.ownerDocument === page);
      Object.assign((page.defaultView as any).Range.prototype, {
        getClientRects: () => [],
        getBoundingClientRect: () => new DOMRect(),
      });
      fireEvent.load(frame);
    }
  });
const open = async (text = html) => {
  render(
    <MemoryRouter>
      <DesignEditor
        artifact={{ ...artifact, content: { html: text } }}
        keepAs={key}
        actions={null}
        board={null}
        onBoard={onBoard}
        onReload={async () => undefined}
        onClose={onClose}
      />
    </MemoryRouter>,
  );
  await load();
};
const button = (name: string) => screen.getByRole('button', { name });
const boards = () => frames().map(frame => frame.title);
const stage = (at: number) =>
  within(screen.getAllByRole('listitem')[at]).getByRole('group', { name: 'aiArtifact.design.edit.stage' });
const press = (target: Element, twice?: boolean) => {
  pressed = [target];
  const surface = stage(frames().findIndex(frame => frame.contentDocument === target.ownerDocument));
  const at = { button: 0, clientX: 5, clientY: 5, pointerId: 1 };
  fireEvent.pointerDown(surface, at);
  fireEvent.pointerUp(surface, at);
  if (twice) fireEvent.doubleClick(surface, at);
};
const menuItem = (at: number, item: string) => {
  fireEvent.click(screen.getAllByRole('button', { name: 'aiArtifact.design.edit.menu' })[at]);
  return screen.getByRole('button', { name: `aiArtifact.design.edit.${item}` });
};
const choose = async (at: number, item: string) => {
  fireEvent.click(menuItem(at, item));
  await load();
};
const undo = async () => {
  fireEvent.click(button('aiArtifact.slides.undo'));
  await load();
};
const done = async () => {
  await act(async () => void fireEvent.click(button('aiArtifact.design.edit.done')));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
};
/** The design that the server got last. */
const saved = () => {
  const read = readDesign(String(vi.mocked(aiArtifactService.update).mock.calls.slice(-1)[0][3].html));
  expect(read.problems).toEqual([]);
  return read.boards;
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
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 844));
  let revision = 3;
  onBoard.mockReset();
  onClose.mockReset();
  vi.mocked(aiArtifactService.update)
    .mockReset()
    .mockImplementation(async () => (revision += 1));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  dropDraft(key);
});

it('adds, copies, orders and removes boards, and saves them when it closes', async () => {
  await open();
  await choose(0, 'copy');
  fireEvent.click(button('aiArtifact.design.edit.add'));
  await load();
  expect(frames()).toHaveLength(4);
  await choose(3, 'left');
  await choose(0, 'remove');
  await done();
  expect(saved().map(({ id, name }) => [id, name])).toEqual([
    ['b3', 'aiArtifact.design.edit.copyName'],
    ['b2', '나안'],
    ['b4', 'aiArtifact.design.edit.newName'],
  ]);
  // The copy keeps its look: the rules name it by its own id.
  expect(saved()[0].html).toContain('#b3 h1{color:red}');
});

it('gives every copy of a board a name of its own', async () => {
  await open();
  await choose(0, 'copy');
  await choose(0, 'copy');
  await done();
  expect(new Set(saved().map(({ name }) => name)).size).toBe(4);
});

it('opens what was too long to save, so that it can be made shorter', async () => {
  const long = `${board('b1', '가안', '<h1>하나</h1>')}\n\n${board('b3', '긴 것', `<p>${'가'.repeat(200_000)}</p>`)}`;
  const draft = { kind: 'design' as const, text: long };
  keepDraft(key, { title: '포스터', draft, start: { title: '포스터', draft }, base: 3 });
  await open();
  expect(frames()).toHaveLength(2);
  expect(aiArtifactService.update).not.toHaveBeenCalled();
  await choose(1, 'remove');
  await done();
  expect(saved().map(({ id }) => id)).toEqual(['b1']);
});

/** Drags the title of the first board, which is drawn where its `translate` says. The second board starts at 400 px. */
const dragTitle = async (to: { clientX: number; clientY: number }) => {
  const title = pageOf(0).querySelector('h1');
  title.getBoundingClientRect = () => {
    const [x = 0, y = 0] = (title.style.translate.match(/-?[\d.]+/g) ?? []).map(Number);
    return new DOMRect(10 + x, 10 + y, 100, 40);
  };
  stage(1).getBoundingClientRect = () => new DOMRect(400, 0, 390, 844);
  pressed = [title];
  const from = { button: 0, pointerId: 1, clientX: 20, clientY: 20 };
  fireEvent.pointerDown(stage(0), from);
  fireEvent.pointerMove(stage(0), { ...from, ...to });
  fireEvent.pointerUp(stage(0), { ...from, ...to });
  // The browser ends every press with a click where it began.
  fireEvent.click(stage(0), { detail: 1 });
  await load();
};
const titles = () => [pageOf(0), pageOf(1)].map(page => Array.from(page.querySelectorAll('h1'), h1 => h1.textContent));

it('moves what is let go over another board to that board, in one step', async () => {
  await open();
  await dragTitle({ clientX: 450, clientY: 60 });
  expect(titles()).toEqual([[], ['둘', '하나']]);
  expect(onBoard).toHaveBeenLastCalledWith('b2');
  expect(screen.queryByText('aiArtifact.design.edit.blocked.outside')).toBeNull();
  await undo();
  expect(titles()).toEqual([['하나'], ['둘']]);
  await done();
  expect(aiArtifactService.update).not.toHaveBeenCalled();
});

it('puts back what is let go where no board is', async () => {
  await open();
  await dragTitle({ clientX: 20, clientY: 2000 });
  expect(titles()).toEqual([['하나'], ['둘']]);
  expect(screen.getByText('aiArtifact.design.edit.blocked.outside')).toBeTruthy();
  expect(pageOf(0).querySelector('h1').getAttribute('style')).toBeNull();
  await done();
  expect(aiArtifactService.update).not.toHaveBeenCalled();
});

it('saves nothing when what is put back keeps an empty style, as in Chrome', async () => {
  await open();
  const title = pageOf(0).querySelector('h1');
  title.removeAttribute = () => title.setAttribute('style', '');
  await dragTitle({ clientX: 20, clientY: 2000 });
  expect(title.getAttribute('style')).toBe('');
  expect((button('aiArtifact.slides.undo') as HTMLButtonElement).disabled).toBe(true);
  await done();
  expect(aiArtifactService.update).not.toHaveBeenCalled();
});

it('changes the size from one px on, and not by a mere click on a handle', async () => {
  await open();
  const title = pageOf(0).querySelector('h1');
  title.parentElement.getBoundingClientRect = () => new DOMRect(0, 0, 390, 844);
  title.getBoundingClientRect = () => new DOMRect(10, 10, parseFloat(title.style.width) || 100, 40);
  press(title);
  const handle = document.querySelector('[data-handle="1,0"]');
  const at = { button: 0, pointerId: 1, clientX: 110, clientY: 30 };
  const pull = (by: number, pointerType = 'mouse') => {
    // jsdom has no pointer events of its own, and would drop the type.
    const event = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', clientX: number) => {
      const made = createEvent[type](handle, { ...at, clientX });
      Object.defineProperty(made, 'pointerType', { value: pointerType });
      fireEvent(handle, made);
    };
    event('pointerDown', 110);
    event('pointerMove', 110 + by);
    event('pointerUp', 110 + by);
  };
  pull(0);
  pull(-2, 'touch');
  expect(title.getAttribute('style')).toBeNull();
  pull(-1);
  expect(title.style.width).toBe('99px');
  await done();
  expect(saved()[0].html).toContain('width: 99px');
});

it('puts something new in the middle of what the window shows of the board', async () => {
  await open();
  const px = (value: string) => parseFloat(value) || 0;
  (pageOf(0).defaultView as any).HTMLElement.prototype.getBoundingClientRect = function rect(this: HTMLElement) {
    const { left, top, width, height } = this.style;
    return new DOMRect(px(left), px(top), px(width), px(height));
  };
  // Scrolled: only the lowest 244 px of the 844 are in the window.
  stage(0).getBoundingClientRect = () => new DOMRect(0, -600, 390, 844);
  fireEvent.click(button('aiArtifact.slides.addTable'));
  const { top, bottom } = pageOf(0).querySelector('table').getBoundingClientRect();
  expect((top + bottom) / 2).toBe(722);
});

it('opens the menu of a board beside it, so that its background is seen', async () => {
  await open();
  const field = menuItem(0, 'copy').closest('[data-slot=popover-content]').querySelector('input[type=color]');
  expect(field.closest('[data-side]').getAttribute('data-side')).toBe('right');
});

it('keeps the last board', async () => {
  await open();
  await choose(1, 'remove');
  expect((menuItem(0, 'remove') as HTMLButtonElement).disabled).toBe(true);
});

it('takes back only the last step, and leads to the board that it was made on', async () => {
  await open();
  press(pageOf(0).querySelector('h1'));
  fireEvent.keyDown(stage(0), { key: 'Delete' });
  press(pageOf(1).querySelector('h1'));
  fireEvent.keyDown(stage(1), { key: 'Delete' });
  press(pageOf(0).querySelector('section'));
  await undo();
  expect(onBoard).toHaveBeenLastCalledWith('b2');
  expect([pageOf(0), pageOf(1)].map(page => page.querySelector('h1')?.textContent)).toEqual([undefined, '둘']);
  fireEvent.keyDown(document.body, { key: 'z', metaKey: true });
  await load();
  expect(onBoard).toHaveBeenLastCalledWith('b1');
  expect(pageOf(0).querySelector('h1').textContent).toBe('하나');
  await done();
  expect(aiArtifactService.update).not.toHaveBeenCalled();
});

it('brings a removed board back to its place', async () => {
  await open();
  await choose(0, 'remove');
  expect(frames()).toHaveLength(1);
  await undo();
  expect(frames()).toHaveLength(2);
  await done();
  expect(aiArtifactService.update).not.toHaveBeenCalled();
});

it('changes the name and the size, and undoes the size from inside the menu', async () => {
  await open();
  const size = menuItem(0, 'sizes.a4');
  fireEvent.click(size);
  await load();
  fireEvent.keyDown(size, { key: 'z', ctrlKey: true });
  await load();
  expect(frames()[0].style.width).toBe('390px');
  fireEvent.click(size);
  await load();
  // The size that it has already is no step.
  fireEvent.click(size);
  await undo();
  expect(frames()[0].style.width).toBe('390px');
  fireEvent.click(size);
  await load();
  fireEvent.keyDown(size, { key: 'Escape' });
  fireEvent.click(screen.getAllByRole('button', { name: 'aiArtifact.design.edit.rename' })[0]);
  const name = screen.getByLabelText('aiArtifact.design.edit.name');
  fireEvent.change(name, { target: { value: '최종안' } });
  fireEvent.keyDown(name, { key: 'Enter' });
  await done();
  const [{ html: text, ...facts }] = saved();
  expect(facts).toEqual({ id: 'b1', name: '최종안', width: 794, height: 1123 });
  expect(text).toContain('하나');
});

it('saves words that are typed on a board, and leaves its neighbours to the letter', async () => {
  await open();
  const title = pageOf(1).querySelector('h1');
  press(title, true);
  expect(title.isContentEditable || title.getAttribute('contenteditable')).toBe('true');
  title.textContent = '바꾼 제목';
  fireEvent.input(title);
  await done();
  expect(saved()[1].html).toContain('<h1>바꾼 제목</h1>');
  expect(saved()[0].html).toBe(readDesign(html).boards[0].html);
});

it('says why nobody can type into a drawn field, and saves nothing', async () => {
  await open();
  const field = pageOf(1).querySelector('input');
  // Once is enough: the tools have no colour for its words.
  press(field);
  expect(screen.getByText('aiArtifact.design.edit.blocked.field')).toBeTruthy();
  press(pageOf(1).querySelector('h1'));
  expect(screen.queryByText('aiArtifact.design.edit.blocked.field')).toBeNull();
  press(field, true);
  expect(screen.getByText('aiArtifact.design.edit.blocked.field')).toBeTruthy();
  expect(pageOf(1).querySelector('[contenteditable]')).toBeNull();
  await done();
  expect(aiArtifactService.update).not.toHaveBeenCalled();
});

it('types over the words of a label without losing its field', async () => {
  await open();
  const label = pageOf(1).querySelector('label');
  press(label, true);
  const words = pageOf(1).querySelector('[contenteditable]');
  expect(words.textContent).toBe('이름');
  words.textContent = '성함';
  fireEvent.input(words);
  await done();
  expect(saved()[1].html).toContain('<label>성함<input value="홍"></label>');
});

it('gives the colour to the one cell that is marked, and to the caption alone', async () => {
  await open();
  const paint = () => fireEvent.change(screen.getByLabelText('aiArtifact.slides.color'), { target: { value: '#ff0000' } });
  press(pageOf(1).querySelector('td'));
  paint();
  press(pageOf(1).querySelector('caption'));
  paint();
  await done();
  const { body } = new DOMParser().parseFromString(saved()[1].html, 'text/html');
  expect(Array.from(body.querySelectorAll<HTMLElement>('caption, td')).map(cell => cell.style.color)).toEqual([
    'rgb(255, 0, 0)',
    'rgb(255, 0, 0)',
    '',
  ]);
});

it('changes what the rules of the board call important', async () => {
  const rules = '<style>#b1{background:#fff!important}#b1 p{color:red!important}#b1 p b{color:blue ! important}</style>';
  await open(board('b1', '가안', `${rules}<p>글 <b>굵게</b></p>`));
  const words = pageOf(0).querySelector('p');
  press(words);
  fireEvent.change(screen.getByLabelText('aiArtifact.slides.color'), { target: { value: '#00ff00' } });
  const colorOf = (item: Element) => pageOf(0).defaultView.getComputedStyle(item).color;
  expect([words, words.querySelector('b')].map(colorOf)).toEqual(['rgb(0, 255, 0)', 'rgb(0, 255, 0)']);
  const field = menuItem(0, 'copy').closest('[data-slot=popover-content]').querySelector('input[type=color]');
  fireEvent.change(field, { target: { value: '#000080' } });
  await load();
  const section = pageOf(0).querySelector('section');
  expect(pageOf(0).defaultView.getComputedStyle(section).backgroundColor).toBe('rgb(0, 0, 128)');
});

it('shows the font of the words, not of the box around them', async () => {
  const words = '<p style="font-family: Jua"><span style="font-family: Gaegu">글</span></p>';
  await open(board('b1', '가안', words));
  press(pageOf(0).querySelector('span'));
  const field = screen.getByLabelText('aiArtifact.design.edit.font') as HTMLSelectElement;
  expect(field.value).toBe('Gaegu');
  fireEvent.change(field, { target: { value: 'Jua' } });
  await done();
  expect(saved()[0].html).toContain('<span style="font-family: inherit;">');
});

it('lets the words of a board run nothing', async () => {
  await open();
  expect(boards()).toHaveLength(2);
  for (const frame of frames()) expect(frame.getAttribute('sandbox')).toBe('allow-same-origin');
});
