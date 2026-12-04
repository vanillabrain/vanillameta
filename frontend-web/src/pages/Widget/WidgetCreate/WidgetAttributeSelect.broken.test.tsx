// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';
import { LayoutContext } from '@/contexts/LayoutContext';
import { LoadingContext } from '@/contexts/LoadingContext';
import WidgetAttributeSelect from './WidgetAttributeSelect';

vi.mock('echarts-for-react', () => ({ default: () => <div data-testid="echart" /> }));
vi.mock('react-alert', () => ({ useAlert: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/api/databaseService', () => ({
  default: {
    selectData: vi.fn().mockResolvedValue({
      data: {
        status: 'SUCCESS',
        data: { datas: [{ region: 'a', amount: 1 }], fields: [{ columnName: 'amount', columnType: 'NUMBER' }] },
      },
    }),
  },
}));

const widget = {
  id: 1,
  title: 'broken widget',
  componentType: 'CHART_LINE',
  datasetType: 'DATASET',
  datasetId: 1,
  option: {},
};

describe('editing a widget whose option has no series', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(vi.fn());
    vi.spyOn(console, 'log').mockImplementation(vi.fn());
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('keeps the editor on screen and reports both the preview and the settings panel', async () => {
    render(
      <LayoutContext.Provider value={{ fixLayout: vi.fn() } as any}>
        <LoadingContext.Provider value={{ showLoading: vi.fn(), hideLoading: vi.fn() } as any}>
          <WidgetAttributeSelect widgetOption={widget} saveWidgetInfo={vi.fn()} isModifyMode />
        </LoadingContext.Provider>
      </LayoutContext.Provider>,
    );

    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
    expect(document.querySelector('#widgetAttribute')).toBeTruthy();
  });
});
