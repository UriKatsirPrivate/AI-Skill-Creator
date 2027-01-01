import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  classifyGenerationError,
  createApp,
  generateRequestSchema,
  MAX_TOTAL_REQUEST_CHARS,
  type ServerDeps,
} from '../server.ts';
import { EmptyModelResponseError } from '../server/gemini.ts';

async function withServer(
  deps: ServerDeps,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = createApp({
    isProduction: true,
    verifyIdToken: async (token) => {
      if (token === 'valid-token') return { uid: 'user-123' };
      throw new Error('Invalid token');
    },
    generate: async () => '{"ok":true}',
    generateStream: async (_model, _history, _message, onProgress) => {
      onProgress({
        activeStage: 'thinking',
        completedStages: [],
        detail: 'Planning…',
        artifactFiles: [],
        streamedChars: 0,
      });
      return '{"ok":true}';
    },
    ...deps,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

test('POST /api/generate requires a valid Bearer token (401 on missing or invalid)', async () => {
  await withServer({}, async (baseUrl) => {
    const noAuth = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gemini-helium', history: [], message: 'hi' }),
    });
    assert.equal(noAuth.status, 401);
    const noAuthBody = await noAuth.json();
    assert.equal(noAuthBody.code, 'UNAUTHENTICATED');
    assert.equal(noAuth.headers.get('x-powered-by'), null);
    assert.equal(noAuth.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(noAuth.headers.get('x-frame-options'), 'DENY');
    assert.equal(noAuth.headers.get('cache-control'), 'no-store');
    assert.ok(noAuth.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));

    const badAuth = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer bad-token',
      },
      body: JSON.stringify({ model: 'gemini-helium', history: [], message: 'hi' }),
    });
    assert.equal(badAuth.status, 401);
    const badAuthBody = await badAuth.json();
    assert.equal(badAuthBody.code, 'UNAUTHENTICATED');
  });
});

test('POST /api/generate validates schema limits and returns field-level 400 details', async () => {
  await withServer({}, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-token',
      },
      body: JSON.stringify({
        model: 'unknown-model',
        history: [{ role: 'user', parts: [{ text: 'a' }, { text: 'b' }] }],
        message: '   ',
      }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, 'INVALID_REQUEST');
    assert.ok(body.details?.fieldErrors?.model);
    assert.ok(body.details?.fieldErrors?.message);
    assert.ok(body.details?.fieldErrors?.history);
  });

  // Aggregate character cap check
  const bigTurn = 'x'.repeat(90_000);
  const parsed = generateRequestSchema.safeParse({
    model: 'gemini-helium',
    message: 'hello',
    history: Array.from({ length: 5 }, () => ({ role: 'user', parts: [{ text: bigTurn }] })),
  });
  assert.equal(parsed.success, false);
  assert.ok(MAX_TOTAL_REQUEST_CHARS < 450_000);
});

test('POST /api/generate enforces per-user rate limits with 429 and Retry-After', async () => {
  await withServer({ rateLimit: { windowMs: 60_000, maxRequests: 2 } }, async (baseUrl) => {
    const send = () =>
      fetch(`${baseUrl}/api/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid-token',
        },
        body: JSON.stringify({ model: 'gemini-helium', history: [], message: 'build a skill' }),
      });

    assert.equal((await send()).status, 200);
    assert.equal((await send()).status, 200);

    const third = await send();
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers.get('retry-after')) >= 1);
    const body = await third.json();
    assert.equal(body.code, 'RATE_LIMITED');
  });

  // Per-user concurrency cap
  let releaseFirst!: () => void;
  const firstInFlight = new Promise<string>((resolve) => {
    releaseFirst = () => resolve('{"ok":true}');
  });
  let startedFirst!: () => void;
  const firstStarted = new Promise<void>((resolve) => {
    startedFirst = resolve;
  });

  await withServer(
    {
      rateLimit: { windowMs: 60_000, maxRequests: 10, maxConcurrent: 1 },
      generate: async () => {
        startedFirst();
        return firstInFlight;
      },
    },
    async (baseUrl) => {
      const send = () =>
        fetch(`${baseUrl}/api/generate`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer valid-token',
          },
          body: JSON.stringify({ model: 'gemini-helium', history: [], message: 'build a skill' }),
        });

      const p1 = send();
      await firstStarted;

      const concurrent = await send();
      assert.equal(concurrent.status, 429);
      assert.ok(Number(concurrent.headers.get('retry-after')) >= 1);

      releaseFirst();
      assert.equal((await p1).status, 200);
    }
  );
});

test('POST /api/generate supports JSON 200, SSE streaming, and structured upstream error codes', async () => {
  await withServer({}, async (baseUrl) => {
    // JSON 200
    const jsonRes = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-token',
      },
      body: JSON.stringify({ model: 'gemini-helium', history: [], message: 'build a skill' }),
    });
    assert.equal(jsonRes.status, 200);
    assert.deepEqual(await jsonRes.json(), { text: '{"ok":true}' });

    // SSE 200
    const sseRes = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: 'Bearer valid-token',
      },
      body: JSON.stringify({ model: 'gemini-helium', history: [], message: 'build a skill' }),
    });
    assert.equal(sseRes.status, 200);
    assert.ok(sseRes.headers.get('content-type')?.includes('text/event-stream'));
    const bodyText = await sseRes.text();
    assert.ok(bodyText.includes('event: progress'));
    assert.ok(bodyText.includes('event: done'));
    assert.ok(bodyText.includes('{\\"ok\\":true}'));
  });

  // Upstream structured errors
  await withServer(
    {
      generate: async () => {
        const err = Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429 });
        throw err;
      },
      generateStream: async () => {
        throw new EmptyModelResponseError();
      },
    },
    async (baseUrl) => {
      const rateErr = await fetch(`${baseUrl}/api/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid-token',
        },
        body: JSON.stringify({ model: 'gemini-helium', history: [], message: 'build a skill' }),
      });
      assert.equal(rateErr.status, 429);
      assert.equal((await rateErr.json()).code, 'RATE_LIMITED');

      const sseErr = await fetch(`${baseUrl}/api/generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          Authorization: 'Bearer valid-token',
        },
        body: JSON.stringify({ model: 'gemini-helium', history: [], message: 'build a skill' }),
      });
      const sseText = await sseErr.text();
      assert.ok(sseText.includes('event: error'));
      assert.ok(sseText.includes('"code":"EMPTY_RESPONSE"'));
    }
  );

  assert.equal(classifyGenerationError(new Error('PERMISSION_DENIED')).code, 'AUTH_ERROR');
  assert.equal(classifyGenerationError(new Error('boom')).code, 'INTERNAL_ERROR');
});
