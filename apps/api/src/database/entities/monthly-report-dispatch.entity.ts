import { Column, Entity, PrimaryColumn } from 'typeorm';

export type MonthlyReportDispatchStatus = 'pending' | 'sent' | 'missed';

@Entity('monthly_report_dispatches')
export class MonthlyReportDispatchEntity {
  /** 리포트 대상 월, 'YYYY-MM'. */
  @PrimaryColumn('text')
  month!: string;

  @Column('text')
  status!: MonthlyReportDispatchStatus;

  @Column('timestamptz', { name: 'claimed_at' })
  claimedAt!: Date;

  @Column('timestamptz', { name: 'sent_at', nullable: true })
  sentAt!: Date | null;

  @Column('text', { name: 'slack_file_id', nullable: true })
  slackFileId!: string | null;

  @Column('text', { name: 'slack_channel_id', nullable: true })
  slackChannelId!: string | null;
}
