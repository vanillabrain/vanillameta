import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { saveFile } from '../exportFile';
import { boardPng, FontMissing, pngProblem, TooLarge } from './boardPng';
import { cutOff } from './cutOff';
import DownloadDesign from './DownloadDesign';
import { openBoard } from './hiddenBoard';

vi.mock('../exportFile', async original => ({ ...(await original<object>()), saveFile: vi.fn() }));
vi.mock('./boardPng', async original => ({
  ...(await original<object>()),
  boardPng: vi.fn(),
  pngProblem: vi.fn(),
}));
vi.mock('./cutOff', () => ({ cutOff: vi.fn() }));
vi.mock('./hiddenBoard', () => ({ openBoard: vi.fn() }));

/** One red point, 8-bit RGB. */
const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'),
  letter => letter.charCodeAt(0),
);
const board = (id: string, name: string, width = 100, height = 200) =>
  `<section id="${id}" data-name="${name}" data-width="${width}" data-height="${height}"><p>글</p></section>`;
const THREE = [board('b1', 'A안'), board('b2', 'B안'), board('b3', 'A안')];
const closed = vi.fn();

beforeEach(async () => {
  await i18n.changeLanguage('ko');
  vi.mocked(openBoard).mockImplementation(async ({ id }) => {
    const page = document.implementation.createHTMLDocument(id);
    return { page, failed: [], close: closed };
  });
  vi.mocked(cutOff).mockReturnValue([]);
  vi.mocked(pngProblem).mockReturnValue(null);
  vi.mocked(boardPng).mockImplementation(async () => new Blob([PNG]));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function openDialog(boards = THREE, title = '봄 행사') {
  render(<DownloadDesign artifact={{ title, content: { html: boards.join('\n') } }} board="b2" />);
  fireEvent.click(screen.getByRole('button', { name: '내려받기' }));
  const dialog = screen.getByRole('dialog');
  await waitFor(() => expect(within(dialog).queryByText('잘리는 내용이 있는지 보는 중입니다.')).toBeNull());
  return dialog;
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const saved = async () => {
  await waitFor(() => expect(saveFile).toHaveBeenCalled());
  const [file, name] = vi.mocked(saveFile).mock.calls[0];
  return { name, bytes: new Uint8Array(await file.arrayBuffer()) };
};
const pdfPages = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes).match(/\/MediaBox\[[^\]]*\]/g);

it('takes every board as a zip of PNGs, twice as large, under names that differ', async () => {
  await openDialog();
  expect(screen.getAllByRole('checkbox').map(box => box.getAttribute('aria-checked'))).toEqual(['true', 'true', 'true']);
  press('PNG 받기');
  const { name, bytes } = await saved();
  expect(name).toBe('봄 행사.zip');
  const files = unzipSync(bytes);
  expect(Object.keys(files)).toEqual(['봄 행사 - A안@2x.png', '봄 행사 - B안@2x.png', '봄 행사 - A안 (2)@2x.png']);
  expect(Object.values(files)).toEqual([PNG, PNG, PNG]);
  expect(vi.mocked(boardPng).mock.calls.map(([page, scale]) => [page.title, scale])).toEqual([
    ['b1', 2],
    ['b2', 2],
    ['b3', 2],
  ]);
});

it('takes only the board that is looked at, in its own size', async () => {
  await openDialog();
  press('보고 있는 시안만 고르기');
  fireEvent.click(screen.getByRole('radio', { name: '1배' }));
  press('PNG 받기');
  expect(await saved()).toEqual({ name: '봄 행사 - B안.png', bytes: PNG });
  expect(boardPng).toHaveBeenCalledTimes(1);
  expect(vi.mocked(boardPng).mock.calls[0][1]).toBe(1);
});

it('makes one PDF with a page for each chosen board, without a print window', async () => {
  const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
  await openDialog();
  fireEvent.click(screen.getAllByRole('checkbox')[0]);
  press('PDF 받기');
  const { name, bytes } = await saved();
  expect(name).toBe('봄 행사.pdf');
  expect(pdfPages(bytes)).toEqual(['/MediaBox[0 0 75 150]', '/MediaBox[0 0 75 150]']);
  expect(print).not.toHaveBeenCalled();
});

it('puts a large board into a PDF at less than 2x, and says so', async () => {
  await openDialog([board('b1', 'A안', 8000, 8000)]);
  press('PDF 받기');
  expect((await saved()).name).toBe('봄 행사 - A안.pdf');
  expect(vi.mocked(boardPng).mock.calls[0][1]).toBe(1);
  expect(await screen.findByText('큰 시안은 2배보다 작게 담았습니다.')).toBeTruthy();
});

it('refuses more than one PDF can hold, before it makes anything', async () => {
  await openDialog(Array.from({ length: 7 }, (_, at) => board(`b${at}`, `${at}안`, 8000, 8000)));
  press('PDF 받기');
  expect((await screen.findByRole('alert')).textContent).toMatch(/PDF 하나에 담기에는 너무 큽니다/);
  expect(boardPng).not.toHaveBeenCalled();
  expect(saveFile).not.toHaveBeenCalled();
});

it.each([
  ['PNG 받기', new FontMissing(), /글꼴을 불러오지 못해 파일을 만들지 않았습니다/],
  ['PNG 받기', new TooLarge(), /이 크기로는 만들지 못했습니다. 1배로 받아 보세요/],
  ['PDF 받기', new TooLarge(), /시안이 너무 커서 이 브라우저에서 만들지 못했습니다/],
])('saves nothing when a board fails, and gives the reason: %s, %s', async (button, error, reason) => {
  await openDialog();
  const before = closed.mock.calls.length;
  vi.mocked(boardPng)
    .mockResolvedValueOnce(new Blob([PNG]))
    .mockRejectedValueOnce(error);
  press(button);
  expect((await screen.findByRole('alert')).textContent).toMatch(reason);
  expect(saveFile).not.toHaveBeenCalled();
  expect(closed.mock.calls.length - before).toBe(2);
  // The next try makes it, in new frames.
  press('PNG 받기');
  expect((await saved()).name).toBe('봄 행사.zip');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('warns which side of which board is cut off, and lets it be taken', async () => {
  vi.mocked(cutOff).mockImplementation(page => (page.title === 'b2' ? ['right', 'bottom'] : []));
  await openDialog();
  expect(screen.getByText("'B안'의 오른쪽, 아래쪽 내용이 잘립니다.")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'PNG 받기' }).disabled).toBe(false);
});

it('leaves out a board that this browser cannot draw, and says why', async () => {
  vi.mocked(pngProblem).mockImplementation(page => (page.title === 'b1' ? 'fields' : null));
  await openDialog(THREE.slice(0, 2));
  expect(screen.getByText(/체크칸 같은 입력칸이 그림에서 빠집니다/)).toBeTruthy();
  press('PNG 받기');
  expect((await saved()).name).toBe('봄 행사 - B안@2x.png');
});

it('saves nothing after the dialog was closed', async () => {
  await openDialog();
  let finish: (png: Blob) => void;
  vi.mocked(boardPng).mockImplementationOnce(() => new Promise(resolve => (finish = resolve)));
  press('PNG 받기');
  expect(await screen.findByText('만드는 중입니다. 3개 중 1번째')).toBeTruthy();
  press('닫기');
  await act(async () => finish(new Blob([PNG])));
  expect(saveFile).not.toHaveBeenCalled();
  expect(boardPng).toHaveBeenCalledTimes(1);
});

it('names a file without marks that show it in another order', async () => {
  await openDialog([board('b1', 'A\u202egnp.\u202c안')], '봄\u200f 행사');
  press('PNG 받기');
  expect((await saved()).name).toBe('봄 행사 - Agnp.안@2x.png');
});

it('says that a newer version stopped the work', async () => {
  const artifact = (html: string) => ({ title: '봄 행사', content: { html } });
  const { rerender } = render(<DownloadDesign artifact={artifact(THREE[0])} board="b1" />);
  fireEvent.click(screen.getByRole('button', { name: '내려받기' }));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'PNG 받기' }).disabled).toBe(false));
  vi.mocked(boardPng).mockImplementationOnce(() => new Promise(() => undefined));
  press('PNG 받기');
  rerender(<DownloadDesign artifact={artifact(THREE[1])} board="b2" />);
  expect((await screen.findByRole('alert')).textContent).toMatch(/새 버전이 들어와 만들기를 멈췄습니다/);
});

it.each([
  ['Safari', 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15', true],
  ['Chrome', 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', false],
  ['Firefox', 'Mozilla/5.0 (Macintosh; rv:140.0) Gecko/20100101 Firefox/140.0', false],
])('tells of thin borders at 2x in %s only when it draws them so', async (_name, agent, told) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
  await openDialog();
  const note = () => !!screen.queryByText('이 브라우저에서 2배로 받으면 가는 테두리가 화면보다 얇을 수 있습니다.');
  expect(note()).toBe(told);
  fireEvent.click(screen.getByRole('radio', { name: '1배' }));
  expect(note()).toBe(false);
  vi.restoreAllMocks();
});
