const SLACK_API = 'https://slack.com/api';

export type SlackUploadStage = 'prepare' | 'transfer' | 'complete' | 'message';

export class SlackApiError extends Error {
  constructor(
    readonly stage: SlackUploadStage,
    readonly detail: string,
  ) {
    super(`Slack ${stage} 단계 실패: ${detail}`);
    this.name = 'SlackApiError';
  }
}

export type SlackUploadRequest = {
  channelId: string;
  fileName: string;
  title: string;
  content: Buffer;
  initialComment: string;
};

type SlackEnvelope = { ok: boolean; error?: string };
type UploadUrlResponse = SlackEnvelope & {
  upload_url?: string;
  file_id?: string;
};

/**
 * Slack `files.uploadV2` 흐름을 내장 fetch로 구현한다.
 * ① files.getUploadURLExternal → ② 발급 URL에 바이트 POST → ③ files.completeUploadExternal
 */
export class SlackFileUploader {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async upload(request: SlackUploadRequest): Promise<{ fileId: string }> {
    const prepared = await this.callApi<UploadUrlResponse>(
      'prepare',
      'files.getUploadURLExternal',
      new URLSearchParams({
        filename: request.fileName,
        length: String(request.content.byteLength),
      }),
    );
    if (!prepared.upload_url || !prepared.file_id) {
      throw new SlackApiError('prepare', 'upload_url 또는 file_id가 없습니다.');
    }

    const transfer = await this.send('transfer', prepared.upload_url, {
      method: 'POST',
      body: new Uint8Array(request.content),
    });
    if (!transfer.ok) {
      throw new SlackApiError('transfer', `HTTP ${transfer.status}`);
    }

    await this.callApi<SlackEnvelope>(
      'complete',
      'files.completeUploadExternal',
      JSON.stringify({
        files: [{ id: prepared.file_id, title: request.title }],
        channel_id: request.channelId,
        initial_comment: request.initialComment,
      }),
    );
    return { fileId: prepared.file_id };
  }

  async postMessage(channelId: string, text: string): Promise<void> {
    await this.callApi<SlackEnvelope>(
      'message',
      'chat.postMessage',
      JSON.stringify({ channel: channelId, text }),
    );
  }

  private async callApi<T extends SlackEnvelope>(
    stage: SlackUploadStage,
    method: string,
    body: URLSearchParams | string,
  ): Promise<T> {
    const response = await this.send(stage, `${SLACK_API}/${method}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type':
          typeof body === 'string'
            ? 'application/json; charset=utf-8'
            : 'application/x-www-form-urlencoded',
      },
      body,
    });
    if (!response.ok) {
      throw new SlackApiError(stage, `HTTP ${response.status}`);
    }
    let payload: T;
    try {
      payload = (await response.json()) as T;
    } catch {
      throw new SlackApiError(stage, '응답이 JSON이 아닙니다.');
    }
    if (!payload.ok) {
      throw new SlackApiError(stage, payload.error ?? 'unknown_error');
    }
    return payload;
  }

  private async send(
    stage: SlackUploadStage,
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    try {
      return await this.fetchImpl(url, init);
    } catch (error) {
      throw new SlackApiError(
        stage,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}
