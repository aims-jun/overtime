import { CliUsageError, parseCliArgs } from './monthly-report-cli-args';

describe('parseCliArgs', () => {
  it('returns no options for an empty argv', () => {
    expect(parseCliArgs([])).toEqual({});
  });

  it('accepts --today', () => {
    expect(parseCliArgs(['--today=2026-12-03'])).toEqual({
      today: '2026-12-03',
    });
  });

  it('accepts --force with --month', () => {
    expect(parseCliArgs(['--force', '--month=2026-11'])).toEqual({
      force: { month: '2026-11' },
    });
  });

  it('rejects --force without --month', () => {
    expect(() => parseCliArgs(['--force'])).toThrow(CliUsageError);
  });

  it('rejects --month without --force', () => {
    expect(() => parseCliArgs(['--month=2026-11'])).toThrow(CliUsageError);
  });

  it.each(['2026-13-01', '2026-1-01', 'yesterday'])(
    'rejects an invalid --today: %s',
    (today) => {
      expect(() => parseCliArgs([`--today=${today}`])).toThrow(CliUsageError);
    },
  );

  it('rejects an invalid --month', () => {
    expect(() => parseCliArgs(['--force', '--month=2026-13'])).toThrow(
      CliUsageError,
    );
  });

  it('rejects unknown flags', () => {
    expect(() => parseCliArgs(['--bogus'])).toThrow(CliUsageError);
  });
});
