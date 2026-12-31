import { Reference, referencesIn } from './references';

type Call = { name: string; argument: number };
/** A range in a formula. `inside`: what is open around it, the innermost last; a bare bracket has no name. */
export type RangeUse = { reference: Reference; inside: Call[]; alone: boolean };

const PART =
  /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?:(?<![\w.])([A-Z][\w.]*)\s*)?\(|\)|,|\$?[A-Z]{0,3}\$?\d*:\$?[A-Z]{0,3}\$?\d*/gi;

export function rangesIn(formula: string): RangeUse[] {
  const open: Call[] = [];
  const found: RangeUse[] = [];
  formula.replace(PART, (token, name, at) => {
    const last = open[open.length - 1];
    if (/^["']/.test(token)) return token;
    if (token === ')') open.pop();
    else if (token === ',') {
      if (last) last.argument += 1;
    } else if (token.slice(-1) === '(') open.push({ name: String(name ?? '').toUpperCase(), argument: 0 });
    else {
      const [reference] = referencesIn(token);
      if (reference?.range) {
        const alone = /[(,]\s*$/.test(formula.slice(0, at)) && /^\s*[,)]/.test(formula.slice(at + token.length));
        found.push({ reference, inside: open.map(call => ({ ...call })), alone });
      }
    }
    return token;
  });
  return found;
}

/** These make one number of a range, in any order of its rows. */
const WHOLE =
  /^(SUM|COUNT|AVERAGE|MAX|MIN|MAXA|MINA|COUNTA|AVERAGEA|COUNTBLANK|SUMPRODUCT|SUMSQ|PRODUCT|MEDIAN|(STDEV|VAR)(A|P|PA|\.P|\.S)?|GEOMEAN|HARMEAN|AVEDEV|DEVSQ|ROWS|COLUMNS|AND|OR)$/;
/** So do these, with the range in some of their arguments. In another it gives one result for each of its cells. */
const PARTLY: [RegExp, (argument: number) => boolean][] = [
  [/^SUBTOTAL$/, argument => argument > 0],
  [/^COUNTIF$/, argument => argument === 0],
  [/^(SUM|AVERAGE)IF$/, argument => argument !== 1],
  [/^COUNTIFS$/, argument => argument % 2 === 0],
  [/^(SUM|AVERAGE|MAX|MIN)IFS$/, argument => argument === 0 || argument % 2 === 1],
  [/^RANK(\.EQ|\.AVG)?$/, argument => argument === 1],
  [/^(LARGE|SMALL|(PERCENTILE|QUARTILE|PERCENTRANK)(\.INC|\.EXC)?)$/, argument => argument === 0],
];
const PARTLY_NAMES = PARTLY.map(([name]) => name);
/** These work on one cell after the other. */
const EACH =
  /^(|IF|IFERROR|IFNA|ABS|ROUND|ROUNDUP|ROUNDDOWN|INT|TRUNC|MOD|SIGN|SQRT|N|VALUE|NOT|EXACT|LEN|LEFT|RIGHT|MID|UPPER|LOWER|TRIM|TEXT|YEAR|MONTH|DAY|WEEKDAY|IS(NUMBER|TEXT|BLANK|ERROR|NA|ERR|LOGICAL))$/;
const gathersAll = ({ name, argument }: Call) =>
  WHOLE.test(name) || PARTLY.some(([called, takes]) => called.test(name) && takes(argument));

/** Whether the range comes to the same with its rows in another order. INDEX, MATCH, NPV or CONCAT would not. */
export function mindsNoOrder({ inside }: RangeUse): boolean {
  for (const call of inside.slice().reverse()) {
    if (gathersAll(call)) return true;
    // Before it is gathered, each cell stays with the others of its row.
    if (!EACH.test(call.name) && !PARTLY_NAMES.some(called => called.test(call.name))) return false;
  }
  return false;
}

const LOOKUPS: [RegExp, number[]][] = [
  [/^(VLOOKUP|HLOOKUP|MATCH|XMATCH)$/, [1]],
  [/^XLOOKUP$/, [1, 2]],
];
/** These can give several values, which "+1" would each change. */
const MANY =
  /(?<![\w.])(INDEX|OFFSET|INDIRECT|CHOOSE|TRANSPOSE|MMULT|MINVERSE|MUNIT|FREQUENCY|LINEST|LOGEST|TREND|GROWTH|MODE\.MULT|FILTER|SORT|SORTBY|UNIQUE|SEQUENCE|RANDARRAY|TAKE|DROP|EXPAND|TOCOL|TOROW|[HV]STACK|CHOOSECOLS|CHOOSEROWS|WRAPCOLS|WRAPROWS|TEXTSPLIT|TRIMRANGE|REGEXEXTRACT)\s*\(/i;

/** Whether the formula works on the cells of a range one by one. In a file Excel does so only when it is told to. */
export function needsArray(formula: string): boolean {
  if (MANY.test(formula.replace(/"(?:[^"]|"")*"/g, '""'))) return true;
  return !rangesIn(formula).every(({ inside, alone }) => {
    const call = inside[inside.length - 1];
    if (!call || !alone) return false;
    return gathersAll(call) || LOOKUPS.some(([name, taken]) => name.test(call.name) && taken.includes(call.argument));
  });
}
