import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { MonthlyReportDispatchRepository } from '../src/reports/monthly-report-dispatch.repository';
import {
  MonthlyReportDispatcher,
  SLACK_UPLOADER_FACTORY,
} from '../src/reports/monthly-report-dispatcher';
import type { SlackFileUploader } from '../src/reports/slack-file-uploader';
import type { SlackUploadRequest } from '../src/reports/slack-file-uploader';

class FakeSlackUploader {
  uploads: SlackUploadRequest[] = [];
  messages: string[] = [];

  async upload(request: SlackUploadRequest): Promise<{ fileId: string }> {
    // 두 실행이 겹칠 때 둘 다 "업로드 중" 상태를 거치도록 한 틱 양보한다.
    await new Promise((resolve) => setImmediate(resolve));
    this.uploads.push(request);
    return { fileId: `F-${this.uploads.length}` };
  }

  postMessage(_channelId: string, text: string): Promise<void> {
    this.messages.push(text);
    return Promise.resolve();
  }
}

describe('monthly report dispatch (PostgreSQL)', () => {
  let app: INestApplicationContext;
  let dataSource: DataSource;
  let dispatcher: MonthlyReportDispatcher;
  let slack: FakeSlackUploader;

  beforeAll(() => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-test';
    process.env.SLACK_REPORT_CHANNEL_ID = 'C0TEST';
  });

  afterAll(() => {
    delete process.env.SLACK_BOT_TOKEN;
    delete process.env.SLACK_REPORT_CHANNEL_ID;
  });

  beforeEach(async () => {
    slack = new FakeSlackUploader();
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SLACK_UPLOADER_FACTORY)
      .useValue(() => slack as unknown as SlackFileUploader)
      .compile();
    app = await module.createNestApplication().init();
    dispatcher = app.get(MonthlyReportDispatcher);
    dataSource = app.get(DataSource);
  });

  afterEach(async () => app.close());

  async function seedNovemberRecord(): Promise<void> {
    const userId = '0f2b6a1c-3a3e-4d4e-9b1f-8c2d7e6f5a40';
    await dataSource.query(
      `INSERT INTO users (id, google_subject, email, name, last_login_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        userId,
        'monthly-report-user',
        'worker@company.com',
        '김직원',
        '2026-11-10T00:00:00.000Z',
      ],
    );
    await dataSource.query(
      `INSERT INTO overtime_records (
         id, user_id, work_date, start_at, end_at, duration_minutes, reason
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        '7d1d3b7e-5e0a-4a56-8c3b-2f4a9e1c6d21',
        userId,
        '2026-11-10',
        '2026-11-10T09:00:00.000Z',
        '2026-11-10T10:00:00.000Z',
        60,
        '배포 대응',
      ],
    );
  }

  it('sends once, then skips', async () => {
    await seedNovemberRecord();

    const first = await dispatcher.run({ today: '2026-12-03' });

    expect(first).toEqual({
      month: '2026-11',
      action: 'sent',
      slackFileId: 'F-1',
    });
    expect(slack.uploads).toHaveLength(1);
    expect(slack.uploads[0].channelId).toBe('C0TEST');
    expect(slack.uploads[0].fileName).toBe('연장 근무 이력_IT개발팀_2611.xlsx');
    expect(slack.uploads[0].initialComment).toBe(
      '📎 2026년 11월 연장 근무 이력입니다. 총 1명, 합계 1시간 0분.',
    );
    expect(slack.uploads[0].content.length).toBeGreaterThan(0);

    expect(await dispatcher.run({ today: '2026-12-04' })).toEqual({
      month: '2026-11',
      action: 'skipped',
      reason: 'already-sent',
    });
    expect(slack.uploads).toHaveLength(1);
    expect(
      await dataSource.query(
        'SELECT status, slack_file_id, slack_channel_id FROM monthly_report_dispatches',
      ),
    ).toEqual([
      { status: 'sent', slack_file_id: 'F-1', slack_channel_id: 'C0TEST' },
    ]);
  });

  it('uploads exactly once when two runs race', async () => {
    const results = await Promise.all([
      dispatcher.run({ today: '2026-12-03' }),
      dispatcher.run({ today: '2026-12-03' }),
    ]);

    expect(results.filter((result) => result.action === 'sent')).toHaveLength(
      1,
    );
    expect(
      results.filter(
        (result) =>
          result.action === 'skipped' && result.reason === 'pending-elsewhere',
      ),
    ).toHaveLength(1);
    expect(slack.uploads).toHaveLength(1);
  });

  it('sends an empty workbook when the month has no records', async () => {
    const outcome = await dispatcher.run({ today: '2026-12-03' });

    expect(outcome.action).toBe('sent');
    expect(slack.uploads[0].initialComment).toBe(
      '📎 2026년 11월 연장 근무 이력입니다. 총 0명, 합계 0시간 0분. 등록된 연장 근무가 없습니다.',
    );
  });

  it('lets only the first claim of a month succeed', async () => {
    const repository = app.get(MonthlyReportDispatchRepository);
    const at = new Date('2026-12-03T00:00:00.000Z');

    expect(await repository.claim('2026-11', at)).toBe(true);
    expect(await repository.claim('2026-11', at)).toBe(false);
    expect(
      await dataSource.query(
        'SELECT status FROM monthly_report_dispatches WHERE month = $1',
        ['2026-11'],
      ),
    ).toEqual([{ status: 'pending' }]);
  });

  it('records a missed month once after the catch-up window', async () => {
    expect(await dispatcher.run({ today: '2026-12-08' })).toEqual({
      month: '2026-11',
      action: 'missed',
      reason: 'window-closed',
    });
    expect(await dispatcher.run({ today: '2026-12-09' })).toEqual({
      month: '2026-11',
      action: 'skipped',
      reason: 'already-missed',
    });
    expect(slack.messages).toEqual([
      '⚠️ 2026년 11월 야근 리포트가 자동 전송되지 않았습니다. 수동 실행(--force)이 필요합니다.',
    ]);
    expect(slack.uploads).toHaveLength(0);
  });
});
