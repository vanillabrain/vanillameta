import { BadRequestException } from '@nestjs/common';
import { quoteColumn } from '../ai/dashboard-draft';
import { conditionKind, conditionValues, MetricCondition } from './metric-condition';

/**
 * A model never sees the values of a file, so a condition of it has the words that the person used. Here they
 * become values, or a question to the person: a value that is only likely is never taken.
 */
export type ConditionChoice = {
  id: string;
  column: string;
  label: string;
  kind: 'only' | 'except';
  word: string;
  values: (string | number | boolean)[];
  selected: (string | number | boolean)[];
  measureKeys: string[];
};
type Query = (sql: string, bindings?: unknown[]) => Promise<{ datas: any[] }>;
type Column = { name: string; label: string; [field: string]: any };

/** Up to here people can choose from a list. */
const MAX_VALUES = 200;
/** What the screen offers of one column, and the columns it offers. */
const SHOWN_VALUES = 50;
const QUOTES = ['""', "''", '“”', '‘’', '「」', '«»', '``'];

const folded = (value: unknown) =>
  String(value).normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
/** The same in DuckDB, for columns with too many values to read. */
const foldedSql = (column: string) =>
  `lower(trim(regexp_replace(nfc_normalize(CAST(${quoteColumn(
    column,
  )} AS VARCHAR)), '[\\s\\p{Z}]+', ' ', 'g')))`;
const spellings = (value: unknown) =>
  value === true ? ['true', '참'] : value === false ? ['false', '거짓'] : [folded(value)];
const isWord = (value: unknown, word: unknown) =>
  typeof value === 'number'
    ? String(word).trim() !== '' && Number(String(word).replace(/,/g, '')) === value
    : spellings(value).includes(folded(word));
/** The same words, short enough for a question of 240 characters. */
const brief = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;
const isQuoted = (prompt: string, word: string) => {
  const text = prompt.normalize('NFC');
  return QUOTES.some(([open, close]) => text.includes(open + word.normalize('NFC') + close));
};

/** Whether the person said this word, and not only a longer one that ends with it: 미완료 is not 완료. */
function isSaid(said: string, word: string) {
  const text = folded(word);
  const joins = /^[\p{L}\p{N}]/u.test(text);
  // Particles and endings follow a Korean word without a space. After a Latin one or a number it goes on.
  const goesOn = /[a-z\d]$/.test(text);
  for (let at = said.indexOf(text); at >= 0; at = said.indexOf(text, at + 1)) {
    const isStart = !joins || !/[\p{L}\p{N}]$/u.test(said.slice(0, at));
    if (isStart && !(goesOn && /^[a-z\d]/.test(said.slice(at + text.length)))) return true;
  }
  return false;
}

/** DuckDB's decimals and whole numbers past the safe range come as text. */
const asValue = (value: any, column: Column) =>
  conditionKind(column) === 'number' ? Number(value) : value;
const valuesOf = async (column: Column, query: Query) => {
  const name = quoteColumn(column.name);
  const { datas } = await query(
    `SELECT DISTINCT ${name} AS value FROM uploaded_data WHERE ${name} IS NOT NULL ORDER BY value LIMIT ${
      MAX_VALUES + 1
    }`,
  );
  return datas.map(({ value }) => asValue(value, column));
};
/** The rows with one of these words in a column, or nothing where it can have none of them. */
const spelled = (column: Column, words: string[]) => {
  const isNumber = conditionKind(column) === 'number';
  const bindings: unknown[] = isNumber
    ? words
        .filter(word => word.trim())
        .map(word => Number(word.replace(/,/g, '')))
        .filter(Number.isFinite)
    : words.map(folded);
  return bindings.length
    ? {
        sql: `${isNumber ? quoteColumn(column.name) : foldedSql(column.name)} IN (${bindings
          .map(() => '?')
          .join(', ')})`,
        bindings,
      }
    : undefined;
};
const spelledAs = async (column: Column, words: string[], query: Query) => {
  const asked = spelled(column, words);
  if (!asked) return [];
  const { datas } = await query(
    `SELECT DISTINCT ${quoteColumn(column.name)} AS value FROM uploaded_data WHERE ${
      asked.sql
    } LIMIT ${MAX_VALUES}`,
    asked.bindings,
  );
  return datas.map(({ value }) => asValue(value, column));
};

/** Whether the person named this column, and not only one whose longer name has its name in it. */
function isNamed(prompt: string, column: Column, columns: Column[]) {
  const names = ({ name, label }: Column) => [folded(name), folded(label)];
  const own = names(column);
  let text = folded(prompt);
  for (const longer of columns.filter(other => other !== column).flatMap(names))
    if (own.some(name => longer.length > name.length && longer.includes(name)))
      text = text.split(longer).join(' ');
  return own.some(name => text.includes(name));
}

/** The columns with what people call them: as the source catalog says, or else as the file does. */
export const labelledColumns = (columns: any[], headers: ReadonlyMap<string, string>): any[] =>
  columns.map(column => ({
    ...column,
    label:
      column.label && column.label !== column.name
        ? column.label
        : headers.get(column.name) ?? column.name,
  }));

/**
 * `columns` are those of the source with their business types and the labels that people read. Where nobody can
 * choose from a list, `isQuotedExact` lets a person write "결제완료" to mean that value and no longer one.
 */
export async function matchConditions(input: {
  measures: { key: string; where: unknown }[];
  columns: Column[];
  prompt: string;
  query: Query;
  isQuotedExact?: boolean;
}): Promise<{ wheres: Map<string, any[]>; choices: ConditionChoice[]; question?: string }> {
  const { measures, columns, prompt, query } = input;
  const wheres = new Map<string, any[]>();
  const choices: ConditionChoice[] = [];
  const found = new Map<string, ReturnType<typeof valuesOf>>();
  const said = folded(prompt);
  const question = (text: string) => ({ wheres, choices: [], question: text });
  for (const { key, where } of measures) {
    if (!Array.isArray(where)) continue;
    const real: any[] = [];
    for (const condition of where) {
      const keys = Object.keys(condition ?? {}).filter(field => field !== 'column');
      const kind = keys.length === 1 && ['only', 'except'].includes(keys[0]) ? keys[0] : undefined;
      const column = columns.find(({ name }) => name === condition?.column);
      const words: string[] = Array.isArray(condition?.[kind]) ? condition[kind].map(String) : [];
      // The checks of a definition say what is wrong with any other.
      if (!column || !conditionKind(column) || !words.length) {
        real.push(condition);
        continue;
      }
      const spoken = `«${brief(words.join(', '), 50)}»`;
      const label = brief(column.label, 30);
      if (!found.has(column.name)) found.set(column.name, valuesOf(column, query));
      const values = await found.get(column.name);
      if (!values.length)
        return question(`«${label}» 열에는 값이 없어 ${spoken} 조건을 걸 수 없습니다.`);
      const isLong = values.length > MAX_VALUES;
      const known = isLong ? await spelledAs(column, words, query) : values;
      let isSure = true;
      let isFound = true;
      const selected = new Set<any>();
      for (const word of words) {
        const isMeant = input.isQuotedExact && isQuoted(prompt, word);
        const equal = known.filter(value => isWord(value, word));
        const exact = equal.filter(value => value === word);
        const meant = isMeant && exact.length ? exact : equal;
        const others = isLong
          ? []
          : known.filter(
              value =>
                typeof value === 'string' &&
                !equal.includes(value) &&
                folded(value).includes(folded(word)),
            );
        meant.forEach(value => selected.add(value));
        isFound &&= !!meant.length;
        isSure &&= isSaid(said, word) && meant.length === 1 && (isMeant || !others.length);
      }
      if (isLong && !isFound)
        return question(
          `«${label}» 열에서 ${spoken} 값을 찾지 못했습니다. 파일에 적힌 값 그대로 다시 적어 주세요.`,
        );
      // An amount that happens to be the same number is no other meaning of a code.
      const others = columns
        .filter(
          other =>
            other !== column &&
            (conditionKind(other) === 'string' ||
              (conditionKind(other) === 'number' && other.businessType === 'category')),
        )
        .flatMap(other => {
          const asked = spelled(other, words);
          return asked ? [{ other, ...asked }] : [];
        });
      if (others.length && !isNamed(prompt, column, columns)) {
        const { datas } = await query(
          `SELECT ${others
            .map(({ sql }, i) => `bool_or(${sql}) AS c${i}`)
            .join(', ')} FROM uploaded_data`,
          others.flatMap(({ bindings }) => bindings),
        );
        const also = others.filter((_, i) => datas[0][`c${i}`]).map(({ other }) => other);
        if (also.length)
          return question(
            `${spoken} 값은 ${[...(selected.size ? [column] : []), ...also.slice(0, 3)]
              .map(other => `«${brief(other.label, 30)}»`)
              .join(', ')} 열에 있습니다. 어느 열의 값인지 열 이름을 넣어 다시 적어 주세요.`,
          );
      }
      real.push({ column: column.name, [kind]: [...selected] });
      if (isSure) continue;
      const word = words.join(', ');
      const same = choices.find(
        choice => choice.column === column.name && choice.kind === kind && choice.word === word,
      );
      if (same) {
        same.measureKeys.push(key);
        continue;
      }
      const isLike = (value: any) =>
        words.some(said => selected.has(value) || folded(value).includes(folded(said)));
      const offered = isLong ? [...selected] : values;
      choices.push({
        id: `c${choices.length + 1}`,
        column: column.name,
        label: column.label,
        kind: kind as ConditionChoice['kind'],
        word,
        values: [...offered.filter(isLike), ...offered.filter(value => !isLike(value))],
        selected: [...selected],
        measureKeys: [key],
      });
    }
    wheres.set(key, real);
  }
  return { wheres, choices };
}

/** A condition on a value that the file does not have would only show an empty number. */
export async function assertConditionValues(where: MetricCondition[], query: Query) {
  for (const condition of where) {
    const asked = conditionValues(condition);
    if (!asked.length) continue;
    const name = quoteColumn(condition.column);
    const { datas } = await query(
      `SELECT DISTINCT ${name} AS value FROM uploaded_data WHERE ${name} IN (${asked
        .map(() => '?')
        .join(', ')})`,
      asked,
    );
    const has = (value: unknown) =>
      datas.some(row => (typeof value === 'number' ? Number(row.value) : row.value) === value);
    const absent = asked.filter(value => !has(value));
    if (absent.length)
      throw new BadRequestException(
        `«${condition.column}» 열에 없는 값입니다: ${absent
          .slice(0, 5)
          .map(value => `«${value}»`)
          .join(', ')}. 값을 다시 골라 주세요.`,
      );
  }
}

/** The columns whose values are few enough to choose from. */
export async function conditionColumnsToOffer(columns: Column[], query: Query) {
  const able = columns.filter(
    column =>
      conditionKind(column) &&
      (conditionKind(column) !== 'number' || column.businessType === 'category'),
  );
  if (!able.length) return [];
  const { datas } = await query(
    `SELECT ${able
      .map(({ name }, i) => `COUNT(DISTINCT ${quoteColumn(name)}) AS d${i}`)
      .join(', ')} FROM uploaded_data`,
  );
  return able
    .filter((_, i) => datas[0][`d${i}`] >= 2 && datas[0][`d${i}`] <= SHOWN_VALUES)
    .map(({ name, label }) => ({ column: name, label }));
}
/** The values of one column with their number of rows, the most frequent first. */
export async function valuesToOffer(column: Column, query: Query) {
  const name = quoteColumn(column.name);
  const { datas } = await query(
    `SELECT ${name} AS value, COUNT(*) AS count FROM uploaded_data WHERE ${name} IS NOT NULL GROUP BY ${name} ORDER BY count DESC, value LIMIT ${
      SHOWN_VALUES + 1
    }`,
  );
  return {
    column: column.name,
    label: column.label,
    values: datas
      .slice(0, SHOWN_VALUES)
      .map(({ value, count }) => ({ value: asValue(value, column), count: Number(count) })),
    ...(datas.length > SHOWN_VALUES ? { more: true as const } : {}),
  };
}
