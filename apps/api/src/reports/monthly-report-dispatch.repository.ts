import type { MonthlyReportDispatchEntity } from '../database/entities/monthly-report-dispatch.entity';

export type SentDetails = {
  sentAt: Date;
  slackFileId: string;
  slackChannelId: string;
};

export abstract class MonthlyReportDispatchRepository {
  abstract find(month: string): Promise<MonthlyReportDispatchEntity | null>;
  /** `pending` 행을 INSERT한다. 이미 행이 있으면 false. */
  abstract claim(month: string, claimedAt: Date): Promise<boolean>;
  /** 내가 점유한 `pending` 행을 지운다. */
  abstract release(month: string): Promise<void>;
  abstract markSent(month: string, details: SentDetails): Promise<void>;
  abstract recordMissed(month: string, at: Date): Promise<void>;
  abstract forceSent(month: string, details: SentDetails): Promise<void>;
}
