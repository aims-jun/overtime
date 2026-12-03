import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { MonthlyReportDispatchEntity } from '../database/entities/monthly-report-dispatch.entity';
import type { SentDetails } from './monthly-report-dispatch.repository';
import { MonthlyReportDispatchRepository } from './monthly-report-dispatch.repository';

@Injectable()
export class TypeOrmMonthlyReportDispatchRepository extends MonthlyReportDispatchRepository {
  constructor(
    @InjectRepository(MonthlyReportDispatchEntity)
    private readonly dispatches: Repository<MonthlyReportDispatchEntity>,
  ) {
    super();
  }

  find(month: string): Promise<MonthlyReportDispatchEntity | null> {
    return this.dispatches.findOneBy({ month });
  }

  async claim(month: string, claimedAt: Date): Promise<boolean> {
    // TypeORM의 InsertResult.identifiers는 전달한 값으로 채워져 충돌 여부를 알 수 없다.
    // RETURNING으로 실제로 삽입된 행만 돌려받아 점유 성공을 판정한다.
    const inserted: unknown = await this.dispatches.query(
      `INSERT INTO monthly_report_dispatches (month, status, claimed_at)
       VALUES ($1, 'pending', $2)
       ON CONFLICT (month) DO NOTHING
       RETURNING month`,
      [month, claimedAt],
    );
    return Array.isArray(inserted) && inserted.length === 1;
  }

  async release(month: string): Promise<void> {
    await this.dispatches.delete({ month, status: 'pending' });
  }

  async markSent(month: string, details: SentDetails): Promise<void> {
    await this.dispatches.update(
      { month },
      {
        status: 'sent',
        sentAt: details.sentAt,
        slackFileId: details.slackFileId,
        slackChannelId: details.slackChannelId,
      },
    );
  }

  async recordMissed(month: string, at: Date): Promise<void> {
    await this.dispatches.upsert(
      { month, status: 'missed', claimedAt: at },
      { conflictPaths: ['month'] },
    );
  }

  async forceSent(month: string, details: SentDetails): Promise<void> {
    await this.dispatches.upsert(
      {
        month,
        status: 'sent',
        claimedAt: details.sentAt,
        sentAt: details.sentAt,
        slackFileId: details.slackFileId,
        slackChannelId: details.slackChannelId,
      },
      { conflictPaths: ['month'] },
    );
  }
}
