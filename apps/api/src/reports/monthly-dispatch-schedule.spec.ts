import {
  decide,
  formatKoreanMonth,
  isNonWorkingDay,
  reportMonth,
  targetDay,
  todayInSeoul,
} from './monthly-dispatch-schedule';

describe('isNonWorkingDay', () => {
  it.each([
    ['2026-12-03', false], // 목
    ['2026-12-05', true], // 토
    ['2026-12-06', true], // 일
    ['2026-10-03', true], // 토·개천절
    ['2026-03-02', false], // 월, 3/1 다음 날
    ['2026-06-05', false], // 금, 6/6 전날
  ])('%s → %s', (date, expected) => {
    expect(isNonWorkingDay(date)).toBe(expected);
  });

  it('treats fixed public holidays as non-working even on weekdays', () => {
    expect(isNonWorkingDay('2026-12-25')).toBe(true); // 금
    expect(isNonWorkingDay('2026-06-06')).toBe(true); // 토
    expect(isNonWorkingDay('2027-03-01')).toBe(true); // 월
  });
});

describe('targetDay', () => {
  it.each([
    ['2026-12', 3], // 목
    ['2026-01', 2], // 3일 토 → 2일 금
    ['2026-05', 1], // 3일 일 → 2일 토 → 1일 금
    ['2026-10', 2], // 3일 토·개천절 → 2일 금
    ['2027-10', 1], // 3일 일 → 2일 토 → 1일 금
    ['2027-01', 1], // 3일 일 → 2일 토 → 1일 금·신정이지만 하한
    ['2026-03', 3], // 3/1 공휴일은 3일에 영향 없음
  ])('%s → %i', (month, day) => {
    expect(targetDay(month)).toBe(day);
  });
});

describe('reportMonth', () => {
  it('crosses the year boundary', () => {
    expect(reportMonth('2027-01-02')).toBe('2026-12');
  });

  it('returns the previous month', () => {
    expect(reportMonth('2026-12-03')).toBe('2026-11');
  });
});

describe('decide', () => {
  it.each([
    ['2026-12-02', 'wait'],
    ['2026-12-03', 'dispatch'],
    ['2026-12-07', 'dispatch'],
    ['2026-12-08', 'closed'],
    ['2026-01-01', 'wait'],
    ['2026-01-02', 'dispatch'],
    ['2027-01-01', 'dispatch'],
  ])('%s → %s', (today, decision) => {
    expect(decide(today)).toBe(decision);
  });
});

describe('todayInSeoul', () => {
  it('uses the Seoul calendar date', () => {
    expect(todayInSeoul(new Date('2026-12-02T16:00:00.000Z'))).toBe(
      '2026-12-03',
    );
  });
});

describe('formatKoreanMonth', () => {
  it('drops the leading zero', () => {
    expect(formatKoreanMonth('2026-03')).toBe('2026년 3월');
  });

  it('keeps two-digit months', () => {
    expect(formatKoreanMonth('2026-11')).toBe('2026년 11월');
  });
});
