/**
 * Points in time a second before and at Monday 00:00 in three zones, each with the Monday its week starts on there.
 * Checked against Python's zoneinfo. New York's clocks go forward on 2026-03-08 and back on 2026-11-01, both Sundays.
 */
export const WEEK_BOUNDARIES = [
  { at: '2026-03-02T04:59:59Z', seoul: '2026-03-02', utc: '2026-03-02', newYork: '2026-02-23' },
  { at: '2026-03-02T05:00:00Z', seoul: '2026-03-02', utc: '2026-03-02', newYork: '2026-03-02' },
  { at: '2026-03-08T14:59:59Z', seoul: '2026-03-02', utc: '2026-03-02', newYork: '2026-03-02' },
  { at: '2026-03-08T15:00:00Z', seoul: '2026-03-09', utc: '2026-03-02', newYork: '2026-03-02' },
  { at: '2026-03-08T23:59:59Z', seoul: '2026-03-09', utc: '2026-03-02', newYork: '2026-03-02' },
  { at: '2026-03-09T00:00:00Z', seoul: '2026-03-09', utc: '2026-03-09', newYork: '2026-03-02' },
  { at: '2026-03-09T03:59:59Z', seoul: '2026-03-09', utc: '2026-03-09', newYork: '2026-03-02' },
  { at: '2026-03-09T04:00:00Z', seoul: '2026-03-09', utc: '2026-03-09', newYork: '2026-03-09' },
  { at: '2026-11-02T04:59:59Z', seoul: '2026-11-02', utc: '2026-11-02', newYork: '2026-10-26' },
  { at: '2026-11-02T05:00:00Z', seoul: '2026-11-02', utc: '2026-11-02', newYork: '2026-11-02' },
];

export const BOUNDARY_ZONES = [
  ['Asia/Seoul', 'seoul'],
  ['UTC', 'utc'],
  ['America/New_York', 'newYork'],
] as const;

/** How many of the points in time fall in each week there. */
export const weeksIn = (zone: (typeof BOUNDARY_ZONES)[number][1]) =>
  WEEK_BOUNDARIES.reduce<Record<string, number>>(
    (weeks, row) => ({ ...weeks, [row[zone]]: (weeks[row[zone]] ?? 0) + 1 }),
    {},
  );
