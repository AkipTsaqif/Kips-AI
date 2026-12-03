import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EstimateError,
  estimateChatHold,
  estimateEmbeddingsHold,
  estimateMessagesHold,
  estimateResponsesHold,
  estimateTextTokens,
} from '../../apps/api/src/gateway/estimate.js';

const config = { inputBound: 100_000, outputBound: 256, defaultOutputHold: 64 };

test('text estimate is conservative for prose, code, Indonesian, and Chinese', () => {
  const prose = 'The quick brown fox jumps over the lazy dog. '.repeat(24);
  const code = 'function add(a: number, b: number) { return a + b; }\n'.repeat(18);
  const indonesian = 'Kita mengembangkan layanan yang aman, cepat, dan mudah digunakan untuk pelanggan. '.repeat(18);
  const chinese = '这是一个用于测试中文分词和保守估算的句子。'.repeat(12);
  assert.ok(estimateTextTokens(prose) >= prose.length / 4 && estimateTextTokens(prose) <= prose.length / 2);
  assert.ok(estimateTextTokens(code) >= code.length / 4 && estimateTextTokens(code) <= code.length / 2);
  assert.ok(estimateTextTokens(indonesian) >= indonesian.length / 4 && estimateTextTokens(indonesian) <= indonesian.length / 2);
  assert.ok(estimateTextTokens(chinese) >= [...chinese].length);
});

test('chat counts content parts, tools, and output precedence', () => {
  const result = estimateChatHold({
    messages: [{ role: 'user', content: [
      { type: 'text', text: 'hello' },
      { type: 'image_url', image_url: { url: 'https://example.test/image.png' } },
      { type: 'file', file: { filename: 'a.txt' } },
      { type: 'input_audio' },
    ], name: 'n', tool_call_id: 'id', reasoning: 'because' }],
    tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }],
    max_tokens: 5,
    max_completion_tokens: 10,
  }, config);
  assert.equal(result.requestedOutput, 10);
  assert.equal(result.outputTokens, 10);
  assert.ok(result.promptTokens >= 1600 + 4000 + 2000);
});

test('chat clamps output and uses default when absent', () => {
  assert.equal(estimateChatHold({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 999 }, config).outputTokens, 256);
  assert.equal(estimateChatHold({ messages: [{ role: 'user', content: 'hi' }] }, config).outputTokens, 64);
});

test('embeddings count token arrays exactly', () => {
  assert.equal(estimateEmbeddingsHold({ input: [1, 2, 3, 4] }, { ...config, inputBound: 10 }).promptTokens, 4);
  assert.equal(estimateEmbeddingsHold({ input: [[1, 2], [3]] }, config).promptTokens, 3);
  assert.equal(estimateEmbeddingsHold({ input: ['hello'] }, config).promptTokens, 3);
});

test('messages counts blocks, tools, and thinking budget', () => {
  const result = estimateMessagesHold({
    system: [{ type: 'text', text: 'You are helpful.' }],
    messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }, { type: 'image', source: { type: 'base64' } }, { type: 'document', source: { type: 'base64' } }] }],
    tools: [{ name: 'search', input_schema: { type: 'object' } }],
    max_tokens: 20,
    thinking: { budget_tokens: 30 },
  }, config);
  assert.equal(result.requestedOutput, 20);
  assert.equal(result.outputTokens, 50);
  assert.ok(result.promptTokens >= 1600 + 4000);
});

test('responses counts input items and tools', () => {
  const result = estimateResponsesHold({
    instructions: 'Be concise',
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'hello' }, { type: 'input_image', image_url: 'x' }, { type: 'input_file', file_id: 'f' }] }, { type: 'function_call', name: 'f', arguments: '{}', call_id: 'c' }],
    tools: [{ type: 'function', name: 'f' }],
    max_output_tokens: 12,
  }, config);
  assert.equal(result.outputTokens, 12);
  assert.ok(result.promptTokens >= 1600 + 4000);
});

test('invalid output and context errors are typed', () => {
  for (const value of [0, -1, 1.5, '10']) {
    assert.throws(() => estimateChatHold({ messages: [], max_tokens: value }, config), (error: unknown) => error instanceof EstimateError && error.code === 'invalid_max_tokens');
  }
  assert.throws(() => estimateChatHold({ messages: [{ role: 'user', content: 'x'.repeat(100) }] }, { ...config, inputBound: 1 }), (error: unknown) => {
    assert.ok(error instanceof EstimateError);
    assert.equal(error.code, 'context_length_exceeded');
    assert.deepEqual(error.metadata, { estimatedTokens: error.metadata?.estimatedTokens, limit: 1 });
    return true;
  });
});

test('odd shapes are safe and missing messages retain priming overhead', () => {
  assert.ok(estimateChatHold({ messages: [{ content: null }, { content: [{ type: 'unknown', value: null }] }] }, config).promptTokens >= 11);
  assert.equal(estimateChatHold({}, config).promptTokens, 3);
  assert.doesNotThrow(() => estimateMessagesHold({ messages: null, system: null }, config));
  assert.doesNotThrow(() => estimateResponsesHold({ input: null }, config));
});
