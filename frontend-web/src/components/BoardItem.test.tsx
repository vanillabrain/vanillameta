import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import BoardItem from './BoardItem';
import { friendlyDate } from './BoardRow';
import { artifactListNavigation } from '@/helpers/artifactNavigation';

vi.mock('react-i18next', async () => {
  const ko = (await import('@/i18n/locales/ko')).default;
  return {
    useTranslation: () => ({
      t: (key: string, values: Record<string, string | number> = {}) => {
        const text = key.startsWith('artifact.')
          ? Object.entries(ko.artifact).find(([name]) => name === key.slice(9))?.[1] ?? key
          : key;
        return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? ''));
      },
    }),
  };
});
afterEach(cleanup);

function Destination() {
  const location = useLocation();
  return <div data-testid="destination">{location.pathname + location.search}</div>;
}
const remove = vi.fn();
const renderItem = (id: string | number, studioHref?: string) =>
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <Routes>
        <Route
          path="/dashboard"
          element={
            <ul>
              <BoardItem
                data={{ id, title: 'Sample dashboard', updatedAt: '2026-10-15T00:00:00.000Z' }}
                handleDeleteSelect={remove}
                studioHref={studioHref}
              />
            </ul>
          }
        />
        <Route path="*" element={<Destination />} />
      </Routes>
    </MemoryRouter>,
  );

it('keeps the numeric dashboard id inside the row link path', () => {
  renderItem(1);
  expect(screen.getByRole('link').getAttribute('href')).toBe('/dashboard/1');
});

it('keeps string ids unchanged', () => {
  renderItem('widget-42');
  expect(screen.getByRole('link').getAttribute('href')).toBe('/dashboard/widget-42');
});

const openMenu = (title: string) => {
  const more = screen.getByRole('button', { name: `${title} · 더 보기` });
  more.focus();
  fireEvent.keyDown(more, { key: 'Enter' });
  return Array.from(screen.getByRole('menu').querySelectorAll('[role=menuitem]')).map(item => item.textContent);
};
const choose = (name: string) => fireEvent.click(screen.getByRole('menuitem', { name }));

it('opens Studio through the menu while the title still opens the view', async () => {
  renderItem(45, '/dashboard/45/studio');
  expect(screen.getByRole('link', { name: 'Sample dashboard' }).getAttribute('href')).toBe('/dashboard/45');
  expect(openMenu('Sample dashboard')).toEqual(['스튜디오 열기', '편집', '삭제']);
  expect(document.querySelector('a button, a a')).toBeNull();
  choose('스튜디오 열기');
  expect((await screen.findByTestId('destination')).textContent).toBe('/dashboard/45/studio');
});

it('keeps ordinary rows free of Studio links and preserves independent edit and delete actions', async () => {
  renderItem('widget-42');
  expect(openMenu('Sample dashboard')).toEqual(['편집', '삭제']);
  choose('삭제');
  expect(remove).toHaveBeenCalledWith('widget-42', 'Sample dashboard');
  expect(screen.queryByTestId('destination')).toBeNull();
  openMenu('Sample dashboard');
  choose('편집');
  expect((await screen.findByTestId('destination')).textContent).toContain(
    '/dashboard/modify?id=widget-42&title=Sample dashboard',
  );
});

it('keeps the row menu on a phone', () => {
  renderItem(45);
  const more = screen.getByRole('button', { name: 'Sample dashboard · 더 보기' });
  for (let element: HTMLElement | null = more; element; element = element.parentElement)
    expect(element.className).not.toMatch(/(^|\s)(max-\w+:)?hidden(\s|$)/);
});

it('archives and restores from the menu, and not while the action is blocked', () => {
  const onClick = vi.fn();
  const data = { id: 45, title: 'Analysis', updatedAt: '2026-10-15' };
  const row = (archiveAction: React.ComponentProps<typeof BoardItem>['archiveAction']) => (
    <MemoryRouter>
      <ul>
        <BoardItem data={data} handleDeleteSelect={remove} archiveAction={archiveAction} />
      </ul>
    </MemoryRouter>
  );
  const view = render(row({ label: '보관', onClick }));
  openMenu('Analysis');
  choose('보관');
  expect(onClick).toHaveBeenCalledOnce();
  view.rerender(row({ label: '복원', onClick, disabled: true }));
  openMenu('Analysis');
  choose('복원');
  expect(onClick).toHaveBeenCalledOnce();
  choose('삭제');
  expect(remove).toHaveBeenCalledWith(45, 'Analysis');
});

it('makes the whole grid card one link and keeps the way back to the grid', () => {
  render(
    <MemoryRouter initialEntries={['/dashboard?artifactDisplay=grid']}>
      <Routes>
        <Route
          path="/dashboard"
          element={
            <ul>
              <BoardItem
                data={{ id: 45, title: '실제 저장된 분석', updatedAt: '2026-10-29' }}
                display="grid"
                kindLabel="분석 대시보드"
                studioHref="/dashboard/45/studio"
                handleDeleteSelect={remove}
              />
            </ul>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
  const link = screen.getByRole('link');
  const detail = new URL(link.getAttribute('href') ?? '', 'https://vm.test');
  expect(link.className).toContain('after:inset-0');
  expect(detail.pathname).toBe('/dashboard/45');
  expect(artifactListNavigation(detail).listHref).toBe('/dashboard?artifactDisplay=grid');
  expect(screen.getByText(/분석 대시보드 ·$/)).toBeTruthy();
  openMenu('실제 저장된 분석');
  const studio = new URL(
    screen.getByRole('menuitem', { name: '스튜디오 열기' }).getAttribute('href') ?? '',
    'https://vm.test',
  );
  expect(studio.pathname).toBe('/dashboard/45/studio');
  expect(artifactListNavigation(studio).listHref).toBe('/dashboard?artifactDisplay=grid');
  expect(document.querySelector('a a, a button')).toBeNull();
});

it('has no menu for a reader who may not change anything', () => {
  render(
    <MemoryRouter>
      <ul>
        <BoardItem
          data={{ id: 45, title: 'Shared dashboard', updatedAt: '2026-10-15T00:00:00.000Z' }}
          handleDeleteSelect={remove}
          studioHref="/dashboard/45/studio"
          canEdit={false}
          canDelete={false}
        />
      </ul>
    </MemoryRouter>,
  );
  expect(screen.getByRole('link').getAttribute('href')).toBe('/45');
  expect(screen.queryByRole('button')).toBeNull();
});

it('says today, yesterday, the day, and the year only for a day long ago', () => {
  const now = new Date(2027, 0, 2, 12);
  const say = (date: Date | string) =>
    friendlyDate(
      typeof date === 'string' ? date : date.toISOString(),
      (key, values) => (values ? `${key} ${values.time}` : key),
      'ko',
      now,
    );
  expect(say(new Date(2027, 0, 2, 9, 5))).toMatch(/^artifact\.today .*9:05/);
  expect(say(new Date(2027, 0, 1, 23, 59))).toBe('artifact.yesterday');
  expect(say(new Date(2026, 11, 31))).toBe('12월 31일');
  expect(say(new Date(2026, 0, 5))).toBe('2026년 1월 5일');
  expect(say(new Date(2027, 0, 5))).toBe('1월 5일');
  expect(say('')).toBe('');
});
