type Column = {
  name: string;
  label?: string;
  type: string;
  numeric?: boolean;
  temporal?: boolean;
  nonAdditive?: boolean;
  businessType?: string;
  unit?: string;
  nullCount?: string;
  /** How many different values it has, roughly. */
  distinct: number;
};
type Chart = 'number' | 'bar' | 'line';
type Measure = {
  label: string;
  aggregation: 'SUM' | 'AVG' | 'COUNT';
  column: string;
  unit: string;
};

/** 주문번호 and ORDER-NO alike become " 주문번호 " and " order no ", so that a word can be asked for. */
const words = (label: string) =>
  ` ${label
    .normalize('NFC')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}%]+/gu, ' ')
    .trim()} `;
const has = (label: string, korean: RegExp, english: string) =>
  korean.test(label.trim()) || new RegExp(` (${english}) `).test(label);

/** No arithmetic on these, whatever their type. */
const isCode = (label: string) =>
  has(
    label,
    /번호|코드|아이디|전화|연락처|휴대폰|핸드폰|우편|계좌|사번|학번|연번|순번|바코드|위도|경도|버전|누적|누계|환율/,
    'id|ids|no|code|number|num|zip|postal|phone|tel|mobile|uuid|sku|key|barcode|index|idx|seq|lat|lng|lon|latitude|longitude|version|cumulative|running|fx',
  );
const isCalendarPart = (label: string) =>
  has(
    label,
    /연도|년도|분기|요일|^(년|월|일|주|주차|시|시간대|출생년|입사년)$/,
    'year|quarter|month|day|weekday|week|hour|minute|yyyy|yyyymm|yyyymmdd',
  );
const isPersonal = (label: string) =>
  has(
    label,
    /이름|성명|성함|고객명|담당자명|메모|비고|내용|의견|설명|주소|이메일|메일|링크|생년|생일/,
    'name|memo|note|notes|comment|comments|description|address|email|url|link|birth|birthday|dob',
  );
const isRank = (label: string) =>
  has(label, /학년|등급|단계|^(반|층|층수|조)$/, 'grade|level|tier|floor|class|stage');
const isAverage = (label: string) =>
  has(
    label,
    /율|률|비중|%|단가|가격|시세|점수|총점|평점|별점|평균|나이|연령|만족|추천도|온도|습도|기압|농도|전압|면적|평수|재고|잔액|잔고|잔량|보유|보증금|월세|연봉|월급|급여|시급|근속|소요|시간|기간|정가|판매가$|매입가$|원가$|키$|몸무게|체중/,
    '%|rate|ratio|pct|percent|percentage|price|score|rating|avg|average|mean|median|age|temperature|temp|humidity|pressure|voltage|area|stock|balance|inventory|salary|wage|duration|minutes|seconds|hours|ctr|cpc|cpm|cpa|cvr|roas|roi|mrr|arr|nps|csat|height|weight|latency|speed',
  );
const isSum = (label: string) =>
  has(
    label,
    /금액|매출|수익|이익|비용|광고비|배송비|지출|예산|수량|건수|횟수|인원|합계|요금|운임|부담금|부가세|세금|세액|결제액|판매량|판매액|주문량|생산량|사용량|방문|조회|노출|클릭|전환|가입|[가-힣](액|비|수|량|료)$/,
    'amount|revenue|sales|profit|cost|spend|expense|budget|total|sum|qty|quantity|count|cnt|orders|units|visits|visitors|views|pageviews|sessions|users|signups|clicks|impressions|conversions|fee|payment|paid|vat|tax',
  );
/** What someone looks at first: money that comes in, money that goes out, scores, then everything else. */
const importance = (label: string) =>
  [
    has(label, /매출|금액|수익|요금|운임|부담금|액$|합계$/, 'revenue|sales|amount|profit'),
    has(label, /비용|광고비|지출|비$/, 'cost|spend|expense|budget'),
    has(
      label,
      /총점|점수|평점|별점|만족|연봉|급여|월급|보증금|월세/,
      'score|rating|salary|wage|mrr|arr|nps|csat',
    ),
    !has(label, /나이|연령|면적|단가|가격|중량|무게/, 'age|area|price|height|weight'),
  ].indexOf(true) + 1 || 5;
const isMinorDate = (label: string) =>
  has(
    label,
    /생년|생일|출생|입사|만료|예정|마감|수정|종료/,
    'birth|birthday|dob|hired|hire|due|expires|expiry|end|updated|modified',
  );

function measureOf(column: Column, rows: number): (Measure & { rank: number }) | undefined {
  const label = words(column.label);
  const sparse = Number(column.nullCount ?? 0) > rows / 2;
  if (!column.numeric || sparse) return;
  if (column.distinct < 2) return;
  if (isCode(label) || isCalendarPart(label) || isPersonal(label) || isRank(label)) return;
  const average = column.nonAdditive || isAverage(label);
  // What the name does not explain is never added up: a wrong total looks just like a right one.
  const sum = !average && isSum(label);
  // Two values that the name does not explain are mostly a yes and a no.
  if (!sum && column.distinct === 2) return;
  if (!sum && !average && /INT/i.test(column.type) && column.distinct > rows * 0.9) return;
  return {
    label: /(합계|평균)$/.test(column.label)
      ? column.label
      : `${column.label} ${sum ? '합계' : '평균'}`,
    aggregation: sum ? 'SUM' : 'AVG',
    column: column.name,
    unit: column.unit?.trim().slice(0, 12) ?? '',
    // Of two equally important columns, the one that adds up says more.
    rank: sum ? importance(label) : average ? importance(label) + 0.5 : 6,
  };
}

/** 2 to 12 bars say more than 30, and more than 30 say little. */
function groupRank(column: Column, rows: number) {
  const label = words(column.label);
  if (column.temporal || column.distinct < 2 || column.distinct > 30) return;
  if (Number(column.nullCount ?? 0) > rows / 2 || column.distinct > rows / 2) return;
  if (column.businessType === 'category') return 0;
  if (isPersonal(label)) return;
  if (column.numeric) return isRank(label) ? 2 : undefined;
  if (isCode(label)) return 3;
  return column.distinct <= 12 ? 0 : 1;
}

/**
 * Questions that a table can answer, for someone who does not know yet what to ask. They come from the names,
 * the types and the number of different values alone, so no model reads the data and nothing is charged.
 * Every set of them is a proposal that the preview and the save already take.
 */
export function dashboardStarters(source: {
  sourceId: number;
  sourceRevision: string;
  name: string;
  rows: number;
  columns: Column[];
}) {
  const { rows } = source;
  const columns = source.columns.map(column => ({
    ...column,
    label: (column.label ?? column.name).trim().slice(0, 60) || column.name,
  }));
  const ranked = <T extends { rank: number }>(values: (T | undefined)[]) =>
    values.filter(Boolean).sort((a, b) => a.rank - b.rank);
  const count: Measure = { label: '건수', aggregation: 'COUNT', column: '*', unit: '건' };
  const [main = count, second] = ranked(
    columns.map(column => measureOf(column, rows)),
  ) as Measure[];
  const groups = ranked(
    columns.map(column => {
      const rank = groupRank(column, rows);
      return rank === undefined ? undefined : { ...column, rank };
    }),
  );
  // A line has at most 500 points, and one for every minute is no trend.
  const [date] = ranked(
    columns
      .filter(({ temporal, distinct }) => temporal && distinct >= 3 && distinct <= 500)
      .filter(({ type, distinct }) => /^DATE$/i.test(type) || distinct <= rows / 2)
      .filter(({ label }) => !isMinorDate(words(label)))
      .map(column => ({ ...column, rank: 0 })),
  );

  const measures: { key: string; definition: any }[] = [];
  const dimensions: { key: string; column: string }[] = [];
  const blocks: any[] = [];
  const starters: { key: string; chart: Chart; title: string; question: string }[] = [];
  const keyOf = <T extends { key: string }>(list: T[], same: (item: T) => boolean, item: T) => {
    const found = list.find(same);
    if (!found) list.push(item);
    return (found ?? item).key;
  };
  const add = (
    chart: Chart,
    measure: Measure,
    title: string,
    question: string,
    column?: string,
  ) => {
    if (!rows || blocks.length === 6) return;
    const { label, aggregation, unit } = measure;
    const key = `b${blocks.length + 1}`;
    blocks.push({
      key,
      measureKey: keyOf(measures, item => item.definition.column === measure.column, {
        key: `m${measures.length + 1}`,
        definition: {
          label,
          aggregation,
          column: measure.column,
          unit,
          decimalPlaces: aggregation === 'AVG' ? 2 : 0,
          numberNotation: 'plain',
        },
      }),
      ...(column
        ? {
            dimensionKey: keyOf(dimensions, item => item.column === column, {
              key: `d${dimensions.length + 1}`,
              column,
            }),
          }
        : {}),
      chart,
      title,
    });
    starters.push({ key, chart, title, question });
  };
  // 평균은, 합계는.
  const topic = ({ label }: Measure) => label + (label.endsWith('평균') ? '은' : '는');
  const subject = ({ label }: Measure) => label + (label.endsWith('평균') ? '이' : '가');
  const per = ({ label }: Column) => (label.endsWith('별') ? label : `${label}별`);
  const by = (measure?: Measure, group?: Column) =>
    measure &&
    group &&
    add(
      'bar',
      measure,
      `${per(group)} ${measure.label}`,
      `${per(group)} ${topic(measure)} 어떻게 다른가요?`,
      group.name,
    );

  if (main !== count) add('number', main, main.label, `${topic(main)} 얼마인가요?`);
  add('number', count, '건수', '모두 몇 건인가요?');
  if (date)
    add(
      'line',
      main,
      `${per(date)} ${main.label}`,
      `${date.label}에 따라 ${subject(main)} 어떻게 달라졌나요?`,
      date.name,
    );
  by(main, groups[0]);
  by(main, groups[1]);
  by(main === count ? undefined : second ?? count, groups[0]);
  by(main, groups[2]);

  return {
    starters,
    proposal: {
      schemaVersion: 1,
      sourceId: source.sourceId,
      sourceRevision: source.sourceRevision,
      title: `${source.name.slice(0, 100)} 한눈에 보기`,
      measures,
      dimensions,
      blocks,
    },
  };
}
