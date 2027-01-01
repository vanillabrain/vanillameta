import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ArtifactLibrary from './ArtifactLibrary';
vi.mock('react-i18next', async () => {
  const ko = (await import('@/i18n/locales/ko')).default;
  return {
    useTranslation: () => ({
      t: (key: string, values: Record<string, string | number> = {}) => {
        const [group, name] = key.split('.');
        const text = (Object.entries(ko[group as keyof typeof ko]).find(([entry]) => entry === name)?.[1] as string) ?? key;
        return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? ''));
      },
    }),
  };
});
vi.mock('@/components/BoardItem', () => ({
  default: ({ data, kindLabel, studioHref, handleDeleteSelect, archiveAction, canEdit, canDelete }: any) => (
    <li data-testid="artifact-row" data-can-edit={String(canEdit)} data-can-delete={String(canDelete)}>
      <a href={'/dashboard/' + data.id}>{data.title}</a>
      <span>{kindLabel}</span>
      {studioHref && <a href={studioHref}>{data.title} Studio</a>}
      {archiveAction && (
        <button disabled={archiveAction.disabled} onClick={archiveAction.onClick}>
          {data.title} {archiveAction.label}
        </button>
      )}
      <button onClick={() => handleDeleteSelect(data.id, data.title)}>{data.title} 삭제</button>
    </li>
  ),
}));
afterEach(cleanup);
const items = [
  { id: 1, title: 'Alpha 매출', updatedAt: '2026-10-01', analysisDefinition: '{}' },
  { id: 2, title: 'Beta 매출', updatedAt: '2026-10-03' },
  { id: 3, title: 'Gamma 환불', updatedAt: '2026-10-02', analysisDefinition: '{}' },
];
const show = (rows = items, onDelete = vi.fn()) =>
  render(
    <MemoryRouter>
      <ArtifactLibrary items={rows} onDelete={onDelete} />
    </MemoryRouter>,
  );
const atUrl = (url: string, children: React.ReactNode) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      {children}
      <LocationQuery />
    </MemoryRouter>,
  );
const titles = () => screen.getAllByTestId('artifact-row').map(row => row.querySelector('a')?.textContent);
it('combines normalized title search and type filters, preserves input order and existing links/actions', () => {
  const onDelete = vi.fn();
  show(items, onDelete);
  expect(titles()).toEqual(['Beta 매출', 'Gamma 환불', 'Alpha 매출']);
  fireEvent.change(screen.getByLabelText('아티팩트 제목 검색'), { target: { value: ' ＡＬＰＨＡ ' } });
  expect(titles()).toEqual(['Alpha 매출']);
  expect(screen.getByRole('link', { name: 'Alpha 매출 Studio' }).getAttribute('href')).toBe('/dashboard/1/studio');
  fireEvent.click(screen.getByRole('button', { name: 'Alpha 매출 삭제' }));
  expect(onDelete).toHaveBeenCalledWith(1, 'Alpha 매출');
  fireEvent.change(screen.getByLabelText('아티팩트 유형'), { target: { value: 'dashboard' } });
  expect(screen.queryByTestId('artifact-row')).toBeNull();
  expect(screen.getByText(/조건에 맞는 아티팩트가 없습니다/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '검색 조건 초기화' }));
  expect(document.activeElement).toBe(screen.getByLabelText('아티팩트 제목 검색'));
  expect(titles()).toEqual(['Beta 매출', 'Gamma 환불', 'Alpha 매출']);
  fireEvent.change(screen.getByLabelText('아티팩트 정렬'), { target: { value: 'title' } });
  expect(titles()).toEqual(['Alpha 매출', 'Beta 매출', 'Gamma 환불']);
  expect(items.map(item => item.id)).toEqual([1, 2, 3]);
});
it('returns to the first page after searching from page two and handles unmatched/cleared filters', () => {
  show(
    Array.from({ length: 12 }, (_, index) => ({
      id: index + 1,
      title: `Report ${String(index + 1).padStart(2, '0')}`,
      updatedAt: '2026-10-01',
    })),
  );
  fireEvent.click(screen.getByRole('link', { name: '2' }));
  expect(titles()).toEqual(['Report 11', 'Report 12']);
  fireEvent.change(screen.getByLabelText('아티팩트 제목 검색'), { target: { value: 'Report 01' } });
  expect(titles()).toEqual(['Report 01']);
  expect(screen.getByText('전체 12개 중 1개')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('아티팩트 제목 검색'), { target: { value: 'absent' } });
  expect(screen.queryByTestId('artifact-row')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '검색 조건 초기화' }));
  expect(titles()).toHaveLength(10);
  expect(titles()[0]).toBe('Report 01');
});
it('filters analyses and ordinary dashboards without fabricating Studio links', () => {
  show();
  fireEvent.change(screen.getByLabelText('아티팩트 유형'), { target: { value: 'analysis' } });
  expect(titles()).toEqual(['Gamma 환불', 'Alpha 매출']);
  fireEvent.change(screen.getByLabelText('아티팩트 유형'), { target: { value: 'dashboard' } });
  expect(titles()).toEqual(['Beta 매출']);
  expect(screen.queryByRole('link', { name: /Studio/ })).toBeNull();
});

it('preserves search/type/sort across library views and exposes optional archive actions only when enabled', () => {
  const onArchive = vi.fn();
  const onTabChange = vi.fn();
  const active = { ...items[0], library: { archived: false, version: 3 } };
  const archived = { ...active, library: { archived: true, version: 4 } };
  const props = { onDelete: vi.fn(), onArchive, onTabChange, canArchive: true };
  const view = render(
    <MemoryRouter>
      <ArtifactLibrary {...props} items={[active, items[1]]} view="active" />
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByLabelText('아티팩트 제목 검색'), { target: { value: 'Alpha' } });
  fireEvent.change(screen.getByLabelText('아티팩트 유형'), { target: { value: 'analysis' } });
  fireEvent.change(screen.getByLabelText('아티팩트 정렬'), { target: { value: 'title' } });
  fireEvent.click(screen.getByRole('button', { name: 'Alpha 매출 보관' }));
  expect(onArchive).toHaveBeenCalledWith(active);
  fireEvent.click(screen.getByRole('button', { name: '보관함' }));
  expect(onTabChange).toHaveBeenCalledWith('archived');
  view.rerender(
    <MemoryRouter>
      <ArtifactLibrary {...props} items={[archived]} view="archived" archiveDisabled />
    </MemoryRouter>,
  );
  expect((screen.getByLabelText('아티팩트 제목 검색') as HTMLInputElement).value).toBe('Alpha');
  expect((screen.getByLabelText('아티팩트 유형') as HTMLSelectElement).value).toBe('analysis');
  expect((screen.getByLabelText('아티팩트 정렬') as HTMLSelectElement).value).toBe('title');
  expect((screen.getByRole('button', { name: 'Alpha 매출 복원' }) as HTMLButtonElement).disabled).toBe(true);
  view.rerender(
    <MemoryRouter>
      <ArtifactLibrary {...props} items={[archived]} view="archived" canArchive={false} />
    </MemoryRouter>,
  );
  expect(screen.queryByRole('button', { name: 'Alpha 매출 복원' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Alpha 매출 Studio' })).toBeTruthy();
});

it('shows the filters from the second item on', () => {
  const { unmount } = show(items.slice(0, 1));
  expect(titles()).toEqual(['Alpha 매출']);
  expect(screen.queryByLabelText('아티팩트 제목 검색')).toBeNull();
  unmount();
  show(items.slice(0, 2));
  expect(screen.getByLabelText('아티팩트 제목 검색')).toBeTruthy();
});

it('shows the filters and archive note for an empty list only while a filter or the archive is in use', () => {
  const props = { items: [], onDelete: vi.fn(), onTabChange: vi.fn() };
  const view = render(
    <MemoryRouter>
      <ArtifactLibrary {...props} />
    </MemoryRouter>,
  );
  expect(screen.queryByLabelText('아티팩트 제목 검색')).toBeNull();
  expect(screen.queryByText(/보관하면 내 목록에서만/)).toBeNull();
  view.rerender(
    <MemoryRouter>
      <ArtifactLibrary {...props} view="archived" />
    </MemoryRouter>,
  );
  expect(screen.getByLabelText('아티팩트 제목 검색')).toBeTruthy();
  expect(screen.getByText(/보관하면 내 목록에서만/)).toBeTruthy();
});

it('tells a new account to start, an empty archive, and a filter without results apart', () => {
  const props = { onDelete: vi.fn(), onTabChange: vi.fn() };
  const view = render(
    <MemoryRouter>
      <ArtifactLibrary {...props} items={[]} />
    </MemoryRouter>,
  );
  expect(screen.getByText('아직 만든 아티팩트가 없습니다.')).toBeTruthy();
  view.rerender(
    <MemoryRouter>
      <ArtifactLibrary {...props} items={[]} view="archived" />
    </MemoryRouter>,
  );
  expect(screen.getByText('보관한 아티팩트가 없습니다.')).toBeTruthy();
  expect(screen.queryByText(/아직 만든/)).toBeNull();
  cleanup();
  render(
    <MemoryRouter initialEntries={['/dashboard?artifactQuery=absent']}>
      <ArtifactLibrary {...props} items={items} />
    </MemoryRouter>,
  );
  expect(screen.getByText(/조건에 맞는 아티팩트가 없습니다/)).toBeTruthy();
});

it('keeps the filters on an empty list when a filter is already set in the URL', () => {
  render(
    <MemoryRouter initialEntries={['/dashboard?artifactKind=file']}>
      <ArtifactLibrary items={[]} onDelete={vi.fn()} />
    </MemoryRouter>,
  );
  expect((screen.getByLabelText('아티팩트 유형') as HTMLSelectElement).value).toBe('file');
});

it('hides even provided stale rows on query failure while preserving filters and explicit reload', () => {
  const onReload = vi.fn();
  const props = { items, onDelete: vi.fn(), onTabChange: vi.fn(), onReload };
  const view = render(
    <MemoryRouter>
      <ArtifactLibrary {...props} />
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByLabelText('아티팩트 제목 검색'), { target: { value: 'Alpha' } });
  view.rerender(
    <MemoryRouter>
      <ArtifactLibrary {...props} listError />
    </MemoryRouter>,
  );
  expect(screen.queryByTestId('artifact-row')).toBeNull();
  expect((screen.getByLabelText('아티팩트 제목 검색') as HTMLInputElement).value).toBe('Alpha');
  fireEvent.click(screen.getByRole('button', { name: '목록 다시 읽기' }));
  expect(onReload).toHaveBeenCalledOnce();
});

function LocationQuery() {
  return <output data-testid="library-url">{useLocation().search}</output>;
}

it('restores display and filters from the URL and keeps unrelated parameters when switching or resetting', () => {
  render(
    <MemoryRouter
      initialEntries={[
        '/dashboard?artifactDisplay=grid&artifactQuery=Alpha&artifactKind=analysis&artifactSort=title&aiSourceId=32',
      ]}
    >
      <ArtifactLibrary items={items} onDelete={vi.fn()} />
      <LocationQuery />
    </MemoryRouter>,
  );
  expect(screen.getByRole('button', { name: '그리드' }).getAttribute('aria-pressed')).toBe('true');
  expect(titles()).toEqual(['Alpha 매출']);
  fireEvent.click(screen.getByRole('button', { name: '목록', exact: true }));
  expect(screen.getByRole('list', { name: '아티팩트 목록' })).toBeTruthy();
  expect(titles()).toEqual(['Alpha 매출']);
  expect(screen.getByTestId('library-url').textContent).toContain('aiSourceId=32');
  fireEvent.click(screen.getByRole('button', { name: '그리드' }));
  fireEvent.click(screen.getByRole('button', { name: '검색 조건 초기화' }));
  expect(titles()).toEqual(['Beta 매출', 'Gamma 환불', 'Alpha 매출']);
  const params = new URLSearchParams(screen.getByTestId('library-url').textContent ?? '');
  expect(params.get('artifactDisplay')).toBe('grid');
  expect(params.get('aiSourceId')).toBe('32');
  expect(params.has('artifactQuery')).toBe(false);
});

it('merges Google documents and file artifacts into the same search, filters, and grid', () => {
  const documents = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      provider: 'google' as const,
      title: 'Alpha Google notes',
      sourceUrl: 'https://docs.google.com/document/d/abcdefghijklmnopqrstuvwxyz/edit',
      currentVersion: 2,
      connected: true,
      updatedAt: '2026-10-04T00:00:00.000Z',
    },
  ];
  const files = [
    {
      id: '22222222-2222-4222-8222-222222222222',
      kind: 'pdf' as const,
      title: 'Alpha contract',
      headVersion: 3,
      revision: 4,
      size: 1024,
      mimeType: 'application/pdf',
      updatedAt: '2026-10-05T00:00:00.000Z',
      shareActive: true,
      safePreview: true,
    },
  ];
  render(
    <MemoryRouter initialEntries={['/dashboard?artifactQuery=alpha&artifactDisplay=grid']}>
      <ArtifactLibrary items={items} documents={documents} files={files} onDelete={vi.fn()} />
    </MemoryRouter>,
  );
  expect(screen.getByRole('link', { name: 'Alpha Google notes' }).getAttribute('href')).toMatch(
    /^\/documents\/11111111-1111-4111-8111-111111111111/,
  );
  expect(screen.getByRole('link', { name: 'Alpha contract' }).getAttribute('href')).toMatch(
    /^\/artifacts\/files\/22222222-2222-4222-8222-222222222222/,
  );
  fireEvent.change(screen.getByLabelText('아티팩트 유형'), { target: { value: 'file' } });
  expect(screen.getByRole('link', { name: 'Alpha contract' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Alpha Google notes' })).toBeNull();
  expect(screen.getByText('전체 5개 중 1개')).toBeTruthy();
});

it('labels linked documents by their provider', () => {
  const documents = [
    {
      id: '33333333-3333-4333-8333-333333333333',
      provider: 'microsoft' as const,
      title: 'Plan in OneDrive',
      sourceUrl: 'https://onedrive.live.com/?id=plan',
      currentVersion: 1,
      connected: false,
      updatedAt: '2026-10-06T00:00:00.000Z',
    },
    {
      id: '44444444-4444-4444-8444-444444444444',
      provider: 'google' as const,
      title: 'Plan in Docs',
      sourceUrl: 'https://docs.google.com/document/d/abcdefghijklmnopqrstuvwxyz/edit',
      currentVersion: 2,
      connected: true,
      updatedAt: '2026-10-05T00:00:00.000Z',
    },
  ];
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <ArtifactLibrary items={[]} documents={documents} onDelete={vi.fn()} />
    </MemoryRouter>,
  );
  const rowText = (title: string) => screen.getByRole('link', { name: title }).closest('li')?.textContent ?? '';
  expect(rowText('Plan in OneDrive')).toMatch(/Microsoft 365 · /);
  expect(rowText('Plan in Docs')).toMatch(/Google Docs · /);
});

it('reopens a matching owner AI artifact with the current hub search and keeps it out of archive views', () => {
  const aiArtifact = {
    id: '33333333-3333-4333-8333-333333333333',
    kind: 'document' as const,
    title: 'Alpha briefing',
    revision: 4,
    updatedAt: '2026-10-06T00:00:00.000Z',
  };
  const view = render(
    <MemoryRouter
      initialEntries={['/dashboard?artifactQuery=alpha&artifactKind=ai&artifactDisplay=grid&artifactSort=title']}
    >
      <ArtifactLibrary items={items} aiArtifacts={{ items: [aiArtifact], unknown: 0 }} onDelete={vi.fn()} />
    </MemoryRouter>,
  );
  const link = screen.getByRole('link', { name: 'Alpha briefing' });
  expect(link.getAttribute('href')).toMatch(/^\/ai-artifacts\/33333333-3333-4333-8333-333333333333\?/);
  expect(link.closest('li')?.textContent).toMatch(/문서 · /);
  expect(screen.queryByText(/버전|내 문서/)).toBeNull();
  const returned = new URLSearchParams(link.getAttribute('href')?.split('?')[1]);
  expect(JSON.parse(returned.get('artifactReturn') ?? '{}')).toMatchObject({
    query: 'alpha',
    kind: 'ai',
    display: 'grid',
    sort: 'title',
  });
  view.rerender(
    <MemoryRouter initialEntries={['/dashboard?artifactKind=ai']}>
      <ArtifactLibrary items={items} aiArtifacts={{ items: [aiArtifact], unknown: 0 }} view="archived" onDelete={vi.fn()} />
    </MemoryRouter>,
  );
  expect(screen.queryByRole('link', { name: 'Alpha briefing' })).toBeNull();
});

it('shows received reports and deliveries as read-only shared rows', () => {
  const onDelete = vi.fn();
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <ArtifactLibrary
        items={[]}
        scope="shared"
        deliveries={[{ dashboardId: 9, title: '공유 대시보드', version: 2 }]}
        reports={[
          {
            kind: 'report',
            id: '12345678-1234-4234-8234-123456789abc',
            title: '공유 보고서',
            ownership: 'received',
            version: 3,
            updatedAt: '2026-10-30',
          },
        ]}
        onDelete={onDelete}
      />
    </MemoryRouter>,
  );
  expect(screen.getByRole('link', { name: '공유 대시보드' }).getAttribute('href')).toBe('/dashboard/9');
  expect(screen.getByRole('link', { name: '공유 보고서' }).getAttribute('href')).toBe(
    '/reports/12345678-1234-4234-8234-123456789abc/read',
  );
  expect(screen.getByText('대시보드 · 공유받음')).toBeTruthy();
  expect(screen.getByText(/^보고서 · 공유받음 ·$/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /삭제/ })).toBeNull();
  expect(onDelete).not.toHaveBeenCalled();
});

it('passes each dashboard card the rights the server reported for it', () => {
  show([
    { id: 1, title: 'Mine', updatedAt: '2026-10-02', access: { owned: true, edit: true, publish: true } },
    { id: 2, title: 'Shared', updatedAt: '2026-10-01', access: { owned: false, edit: false, publish: false } },
    { id: 3, title: 'Granted', updatedAt: '2026-09-30', access: { owned: false, edit: true, publish: false } },
  ] as any);
  expect(screen.getAllByTestId('artifact-row').map(row => [row.dataset.canEdit, row.dataset.canDelete])).toEqual([
    ['true', 'true'],
    ['false', 'false'],
    ['true', 'false'],
  ]);
});

it('says that nothing was shared, also when the archive was open before', () => {
  render(
    <MemoryRouter>
      <ArtifactLibrary items={[]} scope="shared" view="archived" onDelete={vi.fn()} />
    </MemoryRouter>,
  );
  expect(screen.getByText(/아직 공유받은 아티팩트가 없습니다/)).toBeTruthy();
});

it('says how many AI artifacts it could not show, and not that there are none', () => {
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <ArtifactLibrary items={[]} aiArtifacts={{ items: [], unknown: 2 }} onDelete={vi.fn()} />
    </MemoryRouter>,
  );
  expect(screen.getByText(/표시하지 못한 AI 아티팩트가 2개/)).toBeTruthy();
  expect(screen.queryByText(/아직 만든 아티팩트가 없습니다/)).toBeNull();
});

it('offers one group of three lists and marks the open one', () => {
  const onTabChange = vi.fn();
  const view = atUrl('/dashboard', <ArtifactLibrary items={items} onDelete={vi.fn()} onTabChange={onTabChange} />);
  const tabs = () =>
    Array.from(screen.getByRole('group', { name: '목록 범위' }).querySelectorAll('button')).map(tab => [
      tab.textContent,
      tab.getAttribute('aria-pressed'),
    ]);
  expect(tabs()).toEqual([
    ['내 아티팩트', 'true'],
    ['공유받음', 'false'],
    ['보관함', 'false'],
  ]);
  fireEvent.click(screen.getByRole('button', { name: '공유받음' }));
  expect(onTabChange).toHaveBeenLastCalledWith('shared');
  view.unmount();
  atUrl('/dashboard', <ArtifactLibrary items={[]} scope="shared" onDelete={vi.fn()} onTabChange={onTabChange} />);
  expect(tabs().map(([, pressed]) => pressed)).toEqual(['false', 'true', 'false']);
  fireEvent.click(screen.getByRole('button', { name: '내 아티팩트 보기' }));
  expect(onTabChange).toHaveBeenLastCalledWith('mine');
});

it('shows the count and the reset only while the list is narrowed', () => {
  show();
  expect(screen.queryByText(/전체 3개/)).toBeNull();
  expect(screen.queryByRole('button', { name: '검색 조건 초기화' })).toBeNull();
  fireEvent.change(screen.getByLabelText('아티팩트 정렬'), { target: { value: 'title' } });
  expect(screen.queryByRole('button', { name: '검색 조건 초기화' })).toBeNull();
  fireEvent.change(screen.getByLabelText('아티팩트 유형'), { target: { value: 'analysis' } });
  expect(screen.getByText('전체 3개 중 2개')).toBeTruthy();
  expect(screen.getByRole('button', { name: '검색 조건 초기화' })).toBeTruthy();
});

it('points an empty list to the next thing to do and keeps the list context', () => {
  atUrl('/dashboard?artifactDisplay=grid', <ArtifactLibrary items={[]} onDelete={vi.fn()} />);
  expect(screen.getByRole('link', { name: '새로 만들기' }).getAttribute('href')).toMatch(
    /^\/ai-artifacts\/new\?artifactReturn=/,
  );
});

it('marks a file that is shared and no other', () => {
  const file = {
    id: '22222222-2222-4222-8222-222222222222',
    kind: 'pdf' as const,
    title: 'Open file',
    headVersion: 3,
    revision: 4,
    size: 1024,
    mimeType: 'application/pdf',
    updatedAt: '2026-10-05T00:00:00.000Z',
    shareActive: true,
    safePreview: true,
  };
  const closed = { ...file, id: '22222222-2222-4222-8222-222222222223', title: 'Closed file', shareActive: false };
  atUrl('/dashboard', <ArtifactLibrary items={[]} files={[file, closed]} onDelete={vi.fn()} />);
  const rowOf = (title: string) => screen.getByRole('link', { name: title }).closest('li')?.textContent;
  expect(rowOf('Open file')).toContain('공유 중');
  expect(rowOf('Closed file')).not.toContain('공유 중');
  expect(rowOf('Closed file')).toContain('PDF 파일');
});
