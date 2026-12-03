export type EstimateConfig = {
  inputBound: number;
  outputBound: number;
  defaultOutputHold: number;
  imageTokens?: number;
  fileTokens?: number;
  audioTokens?: number;
  margin?: number;
};

export type HoldEstimate = { promptTokens: number; outputTokens: number; requestedOutput: number | null };

export class EstimateError extends Error {
  readonly code: 'context_length_exceeded' | 'invalid_max_tokens';
  readonly metadata?: Record<string, unknown>;
  constructor(code: 'context_length_exceeded' | 'invalid_max_tokens', message: string, metadata?: Record<string, unknown>) {
    super(message);
    this.name = 'EstimateError';
    this.code = code;
    this.metadata = metadata;
  }
}

export function estimateTextTokens(text: string): number {
  const bytes = Buffer.byteLength(text, 'utf8');
  const codepoints = Array.from(text).length;
  return Math.max(Math.ceil(bytes / 3), bytes > codepoints ? Math.ceil(codepoints * 1.2) : 0);
}

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

class Counter {
  private text = 0;
  private fixed = 0;
  constructor(private readonly config: EstimateConfig) {}

  addText(value: unknown) {
    if (typeof value === 'string') {
      // The codepoint heuristic is intended for multibyte text, not ASCII prose.
      const bytes = Buffer.byteLength(value, 'utf8');
      const codepoints = Array.from(value).length;
      this.text += Math.max(Math.ceil(bytes / 3), bytes > codepoints ? Math.ceil(codepoints * 1.2) : 0);
    }
  }

  json(value: unknown) {
    if (value === undefined) return;
    try { this.addText(JSON.stringify(value)); } catch { /* Ignore non-JSON values. */ }
  }

  overhead(amount: number) { this.fixed += amount; }

  content(value: unknown): void {
    if (typeof value === 'string') { this.addText(value); return; }
    if (value == null) return;
    if (Array.isArray(value)) { for (const part of value) this.content(part); return; }
    const part = object(value);
    switch (part.type) {
      case 'text': case 'input_text': case 'output_text': this.addText(part.text); break;
      case 'image_url': case 'image': case 'input_image': this.fixed += this.config.imageTokens ?? 1600; break;
      case 'input_audio': this.fixed += this.config.audioTokens ?? 2000; break;
      case 'file': case 'input_file': case 'document': {
        const file = object(part.file);
        const data = file.file_data ?? part.file_data;
        const allowance = this.config.fileTokens ?? 4000;
        if (typeof data === 'string' && /^data:[^,]*;base64,/i.test(data)) {
          const encoded = data.slice(data.indexOf(',') + 1);
          this.fixed += Math.min(Math.ceil(Buffer.from(encoded, 'base64').length / 3), allowance * 4);
        } else this.fixed += allowance;
        break;
      }
      case 'tool_use': this.addText(part.name); this.addText(part.id); this.json(part.input); break;
      case 'tool_result': this.addText(part.tool_use_id); this.content(part.content); break;
      default: this.json(value);
    }
  }

  message(value: unknown) {
    const msg = object(value);
    this.overhead(4);
    this.content(msg.content);
    for (const key of ['name', 'tool_call_id', 'refusal', 'reasoning', 'reasoning_content']) this.addText(msg[key]);
    for (const call of array(msg.tool_calls)) {
      const fn = object(object(call).function);
      this.addText(fn.name); this.addText(fn.arguments);
    }
  }

  prompt(): number {
    const promptTokens = this.fixed + Math.ceil(this.text * (this.config.margin ?? 1.2));
    if (promptTokens > this.config.inputBound) {
      throw new EstimateError('context_length_exceeded', `This request is about ${promptTokens} tokens, above the limit of ${this.config.inputBound} input tokens for this model.`, { estimatedTokens: promptTokens, limit: this.config.inputBound });
    }
    return promptTokens;
  }
}

function positiveInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new EstimateError('invalid_max_tokens', 'Maximum tokens must be a positive safe integer.');
  }
  return value;
}

function output(body: ObjectValue, config: EstimateConfig, keys: string[]): Pick<HoldEstimate, 'outputTokens' | 'requestedOutput'> {
  const selected = keys.map(key => body[key]).find(value => value !== undefined);
  const requestedOutput = selected === undefined ? null : positiveInteger(selected);
  const budgets = [object(body.reasoning).max_tokens, object(body.thinking).budget_tokens];
  let outputTokens = Math.min(requestedOutput ?? config.defaultOutputHold ?? 1024, config.outputBound);
  for (const budget of budgets) if (budget !== undefined) outputTokens = Math.min(outputTokens + positiveInteger(budget), config.outputBound);
  return { outputTokens, requestedOutput };
}

function common(counter: Counter, body: ObjectValue) {
  if (body.tools !== undefined) counter.json(body.tools);
  const schema = object(body.response_format).json_schema;
  if (schema !== undefined) counter.json(schema);
  if (body.tool_choice !== null && typeof body.tool_choice === 'object') counter.json(body.tool_choice);
}

export function estimateChatHold(body: unknown, config: EstimateConfig): HoldEstimate {
  const request = object(body), counter = new Counter(config);
  counter.overhead(3);
  for (const message of array(request.messages)) counter.message(message);
  common(counter, request);
  return { promptTokens: counter.prompt(), ...output(request, config, ['max_completion_tokens', 'max_tokens']) };
}

export function estimateEmbeddingsHold(body: unknown, config: EstimateConfig): HoldEstimate {
  const counter = new Counter(config), input = object(body).input;
  const add = (value: unknown) => {
    if (typeof value === 'string') counter.addText(value);
    else if (Array.isArray(value)) {
      if (value.every(item => typeof item === 'number')) counter.overhead(value.length);
      else for (const item of value) add(item);
    } else if (value != null) counter.json(value);
  };
  add(input);
  return { promptTokens: counter.prompt(), outputTokens: 0, requestedOutput: null };
}

export function estimateMessagesHold(body: unknown, config: EstimateConfig): HoldEstimate {
  const request = object(body), counter = new Counter(config);
  counter.overhead(3);
  counter.content(request.system);
  for (const message of array(request.messages)) counter.message(message);
  common(counter, request);
  return { promptTokens: counter.prompt(), ...output(request, config, ['max_tokens']) };
}

export function estimateResponsesHold(body: unknown, config: EstimateConfig): HoldEstimate {
  const request = object(body), counter = new Counter(config);
  counter.overhead(3);
  counter.content(request.instructions);
  if (typeof request.input === 'string') counter.addText(request.input);
  else for (const item of array(request.input)) {
    const value = object(item);
    if (value.type === 'function_call') { counter.overhead(4); counter.addText(value.name); counter.addText(value.call_id); counter.addText(value.arguments); }
    else if (value.type === 'function_call_output') { counter.overhead(4); counter.addText(value.call_id); counter.content(value.output); }
    else if (value.type === 'message' || value.content !== undefined) counter.message(item);
    else counter.content(item);
  }
  common(counter, request);
  return { promptTokens: counter.prompt(), ...output(request, config, ['max_output_tokens']) };
}
