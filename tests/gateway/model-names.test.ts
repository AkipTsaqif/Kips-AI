import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ModelTextRewriter, publicModelName, sanitizeModels } from '../../apps/api/src/gateway/model-names.js';
import { StreamText } from '../../apps/api/src/gateway/stream-text.js';

test('stream helper keeps delta carries independent and avoids double replacement', () => {
  const stream = new StreamText('chat', new ModelTextRewriter('gpt-mini', 'kips/pre/gpt-mini'));
  const event = { choices: [{ index: 0, delta: { content: 'use gpt-mi', refusal: 'gpt-mini' } }] };
  assert.deepEqual([...stream.rewriteDeltas(event)], ['c:0:content', 'c:0:refusal']);
  assert.equal(stream.sanitize(event, 'gpt-mini', 'kips/pre/gpt-mini').choices[0].delta.refusal, 'kips/pre/gpt-mini');
  const next = { choices: [{ index: 0, delta: { content: 'ni now' } }] };
  stream.rewriteDeltas(next);
  assert.equal(event.choices[0].delta.content + next.choices[0].delta.content, 'use kips/pre/gpt-mini now');
});

test('stream helper flushes correct message and response shapes', () => {
  const messages = new StreamText('messages', new ModelTextRewriter('wz/alpha', 'kips/reg/alpha'));
  messages.rewriteDeltas({ type: 'content_block_delta', index: 2, delta: { type: 'thinking_delta', thinking: 'kips/re' } });
  assert.deepEqual(messages.flushKeys(messages.keys()), [{ type: 'content_block_delta', index: 2, delta: { type: 'thinking_delta', thinking: 'kips/re' } }]);
  const responses = new StreamText('responses', new ModelTextRewriter('wz/alpha', 'kips/reg/alpha'));
  responses.rewriteDeltas({ type: 'response.function_call_arguments.delta', item_id: 'a', output_index: 1, delta: 'kips/r' });
  assert.deepEqual(responses.flushKeys(responses.keys()), [{ type: 'response.function_call_arguments.delta', item_id: 'a', output_index: 1, delta: 'kips/r' }]);
});

test('a held start of the upstream id is never emitted, on normal or abnormal end', () => {
  for (const abnormal of [false, true]) {
    const rewriter = new ModelTextRewriter('wz/alpha', 'kips/reg/alpha');
    assert.equal(rewriter.push('k', 'served by wz/al'), 'served by ');
    assert.equal(rewriter.flush('k', abnormal), '');
  }
  // A carry that is the start of the public name is still emitted.
  const rewriter = new ModelTextRewriter('wz/alpha', 'kips/reg/alpha');
  assert.equal(rewriter.push('k', 'see kips/re'), 'see ');
  assert.equal(rewriter.flush('k'), 'kips/re');
});

test('abnormal flush drops an upstream prefix but preserves other pending carry', () => {
  const stream = new StreamText('messages', new ModelTextRewriter('wz/alpha', 'kips/reg/alpha'));
  stream.rewriteDeltas({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'wz/al' } });
  stream.rewriteDeltas({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'kips/re' } });
  assert.deepEqual(stream.flushKeys(stream.keys(), true), [{ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'kips/re' } }]);
});

test('a terminal chunk with text keeps order: current text, then released carry', () => {
  const stream = new StreamText('chat', new ModelTextRewriter('wz/alpha', 'kips/reg/alpha'));
  const first = { choices: [{ index: 0, delta: { content: 'a kips/re' } }, { index: 1, delta: { content: 'b kips/re' } }] };
  stream.rewriteDeltas(first);
  const terminal = { choices: [{ index: 0, delta: { content: 'g done' }, finish_reason: 'stop' }, { index: 1, delta: { content: 'g' } }] };
  stream.rewriteDeltas(terminal);
  const rest = stream.appendEndingCarries(terminal, stream.endingKeys(terminal));
  assert.deepEqual(rest, []);
  assert.equal(first.choices[0].delta.content + terminal.choices[0].delta.content, 'a kips/reg done');
  // Choice 1 did not end: 'kips/reg' may still continue the public name, so it stays held
  // until that choice ends.
  assert.equal(first.choices[1].delta.content + terminal.choices[1].delta.content, 'b ');
  assert.deepEqual(stream.keys(), ['c:1:content']);
  const end = { choices: [{ index: 1, delta: {}, finish_reason: 'stop' }] };
  const rest1 = stream.appendEndingCarries(end, stream.endingKeys(end));
  assert.deepEqual(stream.flushKeys(rest1).map(e => e.choices[0].delta.content), ['kips/reg']);
});

test('synthetic flush events sanitize addressing metadata', () => {
  const stream = new StreamText('responses', new ModelTextRewriter('wz/alpha', 'kips/reg/alpha'));
  stream.rewriteDeltas({ type: 'response.output_text.delta', item_id: 'wz/alpha-item', output_index: 0, content_index: 0, delta: 'see kips/re' });
  const [event] = stream.flushKeys(stream.keys(), false, 'wz/alpha', 'kips/reg/alpha');
  assert.equal(event.item_id, 'kips/reg/alpha-item');
  assert.equal(event.delta, 'kips/re');
  assert.ok(!JSON.stringify(event).includes('wz/'));
});

test('finished keys without a carry leave no template behind', () => {
  const stream = new StreamText('messages', new ModelTextRewriter('wz/alpha', 'kips/reg/alpha'));
  for (let i = 0; i < 100; i++) stream.rewriteDeltas({ type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: 'plain text' } });
  assert.equal((stream as unknown as { templates: Map<string, unknown> }).templates.size, 0);
  stream.rewriteDeltas({ type: 'content_block_delta', index: 200, delta: { type: 'text_delta', text: 'x kips/re' } });
  assert.equal((stream as unknown as { templates: Map<string, unknown> }).templates.size, 1);
});

test('public names use the tier and the last upstream path segment', () => {
  assert.equal(publicModelName('regular', 'wz/gpt-5.6-luna'), 'kips/reg/gpt-5.6-luna');
  assert.equal(publicModelName('premium', 'wz/cx/gpt-5.6-luna'), 'kips/pre/gpt-5.6-luna');
  assert.equal(publicModelName('unrestricted', 'wzu/wz/uc-gemma-4'), 'kips/unc/uc-gemma-4');
  assert.equal(publicModelName('regular', 'plain'), 'kips/reg/plain');
});

test('rewriting is idempotent and handles all split positions', () => {
  for (const [upstream, publicName] of [['gpt-mini', 'kips/pre/gpt-mini'], ['wz/$&', 'kips/reg/$&']]) {
    const source = `before ${upstream} and ${publicName} after`;
    const expected = `before ${publicName} and ${publicName} after`;
    assert.equal(sanitizeModels(source, upstream, publicName), expected);
    assert.equal(sanitizeModels(expected, upstream, publicName), expected);
    for (let i = 0; i <= source.length; i++) {
      const rewriter = new ModelTextRewriter(upstream, publicName);
      assert.equal(rewriter.push('x', source.slice(0, i)) + rewriter.push('x', source.slice(i)) + rewriter.push('x', '', true), expected, `split ${i}`);
    }
  }
});
