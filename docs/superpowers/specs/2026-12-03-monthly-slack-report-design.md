# 월간 야근 리포트 Slack 자동 전송 설계

작성일: 2026-12-03

## 1. 의도와 배경

관리자는 매월 초 AIMS 야근 관리자 화면에 로그인해 전월 연장 근무 엑셀(`GET /api/admin/reports.xlsx?month=YYYY-MM`)을 내려받아 Slack에 올리고 있다. 월초 1~2일은 직원들의 전월 입력이 끝나지 않아 너무 이르고, 실제로는 3~5일 무렵에 받는다. 이 수작업을 없애고, 운영 서버가 정해진 날 아침에 전월 엑셀을 만들어 Slack 채널에 올리도록 자동화한다.

## 2. 목표 / 비목표 / 실패 조건

**목표**

- 매월 전월 전체(사용자 필터 없음) 연장 근무 엑셀을 사람 개입 없이 Slack 특정 채널에 파일로 올린다.
- 생성되는 파일은 관리자 화면에서 내려받는 파일과 바이트 단위로 동일한 생성 경로(`ReportsService.excel`)를 쓴다. 파일명도 같다(`연장 근무 이력_<부서>_<YYMM>.xlsx`).
- 실행일 규칙: **매월 3일 09:00(Asia/Seoul)**. 3일이 토요일·일요일 또는 **양력 고정 공휴일**이면 평일(비공휴일)이 될 때까지 하루씩 **앞당긴다**. 어떤 경우에도 1일보다 앞으로(전월로) 넘어가지 않는다. 1일이 주말·공휴일이어도 1일에 보낸다. (사용자 결정. 뒤로 미루지 않고 앞당기는 것, 공휴일도 보정하는 것 모두 사용자가 명시했다. 1·2일이 "이르다"는 배경과 다소 긴장이 있지만 감수한다.)
- 공휴일 목록은 양력 고정 8일만 정적 상수로 둔다: 1/1, 3/1, 5/5, 6/6, 8/15, 10/3, 10/9, 12/25. 설·추석·부처님오신날 등 음력 공휴일과 대체공휴일은 다루지 않는다. 실제로 3일 이하 날짜에 걸리는 것은 1/1, 3/1, 10/3이다.
- 같은 달에 두 번 올리지 않는다(멱등성).
- 서버가 실행일에 꺼져 있었거나 Slack 업로드가 실패했으면, 이후 날에 자동으로 따라잡는다.

**비목표**

- 음력 공휴일(설·추석 등)과 대체공휴일 보정. 양력 고정 공휴일만 다룬다.
- 사용자별 개별 리포트, DM 전송, 여러 채널 전송.
- 관리자 화면에서 "지금 보내기" 버튼 같은 UI.
- Slack 메시지 포맷의 세밀한 디자인(Block Kit 등). 짧은 텍스트 한 줄과 파일로 충분하다.

**실패 조건(기술적으로 동작해도 실패인 것)**

- 전월이 아닌 달의 리포트를 보낸다.
- 같은 달 파일이 채널에 두 번 올라간다.
- Slack 토큰이나 채널 ID가 없을 때 API 서버 자체가 기동하지 못한다. 전송 기능은 선택 기능이어야 한다.
- 전송 실패가 아무 흔적 없이 묻힌다.

## 3. 제약

- 운영 환경은 Oracle Always Free 단일 VM, Docker Compose(`compose.production.yaml`), systemd 타이머(`deploy/oracle/overtime-backup.timer`)를 이미 쓴다. 새 인프라(별도 워커, 외부 스케줄러, Nest 내부 스케줄러 패키지)는 추가하지 않는다.
- API 컨테이너는 비루트 사용자(uid 10001)로 돌고 쓰기 가능한 볼륨이 없다. 상태는 PostgreSQL에 둔다.
- 엑셀 엔드포인트는 Google 세션 + 관리자 권한이 필요하므로 HTTP로 자기 자신을 호출하지 않는다. 같은 프로세스 안에서 `ReportsService`를 직접 호출한다.
- Node 22, NestJS 11, TypeORM, luxon, zod가 이미 의존성에 있다. Slack SDK는 추가하지 않고 내장 `fetch`로 Slack Web API를 호출한다.
- 메모리 제약(API 컨테이너 상한 존재)이 있으므로 CLI는 실행 후 즉시 종료하는 일회성 프로세스로 만든다.

## 4. 결정된 설계

### 4.1 구성 요소

1. **실행 날짜 규칙 (순수 함수)** `apps/api/src/reports/monthly-dispatch-schedule.ts`
   - 입력: 오늘 날짜(Asia/Seoul 기준 `YYYY-MM-DD`), 규칙 상수 `{ day: 3, floorDay: 1, catchUpUntilDay: 7 }`, 공휴일 상수 `FIXED_PUBLIC_HOLIDAYS = ['01-01','03-01','05-05','06-06','08-15','10-03','10-09','12-25']`.
   - `targetDay(month)`: 3일에서 시작해 토/일 또는 공휴일이면 하루씩 앞당기고, `floorDay`(1일) 아래로는 내려가지 않는다.
   - `decide(today)`: `'wait'`(targetDay 이전) / `'dispatch'`(targetDay ≤ day ≤ catchUpUntilDay) / `'closed'`(catchUpUntilDay 이후) 세 값 중 하나를 돌려준다.
   - `reportMonth(today)`: 오늘이 속한 달의 전월 `YYYY-MM`.
   - 외부 입출력이 없어 단위 테스트로 모든 요일 조합을 고정한다(예: 2026-01-03 토 → 2일, 2026-05-03 일 → 1일, 2026-12-03 목 → 3일, 2026-10-03 토·개천절 → 2일(금), 2027-10-03 일 → 1일(금), 2026-03-03 화 → 3일(3/1 공휴일은 3일에 영향 없음), 2027-01-03 일 → 2일(토) → 1일(금·신정)이지만 하한이라 1일).

2. **전송 기록 테이블** (멱등성) — 설계자 결정
   - 마이그레이션 `0003-create-monthly-report-dispatches.ts`
   - 테이블 `monthly_report_dispatches`: `month text PRIMARY KEY` (`YYYY-MM`), `status text NOT NULL CHECK (status IN ('pending','sent','missed'))`, `claimed_at timestamptz NOT NULL`, `sent_at timestamptz NULL`, `slack_file_id text NULL`, `slack_channel_id text NULL`.
   - **먼저 점유하고 나중에 확정한다.** 디스패처는 업로드 전에 `status='pending'` 행을 INSERT(PK 충돌이면 종료)하고, 업로드 성공 후 `sent`로 UPDATE한다. 업로드와 기록 사이에 프로세스가 죽어도 다음 실행은 `pending` 행을 보고 다시 올리지 않는다. 대신 `pending`이 하루 넘게 남아 있으면 "중복 가능성, 수동 확인 필요" 경고를 Slack에 한 번 보내고(아래 4항) `missed`로 바꾼다. 이렇게 하면 "같은 달 두 번 업로드"가 구조적으로 막힌다.
   - `--force`는 해당 월 행을 `sent`로 upsert한다.
   - 런타임 DB 역할은 `docker/postgres/init-roles.sh`의 default privileges로 새 테이블에 SELECT/INSERT/UPDATE 권한을 자동으로 받는다. 추가 grant 절차는 필요 없다. 다만 마이그레이션 목록을 하드코딩한 곳(`typeorm.config.ts`, `sqlite-migration/post-verify.ts`, `test/reset-postgres.ts`, 운영 runbook)을 모두 갱신한다.

3. **Slack 업로드 클라이언트** `apps/api/src/reports/slack-file-uploader.ts`
   - Slack `files.uploadV2` 흐름: `files.getUploadURLExternal`(filename, length) → 발급된 URL에 바이트 POST → `files.completeUploadExternal`(files=[{id,title}], channel_id, initial_comment).
   - 필요한 봇 스코프: `files:write`(파일 업로드), `chat:write`(실패·누락 경고 메시지). 봇이 대상 채널에 초대되어 있어야 한다.
   - `fetch`를 주입 가능하게 만들어 단위 테스트에서 가짜 응답으로 세 단계 호출 순서와 실패 처리를 검증한다.
   - 반환: `{ fileId }`.

4. **전송 서비스** `apps/api/src/reports/monthly-report-dispatcher.ts`
   - 순서: 규칙 판정 → 기록 조회(이미 보냈으면 종료) → `ReportsService.excel({ month })` → `ReportsService.monthly({ month })`로 요약(총 인원, 총 시간) → Slack 업로드 → 기록 INSERT.
   - 메시지 본문(initial_comment): `📎 2026년 11월 연장 근무 이력입니다. 총 {인원}명, 합계 {H}시간 {M}분.` 기록이 0건이면 `등록된 연장 근무가 없습니다.`를 덧붙이고 파일은 그대로(빈 양식) 올린다.
   - 전송 실패 시: 예외를 던져 프로세스가 비정상 종료(exit 1)하고 journald에 남는다. 업로드 전에 실패했으면(`pending` 행 자체를 못 만들었거나 엑셀 생성 실패) `pending` 행을 지우고 종료하므로 다음 날 09:00에 자동 재시도된다(7일까지). Slack 업로드 3단계 중 마지막 `files.completeUploadExternal` 호출이 실패했을 때만 `pending` 행을 남겨 둔다(이 단계가 성공해야 채널에 파일이 보이므로, 그 전 단계 실패는 채널에 흔적이 없어 안전하게 재시도할 수 있다). 앞 두 단계 실패는 `pending`을 지우고 다음 날 재시도한다.
   - 실패 알림(설계자 결정): 전송 자체가 실패한 날에는 같은 채널에 `⚠️ 2026년 11월 야근 리포트 자동 전송에 실패했습니다. 내일 다시 시도합니다.` 한 줄을 best-effort로 보낸다. **따라잡기 창(7일)이 지났는데도 `sent` 행이 없으면** 8일 실행에서 `⚠️ 2026년 11월 야근 리포트가 자동 전송되지 않았습니다. 수동 실행(--force)이 필요합니다.`를 한 번 보내고 `status='missed'` 행을 기록해 두 번 알리지 않는다. 그 뒤로는 skip. 알림 자체의 실패는 무시한다.
   - 결과 요약을 표준 출력에 한 줄 JSON으로 남긴다: `{"month":"2026-11","action":"sent"|"skipped","reason":...}`.

5. **CLI 진입점** `apps/api/src/reports/monthly-report-cli.ts` → 빌드 후 `dist/reports/monthly-report-cli.js`
   - `NestFactory.createApplicationContext(AppModule)`로 컨텍스트만 띄우고(HTTP 리슨 없음) 전송 서비스 실행 후 `app.close()`.
   - 옵션: `--today=YYYY-MM-DD`(테스트/수동 재현용, 기본값은 Asia/Seoul 현재 날짜), `--force`(규칙 판정과 기록 검사를 건너뛰고 지정 월을 즉시 전송, `--month=YYYY-MM` 필수). `--force`는 수동 복구용이며 기록은 upsert한다.
   - `package.json` 스크립트 `report:dispatch` 추가.

6. **환경 변수** (`env.schema.ts`, `compose.production.yaml`, `deploy/oracle/production.env.example`)
   - `SLACK_BOT_TOKEN` (선택, 있으면 `xoxb-`로 시작), `SLACK_REPORT_CHANNEL_ID` (선택, `C` 또는 `G`로 시작하는 ID).
   - 둘 다 선택값이다. API 서버는 없어도 기동한다. CLI는 둘 중 하나라도 없으면 명확한 메시지와 exit 2로 종료한다.
   - 환경변수 이름은 `SLACK_REPORT_CHANNEL_ID` 하나로 고정하고 채널 이름(`#...`)은 받지 않는다. Slack API가 ID를 요구하기 때문이다.

7. **Compose 서비스** `compose.production.yaml`
   - `monthly-report` 서비스 추가: `api`와 같은 이미지·환경, `profiles: ["tools"]`로 평소 `up -d`에는 뜨지 않음, `command: ["node", "dist/reports/monthly-report-cli.js"]`, `depends_on: postgres(healthy)`, `restart: "no"`.
   - **`api` 서비스에는 Slack 변수를 전달하지 않는다**(설계자 결정). 외부에 노출된 API 프로세스가 `files:write` 토큰을 들고 있을 이유가 없다. `deploy/oracle/compose-config.test.sh`의 "api가 받으면 안 되는 비밀" 목록에 `SLACK_BOT_TOKEN`, `SLACK_REPORT_CHANNEL_ID`를 추가한다. 공통 env는 YAML anchor로 공유하고 Slack 변수만 `monthly-report`에 덧붙인다.

8. **systemd 유닛** `deploy/oracle/overtime-monthly-report.service`, `.timer`
   - timer: `OnCalendar=*-*-* 09:00:00 Asia/Seoul`, `Persistent=true`, `RandomizedDelaySec=2m`. 매일 돌고, 보낼지 말지는 CLI의 규칙이 결정한다. 이렇게 하면 "3일 09:00에 서버가 꺼져 있었다", "Slack이 그날 장애였다" 같은 경우도 다음 날 자동 처리된다.
   - service: 백업 유닛과 같은 형식(`Type=oneshot`, `User=root`, `EnvironmentFile=/opt/overtime/.env.production`, 0600 권한 사전 검사, `UMask=0077`). `ExecStart`는 `/opt/overtime` 작업 디렉터리에서
     `docker compose --env-file .env.production -f compose.production.yaml --profile tools run --rm --no-deps monthly-report`.
   - `deploy/oracle/systemd-units.test.sh`에 새 유닛의 계약 검사를 추가한다.

9. **문서** `docs/runbooks/oracle-deployment.md`에 절 추가: Slack 앱 생성(봇 토큰, `files:write`), 채널에 봇 초대, 채널 ID 확인 방법, env 설정, 타이머 enable, 수동 실행(`--force --month=`) 방법, 실패 시 확인 지점(journalctl 유닛 이름).

### 4.2 하루 흐름 예시

- 2026-12-01(화) 09:00: targetDay=3, today=1 → skip.
- 2026-12-03(목) 09:00: today=3 ≥ 3, 기록 없음 → 2026-11 엑셀 생성 → Slack 업로드 → 기록 저장.
- 2026-12-04 09:00: 기록 있음 → skip.
- 2027-01-03(일): 2일(토) → 1일(금, 신정 공휴일)이지만 하한이라 targetDay=1. 2027-01-01 09:00에 전송. 1일이 주말·공휴일이어도 1일에 보낸다.
- 2026-10-03(토, 개천절): targetDay=2(금). 2026-10-02 09:00에 전송.
- 2027-05-03(월)이지만 5월 1~2일이 주말: targetDay=3 그대로.

## 5. 테스트 전략

- 단위: 날짜 규칙(요일별 전수, wait/dispatch/closed 경계), Slack 업로더(3단계 호출, 실패 응답, `ok:false` 처리), 디스패처(이미 `sent`/`pending`이면 skip, `wait`면 skip, 성공 시 pending→sent, 업로드 전 실패 시 pending 삭제, 업로드 후 실패 시 pending 유지, `closed`에서 `missed` 기록 + 알림 1회).
- e2e(기존 PostgreSQL e2e 틀): 마이그레이션 후 테이블 존재, 디스패처가 가짜 Slack으로 한 번 보내고 두 번째 실행에서 skip 하는지, 동시 실행 두 개 중 하나만 업로드하는지(PK 충돌).
- 셸 계약 테스트: systemd 유닛 grep 검사, `compose-config.test.sh`에 `--profile tools` 서비스가 config를 통과하는지.

## 6. 빌더에게 맡기는 것

- 파일·클래스 이름의 세부, DI 구성(`ReportsModule`에 provider 추가 vs 별도 모듈).
- 기록 테이블 접근을 TypeORM 엔티티로 할지 쿼리러너로 할지.
- zod 스키마에서 compose 보간으로 들어오는 빈 문자열 `""`을 "없음"으로 취급하는 방식.
- 로그 포맷 세부.

## 7. 운영 전환 체크리스트 (코드 머지 후 사람이 할 일)

1. Slack 앱 만들기 → Bot Token Scopes `files:write`, `chat:write` → 워크스페이스에 설치 → `xoxb-` 토큰 확보.
2. 대상 채널 만들고 봇 초대(`/invite @앱이름`). 채널 ID 확보(채널 정보 하단).
3. `/opt/overtime/.env.production`에 `SLACK_BOT_TOKEN`, `SLACK_REPORT_CHANNEL_ID` 추가.
4. 이미지 배포, 마이그레이션 실행, 권한 grant.
5. `--force --month=<지난달>` 로 1회 수동 실행해 채널에 파일이 올라오는지 확인. (이 수동 실행이 기록을 남기므로 그 달은 자동 전송이 다시 일어나지 않는다.)
6. 타이머 enable: `systemctl enable --now overtime-monthly-report.timer`.

## 8. 결정 이력

- 2026-12-03: 주말과 양력 고정 공휴일 모두 앞당기기로 사용자 승인. 음력·대체공휴일은 범위 외.
