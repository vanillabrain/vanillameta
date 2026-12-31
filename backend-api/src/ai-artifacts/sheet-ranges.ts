/**
 * Which functions take a whole range, and which work on it cell by cell. The engine is right only for some of these
 * together: elsewhere it counts nothing and says 0 without an error. The lists hold what was compared with LibreOffice.
 */
type Call = { name: string; argument: number };
/** Several values in a formula: a range, or a list such as {1;2}. `inside`: the calls around it, the innermost last. */
type Several = { text: string; inside: Call[]; alone: boolean };

const names = (text: string) =>
  new RegExp(`^(${text.trim().replace(/\./g, '\\.').replace(/\s+/g, '|')})$`);

/** These make one value of all, in any order, also of what was calculated cell by cell. */
const WHOLE =
  names(`SUM SUMPRODUCT MAX MIN AVERAGE MEDIAN SUMSQ GEOMEAN HARMEAN AVEDEV DEVSQ MAXA MINA SKEW KURT AND OR
  ROWS COLUMNS STDEV STDEVA STDEVP STDEVPA STDEV.S STDEV.P VAR VARA VARP VARPA VAR.S VAR.P COUNTA`);
/** So do these, but the engine only for the cells of a range as they are. */
const WHOLE_AS_IS = names('COUNT COUNTBLANK AVERAGEA PRODUCT GCD LCM XOR MULTINOMIAL');
/** These mind the order of the cells. */
const IN_ORDER = names('CONCAT TEXTJOIN INDEX LOOKUP');
const IN_ORDER_AS_IS =
  names(`NPV IRR MIRR XIRR XNPV CORREL PEARSON RSQ SLOPE INTERCEPT STEYX COVAR COVARIANCE.P
  COVARIANCE.S FORECAST FORECAST.LINEAR MODE MODE.SNGL TRIMMEAN PROB SUMX2MY2 SUMX2PY2 SUMXMY2 TTEST T.TEST FTEST F.TEST
  CHITEST CHISQ.TEST ZTEST Z.TEST MDETERM AREAS ISREF DAVERAGE DCOUNT DCOUNTA DGET DMAX DMIN DPRODUCT DSTDEV DSTDEVP
  DSUM DVAR DVARP SERIESSUM FVSCHEDULE AGGREGATE PERCENTOF ARRAYTOTEXT OFFSET`);
/** These give several values themselves. */
const MANY =
  names(`UNIQUE FILTER SORT SORTBY SEQUENCE TRANSPOSE TAKE DROP EXPAND VSTACK HSTACK TOCOL TOROW CHOOSECOLS
  CHOOSEROWS WRAPCOLS WRAPROWS TEXTSPLIT RANDARRAY FREQUENCY MMULT MINVERSE MUNIT LINEST LOGEST TREND GROWTH MODE.MULT
  TRIMRANGE`);
/** One value for each cell. */
const EACH =
  names(`IF IFERROR IFNA ABS SIGN INT SQRT EXP LN LOG10 POWER EVEN ODD FACT NOT ISNUMBER ISTEXT ISBLANK ISERROR
  ISERR ISNA ISLOGICAL LEN LEFT RIGHT MID UPPER LOWER TRIM PROPER SUBSTITUTE REPLACE REPT CODE EXACT FIND SEARCH TEXT DATE
  YEAR MONTH DAY WEEKDAY ISOWEEKNUM CHOOSE RADIANS ROW COLUMN`);
/** One value for each cell too, where the engine gives an error, or 0 when IFERROR is around it. */
const EACH_ELSEWHERE =
  names(`ROUND ROUNDUP ROUNDDOWN TRUNC MOD QUOTIENT CEILING FLOOR MROUND VALUE N LOG ISEVEN ISODD
  EDATE EOMONTH DAYS CONCATENATE SWITCH IFS`);

/** Only some arguments of these take a range. In the others it gives a result for each of its cells. */
type Partly = {
  called: RegExp;
  takes: (argument: number) => boolean;
  inOrder?: boolean;
  asIs?: boolean;
};
const PARTLY: Partly[] = [
  {
    called: names('LARGE SMALL PERCENTILE PERCENTILE.INC QUARTILE QUARTILE.INC'),
    takes: at => at === 0,
  },
  {
    called: names('PERCENTILE.EXC QUARTILE.EXC PERCENTRANK PERCENTRANK.INC PERCENTRANK.EXC'),
    takes: at => at === 0,
    asIs: true,
  },
  { called: names('RANK'), takes: at => at === 1 },
  { called: names('RANK.EQ RANK.AVG'), takes: at => at === 1, asIs: true },
  { called: names('SUBTOTAL'), takes: at => at > 0, asIs: true },
  { called: names('COUNTIF'), takes: at => at === 0, asIs: true },
  { called: names('SUMIF AVERAGEIF'), takes: at => at !== 1, asIs: true },
  { called: names('COUNTIFS'), takes: at => at % 2 === 0, asIs: true },
  {
    called: names('SUMIFS AVERAGEIFS MAXIFS MINIFS'),
    takes: at => at === 0 || at % 2 === 1,
    asIs: true,
  },
  { called: names('MATCH'), takes: at => at === 1, inOrder: true },
  { called: names('VLOOKUP HLOOKUP XMATCH'), takes: at => at === 1, inOrder: true, asIs: true },
  { called: names('XLOOKUP'), takes: at => at === 1 || at === 2, inOrder: true, asIs: true },
  { called: names('NETWORKDAYS WORKDAY'), takes: at => at === 2, asIs: true },
  { called: names('NETWORKDAYS.INTL WORKDAY.INTL'), takes: at => at === 3, asIs: true },
];

/** How a call takes several values: into `one`, for `each` as the engine can, or as `many` again. */
type Taking = {
  one?: boolean;
  inOrder?: boolean;
  asIs?: boolean;
  each?: boolean;
  perCell?: boolean;
  many?: boolean;
};
function taking({ name, argument }: Call): Taking {
  const partly = PARTLY.find(({ called }) => called.test(name));
  if (partly)
    return partly.takes(argument)
      ? { one: true, inOrder: partly.inOrder, asIs: partly.asIs }
      : { each: name === 'SUMIF', perCell: true };
  if (WHOLE.test(name)) return { one: true, inOrder: false, asIs: false };
  if (WHOLE_AS_IS.test(name)) return { one: true, inOrder: false, asIs: true };
  if (IN_ORDER.test(name)) return { one: true, inOrder: true, asIs: false };
  if (IN_ORDER_AS_IS.test(name)) return { one: true, inOrder: true, asIs: true };
  if (MANY.test(name)) return { many: true };
  return { each: EACH.test(name), perCell: EACH.test(name) || EACH_ELSEWHERE.test(name) };
}

const PART =
  /"(?:[^"]|"")*"|'(?:[^']|'')*'|\{[^}]*\}|(?:(?<![\w.])([A-Z][\w.]*)\s*)?\(|\)|,|(?<![\w.$])\$?[A-Z]{0,3}\$?\d*:\$?[A-Z]{0,3}\$?\d*(?![\w.(])/gi;

function severalIn(formula: string): Several[] {
  const open: (Call & { from: number })[] = [];
  const found: (Several & { end: number })[] = [];
  const at = (from: number, end: number, text: string) => {
    const alone = /[(,]\s*$/.test(formula.slice(0, from)) && /^\s*[,)]/.test(formula.slice(end));
    found.push({
      text,
      end,
      alone,
      inside: open.filter(({ name }) => name).map(({ name, argument }) => ({ name, argument })),
    });
  };
  formula.replace(PART, (token, name, from) => {
    const last = open[open.length - 1];
    if (/^["']/.test(token)) return token;
    if (token === ')') {
      const closed = open.pop();
      if (closed && MANY.test(closed.name)) at(closed.from, from + 1, closed.name);
    } else if (token === ',') {
      if (last) last.argument += 1;
    } else if (token.slice(-1) === '(')
      open.push({ name: String(name ?? '').toUpperCase(), argument: 0, from });
    else at(from, from + token.length, token);
    return token;
  });
  return found;
}
const isRange = ({ text }: Several) => text.includes(':');

/** Whether the engine may say something wrong without an error. */
export const isUnsure = (formula: string): boolean =>
  severalIn(formula).some(several => {
    let asItIs = several.alone && isRange(several);
    for (const call of several.inside.slice().reverse()) {
      const { one, asIs, many, each } = taking(call);
      if (one) return !!asIs && !asItIs;
      if (many) return false;
      if (!each) return true;
      asItIs = false;
    }
    // What fills several cells is told in another way.
    return false;
  });

/** The ranges of a formula, and how each is used. */
export const rangesIn = (formula: string) =>
  severalIn(formula)
    .filter(isRange)
    .map(({ text, inside, alone }) => {
      const calls = inside.slice().reverse();
      const gathered = calls.find(call => !taking(call).perCell);
      const how = gathered && taking(gathered);
      return {
        text,
        /** Whether it comes to the same with its rows in another order, as long as the other ranges move along. */
        anyOrder: !!how?.one && !how.inOrder,
        /** No other range has to move along with it. */
        single:
          alone &&
          !!calls[0] &&
          calls[0].name !== 'SUMPRODUCT' &&
          (WHOLE.test(calls[0].name) || WHOLE_AS_IS.test(calls[0].name)),
      };
    });

const hasCall = (formula: string, called: RegExp) =>
  called.test(formula.replace(/"(?:[^"]|"")*"/g, '""'));

/** Whether the formula works on several values one by one. In a file Excel does so only when it is told to. */
export const needsArray = (formula: string): boolean =>
  hasCall(formula, /(?<![\w.])(OFFSET|INDIRECT|CHOOSE)\s*\(/i) ||
  severalIn(formula).some(several => {
    const call = several.inside[several.inside.length - 1];
    return (
      !isRange(several) ||
      !several.alone ||
      !call ||
      !taking(call).one ||
      (call.name === 'INDEX' && several.inside.length > 1)
    );
  });

/** A list that stays while the rows move, or a range that a function gives an end of. */
export const isTiedToPlace = (formula: string) =>
  hasCall(formula, /\{|(?<![\w.])(SEQUENCE|RANDARRAY)\s*\(|:\s*[A-Z][\w.]*\s*\(|\)\s*:/i);
