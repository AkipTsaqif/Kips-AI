import { ModelTextRewriter, sanitizeModels } from './model-names.js';

type Obj = Record<string, any>;
type Endpoint = 'chat' | 'messages' | 'responses';
type Slot = { parent: Obj; field: string; key: string; template: Obj; templateParent: Obj };

/** Tracks independent delta fields and their addressing information. */
export class StreamText {
  private templates = new Map<string, { event: Obj; parent: Obj; field: string }>();
  constructor(private endpoint: Endpoint, private rewriter: ModelTextRewriter) {}

  private slots(event: Obj): Slot[] {
    const slots: Slot[] = [];
    if (this.endpoint === 'chat' && Array.isArray(event.choices)) {
      for (const choice of event.choices) {
        const d = choice?.delta;
        if (!d || typeof d !== 'object') continue;
        const index = choice.index;
        for (const field of ['content', 'refusal', 'reasoning', 'reasoning_content']) {
          if (typeof d[field] !== 'string') continue;
          const delta: Obj = {};
          slots.push({ parent: d, field, key: `c:${index}:${field}`, template: { choices: [{ index, delta }] }, templateParent: delta });
        }
        for (const tool of Array.isArray(d.tool_calls) ? d.tool_calls : []) {
          if (typeof tool?.function?.arguments !== 'string') continue;
          const fn: Obj = {};
          slots.push({ parent: tool.function, field: 'arguments', key: `c:${index}:tool:${tool.index}`, template: { choices: [{ index, delta: { tool_calls: [{ index: tool.index, function: fn }] } }] }, templateParent: fn });
        }
        if (typeof d.function_call?.arguments === 'string') {
          const fn: Obj = {};
          slots.push({ parent: d.function_call, field: 'arguments', key: `c:${index}:fn`, template: { choices: [{ index, delta: { function_call: fn } }] }, templateParent: fn });
        }
      }
    } else if (this.endpoint === 'messages' && event.type === 'content_block_delta') {
      const d = event.delta;
      const field = d?.type === 'text_delta' ? 'text' : d?.type === 'thinking_delta' ? 'thinking' : d?.type === 'input_json_delta' ? 'partial_json' : '';
      if (field && typeof d[field] === 'string') {
        const delta: Obj = { type: d.type };
        slots.push({ parent: d, field, key: `b:${event.index}`, template: { type: 'content_block_delta', index: event.index, delta }, templateParent: delta });
      }
    } else if (this.endpoint === 'responses' && typeof event.type === 'string' && /^response\..*\.delta$/.test(event.type) && typeof event.delta === 'string') {
      const template: Obj = { type: event.type };
      for (const field of ['item_id', 'output_index', 'content_index', 'summary_index']) if (event[field] !== undefined) template[field] = event[field];
      slots.push({ parent: event, field: 'delta', key: `r:${event.item_id ?? event.output_index}:${event.content_index ?? event.summary_index ?? 0}:${event.type}`, template, templateParent: template });
    }
    return slots;
  }

  rewriteDeltas(event: Obj): Set<string> {
    const touched = new Set<string>();
    const pending = () => new Set(this.rewriter.keys());
    for (const slot of this.slots(event)) {
      slot.parent[slot.field] = this.rewriter.push(slot.key, slot.parent[slot.field]);
      // Keep an addressing template only while the key holds a carry, so finished blocks or
      // items without a carry leave no state behind (bounded memory per stream).
      if (pending().has(slot.key)) this.templates.set(slot.key, { event: slot.template, parent: slot.templateParent, field: slot.field });
      else this.templates.delete(slot.key);
      touched.add(slot.key);
    }
    return touched;
  }

  /**
   * Ends keys whose stream ends with THIS event and appends each released carry to the
   * matching delta field of the same event, so text order is kept (current text, then carry).
   * Returns the keys that had no field in this event; flush those with `flushKeys` BEFORE the
   * event is written.
   */
  appendEndingCarries(event: Obj, keys: string[], abnormal = false): string[] {
    const inEvent = new Map(this.slots(event).map(slot => [slot.key, slot]));
    const rest: string[] = [];
    for (const key of keys) {
      const slot = inEvent.get(key);
      if (!slot) { rest.push(key); continue; }
      slot.parent[slot.field] = (slot.parent[slot.field] ?? '') + this.rewriter.flush(key, abnormal);
      this.templates.delete(key);
    }
    return rest;
  }

  /** Sanitize all metadata without processing already-rewritten delta text twice. */
  sanitize(event: Obj, upstream: string, publicModel: string): Obj {
    const slots = this.slots(event);
    const values = slots.map(slot => slot.parent[slot.field]);
    try {
      for (let i = 0; i < slots.length; i++) slots[i].parent[slots[i].field] = `\u0000stream-delta-${i}\u0000`;
      const marked = sanitizeModels(event, upstream, publicModel) as Obj;
      const markedSlots = this.slots(marked);
      for (let i = 0; i < markedSlots.length; i++) markedSlots[i].parent[markedSlots[i].field] = values[i];
      return marked;
    } finally {
      for (let i = 0; i < slots.length; i++) slots[i].parent[slots[i].field] = values[i];
    }
  }

  /**
   * Synthetic delta events for keys that end without a field in the terminating event.
   * Addressing metadata (item ids, etc.) is sanitized like normal events; the released text
   * was already rewritten and is not processed again.
   */
  flushKeys(keys: Iterable<string>, abnormal = false, upstream = '', publicModel = ''): Obj[] {
    const pending = new Set(this.rewriter.keys());
    const events: Obj[] = [];
    for (const key of keys) {
      if (!pending.has(key)) continue;
      const template = this.templates.get(key);
      if (!template) continue;
      const text = this.rewriter.flush(key, abnormal);
      template.parent[template.field] = text;
      if (text) events.push(upstream ? this.sanitize(template.event, upstream, publicModel) : template.event);
      this.templates.delete(key);
    }
    return events;
  }
  keys(): string[] { return this.rewriter.keys(); }

  endingKeys(event: Obj): string[] {
    const keys = this.keys();
    if (this.endpoint === 'chat') {
      if (Array.isArray(event.choices) && event.choices.length === 0) return keys;
      const prefixes = (event.choices ?? []).filter((choice: Obj) => typeof choice.finish_reason === 'string').map((choice: Obj) => `c:${choice.index}:`);
      return keys.filter(key => prefixes.some((prefix: string) => key.startsWith(prefix)));
    }
    if (this.endpoint === 'messages') {
      if (event.type === 'message_delta' || event.type === 'message_stop') return keys;
      return event.type === 'content_block_stop' ? keys.filter(key => key === `b:${event.index}`) : [];
    }
    if (['response.completed', 'response.failed', 'response.incomplete'].includes(event.type)) return keys;
    if (typeof event.type !== 'string' || !event.type.endsWith('.done')) return [];
    return keys.filter(key => {
      const template = this.templates.get(key)?.event;
      if (!template) return false;
      if (event.item_id !== undefined && template.item_id !== event.item_id) return false;
      if (event.item_id === undefined && event.output_index !== undefined && template.output_index !== event.output_index) return false;
      if (event.item_id === undefined && event.output_index === undefined) return false;
      if (event.content_index !== undefined && template.content_index !== event.content_index) return false;
      if (event.summary_index !== undefined && template.summary_index !== event.summary_index) return false;
      if (event.type === 'response.output_item.done' || event.type === 'response.content_part.done') return true;
      return template.type === event.type.slice(0, -5) + '.delta';
    });
  }
}
