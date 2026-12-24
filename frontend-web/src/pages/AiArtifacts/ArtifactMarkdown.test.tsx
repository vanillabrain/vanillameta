import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import ArtifactMarkdown from './ArtifactMarkdown';

afterEach(cleanup);
const draw = (markdown: string) => render(<ArtifactMarkdown markdown={markdown} />).container;

it('draws tables, nested lists, quotes, code and links', () => {
  const page = draw(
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

it('closes Korean bold after a bracket and does not strike out a range', () => {
  const page = draw('**매출(원)**은 10~20%에서 30~40%로');

  expect(page.querySelector('strong')?.textContent).toBe('매출(원)');
  expect(page.querySelector('del')).toBeNull();
  expect(page.textContent).toBe('매출(원)은 10~20%에서 30~40%로');
});

it('runs nothing and loads nothing that a teammate put in the text', () => {
  const page = draw(
    '<script>x()</script>\n\n<img src=x onerror=x()>\n\n[a](javascript:x())\n\n![pic](https://track.example/p.png)',
  );

  expect(page.querySelector('script, img')).toBeNull();
  expect(screen.getByText('a').getAttribute('href') ?? '').not.toContain('javascript');
  expect(screen.getByRole('link', { name: 'pic' })).toBeTruthy();
});
