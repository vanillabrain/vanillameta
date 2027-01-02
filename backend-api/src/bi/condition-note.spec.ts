import { validateDraft } from '../ai/dashboard-draft';
import { conditionedLike, describeCondition, withCondition } from './condition-note';

const DONE = '주문상태가 완료';

it.each([
  ['', DONE],
  ['매출', `매출 · ${DONE}`],
  [`매출 · ${DONE}`, `매출 · ${DONE}`],
  [`매출 · ${DONE} · ${DONE}`, `매출 · ${DONE}`],
  [`${DONE} · 지점별로 본다`, `${DONE} · 지점별로 본다`],
  // Another condition that has this one in it does not say this one.
  [`매출 · ${DONE} 또는 취소`, `매출 · ${DONE} 또는 취소 · ${DONE}`],
])('says the condition once beside %j', (written, shown) => {
  expect(describeCondition(written, DONE)).toBe(shown);
});

it('puts another condition in the place of the one before, or none', () => {
  const written = `매출 · ${DONE} · 지점별로 본다`;
  expect(describeCondition(written, '금액이 $& 이상', [DONE])).toBe(
    '매출 · 지점별로 본다 · 금액이 $& 이상',
  );
  expect(describeCondition(written, undefined, [DONE])).toBe('매출 · 지점별로 본다');
  expect(withCondition({ description: `매출 · ${DONE}`, condition: DONE })).toEqual({
    description: '매출',
  });
});

it('keeps a description within its limit, and the condition in it', () => {
  const shown = describeCondition('가'.repeat(1000), DONE);
  expect(shown).toHaveLength(1000);
  expect(shown.endsWith(` · ${DONE}`)).toBe(true);
  expect(describeCondition('매출', '값'.repeat(3000)).length).toBeLessThanOrEqual(300);
});

it('knows a number that still counts like one before, and shows no condition that SQL does not have', () => {
  const sql = `SELECT SUM(CASE WHEN "주문상태" = '완료' THEN "금액" END) AS value FROM source`;
  const before = [{ blockId: 'a', sql, condition: DONE }];
  expect(conditionedLike({ sql }, before)?.condition).toBe(DONE);
  expect(conditionedLike({ sql: sql.replace('완료', '취소') }, before)).toBeUndefined();
  const plain = 'SELECT SUM("금액") AS value FROM source';
  const draft = (one: string) => ({
    databaseId: 1,
    title: 't',
    explanation: '',
    widgets: [
      {
        title: 't',
        description: '매출',
        type: 'BOARD_NUMERIC',
        sql: one,
        valueField: 'value',
        condition: DONE,
      },
    ],
  });
  expect(validateDraft(draft(plain)).widgets[0]).not.toHaveProperty('condition');
  expect(validateDraft(draft(sql)).widgets[0]).toMatchObject({
    description: `매출 · ${DONE}`,
    condition: DONE,
  });
});
