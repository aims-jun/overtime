import { SlackApiError, SlackFileUploader } from './slack-file-uploader';
import type { SlackUploadRequest } from './slack-file-uploader';

type RecordedCall = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal | null | undefined;
};

type Scripted = Array<{ status?: number; body?: unknown; throws?: Error }>;

function createFetch(script: Scripted): {
  calls: RecordedCall[];
  fetchImpl: typeof fetch;
} {
  const calls: RecordedCall[] = [];
  const fetchImpl: typeof fetch = (input, init) => {
    const headers = Object.fromEntries(
      new Headers(init?.headers).entries(),
    ) as Record<string, string>;
    const rawBody = init?.body;
    const body =
      typeof rawBody === 'string'
        ? rawBody
        : rawBody instanceof URLSearchParams
          ? rawBody.toString()
          : rawBody instanceof Uint8Array
            ? Buffer.from(rawBody).toString('utf8')
            : '';
    calls.push({
      url: typeof input === 'string' ? input : new Request(input).url,
      method: init?.method ?? 'GET',
      headers,
      body,
      signal: init?.signal,
    });
    const step = script[calls.length - 1];
    if (!step) {
      return Promise.reject(new Error(`unexpected call ${calls.length}`));
    }
    if (step.throws) {
      return Promise.reject(step.throws);
    }
    const status = step.status ?? 200;
    const payload =
      typeof step.body === 'string' ? step.body : JSON.stringify(step.body);
    return Promise.resolve(new Response(payload, { status }));
  };
  return { calls, fetchImpl };
}

const request: SlackUploadRequest = {
  channelId: 'C1',
  fileName: 'a.xlsx',
  title: 'a',
  content: Buffer.from('x'),
  initialComment: 'hi',
};

const prepared = {
  ok: true,
  upload_url: 'https://files.slack/u',
  file_id: 'F1',
};

async function stageOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SlackApiError) {
      return error.stage;
    }
    throw error;
  }
  throw new Error('expected a SlackApiError');
}

describe('SlackFileUploader.upload', () => {
  it('runs the three upload calls in order and returns the file id', async () => {
    const { calls, fetchImpl } = createFetch([
      { body: prepared },
      { body: 'OK' },
      { body: { ok: true } },
    ]);
    const uploader = new SlackFileUploader('xoxb-t', fetchImpl);

    const result = await uploader.upload(request);

    expect(result).toEqual({ fileId: 'F1' });
    expect(calls.map((call) => call.url)).toEqual([
      'https://slack.com/api/files.getUploadURLExternal',
      'https://files.slack/u',
      'https://slack.com/api/files.completeUploadExternal',
    ]);
    expect(calls.every((call) => call.method === 'POST')).toBe(true);
    expect(calls[0].headers.authorization).toBe('Bearer xoxb-t');
    expect(calls[0].body).toContain('filename=a.xlsx');
    expect(calls[0].body).toContain('length=1');
    expect(calls[1].body).toBe('x');
    expect(calls[2].headers.authorization).toBe('Bearer xoxb-t');
    expect(JSON.parse(calls[2].body)).toEqual({
      files: [{ id: 'F1', title: 'a' }],
      channel_id: 'C1',
      initial_comment: 'hi',
    });
  });

  it('bounds every call with an abort timeout', async () => {
    const { calls, fetchImpl } = createFetch([
      { body: prepared },
      { body: 'OK' },
      { body: { ok: true } },
    ]);
    const uploader = new SlackFileUploader('xoxb-t', fetchImpl);

    await uploader.upload(request);

    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('fails at stage prepare on ok:false', async () => {
    const { calls, fetchImpl } = createFetch([
      { body: { ok: false, error: 'invalid_auth' } },
    ]);
    const uploader = new SlackFileUploader('xoxb-t', fetchImpl);

    await expect(uploader.upload(request)).rejects.toMatchObject({
      stage: 'prepare',
      detail: 'invalid_auth',
    });
    expect(calls).toHaveLength(1);
  });

  it('fails at stage prepare when the network call throws', async () => {
    const { fetchImpl } = createFetch([{ throws: new Error('ECONNRESET') }]);
    const uploader = new SlackFileUploader('xoxb-t', fetchImpl);

    expect(await stageOf(uploader.upload(request))).toBe('prepare');
  });

  it('fails at stage transfer on a non-2xx byte upload', async () => {
    const { calls, fetchImpl } = createFetch([
      { body: prepared },
      { status: 500, body: 'boom' },
    ]);
    const uploader = new SlackFileUploader('xoxb-t', fetchImpl);

    expect(await stageOf(uploader.upload(request))).toBe('transfer');
    expect(calls).toHaveLength(2);
  });

  it('fails at stage complete on ok:false not_in_channel', async () => {
    const { fetchImpl } = createFetch([
      { body: prepared },
      { body: 'OK' },
      { body: { ok: false, error: 'not_in_channel' } },
    ]);
    const uploader = new SlackFileUploader('xoxb-t', fetchImpl);

    await expect(uploader.upload(request)).rejects.toMatchObject({
      stage: 'complete',
      detail: 'not_in_channel',
    });
  });
});

describe('SlackFileUploader.postMessage', () => {
  it('posts a message with chat.postMessage', async () => {
    const { calls, fetchImpl } = createFetch([{ body: { ok: true } }]);
    const uploader = new SlackFileUploader('xoxb-t', fetchImpl);

    await uploader.postMessage('C1', '⚠️ text');

    expect(calls[0].url).toBe('https://slack.com/api/chat.postMessage');
    expect(calls[0].headers.authorization).toBe('Bearer xoxb-t');
    expect(JSON.parse(calls[0].body)).toEqual({
      channel: 'C1',
      text: '⚠️ text',
    });
  });

  it('fails at stage message on ok:false', async () => {
    const { fetchImpl } = createFetch([
      { body: { ok: false, error: 'channel_not_found' } },
    ]);
    const uploader = new SlackFileUploader('xoxb-t', fetchImpl);

    await expect(uploader.postMessage('C1', 'x')).rejects.toMatchObject({
      stage: 'message',
      detail: 'channel_not_found',
    });
  });
});
