import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiError,
  generateSkillResponse,
  generateSkillResponseStream,
} from '../src/services/geminiService.ts';

function withMockFetch(
  handler: typeof globalThis.fetch,
  fn: () => Promise<void>
): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return fn().finally(() => {
    globalThis.fetch = original;
  });
}

test('generateSkillResponse sends Bearer token and returns validated text', async () => {
  let capturedAuth: string | null = null;
  await withMockFetch(
    async (_url, init) => {
      capturedAuth = new Headers(init?.headers).get('Authorization');
      return new Response(JSON.stringify({ text: '{"skillName":"demo"}' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    async () => {
      const result = await generateSkillResponse('gemini-helium', [], 'hello', {
        idToken: 'tok-123',
      });
      assert.equal(capturedAuth, 'Bearer tok-123');
      assert.equal(result, '{"skillName":"demo"}');
    }
  );
});

test('generateSkillResponse throws structured ApiError on JSON errors, HTML errors, and empty text', async () => {
  // Structured JSON 429
  await withMockFetch(
    async () =>
      new Response(JSON.stringify({ error: 'Quota exceeded', code: 'RATE_LIMITED' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      }),
    async () => {
      await assert.rejects(
        () => generateSkillResponse('gemini-helium', [], 'hello', { idToken: 'tok' }),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, 429);
          assert.equal(err.code, 'RATE_LIMITED');
          assert.equal(err.message, 'Quota exceeded');
          return true;
        }
      );
    }
  );

  // Non-JSON HTML 502 error
  await withMockFetch(
    async () => new Response('<html>502 Bad Gateway</html>', { status: 502 }),
    async () => {
      await assert.rejects(
        () => generateSkillResponse('gemini-helium', [], 'hello', { idToken: 'tok' }),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, 502);
          assert.ok(err.message.includes('502'));
          return true;
        }
      );
    }
  );

  // 200 payload missing string text
  await withMockFetch(
    async () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    async () => {
      await assert.rejects(
        () => generateSkillResponse('gemini-helium', [], 'hello', { idToken: 'tok' }),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.code, 'EMPTY_RESPONSE');
          return true;
        }
      );
    }
  );
});

test('generateSkillResponseStream handles CRLF SSE frames and structured SSE errors', async () => {
  const encoder = new TextEncoder();
  await withMockFetch(
    async () => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'event: progress\r\ndata: {"activeStage":"structure","completedStages":["thinking"],"detail":"Structuring","artifactFiles":[],"streamedChars":120}\r\n\r\n'
            )
          );
          controller.enqueue(
            encoder.encode('event: done\r\ndata: {"text":"{\\"ok\\":true}"}\r\n\r\n')
          );
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
    async () => {
      const seenStages: string[] = [];
      const text = await generateSkillResponseStream(
        'gemini-helium',
        [],
        'hello',
        (p) => seenStages.push(p.activeStage),
        { idToken: 'tok' }
      );
      assert.deepEqual(seenStages, ['structure']);
      assert.equal(text, '{"ok":true}');
    }
  );

  await withMockFetch(
    async () => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'event: error\ndata: {"error":"Permission denied","code":"AUTH_ERROR","status":502}\n\n'
            )
          );
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
    async () => {
      await assert.rejects(
        () =>
          generateSkillResponseStream('gemini-helium', [], 'hello', () => {}, {
            idToken: 'tok',
          }),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.code, 'AUTH_ERROR');
          assert.equal(err.status, 502);
          return true;
        }
      );
    }
  );
});

test('generateSkillResponseStream wraps malformed SSE JSON in ApiError and handles split UTF-8 chunks', async () => {
  const encoder = new TextEncoder();

  // Malformed JSON frame -> ApiError (not raw SyntaxError)
  await withMockFetch(
    async () => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('event: progress\ndata: {bad json\n\n'));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
    async () => {
      await assert.rejects(
        () =>
          generateSkillResponseStream('gemini-helium', [], 'hello', () => {}, {
            idToken: 'tok',
          }),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.code, 'INTERNAL_ERROR');
          return true;
        }
      );
    }
  );

  // Split multibyte UTF-8 emoji across chunks + trailing frame without blank line terminator
  const fullBytes = encoder.encode('event: done\ndata: {"text":"{\\"ok\\":\\"🚀\\"}"}');
  const splitAt = fullBytes.length - 6; // splits inside the 4-byte emoji
  await withMockFetch(
    async () => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(fullBytes.slice(0, splitAt));
          controller.enqueue(fullBytes.slice(splitAt));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
    async () => {
      const text = await generateSkillResponseStream('gemini-helium', [], 'hello', () => {}, {
        idToken: 'tok',
      });
      assert.equal(text, '{"ok":"🚀"}');
    }
  );
});
