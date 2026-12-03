import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateMonthlyReportDispatches1764720000000 implements MigrationInterface {
  name = 'CreateMonthlyReportDispatches1764720000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE monthly_report_dispatches (
        month text PRIMARY KEY
          CONSTRAINT chk_monthly_report_dispatches_month
          CHECK (month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
        status text NOT NULL
          CONSTRAINT chk_monthly_report_dispatches_status
          CHECK (status IN ('pending', 'sent', 'missed')),
        claimed_at timestamptz NOT NULL,
        sent_at timestamptz,
        slack_file_id text,
        slack_channel_id text
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE monthly_report_dispatches');
  }
}
