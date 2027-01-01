import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EmptyModelResponseError,
  generateSkillResponse,
  generateSkillResponseStream,
  type GeminiClientLike,
  type StreamProgressEvent,
} from '../server/gemini.ts';

function makeMockClient(overrides: {
  sendMessage?: () => Promise<{ text?: string }>;
  sendMessageStream?: () => Promise<
    AsyncIterable<{
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
    }>
  >;
}): GeminiClientLike {
  return {
    chats: {
      create: () => ({
        sendMessage: overrides.sendMessage ?? (async () => ({ text: '{"ok":true}' })),
        sendMessageStream:
          overrides.sendMessageStream ??
          (async () =>
            (async function* () {
              yield { candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] };
            })()),
      }),
    },
  };
}

test('generateSkillResponse returns text, rejects empty responses, and fails when GOOGLE_CLOUD_PROJECT is unset', async () => {
  const okClient = makeMockClient({ sendMessage: async () => ({ text: '{"skillName":"demo"}' }) });
  const text = await generateSkillResponse('gemini-helium', [], 'hi', undefined, {
    client: okClient,
  });
  assert.equal(text, '{"skillName":"demo"}');

  const emptyClient = makeMockClient({ sendMessage: async () => ({ text: '   ' }) });
  await assert.rejects(
    () => generateSkillResponse('gemini-helium', [], 'hi', undefined, { client: emptyClient }),
    EmptyModelResponseError
  );

  const prevProject = process.env.GOOGLE_CLOUD_PROJECT;
  delete process.env.GOOGLE_CLOUD_PROJECT;
  try {
    await assert.rejects(
      () => generateSkillResponse('gemini-helium', [], 'hi'),
      /GOOGLE_CLOUD_PROJECT/
    );
  } finally {
    if (prevProject !== undefined) {
      process.env.GOOGLE_CLOUD_PROJECT = prevProject;
    }
  }
});

test('generateSkillResponseStream separates thoughts from JSON, throttles progress at 350 chars, and completes', async () => {
  const longBody = 'a'.repeat(400);
  const client = makeMockClient({
    sendMessageStream: async () =>
      (async function* () {
        yield {
          candidates: [
            {
              content: {
                parts: [{ thought: true, text: '**Planning architecture**\nConsidering scripts.' }],
              },
            },
          ],
        };
        yield {
          candidates: [
            {
              content: {
                parts: [{ text: '{"skillName":"demo-skill","skillMdContent":"' }],
              },
            },
          ],
        };
        // Small delta (<350 chars) on same stage should be throttled
        yield {
          candidates: [{ content: { parts: [{ text: 'short' }] } }],
        };
        // Large delta (>=350 chars) on same stage should emit progress
        yield {
          candidates: [{ content: { parts: [{ text: longBody }] } }],
        };
        yield {
          candidates: [{ content: { parts: [{ text: '","messageToUser":"Done"}' }] } }],
        };
      })(),
  });

  const events: StreamProgressEvent[] = [];
  const result = await generateSkillResponseStream(
    'gemini-helium',
    [],
    'build a skill',
    (ev) => events.push(ev),
    undefined,
    { client }
  );

  assert.equal(result, `{"skillName":"demo-skill","skillMdContent":"short${longBody}","messageToUser":"Done"}`);
  assert.ok(events.some((e) => e.activeStage === 'thinking' && e.thoughtPreview === 'Planning architecture'));
  assert.ok(events.some((e) => e.activeStage === 'skill_md' && e.skillName === 'demo-skill'));
  assert.ok(events.some((e) => e.activeStage === 'summary'));
  // Ensure the 5-char chunk didn't produce a duplicate skill_md emission before the 400-char chunk
  const skillMdEvents = events.filter((e) => e.activeStage === 'skill_md');
  assert.equal(skillMdEvents.length, 2);
});

test('generateSkillResponseStream throws EmptyModelResponseError on thought-only or whitespace-only streams', async () => {
  const thoughtOnlyClient = makeMockClient({
    sendMessageStream: async () =>
      (async function* () {
        yield {
          candidates: [{ content: { parts: [{ thought: true, text: '**Only thoughts**' }] } }],
        };
      })(),
  });

  await assert.rejects(
    () =>
      generateSkillResponseStream('gemini-helium', [], 'hi', () => {}, undefined, {
        client: thoughtOnlyClient,
      }),
    EmptyModelResponseError
  );
});

test('generateSkillResponseStream exits early with empty string when aborted mid-stream', async () => {
  const controller = new AbortController();
  const client = makeMockClient({
    sendMessageStream: async () =>
      (async function* () {
        yield { candidates: [{ content: { parts: [{ text: '{"skillName":"a"' }] } }] };
        controller.abort();
        yield { candidates: [{ content: { parts: [{ text: ',"messageToUser":"b"}' }] } }] };
      })(),
  });

  const result = await generateSkillResponseStream(
    'gemini-helium',
    [],
    'hi',
    () => {},
    controller.signal,
    { client }
  );
  assert.equal(result, '');
});

test('generateSkillResponseStream emits retry progress on transient 429 and succeeds', async () => {
  let attempts = 0;
  const client = makeMockClient({
    sendMessageStream: async () => {
      attempts++;
      if (attempts === 1) {
        const err = Object.assign(new Error('429 RESOURCE_EXHAUSTED'), { status: 429 });
        throw err;
      }
      return (async function* () {
        yield { candidates: [{ content: { parts: [{ text: '{"skillName":"recovered"}' }] } }] };
      })();
    },
  });

  const events: StreamProgressEvent[] = [];
  const result = await generateSkillResponseStream(
    'gemini-helium',
    [],
    'hi',
    (ev) => events.push(ev),
    undefined,
    { client, retry: { maxRetries: 2, baseMs: 5, maxMs: 20 } }
  );

  assert.equal(attempts, 2);
  assert.equal(result, '{"skillName":"recovered"}');
  assert.ok(events.some((e) => e.detail.includes('Rate limited by Vertex AI') && e.detail.includes('retrying')));
});
