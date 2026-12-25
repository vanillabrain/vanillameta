import { z } from 'zod';
import { CHART_TYPES } from './artifactDraft';

export const chartSchema = z.object({
  chartType: z.enum(CHART_TYPES),
  labels: z.array(z.string()),
  series: z.array(z.object({ name: z.string(), data: z.array(z.number()) })),
});

/** Fixed order, so a series keeps its colour. Neighbours stay apart for colour-blind readers; the table backs them up. */
export const COLORS = ['#4f46e5', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#2a78d6', '#e34948'];
const INK = '#182230';
const QUIET = '#667085';
export const LABELLED_BARS = 12;

export const amount = (value: unknown) => {
  const plain = String(value ?? '');
  // A number long enough for an exponent would read as 0 or as hundreds of digits.
  return typeof value === 'number' && !plain.includes('e')
    ? value.toLocaleString(undefined, { maximumFractionDigits: 20 })
    : plain;
};

const base = {
  color: COLORS,
  textStyle: { fontFamily: 'Pretendard, system-ui, sans-serif', color: INK },
};
const tooltip = {
  valueFormatter: amount,
  confine: true,
  borderColor: '#e4e7ec',
  textStyle: { color: INK, fontSize: 13 },
};
const legend = {
  type: 'scroll',
  top: 0,
  itemWidth: 10,
  itemHeight: 10,
  itemGap: 16,
  icon: 'roundRect',
  textStyle: { color: QUIET },
};

export function chartOption({ chartType, labels, series }: z.infer<typeof chartSchema>) {
  if (chartType === 'pie') {
    return {
      ...base,
      tooltip: {
        ...tooltip,
        trigger: 'item',
        // ECharts leaves out slices switched off in the legend. An element, because a string is read as HTML.
        formatter: ({ name, value, percent }: { name: string; value: number; percent: number }) => {
          const line = document.createElement('span');
          line.textContent = `${name}: ${amount(value)} (${percent}%)`;
          return line;
        },
      },
      legend: { ...legend, data: labels },
      series: [
        {
          name: series[0].name,
          type: 'pie',
          radius: '72%',
          top: 32,
          label: { formatter: '{b} {d}%', color: INK },
          itemStyle: { borderColor: '#fff', borderWidth: 2 },
          data: labels.map((name, index) => ({ name, value: series[0].data[index] })),
        },
      ],
    };
  }
  const bars = chartType === 'bar';
  const [only] = series.length === 1 ? series : [];
  return {
    ...base,
    tooltip: { ...tooltip, trigger: 'axis', axisPointer: { type: bars ? 'shadow' : 'line' } },
    ...(only ? {} : { legend: { ...legend, data: series.map(item => item.name) } }),
    grid: { left: 4, right: 16, top: 48, bottom: 4, containLabel: true },
    xAxis: {
      type: 'category',
      data: labels,
      boundaryGap: bars,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: '#d0d5dd' } },
      axisLabel: { color: QUIET, hideOverlap: true },
    },
    yAxis: {
      type: 'value',
      // One series needs no legend, so its name heads the axis.
      ...(only ? { name: only.name, nameTruncate: { maxWidth: 260 }, nameTextStyle: { color: QUIET, align: 'left' } } : {}),
      splitLine: { lineStyle: { color: '#eef0f3' } },
      axisLabel: { color: QUIET },
    },
    series: series.map(item => ({
      name: item.name,
      ...(bars
        ? {
            type: 'bar',
            barMaxWidth: 48,
            barGap: '8%',
            itemStyle: { borderRadius: [4, 4, 0, 0] },
            label: {
              show: !!only && labels.length <= LABELLED_BARS,
              position: 'top',
              color: INK,
              formatter: ({ value }: { value: unknown }) => amount(value),
            },
            labelLayout: { hideOverlap: true },
            data: item.data.map(value =>
              value < 0 ? { value, itemStyle: { borderRadius: [0, 0, 4, 4] }, label: { position: 'bottom' } } : value,
            ),
          }
        : {
            type: 'line',
            lineStyle: { width: 2 },
            symbol: 'circle',
            symbolSize: 8,
            itemStyle: { borderColor: '#fff', borderWidth: 2 },
            ...(chartType === 'area' ? { areaStyle: { opacity: 0.14 } } : {}),
            data: item.data,
          }),
    })),
  };
}
