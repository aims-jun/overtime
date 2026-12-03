import { DateTime } from 'luxon';

const TIME_ZONE = 'Asia/Seoul';

export type DispatchRule = {
  day: number;
  floorDay: number;
  catchUpUntilDay: number;
};

export const DEFAULT_DISPATCH_RULE: DispatchRule = {
  day: 3,
  floorDay: 1,
  catchUpUntilDay: 7,
};

/** 양력 고정 공휴일(MM-DD). 음력·대체공휴일은 다루지 않는다. */
export const FIXED_PUBLIC_HOLIDAYS: readonly string[] = [
  '01-01',
  '03-01',
  '05-05',
  '06-06',
  '08-15',
  '10-03',
  '10-09',
  '12-25',
];

export type DispatchDecision = 'wait' | 'dispatch' | 'closed';

function seoulDate(date: string): DateTime {
  const parsed = DateTime.fromISO(date, { zone: TIME_ZONE });
  if (!parsed.isValid) {
    throw new Error(`유효하지 않은 날짜입니다: ${date}`);
  }
  return parsed;
}

export function isNonWorkingDay(date: string): boolean {
  const day = seoulDate(date);
  if (day.weekday === 6 || day.weekday === 7) {
    return true;
  }
  return FIXED_PUBLIC_HOLIDAYS.includes(day.toFormat('MM-dd'));
}

export function targetDay(
  month: string,
  rule: DispatchRule = DEFAULT_DISPATCH_RULE,
): number {
  let day = rule.day;
  while (day > rule.floorDay && isNonWorkingDay(`${month}-${pad(day)}`)) {
    day -= 1;
  }
  return Math.max(rule.floorDay, day);
}

export function reportMonth(today: string): string {
  return seoulDate(today).minus({ months: 1 }).toFormat('yyyy-MM');
}

export function decide(
  today: string,
  rule: DispatchRule = DEFAULT_DISPATCH_RULE,
): DispatchDecision {
  const date = seoulDate(today);
  const target = targetDay(date.toFormat('yyyy-MM'), rule);
  if (date.day < target) {
    return 'wait';
  }
  if (date.day > rule.catchUpUntilDay) {
    return 'closed';
  }
  return 'dispatch';
}

export function todayInSeoul(now: Date = new Date()): string {
  return DateTime.fromJSDate(now).setZone(TIME_ZONE).toFormat('yyyy-MM-dd');
}

export function formatKoreanMonth(month: string): string {
  const [year, monthNumber] = month.split('-');
  return `${year}년 ${Number(monthNumber)}월`;
}

function pad(day: number): string {
  return String(day).padStart(2, '0');
}
