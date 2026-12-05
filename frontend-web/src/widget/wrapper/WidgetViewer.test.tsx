// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';
import { LoadingContext } from '@/contexts/LoadingContext';
import WidgetViewer from './WidgetViewer';

// The chart modules are real. Only the canvas renderer underneath them is replaced.
vi.mock('echarts-for-react', () => ({ default: () => <div data-testid="echart" /> }));

const loading = { showLoading: vi.fn(), hideLoading: vi.fn() } as any;
const rows = [{ region: 'a', amount: 1 }];
const goodOption = { xField: 'region', series: [{ field: 'amount' }] };

const tree = (option: unknown) => (
  <LoadingContext.Provider value={loading}>
    <WidgetViewer title="broken widget" widgetType="CHART_LINE" widgetOption={option} dataSet={rows} />
    <p>neighbour</p>
  </LoadingContext.Provider>
);

describe('WidgetViewer with a misconfigured widget', () => {
  beforeEach(() => {
    // React reports every caught render error to the console.
    vi.spyOn(console, 'error').mockImplementation(vi.fn());
    vi.spyOn(console, 'log').mockImplementation(vi.fn());
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it.each([
    ['without series', { xField: 'region' }],
    ['stored as a string', JSON.stringify(goodOption)],
  ])('keeps the error inside its own cell when the option is %s', async (_label, option) => {
    render(tree(option));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('broken widget')).toBeTruthy();
    expect(screen.getByText('neighbour')).toBeTruthy();
  });

  it('draws the chart again once the option is fixed', async () => {
    const view = render(tree({}));
    await screen.findByRole('alert');

    view.rerender(tree(goodOption));

    expect(await screen.findByTestId('echart')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
