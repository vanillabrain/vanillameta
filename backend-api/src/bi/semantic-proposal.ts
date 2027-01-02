import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'crypto';
import { metricColumns, metricCondition } from './metric-condition';
import { metricFields } from './metric-expression';
import { compileMetricWidget } from './structured-widget';
import {
  BusinessBasis,
  businessProfile,
  sliceBusinessBasis,
  businessExecutionIdentity,
  normalizeBusinessBasis,
} from './semantic-business-basis';

const fail = () => {
  throw new BadRequestException('지표·분류·차트 제안을 확인해 주세요.');
};
export function shape(value: any, allowed: string[], required = allowed) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(k => !allowed.includes(k)) ||
    required.some(k => !Object.prototype.hasOwnProperty.call(value, k))
  )
    fail();
}
function text(value: any, limit: number, empty = false) {
  if (typeof value !== 'string' || value.length > limit || (!empty && !value.trim())) fail();
  return value.trim();
}
function key(value: any) {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value)) fail();
  return value;
}
function list(value: any, empty = false): any[] {
  if (!Array.isArray(value) || value.length > 6 || (!empty && !value.length)) fail();
  const keys = value.map(v => key(v?.key));
  if (new Set(keys).size !== keys.length) fail();
  return value;
}
const canonical = (value: any): any =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === 'object'
    ? Object.fromEntries(
        Object.keys(value)
          .sort()
          .map(k => [k, canonical(value[k])]),
      )
    : value;
export const semanticDigest = (value: any) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
/**
 * A new ratio whose numerator and denominator are the same column is pinned at 1 (100%) and shows the same
 * value for every group. Only new definitions pass through here: saved metrics are read as stored (no read
 * repair) and a reuse of one keeps its existing arithmetic.
 */
export function assertNewRatio(aggregation: string, column: string, denominatorColumn?: string) {
  if (aggregation === 'RATIO_SUM' && column === denominatorColumn)
    throw new BadRequestException(
      '같은 열끼리 나눈 비율은 항상 1(100%)로 고정되어 의미가 없습니다. 분모로 다른 숫자 열을 선택해 주세요.',
    );
}
export function proposalBusinessColumns(value: any): string[] {
  return [
    ...new Set<string>([
      ...(Array.isArray(value?.measures)
        ? value.measures.flatMap(measure =>
            measure?.reuse ? [] : metricColumns(measure?.definition ?? {}),
          )
        : []),
      ...(Array.isArray(value?.dimensions)
        ? value.dimensions
            .map(dimension => dimension?.column)
            .filter(column => typeof column === 'string')
        : []),
    ]),
  ];
}
export function normalizeMetric(
  value: any,
  profile: any,
  basisOrAllowSavedFormula: BusinessBasis | boolean = value?.businessBasis,
  allowSavedFormula = false,
) {
  const basis =
    typeof basisOrAllowSavedFormula === 'boolean' ? value?.businessBasis : basisOrAllowSavedFormula;
  const savedFormula =
    typeof basisOrAllowSavedFormula === 'boolean' ? basisOrAllowSavedFormula : allowSavedFormula;
  // Pinned operands are admitted only for persisted, authorized catalog entries.
  if (value?.aggregation === 'FORMULA' && !savedFormula) fail();
  const base = ['label', 'aggregation', 'column', 'unit', 'decimalPlaces', 'numberNotation'];
  const extra =
    value?.aggregation === 'FORMULA'
      ? ['formula']
      : value?.aggregation === 'RATIO_SUM'
      ? ['denominatorColumn', 'scale']
      : value?.aggregation === 'WEIGHTED_AVG'
      ? ['weightColumn']
      : [];
  shape(value, [...base, ...extra, 'where', 'businessBasis'], [...base, ...extra]);
  if (
    !Number.isInteger(value.decimalPlaces) ||
    value.decimalPlaces < 0 ||
    value.decimalPlaces > 6 ||
    !['plain', 'compact'].includes(value.numberNotation)
  )
    fail();
  if (value.aggregation === 'COUNT' && value.column !== '*') fail();
  const usedBasis = basis ? sliceBusinessBasis(basis, metricColumns(value)) : undefined;
  const fields = metricFields(value, profile, usedBasis);
  if (
    value.businessBasis !== undefined &&
    semanticDigest(value.businessBasis) !== semanticDigest(usedBasis)
  )
    fail();
  return {
    label: text(value.label, 100),
    aggregation: value.aggregation,
    ...fields,
    unit: text(value.unit, 12, true),
    decimalPlaces: value.decimalPlaces,
    numberNotation: value.numberNotation,
    ...(usedBasis ? { businessBasis: usedBasis } : {}),
  };
}
export function metricIdentity(definition: any, sourceId: number) {
  const calculation = { ...definition };
  delete calculation.label;
  delete calculation.decimalPlaces;
  delete calculation.numberNotation;
  delete calculation.businessBasis;
  const execution =
    businessExecutionIdentity(definition.businessBasis, metricColumns(definition)) ?? [];
  if (execution.length) calculation.businessMeaning = execution;
  return semanticDigest({ sourceId, tableName: 'uploaded_data', ...calculation });
}
export function dimensionDefinition(profile: any, column: any, basis?: BusinessBasis) {
  const used = basis ? sliceBusinessBasis(basis, [column.name]) : undefined;
  const execution = businessExecutionIdentity(used, [column.name]) ?? [];
  const effective = businessProfile(profile, used).columns.find(
    value => value.name === column.name,
  );
  return {
    id:
      'dim_' +
      semanticDigest({
        sourceId: profile.sourceId,
        column: column.name,
        ...(execution.length ? { businessMeaning: execution } : {}),
      }),
    definitionVersion: 1,
    column: column.name,
    type: column.type,
    label: effective?.label ?? column.name,
    ...(used ? { businessBasis: used } : {}),
  };
}
/** Invalid/inactive/foreign definitions are never candidates; no read repairs persisted rows. */
export function semanticCatalog(rows: any[], profile: any) {
  return rows
    .flatMap(row => {
      try {
        const d = JSON.parse(row.definition);
        if (
          row.useYn !== 'Y' ||
          row.databaseId !== profile.sourceId ||
          d.schemaVersion !== 1 ||
          d.sourceId !== profile.sourceId ||
          d.tableName !== 'uploaded_data' ||
          !Number.isSafeInteger(d.definitionVersion) ||
          d.definitionVersion < 1 ||
          !Number.isSafeInteger(row.id) ||
          row.id < 1
        )
          return [];
        const fields = { ...d };
        for (const k of ['schemaVersion', 'definitionVersion', 'sourceId', 'tableName'])
          delete fields[k];
        const definitionVersion = d.definitionVersion;
        const definition = normalizeMetric(fields, profile, true);
        return [
          {
            id: row.id,
            definitionVersion,
            definition,
            identity: metricIdentity(definition, profile.sourceId),
          },
        ];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.id - b.id);
}
export function compileSemanticProposal(
  input: any,
  profile: any,
  catalog: ReturnType<typeof semanticCatalog>,
) {
  if (Buffer.byteLength(JSON.stringify(input) ?? '') > 128 * 1024) fail();
  const rootFields = [
    'schemaVersion',
    'sourceId',
    'sourceRevision',
    'title',
    'measures',
    'dimensions',
    'blocks',
  ];
  shape(input, [...rootFields, 'businessBasis'], rootFields);
  const basis =
    input.businessBasis === undefined ? undefined : normalizeBusinessBasis(input.businessBasis);
  if (basis)
    sliceBusinessBasis(
      basis,
      profile.columns.map(column => column.name),
    );
  if (input.schemaVersion !== 1 || input.sourceId !== profile.sourceId || !profile.supported)
    fail();
  if (input.sourceRevision !== profile.dataVersion)
    throw new ConflictException('원본이 변경되었습니다. 다시 제안·미리보기해 주세요.');
  const aliases = new Map<string, string>();
  const definitions = new Map<string, any>();
  const measures: any[] = [],
    measurePlan: any[] = [];
  for (const measure of list(input.measures)) {
    const hasReuse = Object.prototype.hasOwnProperty.call(measure, 'reuse');
    shape(measure, hasReuse ? ['key', 'reuse'] : ['key', 'definition']);
    let definition: any, reference: any;
    if (measure.reuse) {
      shape(measure.reuse, ['metricId', 'definitionVersion']);
      reference = catalog.find(c => c.id === measure.reuse.metricId);
      if (!reference) fail();
      if (reference.definitionVersion !== measure.reuse.definitionVersion)
        throw new ConflictException('저장 지표가 변경되었습니다. 다시 미리보기해 주세요.');
      definition = reference.definition;
    } else {
      if (!basis && measure.definition?.businessBasis !== undefined) fail();
      definition = normalizeMetric(measure.definition, profile, basis);
      assertNewRatio(definition.aggregation, definition.column, definition.denominatorColumn);
    }
    const identity = metricIdentity(definition, profile.sourceId);
    const prior = measurePlan.find(
      m =>
        m.identity === identity &&
        semanticDigest(m.definition) === semanticDigest(definition) &&
        (!measure.reuse || m.metricId === reference.id),
    );
    if (prior) {
      aliases.set(measure.key, prior.key);
      continue;
    }
    reference ??= catalog.find(c => c.identity === identity);
    aliases.set(measure.key, measure.key);
    definitions.set(measure.key, definition);
    measures.push({
      key: measure.key,
      ...(measure.reuse
        ? { reuse: { metricId: reference.id, definitionVersion: reference.definitionVersion } }
        : { definition }),
    });
    measurePlan.push({
      key: measure.key,
      identity,
      action: reference ? 'reuse' : 'create',
      ...(reference
        ? { metricId: reference.id, definitionVersion: reference.definitionVersion }
        : {}),
      ...(definition.where ? { condition: metricCondition(definition) } : {}),
      definition,
    });
  }
  const dimensions = list(input.dimensions, true).map(d => {
    shape(d, ['key', 'column']);
    const column = profile.columns.find(c => c.name === d.column);
    if (!column) fail();
    return { key: d.key, column: column.name };
  });
  const dimensionPlan = dimensions.map(d => ({
    ...d,
    ...dimensionDefinition(
      profile,
      profile.columns.find(c => c.name === d.column),
      basis,
    ),
  }));
  const usedMeasures = new Set<string>(),
    usedDimensions = new Set<string>();
  const blocks = list(input.blocks).map(b => {
    shape(
      b,
      ['key', 'measureKey', 'dimensionKey', 'chart', 'timeGrain', 'title'],
      ['key', 'measureKey', 'chart', 'title'],
    );
    const measureKey = aliases.get(b.measureKey);
    if (!measureKey || !['number', 'bar', 'line'].includes(b.chart)) fail();
    const dimension = dimensions.find(d => d.key === b.dimensionKey);
    if (
      (b.chart === 'number' && b.dimensionKey !== undefined) ||
      (b.chart !== 'number' && !dimension) ||
      (b.timeGrain !== undefined &&
        (b.chart !== 'line' || !['week', 'month'].includes(b.timeGrain)))
    )
      fail();
    usedMeasures.add(measureKey);
    if (dimension) usedDimensions.add(dimension.key);
    return {
      key: b.key,
      measureKey,
      ...(dimension ? { dimensionKey: dimension.key } : {}),
      chart: b.chart,
      ...(b.timeGrain ? { timeGrain: b.timeGrain } : {}),
      title: text(b.title, 300),
    };
  });
  if (
    measures.some(m => !usedMeasures.has(m.key)) ||
    dimensions.some(d => !usedDimensions.has(d.key))
  )
    fail();
  const proposal = {
    schemaVersion: 1,
    sourceId: profile.sourceId,
    sourceRevision: profile.dataVersion,
    title: text(input.title, 300),
    measures,
    dimensions,
    blocks,
    ...(basis ? { businessBasis: basis } : {}),
  };
  const plan = { measures: measurePlan, dimensions: dimensionPlan };
  const draft = {
    ...(proposal.businessBasis ? { businessBasis: proposal.businessBasis } : {}),
    databaseId: profile.sourceId,
    title: proposal.title,
    explanation: '구조화 지표·분류 제안',
    widgets: blocks.map(b => ({
      ...compileMetricWidget(
        definitions.get(b.measureKey),
        profile,
        b.chart,
        dimensions.find(d => d.key === b.dimensionKey)?.column,
        b.title,
        basis,
      ).widget,
      ...(b.timeGrain ? { timeGrain: b.timeGrain } : {}),
    })),
  };
  return {
    proposal,
    plan,
    draft,
    previewDigest: semanticDigest({ proposal, plan }),
    categoryLimit: 500,
  };
}
