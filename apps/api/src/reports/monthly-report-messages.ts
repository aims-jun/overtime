import { formatKoreanMonth } from './monthly-dispatch-schedule';

export function sentMessage(
  month: string,
  headcount: number,
  totalMinutes: number,
): string {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const summary = `📎 ${formatKoreanMonth(month)} 연장 근무 이력입니다. 총 ${headcount}명, 합계 ${hours}시간 ${minutes}분.`;
  return headcount === 0 ? `${summary} 등록된 연장 근무가 없습니다.` : summary;
}

export function retryTomorrowMessage(month: string): string {
  return `⚠️ ${formatKoreanMonth(month)} 야근 리포트 자동 전송에 실패했습니다. 내일 다시 시도합니다.`;
}

export function missedMessage(month: string): string {
  return `⚠️ ${formatKoreanMonth(month)} 야근 리포트가 자동 전송되지 않았습니다. 수동 실행(--force)이 필요합니다.`;
}

export function uploadUncertainMessage(month: string): string {
  return `⚠️ ${formatKoreanMonth(month)} 야근 리포트 업로드 마지막 단계가 실패해 전송 여부를 확인할 수 없습니다. 자동 재시도는 하지 않습니다. 채널에 파일이 없으면 --force로 수동 실행해 주세요.`;
}

export function stalePendingMessage(month: string): string {
  return `⚠️ ${formatKoreanMonth(month)} 야근 리포트 전송 상태를 확인할 수 없습니다(업로드 후 기록 실패 가능). 채널에 파일이 있는지 확인하고 없으면 --force로 수동 실행해 주세요.`;
}
