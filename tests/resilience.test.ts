import test from 'node:test';
import assert from 'node:assert/strict';
import {
  InboundRateLimiter,
  computeBackoffMs,
  isRateLimitError,
  isRetryableVertexError,
  parseRetryAfterMs,
  withRetry,
} from '../server/resilience.ts';

test('isRateLimitError and isRetryableVertexError detect 429/503/RESOURCE_EXHAUSTED', () => {
  assert.equal(isRateLimitError({ status: 429 }), true);
  assert.equal(isRateLimitError(new Error('429 RESOURCE_EXHAUSTED')), true);
  assert.equal(isRateLimitError(new Error('400 INVALID_ARGUMENT')), false);

  assert.equal(isRetryableVertexError({ status: 503 }), true);
  assert.equal(isRetryableVertexError(new Error('UNAVAILABLE: overloaded')), true);
  assert.equal(isRetryableVertexError(new Error('PERMISSION_DENIED')), false);
});

test('parseRetryAfterMs and computeBackoffMs respect Retry-After and cap properly', () => {
  assert.equal(parseRetryAfterMs({ headers: { 'retry-after': '4' } }), 4000);
  assert.equal(parseRetryAfterMs({ headers: { 'retry-after': '999' } }, 15_000), 15_000);
  assert.equal(parseRetryAfterMs({}), null);

  // With rand() = 1.0, full jitter multiplier is 1.0
  assert.equal(computeBackoffMs(0, null, 1000, 10_000, () => 1), 1000);
  assert.equal(computeBackoffMs(2, null, 1000, 10_000, () => 1), 4000);
  assert.equal(computeBackoffMs(0, 6000, 1000, 10_000, () => 0), 6000);
});

test('withRetry retries 429 errors with onRetry callback and succeeds', async () => {
  let calls = 0;
  const retries: number[] = [];

  const result = await withRetry(
    async () => {
      calls++;
      if (calls < 3) {
        const err = new Error('RESOURCE_EXHAUSTED') as Error & { status: number };
        err.status = 429;
        throw err;
      }
      return 'ok';
    },
    {
      maxRetries: 3,
      baseMs: 5,
      maxMs: 20,
      onRetry: ({ attempt }) => retries.push(attempt),
    }
  );

  assert.equal(result, 'ok');
  assert.equal(calls, 3);
  assert.deepEqual(retries, [1, 2]);
});

test('withRetry does not retry non-retryable 400/403 errors', async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls++;
        throw new Error('PERMISSION_DENIED');
      },
      { maxRetries: 3, baseMs: 5 }
    ),
    /PERMISSION_DENIED/
  );
  assert.equal(calls, 1);
});

test('InboundRateLimiter enforces per-IP concurrency cap and sliding window', () => {
  let currentNow = 100_000;
  const limiter = new InboundRateLimiter({
    windowMs: 10_000,
    maxRequests: 3,
    maxConcurrent: 2,
    now: () => currentNow,
  });

  const s1 = limiter.acquire('1.2.3.4');
  currentNow += 100;
  const s2 = limiter.acquire('1.2.3.4');
  assert.equal(s1.allowed, true);
  assert.equal(s2.allowed, true);

  // 3rd simultaneous request blocked by concurrency cap
  currentNow += 100;
  const s3Blocked = limiter.acquire('1.2.3.4');
  assert.equal(s3Blocked.allowed, false);
  if (!s3Blocked.allowed) assert.equal(s3Blocked.reason, 'concurrent');

  // Release 1 slot, 3rd request now allowed
  if (s1.allowed) s1.release();
  currentNow += 100;
  const s3 = limiter.acquire('1.2.3.4');
  assert.equal(s3.allowed, true);
  if (s2.allowed) s2.release();
  if (s3.allowed) s3.release();

  // 4th request within window blocked by sliding-window cap
  currentNow += 100;
  const s4Blocked = limiter.acquire('1.2.3.4');
  assert.equal(s4Blocked.allowed, false);
  if (!s4Blocked.allowed) {
    assert.equal(s4Blocked.reason, 'window');
    assert.ok(s4Blocked.retryAfterSeconds >= 9);
  }

  // After window expires, allowed again
  currentNow = 110_001;
  const s5 = limiter.acquire('1.2.3.4');
  assert.equal(s5.allowed, true);
});
