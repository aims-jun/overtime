import { z } from 'zod';

export type Env = {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  APP_ORIGINS: string[];
  DATABASE_URL: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_HOSTED_DOMAIN: string;
  ADMIN_EMAILS: string[];
  SESSION_COOKIE_NAME: string;
  SESSION_TTL_DAYS: number;
  SESSION_HASH_SECRET: string;
  REPORT_DEPARTMENT: string;
  SLACK_BOT_TOKEN?: string;
  SLACK_REPORT_CHANNEL_ID?: string;
};

/** compose 보간으로 들어오는 빈 문자열은 "설정 없음"으로 취급한다. */
function optionalString(pattern: RegExp, message: string) {
  return z
    .string()
    .trim()
    .transform((value) => (value === '' ? undefined : value))
    .pipe(z.string().regex(pattern, message).optional());
}

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    APP_ORIGINS: z
      .string()
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url()).min(1)),
    DATABASE_URL: z
      .string()
      .url()
      .refine(
        (value) =>
          ['postgres:', 'postgresql:'].includes(new URL(value).protocol),
        'PostgreSQL URL이어야 합니다.',
      ),
    GOOGLE_CLIENT_ID: z.string().trim().min(1),
    GOOGLE_HOSTED_DOMAIN: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/),
    ADMIN_EMAILS: z
      .string()
      .transform((value) =>
        value
          .split(',')
          .map((email) => email.trim().toLowerCase())
          .filter(Boolean),
      )
      .pipe(z.array(z.email()).min(1)),
    SESSION_COOKIE_NAME: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]+$/),
    SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
    SESSION_HASH_SECRET: z.string().min(32),
    REPORT_DEPARTMENT: z.string().trim().min(1).default('IT개발팀'),
    SLACK_BOT_TOKEN: optionalString(
      /^xoxb-/,
      'Slack 봇 토큰(xoxb-)이어야 합니다.',
    ).optional(),
    SLACK_REPORT_CHANNEL_ID: optionalString(
      /^[CG][A-Z0-9]+$/,
      'Slack 채널 ID(C…)여야 합니다. 채널 이름은 받지 않습니다.',
    ).optional(),
  })
  .superRefine((env, context) => {
    if (
      env.NODE_ENV === 'production' &&
      env.APP_ORIGINS.some((origin) => !origin.startsWith('https://'))
    ) {
      context.addIssue({
        code: 'custom',
        path: ['APP_ORIGINS'],
        message: '운영 환경의 APP_ORIGINS는 모두 HTTPS 주소여야 합니다.',
      });
    }
  });

export function parseEnv(input: NodeJS.ProcessEnv): Env {
  return envSchema.parse(input);
}
