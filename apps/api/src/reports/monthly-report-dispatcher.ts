import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema';
import { decide, reportMonth, todayInSeoul } from './monthly-dispatch-schedule';
import { MonthlyReportDispatchRepository } from './monthly-report-dispatch.repository';
import {
  missedMessage,
  retryTomorrowMessage,
  sentMessage,
  stalePendingMessage,
  uploadUncertainMessage,
} from './monthly-report-messages';
import { ReportsService } from './reports.service';
import { SlackApiError, SlackFileUploader } from './slack-file-uploader';

export const SLACK_UPLOADER_FACTORY = Symbol('SLACK_UPLOADER_FACTORY');
export type SlackUploaderFactory = (token: string) => SlackFileUploader;

/** `pending` 행이 이 시간보다 오래 남아 있으면 상태를 알 수 없는 것으로 본다. */
const STALE_PENDING_MS = 24 * 60 * 60 * 1000;

export type DispatchOptions = {
  today?: string;
  force?: { month: string };
  now?: Date;
};

export type DispatchOutcome =
  | { month: string; action: 'sent'; slackFileId: string }
  | {
      month: string;
      action: 'skipped';
      reason:
        | 'before-target-day'
        | 'already-sent'
        | 'already-missed'
        | 'pending-elsewhere';
    }
  | {
      month: string;
      action: 'missed';
      reason: 'window-closed' | 'stale-pending';
    };

export class SlackNotConfiguredError extends Error {
  constructor() {
    super(
      'SLACK_BOT_TOKEN과 SLACK_REPORT_CHANNEL_ID가 모두 설정되어야 합니다.',
    );
    this.name = 'SlackNotConfiguredError';
  }
}

type SlackTarget = { uploader: SlackFileUploader; channelId: string };

@Injectable()
export class MonthlyReportDispatcher {
  private readonly logger = new Logger(MonthlyReportDispatcher.name);

  constructor(
    private readonly reports: ReportsService,
    private readonly dispatches: MonthlyReportDispatchRepository,
    private readonly config: ConfigService<Env, true>,
    @Inject(SLACK_UPLOADER_FACTORY)
    private readonly createUploader: SlackUploaderFactory,
  ) {}

  async run(options: DispatchOptions = {}): Promise<DispatchOutcome> {
    const slack = this.slackTarget();
    const now = options.now ?? new Date();

    if (options.force) {
      const month = options.force.month;
      const { fileId } = await this.generateAndUpload(slack, month);
      await this.dispatches.forceSent(month, {
        sentAt: now,
        slackFileId: fileId,
        slackChannelId: slack.channelId,
      });
      return { month, action: 'sent', slackFileId: fileId };
    }

    const today = options.today ?? todayInSeoul(now);
    const month = reportMonth(today);
    const existing = await this.dispatches.find(month);

    if (existing?.status === 'sent') {
      return { month, action: 'skipped', reason: 'already-sent' };
    }
    if (existing?.status === 'missed') {
      return { month, action: 'skipped', reason: 'already-missed' };
    }
    if (existing?.status === 'pending') {
      if (now.getTime() - existing.claimedAt.getTime() > STALE_PENDING_MS) {
        await this.warn(slack, stalePendingMessage(month));
        await this.dispatches.recordMissed(month, now);
        return { month, action: 'missed', reason: 'stale-pending' };
      }
      return { month, action: 'skipped', reason: 'pending-elsewhere' };
    }

    const decision = decide(today);
    if (decision === 'wait') {
      return { month, action: 'skipped', reason: 'before-target-day' };
    }
    if (decision === 'closed') {
      await this.warn(slack, missedMessage(month));
      await this.dispatches.recordMissed(month, now);
      return { month, action: 'missed', reason: 'window-closed' };
    }

    if (!(await this.dispatches.claim(month, now))) {
      return { month, action: 'skipped', reason: 'pending-elsewhere' };
    }

    let fileId: string;
    try {
      fileId = (await this.generateAndUpload(slack, month)).fileId;
    } catch (error) {
      // 마지막 단계(completeUploadExternal) 실패는 파일이 채널에 올라갔을 수도 있어
      // 점유를 유지하고 재시도하지 않는다. 그 전 단계 실패는 흔적이 없으니 내일 재시도.
      const keepClaim =
        error instanceof SlackApiError && error.stage === 'complete';
      if (keepClaim) {
        await this.warn(slack, uploadUncertainMessage(month));
      } else {
        await this.dispatches.release(month);
        await this.warn(slack, retryTomorrowMessage(month));
      }
      throw error;
    }

    await this.dispatches.markSent(month, {
      sentAt: now,
      slackFileId: fileId,
      slackChannelId: slack.channelId,
    });
    return { month, action: 'sent', slackFileId: fileId };
  }

  private slackTarget(): SlackTarget {
    const token = this.config.get('SLACK_BOT_TOKEN', { infer: true });
    const channelId = this.config.get('SLACK_REPORT_CHANNEL_ID', {
      infer: true,
    });
    if (!token || !channelId) {
      throw new SlackNotConfiguredError();
    }
    return { uploader: this.createUploader(token), channelId };
  }

  private async generateAndUpload(
    slack: SlackTarget,
    month: string,
  ): Promise<{ fileId: string }> {
    const [excel, summary] = await Promise.all([
      this.reports.excel({ month }),
      this.reports.monthly({ month }),
    ]);
    return slack.uploader.upload({
      channelId: slack.channelId,
      fileName: excel.fileName,
      title: excel.fileName,
      content: excel.buffer,
      initialComment: sentMessage(
        month,
        summary.totalsByUser.length,
        summary.totalMinutes,
      ),
    });
  }

  /** 경고 메시지는 best-effort. 실패해도 본 흐름을 막지 않는다. */
  private async warn(slack: SlackTarget, text: string): Promise<void> {
    try {
      await slack.uploader.postMessage(slack.channelId, text);
    } catch (error) {
      this.logger.warn(
        `Slack 경고 메시지 전송 실패: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
