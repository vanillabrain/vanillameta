import { weekOf } from './company-time';

describe('the week an instant falls in', () => {
  it.each([
    // Monday 00:00 in Seoul is Sunday 15:00 in UTC.
    ['2026-12-27T14:59:59Z', 'Asia/Seoul', '2026-12-21'],
    ['2026-12-27T15:00:00Z', 'Asia/Seoul', '2026-12-28'],
    ['2026-12-27T15:00:00Z', 'UTC', '2026-12-21'],
    ['2026-12-27T23:59:59Z', 'UTC', '2026-12-21'],
    ['2026-12-28T00:00:00Z', 'UTC', '2026-12-28'],
    // New York's clocks go forward on Sunday 2026-03-08 and back on Sunday 2026-11-01.
    ['2026-03-02T04:59:59Z', 'America/New_York', '2026-02-23'],
    ['2026-03-02T05:00:00Z', 'America/New_York', '2026-03-02'],
    ['2026-03-09T03:59:59Z', 'America/New_York', '2026-03-02'],
    ['2026-03-09T04:00:00Z', 'America/New_York', '2026-03-09'],
    ['2026-11-02T04:59:59Z', 'America/New_York', '2026-10-26'],
    ['2026-11-02T05:00:00Z', 'America/New_York', '2026-11-02'],
    // The week of the turn of the year begins in the old year.
    ['2026-12-31T15:00:00Z', 'Asia/Seoul', '2026-12-28'],
    ['2027-01-03T14:59:59Z', 'Asia/Seoul', '2026-12-28'],
    ['2027-01-03T15:00:00Z', 'Asia/Seoul', '2027-01-04'],
  ])('%s in %s belongs to the week of %s', (instant, timeZone, monday) => {
    expect(weekOf(new Date(instant), timeZone)).toBe(monday);
  });
});
