import type { ServerResponse } from 'node:http';

/** Write one frame, pausing until the downstream consumer drains or disconnects. */
export async function writeSse(response: ServerResponse, data: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted || response.destroyed) throw new Error('interrupted');
  if (response.write(data)) return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => { response.off('drain', drain); response.off('close', close); signal.removeEventListener('abort', close); };
    const drain = () => { cleanup(); resolve(); };
    const close = () => { cleanup(); reject(new Error('interrupted')); };
    response.once('drain', drain);
    response.once('close', close);
    signal.addEventListener('abort', close, { once: true });
    if (signal.aborted || response.destroyed) close();
  });
}

/** One dispatched server-sent event. Comments are intentionally not dispatched. */
export type ServerSentEvent = { data: string; event?: string };

/**
 * Incrementally parse SSE text, including CR, LF, CRLF, split UTF-8 codepoints,
 * comments and multiple data fields. Call finish() when the stream closes.
 * An incomplete final event is not dispatched, as required by the SSE format.
 */
export class SseParser {
  private readonly decoder = new TextDecoder();
  private line = '';
  private afterCR = false;
  private data: string[] = [];
  private event = '';
  private eventSize = 0;

  constructor(private readonly maxEventBytes = 20 * 1024 * 1024) {}

  push(chunk: Uint8Array): ServerSentEvent[] {
    return this.consume(this.decoder.decode(chunk, { stream: true }));
  }

  finish(): ServerSentEvent[] {
    const events = this.consume(this.decoder.decode());
    this.line = '';
    this.data = [];
    this.event = '';
    this.eventSize = 0;
    return events;
  }

  private consume(text: string): ServerSentEvent[] {
    const events: ServerSentEvent[] = [];
    for (const character of text) {
      if (this.afterCR) {
        this.afterCR = false;
        if (character === '\n') continue;
      }
      if (character === '\r' || character === '\n') {
        this.processLine(events);
        if (character === '\r') this.afterCR = true;
      } else {
        this.line += character;
        // UTF-16 code units provide a conservative bound on retained memory.
        if (this.line.length + this.eventSize > this.maxEventBytes) throw new Error('SSE event exceeds size limit');
      }
    }
    return events;
  }

  private processLine(events: ServerSentEvent[]) {
    const line = this.line;
    this.line = '';
    if (!line) {
      if (this.data.length) events.push({ data: this.data.join('\n'), ...(this.event ? { event: this.event } : {}) });
      this.data = [];
      this.event = '';
      this.eventSize = 0;
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') {
      this.eventSize += value.length + 1;
      if (this.eventSize > this.maxEventBytes) throw new Error('SSE event exceeds size limit');
      this.data.push(value);
    } else if (field === 'event') {
      this.event = value;
    }
  }
}

/** Parse a byte stream as SSE events; aborting/cancelling the source is the caller's responsibility. */
export async function* parseSse(source: AsyncIterable<Uint8Array>): AsyncGenerator<ServerSentEvent> {
  const parser = new SseParser();
  for await (const chunk of source) yield* parser.push(chunk);
  yield* parser.finish();
}
