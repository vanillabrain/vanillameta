import { BadRequestException } from '@nestjs/common';
import { quoteColumn } from '../ai/dashboard-draft';
import { validateBusinessTimeZone } from '../ai/dashboard-date-range';
import { metricCondition, metricLabel } from './metric-condition';
import { metricExpression } from './metric-expression';
import {
  BusinessBasis,
  businessProfile,
  businessDimensionExpression,
  sliceBusinessBasis,
} from './semantic-business-basis';

/** Shared by saved-metric creation and transient semantic proposals; never writes. */
export const METRIC_PERIODS = ['day', 'week', 'month', 'quarter', 'year'] as const;
export type MetricPeriod = (typeof METRIC_PERIODS)[number];

/** How a page reads a metric: at most this many groups and the newest dates, where a widget starts at the oldest. */
export const METRIC_ROWS = 500;
export type MetricReading = { per?: MetricPeriod; timeZone: string };

/** Whether the groups of a date column are days or periods of points in time, which depend on a time zone. */
export const countsInZone = (
  column: { type: string; temporal?: boolean; businessType?: string },
  per?: MetricPeriod,
) =>
  !!column.temporal &&
  /^(TIMESTAMPTZ|TIMESTAMP WITH TIME ZONE)$/i.test(column.type) &&
  // Without a period such a column goes by day only where the source catalog declares it a date.
  (!!per || column.businessType === 'date');

export function compileMetricWidget(
  definition: any,
  profile: any,
  chart: any,
  dimensionName: any,
  title: string,
  dimensionBasis: BusinessBasis = profile.businessBasis,
  reading?: MetricReading,
) {
  const per = reading?.per;
  const expr = metricExpression(definition, profile);
  const effective = businessProfile(profile, dimensionBasis);
  if (!['number', 'bar', 'line'].includes(chart))
    throw new BadRequestException('차트를 선택해 주세요.');
  const dimension =
    chart === 'number' ? undefined : effective.columns.find(c => c.name === dimensionName);
  if (chart !== 'number' && !dimension) throw new BadRequestException('분류 컬럼을 선택해 주세요.');
  if (chart === 'line' && !dimension.temporal)
    throw new BadRequestException('추세 차트에는 날짜 컬럼이 필요합니다.');
  if (per && !dimension?.temporal)
    throw new BadRequestException('기간으로 묶으려면 날짜 컬럼이 필요합니다.');
  // In UTC the column itself says the same. Only a page is counted in the zone: a widget saves its SQL.
  const zoned = reading && reading.timeZone !== 'UTC' && dimension && countsInZone(dimension, per);
  const value = zoned
    ? `CAST((${quoteColumn(dimension.name)} AT TIME ZONE '${validateBusinessTimeZone(
        reading.timeZone,
      )}') AS DATE)`
    : dimension && businessDimensionExpression(profile, dimensionBasis, dimension.name);
  const group = per ? `strftime(date_trunc('${per}', ${value}), '%Y-%m-%d')` : value;
  const order = chart === 'line' ? (reading ? 'dimension DESC' : 'dimension') : 'value DESC';
  // One more than a page gets tells whether something was cut off.
  const limit = reading ? METRIC_ROWS + 1 : 500;
  const sql = `SELECT ${group ? `${group} AS dimension, ` : ''}${expr} AS value FROM source${
    group ? ` GROUP BY ${group} ORDER BY ${order} LIMIT ${limit}` : ''
  }`;
  return {
    dimension,
    widget: {
      title,
      description: metricLabel(definition),
      ...(definition.where ? { condition: metricCondition(definition) } : {}),
      type: chart === 'number' ? 'BOARD_NUMERIC' : chart === 'bar' ? 'CHART_COLUMN' : 'CHART_LINE',
      sql,
      valueField: 'value',
      ...(group ? { categoryField: 'dimension' } : {}),
      decimalPlaces: definition.decimalPlaces,
      suffix: definition.unit ? ' ' + definition.unit : '',
      numberNotation: definition.numberNotation === 'plain' ? 'full' : 'compact',
      ...(dimensionBasis && dimension
        ? { businessBasis: sliceBusinessBasis(dimensionBasis, [dimension.name]) }
        : {}),
    },
  };
}
