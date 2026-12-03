# 월간 야근 리포트 Slack 자동 전송 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 운영 서버가 매월 3일(주말·공휴일이면 앞당김) 09:00 KST에 전월 연장 근무 엑셀을 생성해 Slack 채널에 올리고, 같은 달을 두 번 올리지 않는다.

**Architecture:** systemd 타이머가 매일 09:00에 API 이미지로 일회성 `monthly-report` 컨테이너를 실행한다. 컨테이너 안의 Nest CLI가 날짜 규칙(순수 함수)으로 보낼지 결정하고, `monthly_report_dispatches` 테이블에 `pending` 행을 먼저 점유한 뒤 기존 `ReportsService.excel`로 엑셀을 만들어 Slack `files.uploadV2` 3단계 API로 올리고 `sent`로 확정한다. Slack 호출은 내장 `fetch`로 하고 SDK는 쓰지 않는다.

**Tech Stack:** NestJS 11 (`createApplicationContext`), TypeORM + PostgreSQL 17, luxon, zod 4, Node 22 `fetch`, Docker Compose profiles, systemd timer, Jest 30.

**Spec:** `docs/superpowers/specs/2026-12-03-monthly-slack-report-design.md`

## Global Constraints

- 시간대는 항상 `Asia/Seoul`. 날짜 문자열은 `YYYY-MM-DD`, 월은 `YYYY-MM`.
- 규칙 상수: `{ day: 3, floorDay: 1, catchUpUntilDay: 7 }`. 공휴일 상수 `['01-01','03-01','05-05','06-06','08-15','10-03','10-09','12-25']`.
- 새 npm 의존성 추가 금지(Slack SDK 포함).
- `SLACK_BOT_TOKEN`, `SLACK_REPORT_CHANNEL_ID`는 선택값. 없어도 API 서버는 기동. `api` 컨테이너에는 전달하지 않는다.
- 엑셀 생성 경로는 기존 `ReportsService.excel`만 사용. 파일명 변경 금지.
- Slack 메시지 문구는 아래 Task 5의 상수를 글자 그대로 사용.
- 커밋 메시지는 기존 conventional 스타일(`feat(api): …`, `test(api): …`, `chore(deploy): …`). 각 커밋 끝에 `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`.
- 기존 테스트 명령: 단위 `npm test -w apps/api -- <pattern>`, e2e `npm run test:e2e -w apps/api`(로컬 PostgreSQL 55432 필요, `docker compose up -d postgres`), 셸 계약 `bash deploy/oracle/systemd-units.test.sh`, `bash deploy/oracle/compose-config.test.sh`.

## Review Focus

1. **1일이 주말·공휴일인 달** (예: 2027-01-03 일 → 2일 토 → 1일 금·신정): 하한 때문에 1일에 보내야 하며 전월(12월)로 넘어가면 안 된다. → Task 1 테스트.
2. **`--today`로 2월 1일 같은 월초 날짜를 넣었을 때 reportMonth**: 전월이 12월이면 연도가 바뀌어야 한다(`2027-01-02` → `2026-12`). → Task 1 테스트.
3. **compose 보간으로 빈 문자열이 들어온 Slack 변수**: `SLACK_BOT_TOKEN=""`는 "없음"으로 취급되어 API 기동을 막지 않아야 한다. → Task 3 테스트.
4. **Slack `ok: false` 응답**: HTTP 200이지만 `{ok:false,error:"not_in_channel"}`인 경우를 실패로 처리하고 어느 단계인지 알려야 한다. → Task 4 테스트.
5. **같은 09:00에 두 프로세스가 겹쳐 실행**(타이머 재시작 등): 둘 중 하나만 업로드해야 한다. → Task 9 e2e 테스트.

---

### Task 1: 날짜 규칙 순수 모듈

**Files:**
- Create: `apps/api/src/reports/monthly-dispatch-schedule.ts`
- Test: `apps/api/src/reports/monthly-dispatch-schedule.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export type DispatchRule = { day: number; floorDay: number; catchUpUntilDay: number };
  export const DEFAULT_DISPATCH_RULE: DispatchRule; // { day: 3, floorDay: 1, catchUpUntilDay: 7 }
  export const FIXED_PUBLIC_HOLIDAYS: readonly string[]; // 'MM-DD' 8개
  export type DispatchDecision = 'wait' | 'dispatch' | 'closed';
  export function isNonWorkingDay(date: string): boolean;         // 토·일 또는 FIXED_PUBLIC_HOLIDAYS
  export function targetDay(month: string, rule?: DispatchRule): number;
  export function reportMonth(today: string): string;             // 전월 'YYYY-MM'
  export function decide(today: string, rule?: DispatchRule): DispatchDecision;
  export function todayInSeoul(now?: Date): string;               // luxon, zone Asia/Seoul
  export function formatKoreanMonth(month: string): string;       // '2026-11' → '2026년 11월'
  ```

- [ ] **Step 1: Write the failing tests**

```ts
describe('targetDay', () => {
  it.each([
    ['2026-12', 3], // 목
    ['2026-01', 2], // 3일 토 → 2일 금
    ['2026-05', 1], // 3일 일 → 2일 토 → 1일 금
    ['2026-10', 2], // 3일 토·개천절 → 2일 금
    ['2027-10', 1], // 3일 일 → 2일 토 → 1일 금
    ['2027-01', 1], // 3일 일 → 2일 토 → 1일 금·신정이지만 하한
    ['2026-03', 3], // 3/1 공휴일은 3일에 영향 없음
  ])('%s → %i', (month, day) => expect(targetDay(month)).toBe(day));
});
describe('reportMonth', () => {
  it('crosses the year boundary', () => expect(reportMonth('2027-01-02')).toBe('2026-12'));
  it('returns the previous month', () => expect(reportMonth('2026-12-03')).toBe('2026-11'));
});
describe('decide', () => {
  it.each([
    ['2026-12-02', 'wait'], ['2026-12-03', 'dispatch'], ['2026-12-07', 'dispatch'], ['2026-12-08', 'closed'],
    ['2026-01-01', 'wait'], ['2026-01-02', 'dispatch'], ['2027-01-01', 'dispatch'],
  ])('%s → %s', (today, decision) => expect(decide(today)).toBe(decision));
});
describe('todayInSeoul', () => {
  it('uses the Seoul calendar date', () =>
    expect(todayInSeoul(new Date('2026-12-02T16:00:00.000Z'))).toBe('2026-12-03'));
});
describe('formatKoreanMonth', () => {
  it('drops the leading zero', () => expect(formatKoreanMonth('2026-03')).toBe('2026년 3월'));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -w apps/api -- monthly-dispatch-schedule`
Expected: FAIL, 모듈 없음.

- [ ] **Step 3: Implement the module**

`targetDay`: `rule.day`에서 시작해 `isNonWorkingDay`인 동안 하루씩 빼고 `Math.max(rule.floorDay, …)`. luxon `DateTime.fromISO(date, { zone: 'Asia/Seoul' }).weekday` (6, 7이 토·일). `decide`: 오늘의 day를 `targetDay(오늘의 월)`과 비교.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -w apps/api -- monthly-dispatch-schedule`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/reports/monthly-dispatch-schedule.ts apps/api/src/reports/monthly-dispatch-schedule.spec.ts
git commit -m "feat(api): add monthly report dispatch date rule"
```

---

### Task 2: 전송 기록 테이블 (마이그레이션 + 엔티티 + 리포지토리)

**Files:**
- Create: `apps/api/src/database/migrations/0003-create-monthly-report-dispatches.ts`
- Create: `apps/api/src/database/entities/monthly-report-dispatch.entity.ts`
- Create: `apps/api/src/reports/monthly-report-dispatch.repository.ts` (abstract)
- Create: `apps/api/src/reports/typeorm-monthly-report-dispatch.repository.ts`
- Modify: `apps/api/src/database/typeorm.config.ts` (entities, migrations 배열)
- Modify: `apps/api/src/database/sqlite-migration/post-verify.ts:11-14` (`EXPECTED_MIGRATIONS`)
- Modify: `apps/api/test/reset-postgres.ts:14-16` (TRUNCATE 목록에 `monthly_report_dispatches` 추가)
- Modify: `apps/api/test/database-schema.e2e-spec.ts:82-83` (`arrayContaining`에 테이블 추가)
- Modify: `docs/runbooks/oracle-deployment.md:132` (`"migrations"` 기대 목록에 새 이름 추가)
- Test: `apps/api/src/database/sqlite-migration/post-verify.spec.ts` (있으면 기대 목록 갱신), `apps/api/test/database-schema.e2e-spec.ts`

**Interfaces:**
- Produces:
  ```ts
  // migration
  export class CreateMonthlyReportDispatches1764720000000 implements MigrationInterface { name = 'CreateMonthlyReportDispatches1764720000000' }
  // entity, table 'monthly_report_dispatches'
  export type MonthlyReportDispatchStatus = 'pending' | 'sent' | 'missed';
  export class MonthlyReportDispatchEntity {
    month: string;                 // PK text 'YYYY-MM'
    status: MonthlyReportDispatchStatus;
    claimedAt: Date;               // claimed_at timestamptz NOT NULL
    sentAt: Date | null;           // sent_at
    slackFileId: string | null;    // slack_file_id
    slackChannelId: string | null; // slack_channel_id
  }
  // repository
  export type SentDetails = { sentAt: Date; slackFileId: string; slackChannelId: string };
  export abstract class MonthlyReportDispatchRepository {
    abstract find(month: string): Promise<MonthlyReportDispatchEntity | null>;
    abstract claim(month: string, claimedAt: Date): Promise<boolean>; // INSERT … ON CONFLICT DO NOTHING; true면 내가 점유
    abstract release(month: string): Promise<void>;                   // DELETE WHERE month AND status='pending'
    abstract markSent(month: string, details: SentDetails): Promise<void>;   // UPDATE status='sent'
    abstract recordMissed(month: string, at: Date): Promise<void>;          // UPSERT status='missed'
    abstract forceSent(month: string, details: SentDetails): Promise<void>; // UPSERT status='sent'
  }
  ```

- [ ] **Step 1: Write the failing schema test**

`apps/api/test/database-schema.e2e-spec.ts`의 테이블 목록 기대값에 `'monthly_report_dispatches'`를 추가하고, 같은 파일에 컬럼 검사 추가:

```ts
it('creates monthly_report_dispatches with status check', async () => {
  const columns = await dataSource.query(`
    SELECT column_name, is_nullable FROM information_schema.columns
    WHERE table_name = 'monthly_report_dispatches' ORDER BY ordinal_position`);
  expect(columns).toEqual([
    { column_name: 'month', is_nullable: 'NO' },
    { column_name: 'status', is_nullable: 'NO' },
    { column_name: 'claimed_at', is_nullable: 'NO' },
    { column_name: 'sent_at', is_nullable: 'YES' },
    { column_name: 'slack_file_id', is_nullable: 'YES' },
    { column_name: 'slack_channel_id', is_nullable: 'YES' },
  ]);
  await expect(dataSource.query(
    `INSERT INTO monthly_report_dispatches (month, status, claimed_at) VALUES ('2026-11', 'bogus', now())`,
  )).rejects.toThrow(/check/i);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `docker compose up -d postgres && npm run test:e2e -w apps/api -- database-schema`
Expected: FAIL, 테이블 없음.

- [ ] **Step 3: Write migration, entity, repository; register in `typeorm.config.ts`**

SQL: `CREATE TABLE monthly_report_dispatches (month text PRIMARY KEY CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'), status text NOT NULL CHECK (status IN ('pending','sent','missed')), claimed_at timestamptz NOT NULL, sent_at timestamptz, slack_file_id text, slack_channel_id text)`. `down`은 DROP TABLE. 리포지토리 `claim`은 `INSERT … ON CONFLICT (month) DO NOTHING` 후 영향 행 수로 boolean. `recordMissed`/`forceSent`는 `ON CONFLICT (month) DO UPDATE`.

- [ ] **Step 4: Update the hard-coded migration lists**

`post-verify.ts` `EXPECTED_MIGRATIONS`, `reset-postgres.ts` TRUNCATE, 운영 runbook 132행. `post-verify.spec.ts`가 목록을 고정하면 함께 갱신.

- [ ] **Step 5: Run e2e and unit tests to verify they pass**

Run: `npm run test:e2e -w apps/api` 그리고 `npm test -w apps/api -- post-verify`
Expected: 모두 PASS

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/database apps/api/src/reports/monthly-report-dispatch.repository.ts apps/api/src/reports/typeorm-monthly-report-dispatch.repository.ts apps/api/test docs/runbooks/oracle-deployment.md
git commit -m "feat(api): record monthly report dispatches"
```

---

### Task 3: Slack 환경변수 (선택값)

**Files:**
- Modify: `apps/api/src/config/env.schema.ts` (`Env` 타입과 스키마)
- Modify: `deploy/oracle/production.env.example` (빈 값 두 줄 + 주석)
- Modify: `.env.example` (빈 값 두 줄)
- Test: `apps/api/src/config/env.schema.spec.ts`

**Interfaces:**
- Produces: `Env.SLACK_BOT_TOKEN?: string; Env.SLACK_REPORT_CHANNEL_ID?: string` (둘 다 `undefined` 가능).

- [ ] **Step 1: Write the failing tests** (기존 spec의 유효 env 헬퍼를 재사용)

```ts
it('treats empty Slack variables as absent', () => {
  const env = parseEnv({ ...validEnv, SLACK_BOT_TOKEN: '', SLACK_REPORT_CHANNEL_ID: '' });
  expect(env.SLACK_BOT_TOKEN).toBeUndefined();
  expect(env.SLACK_REPORT_CHANNEL_ID).toBeUndefined();
});
it('accepts a bot token and channel id', () => {
  const env = parseEnv({ ...validEnv, SLACK_BOT_TOKEN: 'xoxb-1-2-abc', SLACK_REPORT_CHANNEL_ID: 'C0123ABCDEF' });
  expect(env.SLACK_BOT_TOKEN).toBe('xoxb-1-2-abc');
  expect(env.SLACK_REPORT_CHANNEL_ID).toBe('C0123ABCDEF');
});
it.each([['xoxp-user-token', 'C0123ABCDEF'], ['xoxb-1-2-abc', '#general']])(
  'rejects token %s with channel %s', (token, channel) =>
    expect(() => parseEnv({ ...validEnv, SLACK_BOT_TOKEN: token, SLACK_REPORT_CHANNEL_ID: channel })).toThrow());
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm test -w apps/api -- env.schema`
Expected: FAIL (빈 문자열이 그대로 통과하거나 타입 오류)

- [ ] **Step 3: Implement**

zod 4: `z.string().trim().transform(v => v === '' ? undefined : v).pipe(z.string().regex(/^xoxb-/).optional())` 형태(채널은 `/^[CG][A-Z0-9]+$/`). `Env` 타입에 선택 필드 추가. env 예시 파일 두 곳에 `SLACK_BOT_TOKEN=`, `SLACK_REPORT_CHANNEL_ID=` 추가.

- [ ] **Step 4: Run to verify it passes**

Run: `npm test -w apps/api -- env.schema` → PASS. `bash deploy/oracle/compose-config.test.sh` → 여전히 PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/config .env.example deploy/oracle/production.env.example
git commit -m "feat(api): accept optional Slack report settings"
```

---

### Task 4: Slack 파일 업로더 (fetch 기반)

**Files:**
- Create: `apps/api/src/reports/slack-file-uploader.ts`
- Test: `apps/api/src/reports/slack-file-uploader.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export type SlackUploadStage = 'prepare' | 'transfer' | 'complete' | 'message';
  export class SlackApiError extends Error { constructor(readonly stage: SlackUploadStage, readonly detail: string) }
  export type SlackUploadRequest = { channelId: string; fileName: string; title: string; content: Buffer; initialComment: string };
  export class SlackFileUploader {
    constructor(token: string, fetchImpl?: typeof fetch);
    upload(request: SlackUploadRequest): Promise<{ fileId: string }>;
    postMessage(channelId: string, text: string): Promise<void>;
  }
  ```
- 호출 순서(고정): ① `POST https://slack.com/api/files.getUploadURLExternal` (form: `filename`, `length`) → `{ok, upload_url, file_id}`; ② `POST upload_url` body=바이트; ③ `POST https://slack.com/api/files.completeUploadExternal` (JSON: `files:[{id,title}]`, `channel_id`, `initial_comment`); `postMessage`는 `POST https://slack.com/api/chat.postMessage` (JSON: `channel`, `text`). 모두 `Authorization: Bearer <token>`.

- [ ] **Step 1: Write the failing tests** (가짜 fetch는 호출 기록 배열에 push)

```ts
it('runs the three upload calls in order and returns the file id', async () => {
  // fake fetch: getUploadURLExternal → {ok:true, upload_url:'https://files.slack/u', file_id:'F1'}; upload_url → 200; complete → {ok:true}
  const result = await uploader.upload({ channelId: 'C1', fileName: 'a.xlsx', title: 'a', content: Buffer.from('x'), initialComment: 'hi' });
  expect(result).toEqual({ fileId: 'F1' });
  expect(calls.map(c => c.url)).toEqual([
    'https://slack.com/api/files.getUploadURLExternal', 'https://files.slack/u', 'https://slack.com/api/files.completeUploadExternal']);
  expect(calls[0].headers.Authorization).toBe('Bearer xoxb-t');
  expect(calls[0].body).toContain('length=1');
  expect(JSON.parse(calls[2].body)).toEqual({ files: [{ id: 'F1', title: 'a' }], channel_id: 'C1', initial_comment: 'hi' });
});
it('fails at stage prepare on ok:false', async () => {
  // first call returns 200 {ok:false, error:'invalid_auth'}
  await expect(uploader.upload(req)).rejects.toMatchObject({ stage: 'prepare', detail: 'invalid_auth' });
  expect(calls).toHaveLength(1);
});
it('fails at stage transfer on non-2xx byte upload', async () => { /* 2nd call 500 */ expect(stage).toBe('transfer') });
it('fails at stage complete on ok:false not_in_channel', async () => { /* 3rd call {ok:false,error:'not_in_channel'} */ expect(stage).toBe('complete') });
it('posts a message with chat.postMessage', async () => {
  await uploader.postMessage('C1', '⚠️ text');
  expect(calls[0].url).toBe('https://slack.com/api/chat.postMessage');
  expect(JSON.parse(calls[0].body)).toEqual({ channel: 'C1', text: '⚠️ text' });
});
it('fails at stage message on ok:false', …);
```

- [ ] **Step 2: Run to verify it fails** — `npm test -w apps/api -- slack-file-uploader` → FAIL

- [ ] **Step 3: Implement** — 네트워크 오류(throw)도 해당 단계의 `SlackApiError`로 감싼다. `length`는 `content.byteLength`.

- [ ] **Step 4: Run to verify it passes** — PASS

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/reports/slack-file-uploader.ts apps/api/src/reports/slack-file-uploader.spec.ts
git commit -m "feat(api): upload files to Slack with files.uploadV2 flow"
```

---

### Task 5: 디스패처 서비스

**Files:**
- Create: `apps/api/src/reports/monthly-report-dispatcher.ts`
- Create: `apps/api/src/reports/monthly-report-messages.ts` (문구 상수·포매터)
- Modify: `apps/api/src/reports/reports.module.ts` (`TypeOrmModule.forFeature`에 `MonthlyReportDispatchEntity`, providers에 리포지토리·디스패처·`SLACK_UPLOADER_FACTORY`)
- Test: `apps/api/src/reports/monthly-report-dispatcher.spec.ts`, `apps/api/src/reports/monthly-report-messages.spec.ts`

**Interfaces:**
- Consumes: Task 1 함수들, Task 2 `MonthlyReportDispatchRepository`, Task 4 `SlackFileUploader`/`SlackApiError`, 기존 `ReportsService.excel`/`ReportsService.monthly`, `ConfigService<Env, true>`.
- Produces:
  ```ts
  // monthly-report-messages.ts
  export function sentMessage(month: string, headcount: number, totalMinutes: number): string;
  //  → `📎 2026년 11월 연장 근무 이력입니다. 총 3명, 합계 12시간 30분.`  (0건이면 뒤에 ` 등록된 연장 근무가 없습니다.`)
  export function retryTomorrowMessage(month: string): string;
  //  → `⚠️ 2026년 11월 야근 리포트 자동 전송에 실패했습니다. 내일 다시 시도합니다.`
  export function missedMessage(month: string): string;
  //  → `⚠️ 2026년 11월 야근 리포트가 자동 전송되지 않았습니다. 수동 실행(--force)이 필요합니다.`
  export function stalePendingMessage(month: string): string;
  //  → `⚠️ 2026년 11월 야근 리포트 전송 상태를 확인할 수 없습니다(업로드 후 기록 실패 가능). 채널에 파일이 있는지 확인하고 없으면 --force로 수동 실행해 주세요.`

  // monthly-report-dispatcher.ts
  export const SLACK_UPLOADER_FACTORY = Symbol('SLACK_UPLOADER_FACTORY');
  export type SlackUploaderFactory = (token: string) => SlackFileUploader;
  export type DispatchOptions = { today?: string; force?: { month: string }; now?: Date };
  export type DispatchOutcome =
    | { month: string; action: 'sent'; slackFileId: string }
    | { month: string; action: 'skipped'; reason: 'before-target-day' | 'already-sent' | 'already-missed' | 'pending-elsewhere' }
    | { month: string; action: 'missed'; reason: 'window-closed' | 'stale-pending' };
  export class SlackNotConfiguredError extends Error {}
  @Injectable() export class MonthlyReportDispatcher {
    constructor(reports: ReportsService, dispatches: MonthlyReportDispatchRepository,
                config: ConfigService<Env, true>, @Inject(SLACK_UPLOADER_FACTORY) createUploader: SlackUploaderFactory);
    run(options?: DispatchOptions): Promise<DispatchOutcome>;
  }
  ```
- `run` 알고리즘 (스펙 4.1.4):
  1. 토큰·채널 둘 중 하나라도 없으면 `SlackNotConfiguredError`.
  2. `force`면: 엑셀+요약 → upload → `forceSent` → `sent`.
  3. `today = options.today ?? todayInSeoul(now)`, `month = reportMonth(today)`, `existing = find(month)`.
  4. `existing.status`가 `sent`→skipped `already-sent`; `missed`→skipped `already-missed`; `pending`이고 `claimedAt`이 `now - 24h`보다 오래됐으면 `postMessage(stalePendingMessage)`(best-effort) → `recordMissed` → `missed/stale-pending`; 24h 이내면 skipped `pending-elsewhere`.
  5. `decide(today)`: `wait`→skipped `before-target-day`; `closed`→`postMessage(missedMessage)`(best-effort) → `recordMissed` → `missed/window-closed`.
  6. `dispatch`: `claim(month, now)` false면 skipped `pending-elsewhere`. 엑셀·요약 생성 실패 → `release` → `postMessage(retryTomorrowMessage)`(best-effort) → rethrow. `upload` 실패: `SlackApiError.stage`가 `complete`면 pending 유지, 아니면 `release`; 둘 다 `postMessage(retryTomorrow)`(best-effort) 후 rethrow. 성공 → `markSent(month, { sentAt: now, slackFileId, slackChannelId })`.
  7. 업로드 요청: `fileName`·`content`는 `excel()` 결과의 `fileName`/`buffer`, `title`은 `fileName`, `initialComment`는 `sentMessage(month, totalsByUser.length, totalMinutes)`.

- [ ] **Step 1: Write the failing message tests**

```ts
expect(sentMessage('2026-11', 3, 750)).toBe('📎 2026년 11월 연장 근무 이력입니다. 총 3명, 합계 12시간 30분.');
expect(sentMessage('2026-11', 0, 0)).toBe('📎 2026년 11월 연장 근무 이력입니다. 총 0명, 합계 0시간 0분. 등록된 연장 근무가 없습니다.');
expect(missedMessage('2026-11')).toBe('⚠️ 2026년 11월 야근 리포트가 자동 전송되지 않았습니다. 수동 실행(--force)이 필요합니다.');
```

- [ ] **Step 2: Write the failing dispatcher tests** (가짜 `ReportsService`(excel/monthly jest.fn), 인메모리 리포지토리, 가짜 업로더 `{ upload: jest.fn(), postMessage: jest.fn() }`)

```ts
const base = { today: '2026-12-03', now: new Date('2026-12-03T00:00:00Z') };
it('throws SlackNotConfiguredError without token', …);
it('skips before the target day', async () =>
  expect(await dispatcher.run({ ...base, today: '2026-12-02' })).toEqual({ month: '2026-11', action: 'skipped', reason: 'before-target-day' }));
it('claims, uploads the excel and marks sent', async () => {
  const outcome = await dispatcher.run(base);
  expect(outcome).toEqual({ month: '2026-11', action: 'sent', slackFileId: 'F1' });
  expect(reports.excel).toHaveBeenCalledWith({ month: '2026-11' });
  expect(uploader.upload).toHaveBeenCalledWith(expect.objectContaining({ channelId: 'C1', fileName: '연장 근무 이력_IT개발팀_2611.xlsx', initialComment: sentMessage('2026-11', 2, 90) }));
  expect((await repo.find('2026-11'))?.status).toBe('sent');
});
it('skips when already sent', …);            // repo seeded with sent → no upload call
it('skips when a fresh pending row exists', …); // claimedAt = now - 1h → 'pending-elsewhere', no upload
it('marks stale pending as missed and warns once', …); // claimedAt = now - 25h → postMessage(stalePendingMessage), status missed
it('marks missed and warns when the window closed', async () =>
  expect(await dispatcher.run({ ...base, today: '2026-12-08' })).toEqual({ month: '2026-11', action: 'missed', reason: 'window-closed' }));
it('releases the claim when excel generation fails', …);   // excel rejects → repo.find null, postMessage(retryTomorrowMessage), run rejects
it('releases the claim when upload fails before complete', …); // SlackApiError('prepare') → find null
it('keeps the claim when completeUploadExternal fails', …);    // SlackApiError('complete') → status pending
it('ignores failures of the warning message itself', …);   // postMessage rejects → run still resolves 'missed'
it('force sends the given month and upserts sent', async () =>
  expect(await dispatcher.run({ force: { month: '2026-10' }, now: base.now })).toMatchObject({ month: '2026-10', action: 'sent' }));
```

- [ ] **Step 3: Run to verify they fail** — `npm test -w apps/api -- monthly-report` → FAIL

- [ ] **Step 4: Implement messages, dispatcher, module wiring**

`reports.module.ts`: `TypeOrmModule.forFeature([UserEntity, OvertimeRecordEntity, MonthlyReportDispatchEntity])`, providers에 `{ provide: MonthlyReportDispatchRepository, useClass: TypeOrmMonthlyReportDispatchRepository }`, `MonthlyReportDispatcher`, `{ provide: SLACK_UPLOADER_FACTORY, useValue: (token: string) => new SlackFileUploader(token) }`, `exports: [MonthlyReportDispatcher]`.

- [ ] **Step 5: Run to verify they pass** — `npm test -w apps/api` 전체 PASS, `npm run lint -w apps/api` 경고 없음.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/reports
git commit -m "feat(api): dispatch monthly overtime report to Slack"
```

---

### Task 6: CLI 진입점

**Files:**
- Create: `apps/api/src/reports/monthly-report-cli-args.ts`
- Create: `apps/api/src/reports/monthly-report-cli.ts`
- Modify: `apps/api/package.json` scripts: `"report:dispatch": "node dist/reports/monthly-report-cli.js"`
- Test: `apps/api/src/reports/monthly-report-cli-args.spec.ts`

**Interfaces:**
- Consumes: Task 5 `MonthlyReportDispatcher`, `SlackNotConfiguredError`, `DispatchOptions`.
- Produces:
  ```ts
  export class CliUsageError extends Error {}
  export function parseCliArgs(argv: string[]): DispatchOptions; // argv = process.argv.slice(2)
  ```
- 종료 코드: 정상(`sent`/`skipped`/`missed`) 0, `CliUsageError`·`SlackNotConfiguredError` 2 (메시지 stderr), 그 외 예외 1 (`console.error`에 오류, stdout에는 아무것도). 정상 시 stdout에 `JSON.stringify(outcome)` 한 줄.

- [ ] **Step 1: Write the failing arg tests**

```ts
expect(parseCliArgs([])).toEqual({});
expect(parseCliArgs(['--today=2026-12-03'])).toEqual({ today: '2026-12-03' });
expect(parseCliArgs(['--force', '--month=2026-11'])).toEqual({ force: { month: '2026-11' } });
expect(() => parseCliArgs(['--force'])).toThrow(CliUsageError);          // --month 없음
expect(() => parseCliArgs(['--month=2026-11'])).toThrow(CliUsageError);  // --force 없음
expect(() => parseCliArgs(['--today=2026-13-01'])).toThrow(CliUsageError);
expect(() => parseCliArgs(['--bogus'])).toThrow(CliUsageError);
```

- [ ] **Step 2: Run to verify it fails** — `npm test -w apps/api -- monthly-report-cli-args` → FAIL

- [ ] **Step 3: Implement args parser and CLI**

CLI: `NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] })` → `app.get(MonthlyReportDispatcher).run(options)` → `app.close()` in `finally`. `require.main === module` 패턴은 `run-migrations.ts`와 동일하게. `process.exitCode`로 종료 코드 설정.

- [ ] **Step 4: Run to verify it passes and the CLI builds**

Run: `npm test -w apps/api -- monthly-report-cli-args` → PASS. `npm run build -w apps/api && ls apps/api/dist/reports/monthly-report-cli.js` → 파일 존재. 로컬 postgres 켜고 `cd apps/api && node dist/reports/monthly-report-cli.js --today=2026-12-02`(Slack 변수 없음) → stderr에 설정 누락 메시지, 종료 코드 2.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/reports/monthly-report-cli-args.ts apps/api/src/reports/monthly-report-cli-args.spec.ts apps/api/src/reports/monthly-report-cli.ts apps/api/package.json
git commit -m "feat(api): add monthly report dispatch CLI"
```

---

### Task 7: Compose `monthly-report` 서비스

**Files:**
- Modify: `compose.production.yaml` (api environment를 anchor로, `monthly-report` 서비스 추가)
- Modify: `deploy/oracle/compose-config.test.sh` (`forbidden` 목록 + 새 서비스 검사)

**Interfaces:**
- Produces: compose 서비스 `monthly-report`: `image: ${API_IMAGE:-overtime-api}`, `profiles: ["tools"]`, `environment`: api와 같은 키들 + `SLACK_BOT_TOKEN: ${SLACK_BOT_TOKEN:-}`, `SLACK_REPORT_CHANNEL_ID: ${SLACK_REPORT_CHANNEL_ID:-}`, `command: ["node", "dist/reports/monthly-report-cli.js"]`, `user: "10001:10001"`, `restart: "no"`, `depends_on: postgres: condition: service_healthy`, 동일 logging.

- [ ] **Step 1: Write the failing contract checks** (`compose-config.test.sh`의 node 블록에 추가; `--profile tools`로 config를 한 번 더 뽑아 `$tmp_tools_json`에 저장)

```js
for (const name of ['SLACK_BOT_TOKEN', 'SLACK_REPORT_CHANNEL_ID']) forbidden.push(name); // api 금지 목록
const tools = JSON.parse(fs.readFileSync(process.argv[3], 'utf8')).services['monthly-report'];
if (!tools) throw new Error('monthly-report service must exist under profile tools');
if (JSON.stringify(tools.command) !== JSON.stringify(['node', 'dist/reports/monthly-report-cli.js'])) throw new Error('monthly-report command');
for (const name of ['SLACK_BOT_TOKEN', 'SLACK_REPORT_CHANNEL_ID', 'DATABASE_URL']) if (!Object.hasOwn(tools.environment, name)) throw new Error(`monthly-report must receive ${name}`);
if (tools.user !== '10001:10001' || tools.restart !== 'no') throw new Error('monthly-report must run as app user without restart');
if (Object.hasOwn(config.services, 'monthly-report')) throw new Error('monthly-report must not start without --profile tools');
```

- [ ] **Step 2: Run to verify it fails** — `bash deploy/oracle/compose-config.test.sh` → 실패

- [ ] **Step 3: Implement** — YAML anchor `x-api-environment: &api-environment` 를 최상위에 두고 `api.environment: *api-environment`, `monthly-report.environment: { <<: *api-environment, SLACK_BOT_TOKEN: …, SLACK_REPORT_CHANNEL_ID: … }`.

- [ ] **Step 4: Run to verify it passes** — `bash deploy/oracle/compose-config.test.sh` → `oracle compose contract passed`

- [ ] **Step 5: Commit**

```bash
git add compose.production.yaml deploy/oracle/compose-config.test.sh
git commit -m "chore(deploy): add monthly-report compose service"
```

---

### Task 8: systemd 타이머·서비스

**Files:**
- Create: `deploy/oracle/overtime-monthly-report.service`
- Create: `deploy/oracle/overtime-monthly-report.timer`
- Modify: `deploy/oracle/systemd-units.test.sh`

**Interfaces:**
- service 본문(정확히):
  ```
  [Unit]
  Description=AIMS overtime monthly report to Slack
  After=network-online.target docker.service
  Wants=network-online.target

  [Service]
  Type=oneshot
  User=root
  WorkingDirectory=/opt/overtime
  ExecStartPre=/bin/sh -c 'test "$(stat -c %%a /opt/overtime/.env.production)" = 600'
  ExecStart=/usr/bin/docker compose --env-file .env.production -f compose.production.yaml --profile tools run --rm --no-deps monthly-report
  UMask=0077
  ```
- timer: `OnCalendar=*-*-* 09:00:00 Asia/Seoul`, `Persistent=true`, `RandomizedDelaySec=2m`, `WantedBy=timers.target`.

- [ ] **Step 1: Add failing grep checks to `systemd-units.test.sh`** (기존 패턴대로 `grep -Fx` 로 위 줄들 각각)

- [ ] **Step 2: Run to verify it fails** — `bash deploy/oracle/systemd-units.test.sh` → 실패

- [ ] **Step 3: Write the two unit files**

- [ ] **Step 4: Run to verify it passes** — `bash deploy/oracle/systemd-units.test.sh` → 성공 메시지(끝 echo에 monthly report 언급 추가). macOS에 `systemd-analyze`가 없으므로 문법 검증은 runbook 절차에 맡긴다.

- [ ] **Step 5: Commit**

```bash
git add deploy/oracle/overtime-monthly-report.service deploy/oracle/overtime-monthly-report.timer deploy/oracle/systemd-units.test.sh
git commit -m "chore(deploy): schedule monthly Slack report"
```

---

### Task 9: PostgreSQL e2e (멱등성·동시 실행)

**Files:**
- Create: `apps/api/test/monthly-report.e2e-spec.ts`

**Interfaces:**
- Consumes: `AppModule`, `MonthlyReportDispatcher`, `SLACK_UPLOADER_FACTORY`(override), `DataSource`.

- [ ] **Step 1: Write the failing e2e**

`beforeAll`에서 `process.env.SLACK_BOT_TOKEN='xoxb-test'`, `SLACK_REPORT_CHANNEL_ID='C0TEST'` 설정 후 `Test.createTestingModule({ imports: [AppModule] }).overrideProvider(GoogleVerifier)…overrideProvider(SLACK_UPLOADER_FACTORY).useValue(() => fakeUploader)`. `fakeUploader.upload`는 호출을 배열에 쌓고 `{ fileId: 'F-' + n }` 반환.

```ts
it('sends once, then skips', async () => {
  // seed: users 1명 + overtime_records 2026-11-10 60분 (database-schema e2e의 INSERT 구문 참고)
  const first = await dispatcher.run({ today: '2026-12-03' });
  expect(first).toEqual({ month: '2026-11', action: 'sent', slackFileId: 'F-1' });
  expect(uploads[0].fileName).toBe('연장 근무 이력_IT개발팀_2611.xlsx');
  expect(uploads[0].initialComment).toBe('📎 2026년 11월 연장 근무 이력입니다. 총 1명, 합계 1시간 0분.');
  expect(await dispatcher.run({ today: '2026-12-04' })).toEqual({ month: '2026-11', action: 'skipped', reason: 'already-sent' });
  expect(await dataSource.query(`SELECT status, slack_file_id FROM monthly_report_dispatches`)).toEqual([{ status: 'sent', slack_file_id: 'F-1' }]);
});
it('uploads exactly once when two runs race', async () => {
  const results = await Promise.all([dispatcher.run({ today: '2026-12-03' }), dispatcher.run({ today: '2026-12-03' })]);
  expect(results.filter(r => r.action === 'sent')).toHaveLength(1);
  expect(uploads).toHaveLength(1);
});
it('sends an empty workbook when the month has no records', …); // initialComment ends with ' 등록된 연장 근무가 없습니다.'
```

- [ ] **Step 2: Run to verify it fails** — 아직 fakeUploader 결선 전이면 FAIL, 그렇지 않으면 바로 Step 4.

- [ ] **Step 3: Fix whatever the e2e reveals** (예: ConfigModule 캐시 때문에 env를 `setup-env.ts`에 넣어야 하면 그렇게 하고, 그 경우 API e2e가 영향받지 않는지 확인)

- [ ] **Step 4: Run to verify it passes** — `npm run test:e2e -w apps/api` 전체 PASS

- [ ] **Step 5: Commit**

```bash
git add apps/api/test
git commit -m "test(api): cover monthly report dispatch idempotency"
```

---

### Task 10: 운영 runbook

**Files:**
- Modify: `docs/runbooks/oracle-deployment.md` (새 절 `## 10. 월간 야근 리포트 Slack 자동 전송`, 9절 월별 점검에 한 줄 추가)
- Modify: `README.md` (기능 한 줄, 있으면 기능 목록 위치에)

- [ ] **Step 1: Write section 10** — 스펙 7절 체크리스트를 순서대로: Slack 앱 생성(`files:write`, `chat:write`), 채널 생성·봇 초대·채널 ID 확인, `.env.production` 두 변수, 이미지 배포·마이그레이션, 수동 1회 실행 명령

```bash
docker compose --env-file .env.production -f compose.production.yaml --profile tools run --rm --no-deps \
  monthly-report node dist/reports/monthly-report-cli.js --force --month=$(date -d 'last month' +%Y-%m)
```

, 유닛 설치·검증(`systemd-analyze verify`)·`systemctl enable --now overtime-monthly-report.timer`, 확인 명령 `journalctl -u overtime-monthly-report.service --since '7 days ago'`, 실패 유형별 대응(`missed` 경고 → `--force`; `pending` 잔존 → 채널 확인 후 `--force`). 날짜 규칙(3일, 주말·공휴일 앞당김, 1일 하한, 7일까지 재시도)을 한 문단으로.

- [ ] **Step 2: Add to monthly checklist (section 9)** — `- 월간 리포트 timer 성공, 채널에 전월 파일 1개`

- [ ] **Step 3: Commit**

```bash
git add docs/runbooks/oracle-deployment.md README.md
git commit -m "docs: document monthly Slack report rollout"
```

---

### Task 11: 마무리 검증

- [ ] **Step 1:** `npm run lint && npm test && npm run test:e2e -w apps/api && bash deploy/oracle/systemd-units.test.sh && bash deploy/oracle/compose-config.test.sh` 모두 통과.
- [ ] **Step 2:** `docker build -f docker/api.Dockerfile -t overtime-api:local .` 성공 후 `docker run --rm overtime-api:local node dist/reports/monthly-report-cli.js --bogus` → 종료 코드 2, 사용법 메시지.
- [ ] **Step 3:** 스펙·플랜 문서 커밋: `git add docs/superpowers && git commit -m "docs: add monthly Slack report design and plan"` (첫 커밋으로 올려도 됨).
