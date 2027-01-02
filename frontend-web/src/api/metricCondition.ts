type Value = string | number | boolean;
/** Which rows a metric counts, as its definition has it. */
export type MetricCondition =
  | { column: string; only: Value[] }
  | { column: string; except: Value[] }
  | { column: string; min?: number; max?: number };

/** A ratio, a weighted average and a formula take no condition. */
export const canHaveCondition = (aggregation: string) => !['RATIO_SUM', 'WEIGHTED_AVG', 'FORMULA'].includes(aggregation);

/** 이 or 가, by how the word ends. */
const withParticle = (word: string) => {
  const last = word.charCodeAt(word.length - 1) - 0xac00;
  return word + (last < 0 || last > 11171 ? '이(가)' : last % 28 ? '이' : '가');
};
export const valueText = (value: Value) => {
  if (typeof value === 'boolean') return value ? '참' : '거짓';
  if (typeof value === 'number') return value.toLocaleString('en-US', { maximumFractionDigits: 20 });
  return value.trim() && value === value.trim() ? value : `'${value}'`;
};

/**
 * The condition of a definition in words, or nothing. The server writes the same words in
 * backend-api/src/bi/metric-condition.ts: use its `condition` where an answer has one.
 */
export function metricCondition(
  definition: { where?: MetricCondition[]; businessBasis?: any } | null | undefined,
  labels: (column: string) => string | undefined = () => undefined,
): string | undefined {
  if (!definition?.where?.length) return undefined;
  const labelOf = (name: string) => {
    const declared = definition.businessBasis?.columns?.find(({ column }) => column === name)?.label;
    return (declared && declared !== name ? declared : labels(name)) ?? name;
  };
  return definition.where
    .map(condition => {
      const subject = withParticle(labelOf(condition.column));
      if ('only' in condition) return `${subject} ${condition.only.map(valueText).join(' 또는 ')}`;
      if ('except' in condition) return `${subject} ${withParticle(condition.except.map(valueText).join(', '))} 아닌 것`;
      return [
        subject,
        ...(condition.min === undefined ? [] : [`${valueText(condition.min)} 이상`]),
        ...(condition.max === undefined ? [] : [`${valueText(condition.max)} 이하`]),
      ].join(' ');
    })
    .join(' · ');
}

/** A name with the rows that it counts: 합계(금액) · 주문상태가 완료. Server labels have it already. */
export const withCondition = (label: string, condition?: string) => (condition ? `${label} · ${condition}` : label);

const GRAINS = { day: '일별', week: '주별', month: '월별' };
/** How a line groups its dates, where it says so. */
export const grainText = (grain: unknown): string | undefined => GRAINS[String(grain)];
