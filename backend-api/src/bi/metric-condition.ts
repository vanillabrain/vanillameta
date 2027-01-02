import { BadRequestException } from '@nestjs/common';
import { quoteColumn } from '../ai/dashboard-draft';
import { sqlTokens } from '../utils/column-name.util';
import { stringType } from './business-variable';
import { describeCondition } from './condition-note';

type Value = string | number | boolean;
/** Which rows a metric counts. Those without a value stay in an `except` and are left out of the others. */
export type MetricCondition =
  | { column: string; only: Value[] }
  | { column: string; except: Value[] }
  | { column: string; min?: number; max?: number };

export const CONDITION_LIMITS = { conditions: 3, values: 20, allValues: 30, valueLength: 100 };
/** One reading of a source takes the SQL of several metrics at a time. */
const MAX_SQL = 8000;

const refuse = (message: string): never => {
  throw new BadRequestException(message);
};
/** The columns that the SQL of a metric reads. Formulas name theirs in their operands. */
export function metricColumns(definition: any): string[] {
  return [
    ...new Set<string>(
      [
        // Only these name no column with their *: a file can have one called that.
        ['COUNT', 'FORMULA'].includes(definition?.aggregation) ? undefined : definition?.column,
        definition?.denominatorColumn,
        definition?.weightColumn,
        ...conditionColumns(definition?.where),
      ].filter(column => typeof column === 'string'),
    ),
  ];
}
export const conditionColumns = (where: any): any[] =>
  Array.isArray(where) ? where.map(condition => condition?.column) : [];

/** What the values of a column can be compared with. Dates, lists and the like with nothing. */
export function conditionKind(column: any): 'string' | 'number' | 'boolean' | undefined {
  if (column.temporal || column.nativeTemporal || column.businessType === 'date') return undefined;
  if (column.nativeNumeric ?? column.numeric) return 'number';
  if (/^BOOLEAN$/i.test(column.type)) return 'boolean';
  return stringType(column.type) ? 'string' : undefined;
}
/** Whether its numbers are amounts rather than codes. */
export const conditionRange = (column: any) =>
  conditionKind(column) === 'number' && !column.nonAdditive && column.businessType !== 'category';

/** Later readers split the SQL by these, also where it is quoted. */
export function usableValue(value: Value): boolean {
  if (typeof value !== 'string') return true;
  let depth = 0;
  for (const char of value) {
    if (char === '(') depth++;
    if (char === ')' && --depth < 0) return false;
  }
  return !depth && !/;|--|\/\*|\*\/|[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
}
const compare = (a: Value, b: Value) => (a < b ? -1 : a > b ? 1 : 0);
const number = (value: any) =>
  typeof value === 'number' && Math.abs(value) <= Number.MAX_SAFE_INTEGER;

/** One spelling for the same conditions, so that they are the same metric. `columns` has their business types. */
export function normalizeConditions(input: any, columns: any[]): MetricCondition[] {
  if (
    !Array.isArray(input) ||
    !input.length ||
    input.length > CONDITION_LIMITS.conditions ||
    new Set(conditionColumns(input)).size !== input.length
  )
    refuse('조건은 서로 다른 열로 1개에서 3개까지 걸 수 있습니다.');
  const where = input.map((condition): MetricCondition => {
    const keys = Object.keys(condition ?? {}).filter(key => key !== 'column');
    const kind = keys.length === 1 && ['only', 'except'].includes(keys[0]) ? keys[0] : undefined;
    if (!kind && (!keys.length || keys.some(key => !['min', 'max'].includes(key))))
      refuse('조건의 형식을 확인해 주세요.');
    const column = columns.find(({ name }) => name === condition.column);
    if (!column) refuse('조건에 쓸 열을 찾지 못했습니다.');
    const type = conditionKind(column);
    if (!type)
      refuse(
        `«${column.name}» 열에는 조건을 걸 수 없습니다. 문자, 숫자, 참·거짓 열을 선택해 주세요.`,
      );
    if (!kind) {
      if (!conditionRange(column))
        refuse(
          `«${column.name}» 열은 크기를 비교하는 조건에 쓸 수 없습니다. 값을 골라 조건을 걸어 주세요.`,
        );
      const { min, max } = condition;
      if (keys.some(key => !number(condition[key])) || (keys.length === 2 && min > max))
        refuse(`«${column.name}» 조건의 이상·이하 숫자를 확인해 주세요.`);
      return {
        column: column.name,
        ...(keys.includes('min') ? { min: min + 0 } : {}),
        ...(keys.includes('max') ? { max: max + 0 } : {}),
      };
    }
    const values: any = condition[kind];
    if (!Array.isArray(values) || !values.length || values.length > CONDITION_LIMITS.values)
      refuse(`«${column.name}» 조건의 값은 1개에서 20개까지 고를 수 있습니다.`);
    if (values.some(value => (type === 'number' ? !number(value) : typeof value !== type)))
      refuse(`«${column.name}» 조건의 값이 열의 형식과 맞지 않습니다.`);
    if (values.some(value => value.length > CONDITION_LIMITS.valueLength || !usableValue(value)))
      refuse(
        `«${column.name}» 조건에 쓸 수 없는 값이 있습니다. 100자를 넘거나 ;, --, /*, */, 짝이 안 맞는 괄호, 보이지 않는 제어 문자가 든 값은 쓸 수 없습니다.`,
      );
    const unique = [...new Set<Value>(type === 'number' ? values.map(v => v + 0) : values)];
    return { column: column.name, [kind]: unique.sort(compare) } as MetricCondition;
  });
  if (where.flatMap(conditionValues).length > CONDITION_LIMITS.allValues)
    refuse('조건의 값은 모두 합쳐 30개까지 고를 수 있습니다.');
  return where.sort((a, b) => compare(a.column, b.column));
}
export const conditionValues = (condition: any): Value[] =>
  condition.only ?? condition.except ?? [];

const literal = (value: Value) =>
  typeof value === 'string' ? `'${value.replace(/'/g, "''")}'` : String(value).toUpperCase();

/** No parenthesis follows a keyword: the checks of time charts do not take one. */
export function conditionSql(value: string, where: MetricCondition[]): string {
  const sql = where.reduceRight((inner, condition) => {
    const column = quoteColumn(condition.column);
    const equal = conditionValues(condition)
      .map(item => `${column} = ${literal(item)}`)
      .join(' OR ');
    if ('except' in condition) return `CASE WHEN ${equal} THEN NULL ELSE ${inner} END`;
    if ('only' in condition) return `CASE WHEN ${equal} THEN ${inner} END`;
    const range = [
      ...(condition.min === undefined ? [] : [`${column} >= ${condition.min}`]),
      ...(condition.max === undefined ? [] : [`${column} <= ${condition.max}`]),
    ].join(' AND ');
    return `CASE WHEN ${range} THEN ${inner} END`;
  }, value);
  if (sql.length > MAX_SQL) refuse('조건이 너무 깁니다. 값을 더 적게 골라 주세요.');
  return sql;
}

const TOKENS = sqlTokens(String.raw`\d+(?:\.\d+)?|\S`);
const LITERAL = String.raw`(?:'(?:''|[^'])*'|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|TRUE|FALSE)`;
const CHOSEN = new RegExp(
  String.raw`CASE WHEN ("(?:""|[^"])+") = ${LITERAL}(?: OR \1 = ${LITERAL})* THEN`,
  'g',
);
/** Whether SQL does more with a column than choose rows by its values, as `only` and `except` do. */
export const usedOutsideConditions = (sql: string, column: string) =>
  (sql.replace(CHOSEN, 'CASE WHEN THEN').match(TOKENS) ?? []).some(
    token =>
      token
        .replace(/^"([\s\S]*)"$/, '$1')
        .replace(/""/g, '"')
        .toLowerCase() === column.toLowerCase(),
  );

/** 이 or 가, by how the word ends. */
const withParticle = (word: string) => {
  const last = word.charCodeAt(word.length - 1) - 0xac00;
  return word + (last < 0 || last > 11171 ? '이(가)' : last % 28 ? '이' : '가');
};
const shown = (value: Value) =>
  value === true
    ? '참'
    : value === false
    ? '거짓'
    : typeof value === 'number'
    ? value.toLocaleString('en-US', { maximumFractionDigits: 20 })
    : value.trim() && value === value.trim()
    ? value
    : `'${value}'`;

/** 주문상태가 완료 · 금액이 100,000 이상 */
export function conditionText(
  where: MetricCondition[],
  labels: (column: string) => string | undefined = () => undefined,
): string {
  return where
    .map(condition => {
      const subject = withParticle(labels(condition.column) ?? condition.column);
      if ('only' in condition) return `${subject} ${condition.only.map(shown).join(' 또는 ')}`;
      if ('except' in condition)
        return `${subject} ${withParticle(condition.except.map(shown).join(', '))} 아닌 것`;
      return [
        subject,
        ...(condition.min === undefined ? [] : [`${shown(condition.min)} 이상`]),
        ...(condition.max === undefined ? [] : [`${shown(condition.max)} 이하`]),
      ].join(' ');
    })
    .join(' · ');
}
/** The condition of a definition in words, or nothing. */
export function metricCondition(
  definition: any,
  labels?: (column: string) => string | undefined,
): string | undefined {
  if (!definition?.where) return undefined;
  const declared = new Map<string, string>(
    (definition.businessBasis?.columns ?? []).map(({ column, label }) => [column, label]),
  );
  return conditionText(definition.where, name => {
    const label = declared.get(name);
    return label && label !== name ? label : labels?.(name);
  });
}
/** How a metric is called wherever its number is shown: 합계(금액) · 주문상태가 완료. A title can hold no more. */
export const metricLabel = (
  definition: any,
  labels?: (column: string) => string | undefined,
): string => describeCondition(definition.label, metricCondition(definition, labels));
