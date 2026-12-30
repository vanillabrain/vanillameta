import React from 'react';
import { act, cleanup, render, screen, waitForElementToBeRemoved } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ArtifactBody from './ArtifactBody';
import ArtifactMarkdown from './ArtifactMarkdown';
import MarkdownWorker from './markdown.worker?worker';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const draw = async (markdown: string) => {
  const { container } = render(<ArtifactMarkdown markdown={markdown} />);
  await waitForElementToBeRemoved(() => screen.queryByRole('status'));
  return container;
};

it('draws tables, nested lists, quotes, code and links', async () => {
  const page = await draw(
    '# Top\n\n| 지역 | 매출 |\n|---|--:|\n| 서울 | 10 |\n\n- a\n  - b\n\n> q\n\n```sql\nSELECT 1\n```\n\n[원본](https://example.com/d)',
  );

  expect(screen.getByRole('heading', { level: 2, name: 'Top' })).toBeTruthy();
  expect(screen.getByRole('cell', { name: '서울' })).toBeTruthy();
  expect(page.querySelector('ul ul li')?.textContent).toBe('b');
  expect(page.querySelector('blockquote')?.textContent).toContain('q');
  expect(page.querySelector('pre code')?.textContent).toBe('SELECT 1\n');
  const link = screen.getByRole('link', { name: '원본' });
  expect(link.getAttribute('href')).toBe('https://example.com/d');
  expect(link.getAttribute('rel')).toContain('noopener');
});

it('closes Korean bold after a bracket and does not strike out a range', async () => {
  const page = await draw('**매출(원)**은 10~20%에서 30~40%로');

  expect(page.querySelector('strong')?.textContent).toBe('매출(원)');
  expect(page.querySelector('del')).toBeNull();
  expect(page.textContent).toBe('매출(원)은 10~20%에서 30~40%로');
});

it('runs nothing and loads nothing that a teammate put in the text', async () => {
  const page = await draw(
    '<script>x()</script>\n\n<img src=x onerror=x()>\n\n[a](javascript:x())\n\n![pic](https://track.example/p.png)',
  );

  expect(page.querySelector('script, img')).toBeNull();
  expect(screen.getByText('a').getAttribute('href') ?? '').not.toContain('javascript');
  expect(screen.getByRole('link', { name: 'pic' })).toBeTruthy();
});

it('shows the text as written when the document takes too long to parse', async () => {
  vi.useFakeTimers();
  // The parser never answers.
  vi.spyOn(MarkdownWorker.prototype, 'postMessage').mockImplementation(() => undefined);
  const stopped = vi.spyOn(MarkdownWorker.prototype, 'terminate');
  render(<ArtifactBody artifact={{ kind: 'document', content: { markdown: '**a_**a_' } }} reader="member" />);

  await act(async () => void (await vi.advanceTimersByTimeAsync(19_000)));
  expect(screen.getByRole('status')).toBeTruthy();
  await act(async () => void (await vi.advanceTimersByTimeAsync(2_000)));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.getByText('**a_**a_')).toBeTruthy();
  expect(stopped).toHaveBeenCalled();
});

it.each([
  ['a text that is drawn', 'first'],
  ['a text that cannot be drawn', '>'.repeat(150) + ' first'],
])('keeps the newest text when the answer for %s comes late', async (_name, first) => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { postMessage } = MarkdownWorker.prototype;
  let answerFirst = () => undefined as void;
  vi.spyOn(MarkdownWorker.prototype, 'postMessage').mockImplementationOnce(function (this: Worker, text: string) {
    answerFirst = () => postMessage.call(this, text);
  });
  const body = (markdown: string) => <ArtifactBody artifact={{ kind: 'document', content: { markdown } }} reader="member" />;
  const { rerender } = render(body(first));
  rerender(body('second'));
  await screen.findByText('second', { selector: 'p' });

  await act(async () => answerFirst());

  expect(screen.getByText('second', { selector: 'p' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('draws the pictures of the artifact itself, and only links to others', async () => {
  const [known, gone] = ['0123456789abcdef', 'ffffffffffffffff'];
  const markdown = `![로고](vm-image:${known}) ![없음](vm-image:${gone}) ![밖](https://example.com/a.png)`;
  const url = 'data:image/png;base64,AAAA';
  const { container } = render(
    <ArtifactBody artifact={{ kind: 'document', content: { markdown }, images: { [known]: url } }} reader="member" />,
  );
  await waitForElementToBeRemoved(() => screen.queryByRole('status'));
  expect(Array.from(container.querySelectorAll('img'), image => [image.alt, image.getAttribute('src')])).toEqual([
    ['로고', url],
  ]);
  expect(screen.getByText('없음').closest('a')).toBeNull();
  expect(screen.getByRole('link', { name: '밖' }).getAttribute('href')).toBe('https://example.com/a.png');
});
