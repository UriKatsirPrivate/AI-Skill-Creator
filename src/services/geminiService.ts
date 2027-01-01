import type { AllowedModel, ApiErrorCode, ConversationTurn, GenerationStageId } from '../types';

export interface StreamProgressPayload {
  activeStage: GenerationStageId;
  completedStages: GenerationStageId[];
  detail: string;
  thoughtPreview?: string;
  skillName?: string;
  artifactFiles: string[];
  streamedChars: number;
}

export class ApiError extends Error {
  readonly status?: number;
  readonly code?: ApiErrorCode;

  constructor(message: string, status?: number, code?: ApiErrorCode) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  const errorText = await res.text();
  let errorMessage: string | undefined;
  let errorCode: ApiErrorCode | undefined;
  try {
    const body = JSON.parse(errorText);
    if (typeof body?.error === 'string') errorMessage = body.error;
    if (typeof body?.code === 'string') errorCode = body.code as ApiErrorCode;
  } catch {
    // Non-JSON error body; fall through to status-based message.
  }
  return new ApiError(errorMessage || `Request failed with status ${res.status}`, res.status, errorCode);
}

async function postGenerateRequest(
  model: AllowedModel,
  history: ConversationTurn[],
  message: string,
  options: GenerateRequestOptions,
  extraHeaders?: Record<string, string>
): Promise<Response> {
  const res = await fetch('/api/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${options.idToken}`,
      ...extraHeaders,
    },
    body: JSON.stringify({ model, history, message }),
    signal: options.signal,
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  return res;
}

async function parseJsonTextResponse(res: Response): Promise<string> {
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new ApiError('Malformed JSON response from server.', 502, 'INTERNAL_ERROR');
  }
  const text = (data as { text?: unknown })?.text;
  if (typeof text !== 'string' || !text.trim()) {
    throw new ApiError('The AI model returned an empty response.', 502, 'EMPTY_RESPONSE');
  }
  return text;
}

export interface GenerateRequestOptions {
  idToken: string;
  signal?: AbortSignal;
}

export async function generateSkillResponse(
  model: AllowedModel,
  history: ConversationTurn[],
  message: string,
  options: GenerateRequestOptions
): Promise<string> {
  const res = await postGenerateRequest(model, history, message, options);
  return parseJsonTextResponse(res);
}

export async function generateSkillResponseStream(
  model: AllowedModel,
  history: ConversationTurn[],
  message: string,
  onProgress: (payload: StreamProgressPayload) => void,
  options: GenerateRequestOptions
): Promise<string> {
  const res = await postGenerateRequest(model, history, message, options, {
    Accept: 'text/event-stream',
  });

  // Fallback if proxy/server returned standard JSON
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream') || !res.body) {
    return parseJsonTextResponse(res);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalText: string | null = null;
  let streamCompleted = false;

  const processFrame = (rawFrame: string) => {
    const lines = rawFrame.split(/\r?\n/);
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    let parsed: Record<string, unknown>;
    try {
      const value = JSON.parse(rawData);
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Non-object event payload');
      }
      parsed = value as Record<string, unknown>;
    } catch {
      throw new ApiError('Malformed event payload from server.', 502, 'INTERNAL_ERROR');
    }

    if (eventName === 'progress') {
      onProgress(parsed as unknown as StreamProgressPayload);
    } else if (eventName === 'done') {
      finalText = typeof parsed.text === 'string' ? parsed.text : '';
    } else if (eventName === 'error') {
      throw new ApiError(
        typeof parsed.error === 'string' ? parsed.error : 'Generation failed',
        typeof parsed.status === 'number' ? parsed.status : undefined,
        typeof parsed.code === 'string' ? (parsed.code as ApiErrorCode) : undefined
      );
    }
  };

  const frameDelimiter = /\r?\n\r?\n/;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        streamCompleted = true;
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      let match = frameDelimiter.exec(buffer);
      while (match !== null) {
        const frame = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        if (frame.trim()) {
          processFrame(frame);
        }
        match = frameDelimiter.exec(buffer);
      }
    }

    // Flush any remaining buffered multibyte UTF-8 bytes
    buffer += decoder.decode();
    if (buffer.trim()) {
      processFrame(buffer);
    }
  } finally {
    if (!streamCompleted) {
      reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }

  if (finalText === null) {
    throw new ApiError('Stream ended before completion', 502, 'INTERNAL_ERROR');
  }

  if (!finalText.trim()) {
    throw new ApiError('The AI model returned an empty response.', 502, 'EMPTY_RESPONSE');
  }

  return finalText;
}
