import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SnapshotView from './SnapshotView';
const calls = vi.hoisted(() => ({ widget: vi.fn(), trend: vi.fn() }));
vi.mock('@/widget/wrapper/WidgetViewer', () => ({
  default: (props: any) => {
    calls.widget(props);
    return <div>{props.title} 고정값</div>;
  },
}));
vi.mock('../Dashboard/Components/MetricTrend', () => ({
  default: (props: any) => {
    calls.trend(props);
    return <div>{props.title} 추세</div>;
  },
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it('renders captured numeric plus trend and category chart with no source identifiers or data fetch', () => {
  const numeric = {
    blockId: 'one',
    type: 'BOARD_NUMERIC',
    title: '요청 수',
    description: '집계',
    valueField: 'value',
    datas: [{ value: '10000000000000000' }],
    decimalPlaces: 0,
    trend: { column: 'ts', grain: 'day', points: [{ time: '2023-09-01', value: 10 }] },
  };
  const chart = {
    blockId: 'two',
    type: 'CHART_BAR',
    title: 'OS별',
    valueField: 'value',
    categoryField: 'os',
    datas: [{ os: 'Linux', value: 5 }],
  };
  render(
    <SnapshotView
      snapshot={{
        schemaVersion: 1,
        title: '고정 분석',
        capturedAt: '2026-10-15T00:00:00.000Z',
        scope: '전체 기간 · 필터 없음 · UTC',
        widgets: [numeric, chart],
        responsiveLayouts: {},
      }}
    />,
  );
  expect(screen.getByText('요청 수 추세')).toBeTruthy();
  expect(screen.getByText('OS별 고정값')).toBeTruthy();
  expect(calls.widget.mock.calls[0][0].dataSet).toEqual(numeric.datas);
  expect(calls.trend.mock.calls[0][0].trend).toEqual(numeric.trend);
  expect(calls.widget.mock.calls[0][0]).not.toHaveProperty('dataSetId');
  expect(calls.trend.mock.calls[0][0].onTimeSelect).toBeUndefined();
});

it('labels a reuse preview as unsaved without publication instructions', () => {
  render(
    <SnapshotView
      context="reuse"
      snapshot={{
        schemaVersion: 1,
        title: '복사본',
        capturedAt: '2026-10-15T00:00:00Z',
        scope: '새 소스',
        widgets: [],
        responsiveLayouts: {},
      }}
    />,
  );
  expect(screen.getByRole('region', { name: '복사본 미리보기' })).toBeTruthy();
  expect(screen.getByText(/저장 전 미리보기/)).toBeTruthy();
  expect(screen.queryByText(/재게시 후 반영/)).toBeNull();
});

it('keeps report table and aggregate summary presentations in a source-reuse preview', () => {
  render(
    <SnapshotView
      context="reuse"
      snapshot={{
        schemaVersion: 1,
        title: '복제 보고서',
        scope: '새 USD 소스',
        capturedAt: '2026-10-18',
        responsiveLayouts: {},
        widgets: [
          {
            blockId: 'table',
            type: 'CHART_BAR',
            presentation: 'table',
            title: '회사별 이익',
            valueField: 'value',
            categoryField: 'dimension',
            datas: [{ dimension: '회사', value: -6964.84 }],
            suffix: ' USD',
            decimalPlaces: 2,
          },
          {
            blockId: 'summary',
            type: 'BOARD_NUMERIC',
            presentation: 'summary',
            title: '이익 요약',
            valueField: 'value',
            datas: [{ value: -6964.84 }],
            suffix: ' USD',
            decimalPlaces: 2,
          },
        ],
      }}
    />,
  );
  expect(screen.getByRole('region', { name: '회사별 이익 집계 표' })).toBeTruthy();
  expect(screen.getByRole('note', { name: '이익 요약 집계 요약' })).toBeTruthy();
  expect(screen.getAllByText(/6,964.84 USD/).length).toBeGreaterThan(0);
  expect(calls.widget).not.toHaveBeenCalled();
  expect(calls.trend).not.toHaveBeenCalled();
});

it('says how a line groups its dates, and its condition when the description has none', () => {
  const line = { type: 'CHART_LINE', valueField: 'v', categoryField: 't', datas: [], timeGrain: 'week' };
  render(
    <SnapshotView
      snapshot={{
        schemaVersion: 1,
        title: '매출',
        capturedAt: '2027-01-02T00:00:00.000Z',
        scope: '전체 기간',
        widgets: [
          { ...line, blockId: 'a', title: 'A', description: '매출', condition: '주문상태가 완료' },
          { ...line, blockId: 'b', title: 'B', description: '매출 · 지점이 강남점', condition: '지점이 강남점' },
        ],
        responsiveLayouts: {},
      }}
    />,
  );
  expect(screen.getByText('주별 · 주문상태가 완료')).toBeTruthy();
  expect(screen.getByText('주별')).toBeTruthy();
});
