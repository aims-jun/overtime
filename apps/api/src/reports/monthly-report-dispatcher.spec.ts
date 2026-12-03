import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema';
import type { MonthlyReportDispatchEntity } from '../database/entities/monthly-report-dispatch.entity';
import type { SentDetails } from './monthly-report-dispatch.repository';
import { MonthlyReportDispatchRepository } from './monthly-report-dispatch.repository';
import {
  MonthlyReportDispatcher,
  SlackNotConfiguredError,
} from './monthly-report-dispatcher';
import {
  missedMessage,
  retryTomorrowMessage,
  sentMessage,
  stalePendingMessage,
  uploadUncertainMessage,
} from './monthly-report-messages';
import type { ReportsService } from './reports.service';
import { SlackApiError, SlackFileUploader } from './slack-file-uploader';

class InMemoryDispatchRepository extends MonthlyReportDispatchRepository {
  rows = new Map<string, MonthlyReportDispatchEntity>();

  seed(row: MonthlyReportDispatchEntity): void {
    this.rows.set(row.month, row);
  }

  find(month: string): Promise<MonthlyReportDispatchEntity | null> {
    return Promise.resolve(this.rows.get(month) ?? null);
  }

  claim(month: string, claimedAt: Date): Promise<boolean> {
    if (this.rows.has(month)) {
      return Promise.resolve(false);
    }
    this.rows.set(month, {
      month,
      status: 'pending',
      claimedAt,
      sentAt: null,
      slackFileId: null,
      slackChannelId: null,
    });
    return Promise.resolve(true);
  }

  release(month: string): Promise<void> {
    if (this.rows.get(month)?.status === 'pending') {
      this.rows.delete(month);
    }
    return Promise.resolve();
  }

  markSent(month: string, details: SentDetails): Promise<void> {
    const row = this.rows.get(month);
    if (row) {
      Object.assign(row, { status: 'sent', ...details });
    }
    return Promise.resolve();
  }

  recordMissed(month: string, at: Date): Promise<void> {
    this.rows.set(month, {
      month,
      status: 'missed',
      claimedAt: at,
      sentAt: null,
      slackFileId: null,
      slackChannelId: null,
    });
    return Promise.resolve();
  }

  forceSent(month: string, details: SentDetails): Promise<void> {
    this.rows.set(month, {
      month,
      status: 'sent',
      claimedAt: details.sentAt,
      ...details,
    });
    return Promise.resolve();
  }
}

type Fixture = {
  dispatcher: MonthlyReportDispatcher;
  repo: InMemoryDispatchRepository;
  reports: { excel: jest.Mock; monthly: jest.Mock };
  uploader: { upload: jest.Mock; postMessage: jest.Mock };
  createUploader: jest.Mock;
};

function fixture(env: Partial<Env> = {}): Fixture {
  const values: Partial<Env> = {
    SLACK_BOT_TOKEN: 'xoxb-test',
    SLACK_REPORT_CHANNEL_ID: 'C1',
    ...env,
  };
  const config = {
    get: jest.fn((key: keyof Env) => values[key]),
  } as unknown as ConfigService<Env, true>;
  const reports = {
    excel: jest.fn().mockResolvedValue({
      buffer: Buffer.from('xlsx'),
      fileName: '연장 근무 이력_IT개발팀_2611.xlsx',
      asciiFileName: 'overtime-2611.xlsx',
    }),
    monthly: jest.fn().mockResolvedValue({
      month: '2026-11',
      totalMinutes: 90,
      totalsByUser: [{}, {}],
      records: [],
    }),
  };
  const uploader = {
    upload: jest.fn().mockResolvedValue({ fileId: 'F1' }),
    postMessage: jest.fn().mockResolvedValue(undefined),
  };
  const createUploader = jest.fn(
    () => uploader as unknown as SlackFileUploader,
  );
  const repo = new InMemoryDispatchRepository();
  const dispatcher = new MonthlyReportDispatcher(
    reports as unknown as ReportsService,
    repo,
    config,
    createUploader,
  );
  return { dispatcher, repo, reports, uploader, createUploader };
}

const now = new Date('2026-12-03T00:00:00.000Z');
const base = { today: '2026-12-03', now };

function row(
  status: MonthlyReportDispatchEntity['status'],
  claimedAt: Date,
): MonthlyReportDispatchEntity {
  return {
    month: '2026-11',
    status,
    claimedAt,
    sentAt: null,
    slackFileId: null,
    slackChannelId: null,
  };
}

describe('MonthlyReportDispatcher', () => {
  it('throws SlackNotConfiguredError without a token', async () => {
    const { dispatcher, reports } = fixture({ SLACK_BOT_TOKEN: undefined });

    await expect(dispatcher.run(base)).rejects.toBeInstanceOf(
      SlackNotConfiguredError,
    );
    expect(reports.excel).not.toHaveBeenCalled();
  });

  it('throws SlackNotConfiguredError without a channel', async () => {
    const { dispatcher } = fixture({ SLACK_REPORT_CHANNEL_ID: undefined });

    await expect(dispatcher.run(base)).rejects.toBeInstanceOf(
      SlackNotConfiguredError,
    );
  });

  it('skips before the target day', async () => {
    const { dispatcher, uploader, repo } = fixture();

    expect(await dispatcher.run({ ...base, today: '2026-12-02' })).toEqual({
      month: '2026-11',
      action: 'skipped',
      reason: 'before-target-day',
    });
    expect(uploader.upload).not.toHaveBeenCalled();
    expect(repo.rows.size).toBe(0);
  });

  it('claims, uploads the excel and marks sent', async () => {
    const { dispatcher, reports, uploader, repo, createUploader } = fixture();

    const outcome = await dispatcher.run(base);

    expect(outcome).toEqual({
      month: '2026-11',
      action: 'sent',
      slackFileId: 'F1',
    });
    expect(createUploader).toHaveBeenCalledWith('xoxb-test');
    expect(reports.excel).toHaveBeenCalledWith({ month: '2026-11' });
    expect(reports.monthly).toHaveBeenCalledWith({ month: '2026-11' });
    expect(uploader.upload).toHaveBeenCalledWith({
      channelId: 'C1',
      fileName: '연장 근무 이력_IT개발팀_2611.xlsx',
      title: '연장 근무 이력_IT개발팀_2611.xlsx',
      content: Buffer.from('xlsx'),
      initialComment: sentMessage('2026-11', 2, 90),
    });
    expect(repo.rows.get('2026-11')).toEqual({
      month: '2026-11',
      status: 'sent',
      claimedAt: now,
      sentAt: now,
      slackFileId: 'F1',
      slackChannelId: 'C1',
    });
    expect(uploader.postMessage).not.toHaveBeenCalled();
  });

  it('skips when already sent', async () => {
    const { dispatcher, uploader, repo } = fixture();
    repo.seed(row('sent', new Date('2026-12-03T00:00:00.000Z')));

    expect(await dispatcher.run({ ...base, today: '2026-12-04' })).toEqual({
      month: '2026-11',
      action: 'skipped',
      reason: 'already-sent',
    });
    expect(uploader.upload).not.toHaveBeenCalled();
  });

  it('skips when already missed', async () => {
    const { dispatcher, uploader, repo } = fixture();
    repo.seed(row('missed', now));

    expect(await dispatcher.run({ ...base, today: '2026-12-09' })).toEqual({
      month: '2026-11',
      action: 'skipped',
      reason: 'already-missed',
    });
    expect(uploader.postMessage).not.toHaveBeenCalled();
  });

  it('skips when a fresh pending row exists', async () => {
    const { dispatcher, uploader, repo } = fixture();
    repo.seed(row('pending', new Date(now.getTime() - 60 * 60 * 1000)));

    expect(await dispatcher.run(base)).toEqual({
      month: '2026-11',
      action: 'skipped',
      reason: 'pending-elsewhere',
    });
    expect(uploader.upload).not.toHaveBeenCalled();
    expect(uploader.postMessage).not.toHaveBeenCalled();
  });

  it('marks stale pending as missed and warns once', async () => {
    const { dispatcher, uploader, repo } = fixture();
    repo.seed(row('pending', new Date(now.getTime() - 25 * 60 * 60 * 1000)));

    expect(await dispatcher.run(base)).toEqual({
      month: '2026-11',
      action: 'missed',
      reason: 'stale-pending',
    });
    expect(uploader.postMessage).toHaveBeenCalledWith(
      'C1',
      stalePendingMessage('2026-11'),
    );
    expect(uploader.upload).not.toHaveBeenCalled();
    expect(repo.rows.get('2026-11')?.status).toBe('missed');
  });

  it('marks missed and warns when the window closed', async () => {
    const { dispatcher, uploader, repo } = fixture();

    expect(await dispatcher.run({ ...base, today: '2026-12-08' })).toEqual({
      month: '2026-11',
      action: 'missed',
      reason: 'window-closed',
    });
    expect(uploader.postMessage).toHaveBeenCalledWith(
      'C1',
      missedMessage('2026-11'),
    );
    expect(repo.rows.get('2026-11')?.status).toBe('missed');
  });

  it('releases the claim when excel generation fails', async () => {
    const { dispatcher, reports, uploader, repo } = fixture();
    reports.excel.mockRejectedValue(new Error('db down'));

    await expect(dispatcher.run(base)).rejects.toThrow('db down');
    expect(repo.rows.has('2026-11')).toBe(false);
    expect(uploader.upload).not.toHaveBeenCalled();
    expect(uploader.postMessage).toHaveBeenCalledWith(
      'C1',
      retryTomorrowMessage('2026-11'),
    );
  });

  it('releases the claim when upload fails before complete', async () => {
    const { dispatcher, uploader, repo } = fixture();
    uploader.upload.mockRejectedValue(
      new SlackApiError('prepare', 'invalid_auth'),
    );

    await expect(dispatcher.run(base)).rejects.toBeInstanceOf(SlackApiError);
    expect(repo.rows.has('2026-11')).toBe(false);
    expect(uploader.postMessage).toHaveBeenCalledWith(
      'C1',
      retryTomorrowMessage('2026-11'),
    );
  });

  it('keeps the claim when completeUploadExternal fails', async () => {
    const { dispatcher, uploader, repo } = fixture();
    uploader.upload.mockRejectedValue(new SlackApiError('complete', 'timeout'));

    await expect(dispatcher.run(base)).rejects.toBeInstanceOf(SlackApiError);
    expect(repo.rows.get('2026-11')?.status).toBe('pending');
    expect(uploader.postMessage).toHaveBeenCalledWith(
      'C1',
      uploadUncertainMessage('2026-11'),
    );
    expect(uploader.postMessage).not.toHaveBeenCalledWith(
      'C1',
      retryTomorrowMessage('2026-11'),
    );
  });

  it('ignores failures of the warning message itself', async () => {
    const { dispatcher, uploader, repo } = fixture();
    uploader.postMessage.mockRejectedValue(
      new SlackApiError('message', 'channel_not_found'),
    );

    expect(await dispatcher.run({ ...base, today: '2026-12-08' })).toEqual({
      month: '2026-11',
      action: 'missed',
      reason: 'window-closed',
    });
    expect(repo.rows.get('2026-11')?.status).toBe('missed');
  });

  it('force sends the given month and upserts sent', async () => {
    const { dispatcher, reports, uploader, repo } = fixture();
    repo.seed({ ...row('missed', now), month: '2026-10' });
    reports.excel.mockResolvedValue({
      buffer: Buffer.from('xlsx'),
      fileName: '연장 근무 이력_IT개발팀_2610.xlsx',
      asciiFileName: 'overtime-2610.xlsx',
    });

    expect(await dispatcher.run({ force: { month: '2026-10' }, now })).toEqual({
      month: '2026-10',
      action: 'sent',
      slackFileId: 'F1',
    });
    expect(reports.excel).toHaveBeenCalledWith({ month: '2026-10' });
    expect(uploader.upload).toHaveBeenCalledTimes(1);
    expect(repo.rows.get('2026-10')).toMatchObject({
      status: 'sent',
      slackFileId: 'F1',
      slackChannelId: 'C1',
      sentAt: now,
    });
  });
});
