import { NestFactory } from '@nestjs/core';
import { CliUsageError, parseCliArgs } from './monthly-report-cli-args';
import {
  MonthlyReportDispatcher,
  SlackNotConfiguredError,
} from './monthly-report-dispatcher';

/**
 * 월간 야근 리포트를 Slack으로 보내는 일회성 CLI.
 * 종료 코드: 0 정상(sent/skipped/missed), 1 실행 오류, 2 인자·설정 오류.
 *
 * AppModule은 import 시점에 환경변수를 검증하므로, 인자 오류를 먼저 걸러내기
 * 위해 인자 파싱 뒤에 동적으로 불러온다.
 */
async function main(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));

  const { AppModule } = await import('../app.module.js');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  try {
    const outcome = await app.get(MonthlyReportDispatcher).run(options);
    console.log(JSON.stringify(outcome));
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    if (
      error instanceof CliUsageError ||
      error instanceof SlackNotConfiguredError
    ) {
      console.error(error.message);
      process.exitCode = 2;
      return;
    }
    console.error(
      'Monthly report dispatch failed:',
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    );
    process.exitCode = 1;
  });
}
