#!/usr/bin/env node
/**
 * Mock OpenAI-compatible chat-completions provider for end-to-end checks of VanillaMeta's AI flows.
 *
 * Plain Node ESM, no dependencies, so it can run alone in a container (see README-mock-provider.md).
 *
 * Endpoints
 *   POST /v1/chat/completions   OpenAI chat format; answers by feature (recognised from the system prompt)
 *   GET  /health                liveness and the current mode
 *   POST /__control             switch behaviour at runtime (JSON body, every field optional)
 *   GET  /__calls               recorded calls (feature, model, sizes, status, aborted, ...)
 *
 * Modes: normal | delay | stall-silent | http-error | bad-json | truncated | cut-off | no-usage | slow-then-ok
 * A request with `stream: true` gets the same answer in pieces, `chunkMs` apart.
 *
 * The `normal` answers are built to pass the real validators of the backend. The builders below are
 * pure functions (no server) so that backend-api/src/dashboard-studio/mock-provider-contract.spec.ts can
 * load this exact file and feed its answers through the real validators.
 */
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const MODES = [
  'normal',
  'delay',
  'stall-silent',
  'http-error',
  'bad-json',
  'truncated',
  'cut-off',
  'no-usage',
  'slow-then-ok',
];

/** Distinctive system-prompt fragments of the backend features. Order does not matter; they are unique. */
export const FEATURE_MARKERS = [
  { feature: 'studio-run', marker: 'You help edit a dashboard.' },
  {
    feature: 'studio-creation',
    marker: 'Propose semantic dashboard blocks for the analysis requested by the user prompt.',
  },
  { feature: 'text-to-sql', marker: 'You are a SQL query generator for a BI tool.' },
  { feature: 'chart-recommendation', marker: 'You are a data visualization expert for a BI tool.' },
  { feature: 'dashboard-insight', marker: 'You are a BI analyst.' },
  { feature: 'artifact', marker: 'You write VanillaMeta artifacts.' },
];

const NUMERIC_TYPE =
  /^(U?BIGINT|U?INTEGER|U?SMALLINT|U?TINYINT|HUGEINT|FLOAT|DOUBLE|DECIMAL|INT|REAL|NUMERIC)/i;
const TEMPORAL_TYPE = /^(DATE|TIMESTAMP)/i;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const MONEY_NAME = /amount|revenue|sales|price|cost|profit|payment|refund/i;
const MEASURE_NAME =
  /amount|revenue|sales|price|total|value|cost|profit|payment|qty|quantity|volume/i;
const CATEGORY_NAME =
  /channel|category|region|segment|status|type|product|country|name|grade|group/i;
const EDIT_WORDS = /제목|바꿔|변경|수정|이름/;
const UNSUPPORTED_WORDS =
  /삭제|지워|추가|만들|생성|저장|게시|공유|publish|share|delete|create|save/i;
const TITLE_PATTERNS = [
  /제목\s*(?:을|를|은|는)?\s*["“']?([^"”'\n]{1,100}?)["”']?\s*(?:으로|로)\s*(?:바꿔|변경|수정)/,
  /["“']([^"”'\n]{1,100})["”']\s*(?:으로|로)\s*(?:바꿔|변경|수정)/,
];

export const estimateTokens = text => Math.ceil(String(text ?? '').length / 4);

export function recognizeFeature(system) {
  const text = String(system ?? '');
  return FEATURE_MARKERS.find(entry => text.includes(entry.marker))?.feature ?? 'unknown';
}

const parseObject = text => {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

const unique = values => [...new Set(values)];
const isNumericColumn = column =>
  typeof column?.numeric === 'boolean'
    ? column.numeric
    : NUMERIC_TYPE.test(String(column?.type ?? ''));
const isTemporalColumn = column =>
  column?.temporal === true || TEMPORAL_TYPE.test(String(column?.type ?? ''));

/** The first title change found in the prompt, or null. Only used when the prompt asks for a title change. */
export function extractTitle(prompt) {
  for (const pattern of TITLE_PATTERNS) {
    const match = pattern.exec(prompt);
    const title = match?.[1]?.trim();
    if (title) return title;
  }
  return null;
}

/**
 * studio-run (StudioRunService.propose): intent + answer + at most one updateBlock on the selected block.
 * Edit = title change requested with a selected block. Ask = answer from the verified preview values.
 */
export function studioRunAnswer(userText) {
  const input = parseObject(userText) ?? {};
  const prompt = String(input.prompt ?? '');
  const selectedId = typeof input.selectedBlockId === 'string' ? input.selectedBlockId : null;
  const preview = Array.isArray(input.preview) ? input.preview : [];

  if (EDIT_WORDS.test(prompt)) {
    if (!selectedId)
      return { intent: 'clarify', answer: '수정할 블록을 먼저 선택해 주세요.', operations: [] };
    const title = extractTitle(prompt);
    if (!title)
      return {
        intent: 'clarify',
        answer: '새 제목을 따옴표로 감싸 알려 주세요. 예: "새 제목"으로 바꿔 주세요.',
        operations: [],
      };
    return {
      intent: 'edit',
      answer: `선택한 블록의 제목을 "${title}"(으)로 바꾸는 변경안입니다. 검증된 변경은 저장하지 않은 로컬 초안에 적용되며 실행 취소할 수 있습니다.`,
      operations: [{ type: 'updateBlock', blockId: selectedId, patch: { title } }],
    };
  }

  if (UNSUPPORTED_WORDS.test(prompt))
    return {
      intent: 'unsupported',
      answer:
        '이 요청은 지원하지 않습니다. 블록 제목·설명·표시 형식 수정과 미리보기 값 질문만 처리할 수 있습니다. 저장·게시·공유와 블록 추가·삭제는 Studio 화면에서 직접 진행해 주세요.',
      operations: [],
    };

  if (!selectedId)
    return {
      intent: 'clarify',
      answer: '질문하신 값을 확인하려면 블록을 먼저 선택해 주세요.',
      operations: [],
    };
  const widget = preview.find(item => item?.blockId === selectedId);
  if (!widget)
    return {
      intent: 'ask',
      answer: '선택한 블록의 미리보기 값이 없어 답할 수 없습니다. 기존 내용은 그대로 유지됩니다.',
      operations: [],
    };
  const rows = Array.isArray(widget.datas) ? widget.datas : [];
  const values = rows.map(row => Number(row?.[widget.valueField])).filter(Number.isFinite);
  if (!values.length)
    return {
      intent: 'ask',
      answer: `"${widget.title}" 미리보기에 숫자 값이 없어 답할 수 없습니다.`,
      operations: [],
    };
  const total = values.reduce((sum, value) => sum + value, 0);
  // The backend sends the unit and rounding under `display` (studio-run.service.ts); older callers sent them
  // at the top level of the preview entry.
  const display = widget.display ?? widget;
  const decimalPlaces = display.decimalPlaces ?? widget.decimalPlaces;
  const decimals = Number.isSafeInteger(decimalPlaces) ? decimalPlaces : 0;
  const formatted = `${display.prefix ?? widget.prefix ?? ''}${total.toLocaleString('en-US', {
    maximumFractionDigits: decimals,
    minimumFractionDigits: 0,
  })}${display.suffix ?? widget.suffix ?? ''}`;
  return {
    intent: 'ask',
    answer:
      `"${widget.title}"의 미리보기 값은 ${formatted}입니다.` +
      (widget.categoryField ? ` 분류 ${values.length}개를 합한 값입니다.` : '') +
      (widget.truncated ? ' 미리보기 행이 일부만 포함되어 전체 값과 다를 수 있습니다.' : ''),
    operations: [],
  };
}

const metricFor = (column, name, unit, decimalPlaces) => ({
  label: name,
  aggregation: 'SUM',
  column,
  unit,
  decimalPlaces,
  numberNotation: 'plain',
});

/**
 * studio-creation (StudioCreationService.proposeOnce): {requiredFields, title, semanticProposal} or a
 * `missingColumns` clarification. It never substitutes metrics for columns that are absent.
 */
export function studioCreationAnswer(userText) {
  const input = parseObject(userText) ?? {};
  const prompt = String(input.prompt ?? '');
  const source = input.source ?? {};
  const columns = Array.isArray(source.columns) ? source.columns : [];
  const byName = new Map(columns.map(column => [String(column.name).toLowerCase(), column]));
  const currency = ['KRW', 'USD'].includes(source.analysisContext?.currency)
    ? source.analysisContext.currency
    : null;
  const requested = unique([...prompt.matchAll(/`([A-Za-z_][A-Za-z0-9_]*)`/g)].map(m => m[1]));
  const cannotBuild = (reason, requiredFields = requested) => ({
    requiredFields,
    clarifications: [
      {
        id: 'missingColumns',
        question: `[mock-provider] 제안을 만들 수 없습니다: ${reason}`,
        choices: [],
        affectedBlockIds: [],
      },
    ],
  });

  const missing = requested.filter(field => !byName.has(field.toLowerCase()));
  if (missing.length) return cannotBuild(`요청한 열이 소스에 없습니다 (${missing.join(', ')}).`);

  const numericColumn = name => {
    const column = byName.get(name.toLowerCase());
    return column && isNumericColumn(column) && !column.nonAdditive ? column.name : undefined;
  };
  const measures = columns.filter(column => isNumericColumn(column) && !column.nonAdditive);
  const primary =
    measures.find(c => MEASURE_NAME.test(c.name) && !/refund/i.test(c.name)) ??
    measures.find(c => !/refund/i.test(c.name)) ??
    measures[0];
  const temporal = columns.find(isTemporalColumn);
  const categories = columns.filter(c => !isNumericColumn(c) && !isTemporalColumn(c));
  const category = categories.find(c => CATEGORY_NAME.test(c.name)) ?? categories[0];

  const selectedIds = Array.isArray(input.selectedMetricIds) ? input.selectedMetricIds : [];
  const catalog = Array.isArray(input.metrics) ? input.metrics : [];
  const reuseBlocks = [];
  for (const id of selectedIds) {
    const entry = catalog.find(metric => metric.id === id);
    if (!entry) return cannotBuild('선택한 저장 지표를 카탈로그에서 찾을 수 없습니다.');
    reuseBlocks.push({
      title: String(entry.definition?.label ?? `지표 ${id}`).slice(0, 300),
      kind: 'BOARD_NUMERIC',
      metric: { id: entry.id, definitionVersion: entry.definitionVersion },
      presentation: 'visual',
    });
  }
  if (!primary && !selectedIds.length) return cannotBuild('합계할 숫자 열이 소스에 없습니다.');

  const refundBlocks = [];
  if (/환불\s*(?:률|율|비율)|refund\s*(?:rate|ratio|percentage)/i.test(prompt)) {
    const denominator = input.refundDenominator;
    const pair =
      denominator === 'orders'
        ? [
            numericColumn('refunded_orders') ?? numericColumn('refund_orders'),
            numericColumn('paid_orders'),
          ]
        : denominator === 'amount'
        ? [
            numericColumn('refund_amount'),
            numericColumn('revenue') ?? numericColumn('amount') ?? numericColumn('payment_amount'),
          ]
        : [];
    if (!pair[0] || !pair[1]) return cannotBuild('환불률의 분모와 필요한 열을 확인할 수 없습니다.');
    refundBlocks.push({
      title: '환불률',
      kind: 'BOARD_NUMERIC',
      metric: {
        label: '환불률',
        aggregation: 'RATIO_SUM',
        column: pair[0],
        denominatorColumn: pair[1],
        scale: 100,
        unit: '%',
        decimalPlaces: 2,
        numberNotation: 'plain',
      },
      presentation: 'visual',
    });
  }

  const defaults = [];
  if (primary) {
    const money = MONEY_NAME.test(primary.name) && currency;
    const unit = money ? currency : '';
    const decimals = money && currency === 'USD' ? 2 : 0;
    const label = `${primary.name} 합계`;
    defaults.push({
      title: label,
      kind: 'BOARD_NUMERIC',
      metric: metricFor(primary.name, label, unit, decimals),
      presentation: 'visual',
    });
  }
  defaults.push({
    title: '건수',
    kind: 'BOARD_NUMERIC',
    metric: {
      label: '건수',
      aggregation: 'COUNT',
      column: '*',
      unit: '건',
      decimalPlaces: 0,
      numberNotation: 'plain',
    },
    presentation: 'visual',
  });
  if (primary && temporal) {
    defaults.push({
      title: `${temporal.name} 기준 ${primary.name} 추이`,
      kind: 'CHART_LINE',
      metric: metricFor(primary.name, `${primary.name} 합계`, '', 0),
      dimension: { column: temporal.name },
      presentation: 'visual',
    });
  } else if (primary && category) {
    defaults.push({
      title: `${category.name}별 ${primary.name}`,
      kind: 'CHART_BAR',
      metric: metricFor(primary.name, `${primary.name} 합계`, '', 0),
      dimension: { column: category.name },
      presentation: 'visual',
    });
  }

  const blocks = [...reuseBlocks, ...refundBlocks, ...defaults].slice(0, 6);
  const usedColumns = blocks.flatMap(block => [
    block.metric?.column,
    block.metric?.denominatorColumn,
    block.dimension?.column,
  ]);
  const requiredFields = unique(
    [...requested, ...usedColumns].filter(value => typeof value === 'string' && value !== '*'),
  );
  return {
    requiredFields,
    title: `${primary ? primary.name : '선택 지표'} 요약`,
    semanticProposal: blocks,
  };
}

/** text-to-sql: one read-only SELECT with a LIMIT, built from the schema text in the user message. */
export function textToSqlAnswer(userText) {
  const text = String(userText ?? '');
  const tables = [...text.matchAll(/^- ([A-Za-z_][A-Za-z0-9_]*)\((.*)\)$/gm)].map(match => ({
    name: match[1],
    columns: match[2]
      .split(',')
      .map(part => part.trim().split(/\s+/))
      .filter(([name, ...type]) => IDENT.test(name ?? '') && type.length)
      .map(([name, ...type]) => ({ name, type: type.join(' ') })),
  }));
  const table = tables.find(item => item.name === 'uploaded_data') ?? tables[0];
  const name = table?.name && IDENT.test(table.name) ? table.name : 'uploaded_data';
  const request = text.split('Request:').pop() ?? '';
  const numeric = table?.columns.find(column => NUMERIC_TYPE.test(column.type));
  if (!numeric || /개수|건수|몇|count|how many/i.test(request))
    return `SELECT COUNT(*) AS row_count FROM ${name} LIMIT 1000`;
  return `SELECT SUM(${numeric.name}) AS total FROM ${name} LIMIT 1000`;
}

/** chart recommendation: a type code from the registered list in the prompt, with a Korean reason. */
export function chartAnswer(userText) {
  const text = String(userText ?? '');
  const section = text.split('Available chart types:')[1] ?? '';
  const types = [...section.matchAll(/^- ([A-Za-z0-9_]+):/gm)].map(match => match[1]);
  if (!types.length) return JSON.stringify({ error: 'mock-provider: no chart types in prompt' });
  const fields = text.match(/^Fields: (.*)$/m)?.[1] ?? '';
  const hasDate = /\((DATE|TIMESTAMP)/i.test(fields);
  const hasNumeric = /\((U?BIGINT|U?INTEGER|DOUBLE|FLOAT|DECIMAL|INT|HUGEINT|REAL|NUMERIC)/i.test(
    fields,
  );
  const wanted = hasDate ? /LINE/i : hasNumeric ? /BAR|COLUMN/i : null;
  const type = (wanted && types.find(item => wanted.test(item))) || types[0];
  const reason = hasDate
    ? '시간 필드가 있어 추이를 보기 좋은 선 차트를 추천합니다.'
    : hasNumeric
    ? '범주별 숫자 비교에 적합한 막대 차트를 추천합니다.'
    : '등록된 차트 중 첫 번째 유형을 추천합니다.';
  return JSON.stringify({ type, reason });
}

/** dashboard insight: 3 to 6 bullets (each starting with "- ") and one closing 총평 sentence. */
export function insightAnswer(userText) {
  const text = String(userText ?? '');
  const dashboard = /Dashboard: "([^"]*)"/.exec(text)?.[1] || '대시보드';
  const widgets = [...text.matchAll(/^Widget "([^"]*)" \(([^)]*)\)$/gm)].map(match => ({
    title: match[1],
    type: match[2],
  }));
  const bullets = widgets
    .slice(0, 4)
    .map(
      widget => `- "${widget.title}" (${widget.type}) 위젯은 샘플 데이터 기준으로 요약했습니다.`,
    );
  const pads = [
    '- 샘플에 없는 기간이나 원인은 추측하지 않았습니다.',
    '- 제공된 샘플 범위 밖의 추세는 판단하지 않았습니다.',
    '- 이 문구는 계약 검증용 목업 응답이며 모델 품질 평가가 아닙니다.',
  ];
  bullets.push(...pads.slice(0, Math.max(0, 3 - bullets.length)));
  return `${bullets.join(
    '\n',
  )}\n총평: "${dashboard}"는 위젯 샘플 기준으로만 확인되었으며 세부 해석은 실제 데이터로 검증해야 합니다.`;
}

/** The normal answer for one request: the feature it was recognised as, and the assistant content. */
const ARTIFACT_REQUEST = /<request>\n([\s\S]*?)\n<\/request>/;
const ARTIFACT_CURRENT =
  /<current_artifact>\nkind: (\w+)\ntitle: ([^\n]*)\n---\n([\s\S]*)\n<\/current_artifact>/;
const ARTIFACT_FILE = /<file name=("(?:[^"\\]|\\.)*")>\n([\s\S]*?)\n<\/file>/g;
const ARTIFACT_PART = /<part>([\s\S]*?)<\/part>/;
const ARTIFACT_ACCENT = /--accent:\s*#[0-9a-fA-F]{3,6}/;
const ARTIFACT_COLOURS = [
  [/파랗|파란|파랑|blue/i, '#1d4ed8'],
  [/초록|녹색|green/i, '#15803d'],
  [/빨갛|빨간|빨강|red/i, '#dc2626'],
];

const artifactPage = () => `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>업무환경 만족도 설문 (예시)</title>
<style>
  :root { --accent: #4f46e5; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #f7f8fa; color: #182230; word-break: keep-all; font: 15px/1.6 Pretendard, system-ui, -apple-system, 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif; font-variant-numeric: tabular-nums; }
  main { display: grid; gap: 16px; max-width: 1080px; margin: 0 auto; padding: 32px 24px; }
  h1 { margin: 0; font-size: 28px; line-height: 1.3; }
  h2 { margin: 0 0 16px; font-size: 18px; }
  p { margin: 0; }
  .quiet { color: #667085; font-size: 13px; }
  .bar-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-top: 8px; }
  .tabs { display: flex; flex-wrap: wrap; gap: 8px; }
  .tabs button, select { min-height: 40px; padding: 0 16px; border: 1px solid #e4e7ec; border-radius: 10px; background: #fff; color: inherit; font: inherit; cursor: pointer; }
  .tabs button:hover, select:hover { border-color: var(--accent); }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
  .tabs button[aria-selected="true"] { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
  .panel { display: none; gap: 16px; }
  .panel.active { display: grid; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; }
  .card { padding: 20px; border: 1px solid #e4e7ec; border-radius: 12px; background: #fff; }
  .number { font-size: 30px; font-weight: 700; line-height: 1.4; }
  .bar-row + .bar-row { margin-top: 16px; }
  .bar-head { display: flex; justify-content: space-between; gap: 12px; }
  .track { height: 12px; margin-top: 6px; overflow: hidden; border-radius: 6px; background: #eef0f4; }
  .bar { height: 100%; border-radius: 6px; background: var(--accent); }
  ul { margin: 0; padding-left: 20px; }
  li + li { margin-top: 8px; }
</style>
</head>
<body>
<main>
  <header>
    <h1>업무환경 만족도 설문</h1>
    <p class="quiet">예시 데이터입니다. 실제 응답이 아닙니다. 5점 만점, 2026년 12월 조사</p>
  </header>
  <p>전체 응답에서는 유연근무가 4.1점으로 가장 높고, 성장 기회가 3.2점으로 가장 낮습니다. 교육 지원부터 살펴보는 것이 좋습니다.</p>
  <div class="bar-top">
    <div class="tabs" role="tablist" aria-label="설문 결과 보기">
      <button type="button" role="tab" aria-selected="true" data-tab="score">점수</button>
      <button type="button" role="tab" aria-selected="false" data-tab="reason">이유</button>
    </div>
    <label>팀 <select id="filter"><option value="all">전체</option><option value="dev">개발</option><option value="sales">영업</option></select></label>
  </div>
  <section class="panel active" id="score">
    <div class="cards">
      <div class="card"><p class="quiet">종합 만족도</p><p class="number" data-value="total">3.6점</p><p class="quiet" data-value="change">작년보다 0.2점 상승</p></div>
      <div class="card"><p class="quiet">응답률</p><p class="number" data-value="rate">85%</p><p class="quiet" data-value="people">150명 중 128명</p></div>
      <div class="card"><p class="quiet">추천하겠다는 응답</p><p class="number" data-value="recommend">64%</p><p class="quiet">4점 이상으로 답한 비율</p></div>
    </div>
    <div class="card">
      <h2>항목별 점수</h2>
      <div class="bar-row"><div class="bar-head"><span>유연근무</span><strong>4.1점</strong></div><div class="track"><div class="bar" style="width:82%"></div></div></div>
      <div class="bar-row"><div class="bar-head"><span>동료와의 협업</span><strong>3.9점</strong></div><div class="track"><div class="bar" style="width:78%"></div></div></div>
      <div class="bar-row"><div class="bar-head"><span>회의 효율</span><strong>3.3점</strong></div><div class="track"><div class="bar" style="width:66%"></div></div></div>
      <div class="bar-row"><div class="bar-head"><span>성장 기회</span><strong>3.2점</strong></div><div class="track"><div class="bar" style="width:64%"></div></div></div>
    </div>
  </section>
  <section class="panel" id="reason">
    <div class="cards">
      <div class="card"><h2>좋았던 점</h2><ul><li>출근 시간을 고를 수 있습니다. <span class="quiet">31건</span></li><li>팀 사이의 답이 빠릅니다. <span class="quiet">18건</span></li></ul></div>
      <div class="card"><h2>바라는 점</h2><ul><li>교육비를 쓰는 기준이 분명하면 좋겠습니다. <span class="quiet">27건</span></li><li>안건 없는 회의를 줄이면 좋겠습니다. <span class="quiet">22건</span></li></ul></div>
    </div>
  </section>
</main>
<script>
  const teams = {
    all: { total: '3.6점', change: '작년보다 0.2점 상승', rate: '85%', people: '150명 중 128명', recommend: '64%', scores: [4.1, 3.9, 3.3, 3.2] },
    dev: { total: '3.8점', change: '작년보다 0.3점 상승', rate: '88%', people: '52명 중 46명', recommend: '71%', scores: [4.4, 4.0, 3.4, 3.5] },
    sales: { total: '3.3점', change: '작년과 같음', rate: '76%', people: '45명 중 34명', recommend: '52%', scores: [3.6, 3.7, 3.1, 2.8] },
  };
  const tabs = document.querySelectorAll('[data-tab]');
  tabs.forEach(tab => tab.addEventListener('click', () => {
    tabs.forEach(other => other.setAttribute('aria-selected', String(other === tab)));
    document.querySelectorAll('.panel').forEach(panel => panel.classList.toggle('active', panel.id === tab.dataset.tab));
  }));
  document.getElementById('filter').addEventListener('change', event => {
    const team = teams[event.target.value];
    document.querySelectorAll('[data-value]').forEach(cell => { cell.textContent = team[cell.dataset.value]; });
    document.querySelectorAll('.bar-row').forEach((row, index) => {
      row.querySelector('strong').textContent = team.scores[index].toFixed(1) + '점';
      row.querySelector('.bar').style.width = team.scores[index] * 20 + '%';
    });
  });
</script>
</body>
</html>`;

const POSTER_LOOKS = [
  ['A안', '#1e293b', '#f8fafc', 80],
  ['B안', '#fef3c7', '#7c2d12', 420],
  ['C안', '#4338ca', '#ffffff', 900],
];
/** Drafts of one poster. Each has a class of its own on the headline, so its line stands there only once. */
const posters = count =>
  POSTER_LOOKS.slice(0, count)
    .map(
      ([name, paper, ink, top], index) => `<section id="b${index + 1}" data-name="${name}" data-width="1080" data-height="1350">
<style>
  section { background: ${paper}; color: ${ink}; }
  .title { position: absolute; left: 80px; top: ${top}px; width: 920px; margin: 0; font: 400 140px/1.2 'Black Han Sans', Pretendard, sans-serif; word-break: keep-all; }
  .when { position: absolute; left: 80px; top: ${top + 200}px; margin: 0; font-size: 44px; }
</style>
<h1 class="title t${index + 1}">가을 음악회</h1>
<p class="when">[날짜] [장소]</p>
</section>`,
    )
    .join('\n\n');
const BOARD = /<section [\s\S]*?<\/section>/g;
const boardNamed = (body, id) =>
  (body.match(BOARD) ?? []).find(board => board.includes(`id="${id}"`)) ?? body;
const HEADLINE = /<h1[^>]*>[^<]*(?=<\/h1>)/;

/**
 * artifact (ArtifactAiWriter): the answer format of the artifact header, then the body. A request with
 * attached files gives a document that shows what was read of them. A marked part that stands in the artifact as it is gets " (고침)" after it. One with `<current_artifact>` is an edit: the accent colour changes for a colour word (as a change block), a request that ends in `?` is answered without a change, otherwise the title changes.
 * On a design an edit changes the headline of the board in `<looking_at>` with a change block, and "모든 시안" sends all boards back.
 */
export function artifactAnswer(userText) {
  const text = String(userText ?? '');
  const request = ARTIFACT_REQUEST.exec(text)?.[1] ?? text;
  const current = ARTIFACT_CURRENT.exec(text);
  const files = [...text.matchAll(ARTIFACT_FILE)];
  if (files.length && !current)
    return `reply: 첨부한 파일로 문서를 만들었습니다.\nkind: document\ntitle: 첨부 파일 내용\n---\n${files
      .map(([, name, body]) => `## ${JSON.parse(name)}\n\n\`\`\`\n${body}\n\`\`\``)
      .join('\n\n')}`;
  if (current) {
    const [, kind, currentTitle, body] = current;
    if (/\?\s*$/.test(request)) return 'reply: 예시 답변입니다. 아티팩트는 고치지 않았습니다.';
    const looked = JSON.parse(/<looking_at>(.*)<\/looking_at>/.exec(text)?.[1] ?? 'null');
    const near = looked ? boardNamed(body, looked.id) : body;
    const part = ARTIFACT_PART.exec(text)?.[1];
    if (part !== undefined) {
      const line = near.split('\n').find(each => each.includes(part));
      return line === undefined
        ? 'reply: 선택한 부분을 찾지 못했습니다. 어느 곳인지 알려 주세요.'
        : `reply: 선택한 부분만 고쳤습니다.\nkind: ${kind}\ntitle: ${currentTitle}\n---\n<<<<<<< FIND\n${line}\n======= REPLACE WITH\n${line.replace(
            part,
            () => `${part} (고침)`,
          )}\n>>>>>>> END`;
    }
    if (looked && /모든 시안/.test(request))
      return `reply: 모든 시안의 제목을 고쳤습니다.\nkind: ${kind}\ntitle: ${currentTitle}\n---\n${body
        .match(BOARD)
        .map(board => board.replace(HEADLINE, line => `${line} (고침)`))
        .join('\n\n')}`;
    if (looked && HEADLINE.test(near)) {
      const [line] = HEADLINE.exec(near);
      return `reply: ${looked.name}의 제목을 고쳤습니다.\nkind: ${kind}\ntitle: ${currentTitle}\n---\n<<<<<<< FIND\n${line}\n======= REPLACE WITH\n${line} (고침)\n>>>>>>> END`;
    }
    const colour = ARTIFACT_COLOURS.find(([pattern]) => pattern.test(request));
    if (colour && kind === 'html' && ARTIFACT_ACCENT.test(body))
      return `reply: 강조 색을 바꿨습니다.\nkind: ${kind}\ntitle: ${currentTitle}\n---\n<<<<<<< FIND\n${
        ARTIFACT_ACCENT.exec(body)[0]
      }\n======= REPLACE WITH\n--accent: ${colour[1]}\n>>>>>>> END`;
    return `kind: ${kind}\ntitle: ${currentTitle} (수정)\n---\n${body}`;
  }
  if (/포스터|시안/.test(request)) {
    const count = /(시안|포스터)\s*(세|3)\s*개/.test(request) ? 3 : 1;
    return `reply: 포스터 시안을 ${count}개 만들었습니다. 날짜와 장소는 비워 두었습니다.\nkind: design\ntitle: 가을 음악회 포스터\n---\n${posters(count)}`;
  }
  if (/문서|회의록/.test(request))
    return `kind: document\ntitle: ${
      /회의록/.test(request) ? '회의록' : '문서'
    } (예시)\n---\n# 회의록 (예시)\n\n## 안건\n- 예시 안건 A\n- 예시 안건 B\n\n## 결정\n- 예시 데이터입니다. 실제 결정이 아닙니다.`;
  if (/표/.test(request) && !/차트/.test(request))
    return `kind: sheet\ntitle: 표 (예시)\n---\n${JSON.stringify({
      columns: ['항목', '값'],
      rows: [
        ['예시 A', 120],
        ['예시 B', 80],
      ],
    })}`;
  if (/차트/.test(request))
    return `kind: chart\ntitle: 차트 (예시)\n---\n${JSON.stringify({
      chartType: 'bar',
      labels: ['1월', '2월', '3월'],
      series: [{ name: '예시 데이터', data: [120, 95, 140] }],
    })}`;
  return `reply: 예시 숫자로 설문 결과 페이지를 만들었습니다.\nkind: html\ntitle: 설문 결과 (예시)\n---\n${artifactPage()}`;
}

export function answerFor(system, user) {
  const feature = recognizeFeature(system);
  switch (feature) {
    case 'studio-run':
      return { feature, content: JSON.stringify(studioRunAnswer(user)) };
    case 'studio-creation':
      return { feature, content: JSON.stringify(studioCreationAnswer(user)) };
    case 'text-to-sql':
      return { feature, content: textToSqlAnswer(user) };
    case 'chart-recommendation':
      return { feature, content: chartAnswer(user) };
    case 'dashboard-insight':
      return { feature, content: insightAnswer(user) };
    case 'artifact':
      return { feature, content: artifactAnswer(user) };
    default:
      return {
        feature: 'unknown',
        content: JSON.stringify({ error: 'mock-provider: unrecognised feature' }),
      };
  }
}

/** Usage with chars/4 estimates. `completionOverride` (control `usageTokens`) replaces completion_tokens. */
export function usageFor({ system, user, content, completionOverride = null }) {
  const promptTokens = estimateTokens(system) + estimateTokens(user);
  const completionTokens =
    Number.isSafeInteger(completionOverride) && completionOverride >= 0
      ? completionOverride
      : estimateTokens(content);
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  };
}

class MockHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const errorBody = (message, type = 'mock_error', code = null) => ({
  error: { message, type, code },
});

function sendJson(res, status, payload) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

async function readBody(req, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new MockHttpError(413, 'request body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Resolves after `ms`, or as soon as the client has gone, whichever comes first. */
function waitOrClose(res, ms) {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      res.off('close', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    res.once('close', done);
  });
}

const textOf = messages =>
  messages
    .map(message =>
      typeof message.content === 'string'
        ? message.content
        : Array.isArray(message.content)
        ? message.content.map(part => part?.text ?? '').join('\n')
        : '',
    )
    .join('\n');

const isInt = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;

function snapshot(state) {
  return {
    mode: state.mode,
    delayMs: state.delayMs,
    stallMs: state.stallMs,
    chunkMs: state.chunkMs,
    status: state.status,
    usageTokens: state.usageTokens,
    slowRemaining: state.slowRemaining,
    calls: state.calls.length,
  };
}

async function handleControl(req, res, state) {
  const body = parseObject(await readBody(req, 64 * 1024));
  if (!body)
    return sendJson(
      res,
      400,
      errorBody('control body must be a JSON object', 'invalid_request_error'),
    );
  // Validate everything first so that a bad field changes nothing.
  if (body.mode !== undefined && !MODES.includes(body.mode))
    return sendJson(
      res,
      400,
      errorBody(`mode must be one of ${MODES.join(', ')}`, 'invalid_request_error'),
    );
  if (body.delayMs !== undefined && !isInt(body.delayMs, 0, 600000))
    return sendJson(
      res,
      400,
      errorBody('delayMs must be an integer 0..600000', 'invalid_request_error'),
    );
  if (body.stallMs !== undefined && !isInt(body.stallMs, 0, 600000))
    return sendJson(
      res,
      400,
      errorBody('stallMs must be an integer 0..600000', 'invalid_request_error'),
    );
  if (body.chunkMs !== undefined && !isInt(body.chunkMs, 0, 60000))
    return sendJson(
      res,
      400,
      errorBody('chunkMs must be an integer 0..60000', 'invalid_request_error'),
    );
  if (body.status !== undefined && !isInt(body.status, 400, 599))
    return sendJson(
      res,
      400,
      errorBody('status must be an HTTP error status 400..599', 'invalid_request_error'),
    );
  if (
    body.usageTokens !== undefined &&
    body.usageTokens !== null &&
    !isInt(body.usageTokens, 0, 1e9)
  )
    return sendJson(
      res,
      400,
      errorBody('usageTokens must be null or a non-negative integer', 'invalid_request_error'),
    );
  if (body.slowCalls !== undefined && !isInt(body.slowCalls, 0, 1000))
    return sendJson(
      res,
      400,
      errorBody('slowCalls must be an integer 0..1000', 'invalid_request_error'),
    );

  if (body.mode !== undefined) {
    state.mode = body.mode;
    if (body.mode === 'slow-then-ok') state.slowRemaining = body.slowCalls ?? 1;
  }
  if (body.delayMs !== undefined) state.delayMs = body.delayMs;
  if (body.stallMs !== undefined) state.stallMs = body.stallMs;
  if (body.chunkMs !== undefined) state.chunkMs = body.chunkMs;
  if (body.status !== undefined) state.status = body.status;
  if (body.usageTokens !== undefined) state.usageTokens = body.usageTokens;
  if (body.clearCalls === true) state.calls.length = 0;
  return sendJson(res, 200, snapshot(state));
}

async function handleCompletion(req, res, state) {
  const startedAt = Date.now();
  const record = {
    id: `call-${state.nextId++}`,
    timestamp: new Date(startedAt).toISOString(),
    feature: 'unknown',
    model: null,
    mode: state.mode,
    jsonMode: false,
    messageSizes: { system: 0, user: 0, messages: 0 },
    status: null,
    finishReason: null,
    delayedMs: 0,
    aborted: false,
    durationMs: null,
  };
  state.calls.push(record);
  if (state.calls.length > 1000) state.calls.splice(0, state.calls.length - 1000);
  // A client that goes away before the response ended. (IncomingMessage 'close' fires once the request
  // body is read, so the response is the object to watch.)
  res.on('close', () => {
    if (!res.writableFinished) record.aborted = true;
  });

  const reply = (status, payload) => {
    record.status = status;
    record.durationMs = Date.now() - startedAt;
    sendJson(res, status, payload);
  };

  let parsed;
  try {
    parsed = parseObject(await readBody(req, 5 * 1024 * 1024));
  } catch (error) {
    return reply(error.status ?? 400, errorBody(error.message, 'invalid_request_error'));
  }
  if (!parsed || !Array.isArray(parsed.messages))
    return reply(400, errorBody('messages array required', 'invalid_request_error'));

  const system = textOf(parsed.messages.filter(message => message?.role === 'system'));
  const user = textOf(parsed.messages.filter(message => message?.role === 'user'));
  const answer = answerFor(system, user);
  record.feature = answer.feature;
  record.model = typeof parsed.model === 'string' ? parsed.model : null;
  record.jsonMode = parsed.response_format?.type === 'json_object';
  record.messageSizes = {
    system: system.length,
    user: user.length,
    messages: parsed.messages.length,
  };

  const mode = state.mode;
  let content = answer.content;
  let finishReason = 'stop';
  let status = 200;
  let withUsage = true;
  let delay = 0;
  if (mode === 'http-error') {
    return reply(
      state.status,
      errorBody(
        'mock provider unavailable (http-error mode)',
        'server_error',
        String(state.status),
      ),
    );
  }
  if (mode === 'bad-json') content = 'mock-provider: this is not JSON {';
  if (mode === 'truncated') {
    content = content.slice(0, Math.max(1, Math.floor(content.length / 2)));
    finishReason = 'length';
  }
  if (mode === 'no-usage') withUsage = false;
  if (mode === 'delay') delay = state.delayMs;
  if (mode === 'stall-silent') {
    delay = state.stallMs;
    status = 504;
  }
  if (mode === 'slow-then-ok' && state.slowRemaining > 0) {
    state.slowRemaining -= 1;
    delay = state.delayMs;
  }

  if (delay > 0) {
    record.delayedMs = delay;
    await waitOrClose(res, delay);
    if (res.destroyed || res.writableFinished) return;
  }
  if (status !== 200)
    return reply(
      status,
      errorBody('mock provider timed out (stall-silent mode)', 'timeout_error', String(status)),
    );

  const payload = {
    id: `chatcmpl-mock-${record.id}`,
    object: 'chat.completion',
    created: Math.floor(startedAt / 1000),
    model: record.model ?? 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finishReason }],
  };
  if (withUsage)
    payload.usage = usageFor({
      system,
      user,
      content,
      completionOverride: state.usageTokens,
    });
  if (parsed.stream !== true && mode === 'cut-off') return res.destroy();
  record.finishReason = mode === 'cut-off' ? null : finishReason;
  if (parsed.stream !== true) return reply(200, payload);

  record.status = 200;
  await sendStream(res, payload, {
    chunkMs: state.chunkMs,
    cutOff: mode === 'cut-off',
    includeUsage: parsed.stream_options?.include_usage === true,
  });
  record.durationMs = Date.now() - startedAt;
}

const PIECE = 24;

/** The answer as server-sent events. `cutOff` closes the connection halfway, without a finish reason. */
async function sendStream(res, payload, { chunkMs, cutOff, includeUsage }) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  const { usage, choices, ...head } = payload;
  const [{ message, finish_reason }] = choices;
  const send = body =>
    res.write(`data: ${JSON.stringify({ ...head, object: 'chat.completion.chunk', ...body })}\n\n`);
  const text = cutOff
    ? message.content.slice(0, Math.floor(message.content.length / 2))
    : message.content;
  for (let at = 0; at < text.length; at += PIECE) {
    if (chunkMs > 0) await waitOrClose(res, chunkMs);
    if (res.destroyed) return;
    const delta = { role: 'assistant', content: text.slice(at, at + PIECE) };
    send({ choices: [{ index: 0, delta, finish_reason: null }] });
  }
  if (cutOff) return res.end();
  send({ choices: [{ index: 0, delta: {}, finish_reason }] });
  if (usage && includeUsage) send({ choices: [], usage });
  res.end('data: [DONE]\n\n');
}

/** The request router. Returns the server; nothing listens until `listen` is called on it. */
export function createMockProvider({
  mode = 'normal',
  delayMs = 3000,
  stallMs = 120000,
  chunkMs = 0,
  status = 503,
  usageTokens = null,
  slowCalls = 1,
} = {}) {
  const state = {
    mode,
    delayMs,
    stallMs,
    chunkMs,
    status,
    usageTokens,
    slowRemaining: slowCalls,
    nextId: 1,
    calls: [],
  };
  const server = http.createServer((req, res) => {
    route(req, res, state).catch(error => {
      console.error('mock-openai-provider:', error);
      sendJson(res, 500, errorBody('mock provider internal error', 'mock_error'));
    });
  });
  return { server, state };
}

async function route(req, res, state) {
  const { pathname } = new URL(req.url ?? '/', 'http://mock.local');
  if (req.method === 'GET' && pathname === '/health')
    return sendJson(res, 200, { status: 'ok', mode: state.mode, modes: MODES });
  if (req.method === 'GET' && pathname === '/__calls')
    return sendJson(res, 200, { count: state.calls.length, calls: state.calls });
  if (req.method === 'POST' && pathname === '/__control') return handleControl(req, res, state);
  if (req.method === 'POST' && pathname === '/v1/chat/completions')
    return handleCompletion(req, res, state);
  return sendJson(res, 404, errorBody('unknown mock endpoint', 'not_found'));
}

export function startServer({
  port = Number(process.env.MOCK_PORT || 4310),
  host = process.env.MOCK_HOST || '127.0.0.1',
  mode = 'normal',
  chunkMs = Number(process.env.MOCK_CHUNK_MS || 0),
} = {}) {
  const provider = createMockProvider({ mode, chunkMs });
  return new Promise((resolve, reject) => {
    provider.server.once('error', reject);
    provider.server.listen(port, host, () => resolve({ ...provider, host, port }));
  });
}

const isMain =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  startServer()
    .then(({ server, host, port }) => {
      console.log(`mock-openai-provider listening on http://${host}:${port}/v1 (mode normal)`);
      for (const signal of ['SIGTERM', 'SIGINT'])
        process.on(signal, () => server.close(() => process.exit(0)));
    })
    .catch(error => {
      console.error(`mock-openai-provider failed to start: ${error.message}`);
      process.exit(1);
    });
}
