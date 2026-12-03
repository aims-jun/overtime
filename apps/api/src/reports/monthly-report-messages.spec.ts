import {
  missedMessage,
  retryTomorrowMessage,
  sentMessage,
  stalePendingMessage,
  uploadUncertainMessage,
} from './monthly-report-messages';

describe('monthly report messages', () => {
  it('summarizes headcount and total hours', () => {
    expect(sentMessage('2026-11', 3, 750)).toBe(
      '📎 2026년 11월 연장 근무 이력입니다. 총 3명, 합계 12시간 30분.',
    );
  });

  it('notes an empty month', () => {
    expect(sentMessage('2026-11', 0, 0)).toBe(
      '📎 2026년 11월 연장 근무 이력입니다. 총 0명, 합계 0시간 0분. 등록된 연장 근무가 없습니다.',
    );
  });

  it('formats the retry warning', () => {
    expect(retryTomorrowMessage('2026-11')).toBe(
      '⚠️ 2026년 11월 야근 리포트 자동 전송에 실패했습니다. 내일 다시 시도합니다.',
    );
  });

  it('formats the missed warning', () => {
    expect(missedMessage('2026-11')).toBe(
      '⚠️ 2026년 11월 야근 리포트가 자동 전송되지 않았습니다. 수동 실행(--force)이 필요합니다.',
    );
  });

  it('formats the uncertain upload warning', () => {
    expect(uploadUncertainMessage('2026-11')).toBe(
      '⚠️ 2026년 11월 야근 리포트 업로드 마지막 단계가 실패해 전송 여부를 확인할 수 없습니다. 자동 재시도는 하지 않습니다. 채널에 파일이 없으면 --force로 수동 실행해 주세요.',
    );
  });

  it('formats the stale pending warning', () => {
    expect(stalePendingMessage('2026-11')).toBe(
      '⚠️ 2026년 11월 야근 리포트 전송 상태를 확인할 수 없습니다(업로드 후 기록 실패 가능). 채널에 파일이 있는지 확인하고 없으면 --force로 수동 실행해 주세요.',
    );
  });
});
