import type { DispatchOptions } from './monthly-report-dispatcher';

const DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export const USAGE =
  'Usage: monthly-report-cli [--today=YYYY-MM-DD] | [--force --month=YYYY-MM]';

export class CliUsageError extends Error {
  constructor(message: string) {
    super(`${message}\n${USAGE}`);
    this.name = 'CliUsageError';
  }
}

/** `process.argv.slice(2)`를 DispatchOptions로 바꾼다. */
export function parseCliArgs(argv: string[]): DispatchOptions {
  let today: string | undefined;
  let month: string | undefined;
  let force = false;

  for (const argument of argv) {
    if (argument === '--force') {
      force = true;
    } else if (argument.startsWith('--today=')) {
      today = argument.slice('--today='.length);
      if (!DATE_PATTERN.test(today)) {
        throw new CliUsageError(`--today 값이 YYYY-MM-DD가 아닙니다: ${today}`);
      }
    } else if (argument.startsWith('--month=')) {
      month = argument.slice('--month='.length);
      if (!MONTH_PATTERN.test(month)) {
        throw new CliUsageError(`--month 값이 YYYY-MM이 아닙니다: ${month}`);
      }
    } else {
      throw new CliUsageError(`알 수 없는 인자입니다: ${argument}`);
    }
  }

  if (force && !month) {
    throw new CliUsageError('--force에는 --month=YYYY-MM이 필요합니다.');
  }
  if (month && !force) {
    throw new CliUsageError('--month는 --force와 함께만 쓸 수 있습니다.');
  }

  const options: DispatchOptions = {};
  if (today) {
    options.today = today;
  }
  if (force && month) {
    options.force = { month };
  }
  return options;
}
