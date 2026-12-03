import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { AdminGuard } from '../common/admin.guard';
import { MonthlyReportDispatchEntity } from '../database/entities/monthly-report-dispatch.entity';
import { OvertimeRecordEntity } from '../database/entities/overtime-record.entity';
import { UserEntity } from '../database/entities/user.entity';
import { MonthlyReportDispatchRepository } from './monthly-report-dispatch.repository';
import {
  MonthlyReportDispatcher,
  SLACK_UPLOADER_FACTORY,
} from './monthly-report-dispatcher';
import type { SlackUploaderFactory } from './monthly-report-dispatcher';
import { ReportsController } from './reports.controller';
import { ReportsRepository } from './reports.repository';
import { ReportsService } from './reports.service';
import { SlackFileUploader } from './slack-file-uploader';
import { TypeOrmMonthlyReportDispatchRepository } from './typeorm-monthly-report-dispatch.repository';
import { TypeOrmReportsRepository } from './typeorm-reports.repository';

const createSlackUploader: SlackUploaderFactory = (token) =>
  new SlackFileUploader(token);

@Module({
  imports: [
    AuthModule,
    TypeOrmModule.forFeature([
      UserEntity,
      OvertimeRecordEntity,
      MonthlyReportDispatchEntity,
    ]),
  ],
  controllers: [ReportsController],
  providers: [
    AdminGuard,
    ReportsService,
    { provide: ReportsRepository, useClass: TypeOrmReportsRepository },
    {
      provide: MonthlyReportDispatchRepository,
      useClass: TypeOrmMonthlyReportDispatchRepository,
    },
    { provide: SLACK_UPLOADER_FACTORY, useValue: createSlackUploader },
    MonthlyReportDispatcher,
  ],
  exports: [MonthlyReportDispatcher],
})
export class ReportsModule {}
