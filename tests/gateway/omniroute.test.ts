import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { createOmniRouteAdapter, type OmniRouteConfig } from '../../apps/api/src/gateway/omniroute.js';

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function fakeUpstream(handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>) {
  const server = createServer((request, response) => { void handler(request, response); });
  server.listen({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fake upstream did not receive a loopback address');
  return {
    server,
    baseURL: `http://127.0.0.1:${address.port}/v1`,
    async close() { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); },
  };
}

function config(baseURL: string): OmniRouteConfig {
  return { baseURL, apiKey: 'owned-fake-upstream-secret', model: 'upstream-fixed-model', inputBound: 8, outputBound: 4 };
}

const messages = [{ role: 'user' as const, content: 'owned fake prompt' }];

 test('JSON adapter sends only fixed upstream parameters and validates the response', async () => {
  let requestBody: Record<string, unknown> | undefined;
  let requestHeaders: IncomingMessage['headers'] | undefined;
  const upstream = await fakeUpstream(async (request, response) => {
    requestHeaders = request.headers;
    requestBody = JSON.parse(await body(request)) as Record<string, unknown>;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      id: 'owned-json', object: 'chat.completion', model: 'upstream-fixed-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'json result' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
    }));
  });
  try {
    const adapter = createOmniRouteAdapter(config(upstream.baseURL));
    const result = await adapter.complete({ messages }, new AbortController().signal);
    assert.deepEqual(result, { content: 'json result', finishReason: 'length', usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } });
    assert.equal(requestBody?.model, 'upstream-fixed-model');
    assert.equal(requestBody?.stream, false);
    assert.equal(requestBody?.max_tokens, 4);
    assert.deepEqual(requestBody?.messages, messages);
    assert.equal((requestBody as { apiKey?: unknown }).apiKey, undefined);
    assert.equal(requestHeaders?.authorization, 'Bearer owned-fake-upstream-secret');
    assert.equal(requestHeaders?.['x-user-secret'], undefined);
  } finally { await upstream.close(); }
});

test('stream adapter yields real incremental deltas and always requests usage', async () => {
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  let firstWrite!: () => void;
  const firstWritten = new Promise<void>(resolve => { firstWrite = resolve; });
  let requestBody: Record<string, unknown> | undefined;
  const upstream = await fakeUpstream(async (request, response) => {
    requestBody = JSON.parse(await body(request)) as Record<string, unknown>;
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: 'first' }, finish_reason: null }] })}\n\n`);
    firstWrite();
    await released;
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: ' second' }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 } })}\n\n`);
    response.end('data: [DONE]\n\n');
  });
  try {
    const adapter = createOmniRouteAdapter(config(upstream.baseURL));
    const iterator = adapter.stream({ messages }, new AbortController().signal);
    const first = await iterator.next();
    assert.deepEqual(first.value, { type: 'delta', role: 'assistant', content: 'first' });
    await firstWritten;
    assert.equal(requestBody?.model, 'upstream-fixed-model');
    assert.equal(requestBody?.stream, true);
    assert.equal(requestBody?.max_tokens, 4);
    assert.deepEqual(requestBody?.stream_options, { include_usage: true });
    release();
    const rest = [];
    for (;;) {
      const next = await iterator.next();
      if (next.done) break;
      rest.push(next.value);
    }
    assert.deepEqual(rest, [
      { type: 'delta', content: ' second' },
      { type: 'complete', finishReason: 'stop', usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 } },
    ]);
  } finally { release(); await upstream.close(); }
});

test('invalid or incomplete upstream streams fail closed', async () => {
  for (const payload of [
    'data: {"choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":9,"completion_tokens":0,"total_tokens":9}}\n\n',
  ]) {
    const upstream = await fakeUpstream(async (_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(payload);
    });
    try {
      const adapter = createOmniRouteAdapter(config(upstream.baseURL));
      await assert.rejects(async () => {
        for await (const _event of adapter.stream({ messages }, new AbortController().signal)) { /* consume */ }
      }, /Incomplete|exceeds/);
    } finally { await upstream.close(); }
  }
});

test('abort and timeout cancel the owned upstream request without following redirects', async () => {
  let requestStarted!: () => void;
  const started = new Promise<void>(resolve => { requestStarted = resolve; });
  let requestClosed!: () => void;
  const closed = new Promise<void>(resolve => { requestClosed = resolve; });
  const upstream = await fakeUpstream(async (request, response) => {
    requestStarted();
    request.once('aborted', requestClosed);
    request.once('close', requestClosed);
    await new Promise<void>(() => {});
    response.end();
  });
  try {
    const controller = new AbortController();
    const adapter = createOmniRouteAdapter(config(upstream.baseURL), { timeoutMs: 50 });
    const pending = adapter.complete({ messages }, controller.signal);
    await Promise.race([started, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('fake upstream was not reached')), 1000))]);
    controller.abort();
    await assert.rejects(pending, error => error instanceof Error && error.message === 'OmniRoute request aborted');
    await Promise.race([closed, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('fake upstream was not cancelled')), 1000))]);
  } finally { await upstream.close(); }

  const timeoutUpstream = await fakeUpstream(async (_request, _response) => {
    await new Promise<void>(() => {});
  });
  try {
    const adapter = createOmniRouteAdapter(config(timeoutUpstream.baseURL), { timeoutMs: 20 });
    await assert.rejects(adapter.complete({ messages }, new AbortController().signal), error => error instanceof Error && error.message === 'OmniRoute request timed out');
  } finally { await timeoutUpstream.close(); }

  const redirectTarget = await fakeUpstream(async (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'must not follow' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
  const redirect = await fakeUpstream(async (_request, response) => {
    response.writeHead(302, { location: `${redirectTarget.baseURL}/chat/completions` });
    response.end();
  });
  try {
    const adapter = createOmniRouteAdapter(config(redirect.baseURL));
    await assert.rejects(adapter.complete({ messages }, new AbortController().signal), /OmniRoute request failed|fetch failed/);
  } finally { await redirect.close(); await redirectTarget.close(); }
});
