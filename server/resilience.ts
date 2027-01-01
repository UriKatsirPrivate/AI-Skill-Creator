export function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as Record<string, unknown>;
  if (e.status === 429 || e.code === 429) return true;
  const msg = String(e.message ?? '');
  return /\b429\b|RESOURCE_EXHAUSTED|Too Many Requests/i.test(msg);
}

export function isRetryableVertexError(err: unknown): boolean {
  if (isRateLimitError(err)) return true;
  if (!err || typeof err !== 'object') return false;
  const e = err as Record<string, unknown>;
  if (e.status === 503 || e.status === 504 || e.code === 503 || e.code === 504) return true;
  const msg = String(e.message ?? '');
  return /\b503\b|\b504\b|UNAVAILABLE|overloaded|Service Unavailable/i.test(msg);
}

export function parseRetryAfterMs(err: unknown, maxMs = 30_000): number | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as Record<string, any>;
  const rawHeader =
    e?.headers?.get?.('retry-after') ??
    e?.response?.headers?.get?.('retry-after') ??
    e?.response?.headers?.['retry-after'] ??
    e?.headers?.['retry-after'];

  if (typeof rawHeader !== 'string' && typeof rawHeader !== 'number') return null;
  const str = String(rawHeader).trim();
  if (!str) return null;

  const seconds = Number(str);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(maxMs, Math.round(seconds * 1000));
  }

  const parsedDate = Date.parse(str);
  if (!Number.isNaN(parsedDate)) {
    const delta = parsedDate - Date.now();
    if (delta > 0) return Math.min(maxMs, delta);
  }
  return null;
}

export function computeBackoffMs(
  attempt: number,
  retryAfterMs: number | null = null,
  baseMs = 1500,
  maxMs = 15_000,
  rand: () => number = Math.random
): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, attempt));
  const jittered = Math.round(exp * (0.5 + 0.5 * rand()));
  if (retryAfterMs !== null && retryAfterMs > 0) {
    return Math.min(maxMs, Math.max(jittered, retryAfterMs));
  }
  return jittered;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Request aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Request aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface RetryOptions {
  maxRetries?: number;
  baseMs?: number;
  maxMs?: number;
  signal?: AbortSignal;
  onRetry?: (info: { attempt: number; maxRetries: number; delayMs: number; error: unknown }) => void;
  rand?: () => number;
}

export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const {
    maxRetries = 3,
    baseMs = 1500,
    maxMs = 15_000,
    signal,
    onRetry,
    rand = Math.random,
  } = options;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) {
      throw new Error('Request aborted');
    }
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      if (attempt >= maxRetries || !isRetryableVertexError(err) || signal?.aborted) {
        throw err;
      }
      const retryAfter = parseRetryAfterMs(err, maxMs);
      const delayMs = computeBackoffMs(attempt, retryAfter, baseMs, maxMs, rand);
      onRetry?.({ attempt: attempt + 1, maxRetries, delayMs, error: err });
      await sleep(delayMs, signal);
    }
  }
  throw lastError;
}

export interface InboundLimiterConfig {
  windowMs?: number;
  maxRequests?: number;
  maxConcurrent?: number;
  maxTrackedKeys?: number;
  now?: () => number;
}

export type AcquireResult =
  | { allowed: true; remaining: number; release: () => void }
  | { allowed: false; retryAfterSeconds: number; reason: 'window' | 'concurrent' };

interface ClientBucket {
  timestamps: number[];
  inFlight: number;
}

export class InboundRateLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly maxConcurrent: number;
  private readonly maxTrackedKeys: number;
  private readonly clock: () => number;
  private readonly buckets = new Map<string, ClientBucket>();

  constructor(config: InboundLimiterConfig = {}) {
    this.windowMs = config.windowMs ?? 60_000;
    this.maxRequests = config.maxRequests ?? 12;
    this.maxConcurrent = config.maxConcurrent ?? 2;
    this.maxTrackedKeys = config.maxTrackedKeys ?? 10_000;
    this.clock = config.now ?? (() => Date.now());
  }

  private pruneExpired(now: number) {
    const cutoff = now - this.windowMs;
    for (const [key, bucket] of this.buckets) {
      bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
      if (bucket.timestamps.length === 0 && bucket.inFlight === 0) {
        this.buckets.delete(key);
      }
    }
  }

  acquire(key: string, now = this.clock()): AcquireResult {
    if (this.buckets.size > this.maxTrackedKeys) {
      this.pruneExpired(now);
    }

    const cutoff = now - this.windowMs;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { timestamps: [], inFlight: 0 };
      this.buckets.set(key, bucket);
    } else {
      bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
    }

    if (bucket.inFlight >= this.maxConcurrent) {
      return {
        allowed: false,
        retryAfterSeconds: 5,
        reason: 'concurrent',
      };
    }

    if (bucket.timestamps.length >= this.maxRequests) {
      const oldest = bucket.timestamps[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return {
        allowed: false,
        retryAfterSeconds,
        reason: 'window',
      };
    }

    bucket.timestamps.push(now);
    bucket.inFlight += 1;

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      bucket!.inFlight = Math.max(0, bucket!.inFlight - 1);
      if (bucket!.inFlight === 0 && bucket!.timestamps.every((t) => t <= this.clock() - this.windowMs)) {
        this.buckets.delete(key);
      }
    };

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - bucket.timestamps.length),
      release,
    };
  }
}
