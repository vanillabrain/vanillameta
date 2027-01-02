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
/** What a name says without what people add to its end: 매출구분CD, 매출구분(1=온라인), 금액 원, sales_type2. */
const stemOf = (label: string) =>
  words(label.replace(/\s*[([（［][^)\]）］]*[)\]）］]?\s*$/, ''))
    .replace(/[ \d]+$/, ' ')
    .replace(/ ?(cd|값) $/, ' ')
    .replace(/ (원|천원|만원|백만원|억원|krw|usd|eur|jpy|won) $/, ' ');
const has = (label: string, korean: RegExp, english: string) =>
  korean.test(label.trim()) || new RegExp(` (${english}) `).test(label);

/** No arithmetic on these, whatever their type. */
const isCode = (label: string) =>
  has(
    label,
    /번호|코드|순위|랭킹|아이디|전화|연락처|휴대폰|핸드폰|우편|계좌|사번|학번|연번|순번|바코드|위도|경도|버전|누적|누계|환율/,
    'rank|ranking|id|ids|no|code|number|num|zip|postal|phone|tel|mobile|uuid|sku|key|barcode|index|idx|seq|lat|lng|lon|latitude|longitude|version|cumulative|running|fx',
  );
/** 1, 2 and 3 that stand for something: 매출구분 is no amount, and 매출구분별금액 is one. */
const isKind = (label: string) =>
  /(구분|유형|형태|과목|항목|계정|분류|종류|방법|방식|수단|채널|지역|지점|매장|부서|상태|여부|조건) $/.test(
    label,
  ) ||
  / (types?|methods?|terms?|centers?|centres?|regions?|channels?|category|categories|status|brackets?|segments?|groups?|buckets?|bands?|ranges?|flag|kind) $/.test(
    label,
  );
const isCalendarPart = (label: string) =>
  /[^\d ](년|월|일|일자|주차) $/.test(label) ||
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
/** Rates, values of one unit, and amounts that are there at a moment: adding them up says something untrue. */
const isAverage = (label: string) =>
  has(
    label,
    /(인|건|개|명|회|평|시간)당( |$)|당 ?(매출|비용|금액|수익|이익|수량|건수|생산|사용|판매|주문|방문|이용)|(단위|건별|평균|목표|기준|최대|최소|최고|최저|한도|남은|잔여|현재) ?|한도|대비|채권|외상|잉여금|미수금|증감|성장|지수|배수|배율|함량|농도|구성비|점유|연비|마진|시가총액|자산|부채|자본|정원|용량|재직|상주|(회원|구독자|가입자|팔로워|이용자|사용자|직원|임직원|종업원|사원|학생|환자|고객|세대|가구|인구|거래처|매장|점포|활성|동시접속자|접속자) ?수$|율|률|비중|%|단가|가격|시세|점수|총점|평점|별점|평균|나이|연령|만족|추천도|온도|습도|기압|농도|전압|면적|평수|재고|잔액|잔고|잔량|보유|보증금|월세|연봉|월급|급여|시급|근속|소요|시간|기간|정가|판매가$|매입가$|원가$|키$|몸무게|체중/,
    'per|unit|standard|receivable|receivables|payable|payables|margin|growth|share|change|index|limit|remaining|capacity|quota|target|min|max|minimum|maximum|peak|cap|assets|liabilities|debt|equity|valuation|users|members|subscribers|followers|customers|employees|staff|headcount|students|population|active|dau|wau|mau|yoy|mom|qoq|%|rate|ratio|pct|percent|percentage|price|score|rating|avg|average|mean|median|age|temperature|temp|humidity|pressure|voltage|area|stock|balance|inventory|salary|wage|duration|minutes|seconds|hours|ctr|cpc|cpm|cpa|cvr|roas|roi|mrr|arr|nps|csat|height|weight|latency|speed',
  );
const AMOUNT =
  /금액|매출|수익|이익|비용|지출|예산|수량|건수|횟수|합계|요금|운임|부담금|부가세|세금|세액|(결제|판매|주문|환불|할인|공급가|입금|출금|지급|청구|납부|거래|매입|발주|정산|기부|후원|지원|투자|집행|수납|미수|손실|절감|보상|계약|수주)액|(광고|배송|재료|인건|교통|식|운영|제작|홍보|마케팅|접대|출장|복리후생|통신|물류|외주|수리|유지|관리|진료|치료|약|공사|개발|연구|교육|숙박|유류|연료|전기|수도|난방|원재료|포장|설치|택배)비|(수수|보험|임대|이용|사용|통행|입장|구독|대관|주차|수업|등록|진료|배달)료|(판매|주문|생산|사용|출고|입고|반품|불량|폐기|구매|발주|소비|발전|배출|수확|처리|거래|공급|운송|발송|수출|수입|납품)량|(주문|판매|예약|취소|반품|환불|방문|조회|노출|클릭|전환|가입|다운로드|설치|결제|통화|상담|문의|참석자|참가자|참여자|방문자|관람객|탑승객|투숙객|이용객|승객|신청|접수|배송|출고|입고|생산|불량|좋아요|댓글|공유|사고|민원|발송|응답|완료|진료|수술)수|(참석|참여|방문|이용|관람|신청) ?인원/;
const AMOUNT_WORDS =
  'amount|amt|revenue|sales|profit|cost|spend|expense|budget|total|sum|qty|quantity|count|cnt|orders|units|visits|visitors|views|pageviews|sessions|signups|clicks|impressions|conversions|fee|payment|paid|vat|tax';
const endsInAmount = new RegExp(
  `(${AMOUNT.source})(액|금| ?금액| ?총액| ?합계|계|량|수)? $| (${AMOUNT_WORDS})( sold| net| gross)? $|^ (방문|조회|노출|클릭|전환|가입) $`,
);
const startsWithTotal = /^ (total|sum|amount|count) /;
/** 매출 and 지역매출 are amounts. 매출월, 매출처 and sales rep only tell something about one. */
const isSum = (stem: string) =>
  endsInAmount.test(stem) ||
  (startsWithTotal.test(stem) &&
    !new RegExp(` (${AMOUNT_WORDS}) `).test(stem.replace(startsWithTotal, ' ')));
const namesAmount = (stem: string) => has(stem, AMOUNT, AMOUNT_WORDS);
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
  // (단위: 원) names a unit, and is no value of one.
  const label = words(column.label.replace(/단위\s*[:：]/, ' '));
  const stem = stemOf(column.label);
  const sparse = Number(column.nullCount ?? 0) > rows / 2;
  if (!column.numeric || column.nonAdditive || sparse) return;
  if (column.distinct < 2) return;
  if (isCode(label) || isKind(stem) || isCalendarPart(stem) || isPersonal(label) || isRank(label))
    return;
  const average = isAverage(label);
  // What the name does not explain is never added up: a wrong total looks just like a right one.
  const sum = !average && isSum(stem);
  if (!sum && !average && namesAmount(stem)) return;
  // Two values that the name does not explain are mostly a yes and a no.
  if (!sum && column.distinct === 2) return;
  if (!sum && !average && /INT/i.test(column.type) && column.distinct > rows * 0.9) return;
  return {
    label: /(합계|평균)$/.test(column.label)
      ? column.label
      : `${column.label} ${sum ? '합계' : '평균'}`,
    aggregation: sum ? 'SUM' : 'AVG',
    column: column.name,
    // A longer one is refused, and half of one is no unit.
    unit: column.unit?.trim().length <= 12 ? column.unit.trim() : '',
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
