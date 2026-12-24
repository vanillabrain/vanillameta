import { expect, it } from 'vitest';
import { chartOption } from './chartOption';

const sales = { name: 'Sales', data: [1200.5, -300] };
const refunds = { name: 'Refunds', data: [10, 20] };
const labels = ['Jan', 'Feb'];
type Bars = { label: { show: boolean; formatter: (at: { value: unknown }) => string }; data: unknown[] }[];

it('names a single series on the axis and writes its values on the bars', () => {
  const option = chartOption({ chartType: 'bar', labels, series: [sales] });
  const [bars] = option.series as unknown as Bars;

  expect(option.legend).toBeUndefined();
  expect(option).toMatchObject({ yAxis: { name: 'Sales' } });
  expect(bars.label.show).toBe(true);
  expect(bars.label.formatter({ value: 1200.5 })).toBe((1200.5).toLocaleString());
  expect(bars.data[1]).toMatchObject({ value: -300, label: { position: 'bottom' } });
});

it('names several series in a legend and leaves their values to the tooltip and the table', () => {
  const option = chartOption({ chartType: 'bar', labels, series: [sales, refunds] });

  expect(option.legend).toMatchObject({ data: ['Sales', 'Refunds'] });
  expect((option.series as unknown as Bars).map(item => item.label.show)).toEqual([false, false]);
});

it('gives the value and the share of a pie slice', () => {
  const option = chartOption({ chartType: 'pie', labels, series: [{ name: 'Sales', data: [1200, 3300] }] });

  expect(option.tooltip.valueFormatter(1200)).toBe(`${(1200).toLocaleString()} (26.67%)`);
});
