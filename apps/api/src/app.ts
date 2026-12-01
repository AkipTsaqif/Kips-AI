import Fastify from 'fastify';
import { fixtureStream, models, pieces, usage } from './fixture.js';

type CompletionRequest = {
  model: string;
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
};

export function createApp(streamSource: () => AsyncGenerator<string> = fixtureStream) {
  const app = Fastify({ ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } });
  app.get('/v1/models', async () => ({
    object: 'list',
    data: models.filter((model) => model.enabled).map(({ id }) => ({ id, object: 'model', created: 0, owned_by: 'fixture' })),
  }));
  app.post<{ Body: CompletionRequest }>('/v1/chat/completions', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['model', 'messages'],
        properties: {
          model: { type: 'string', minLength: 1 },
          messages: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, required: ['role', 'content'], properties: { role: { type: 'string', enum: ['system', 'user', 'assistant'] }, content: { type: 'string' } } } },
          stream: { type: 'boolean' },
          stream_options: { type: 'object', additionalProperties: false, properties: { include_usage: { type: 'boolean' } } },
        },
      },
    },
  }, async (request, reply) => {
    const { model, stream, stream_options } = request.body;
    if (!models.some((item) => item.enabled && item.id === model)) {
      return reply.code(404).send({ error: { message: 'Model not found', type: 'invalid_request_error', code: 'model_not_found' } });
    }
    if (stream_options && !stream) {
      return reply.code(400).send({ error: { message: 'stream_options requires streaming', type: 'invalid_request_error' } });
    }
    const base = { id: 'chatcmpl-fixture', created: 0, model };
    if (!stream) return { ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: pieces.join(''), refusal: null }, finish_reason: 'stop' }], usage };

    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const send = (data: unknown) => reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
    try {
      const includeUsage = stream_options?.include_usage === true;
      let first = true;
      for await (const content of streamSource()) {
        if (reply.raw.destroyed) return;
        send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { ...(first ? { role: 'assistant' } : {}), content }, finish_reason: null }], ...(includeUsage ? { usage: null } : {}) });
        first = false;
      }
      if (first) send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }], ...(includeUsage ? { usage: null } : {}) });
      send({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], ...(includeUsage ? { usage: null } : {}) });
      if (includeUsage) send({ ...base, object: 'chat.completion.chunk', choices: [], usage });
      reply.raw.end('data: [DONE]\n\n');
    } catch (error) {
      request.log.error(error);
      reply.raw.destroy();
    }
  });
  return app;
}
