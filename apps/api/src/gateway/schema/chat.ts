// Unknown top-level parameters are rejected rather than silently dropped. Nested
// message and content-part properties remain intact for provider extensions.
const string = { type: 'string' } as const;
const bool = { type: 'boolean' } as const;
const object = { type: 'object', additionalProperties: true } as const;
const positiveInteger = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;

export const completionSchema = {
  body: {
    type: 'object', additionalProperties: false, required: ['model', 'messages'],
    properties: {
      model: { type: 'string', minLength: 1 },
      messages: {
        type: 'array', minItems: 1, maxItems: 512,
        items: {
          type: 'object', required: ['role', 'content'], additionalProperties: true,
          properties: {
            role: { type: 'string', enum: ['system', 'developer', 'user', 'assistant', 'tool', 'function'] },
            content: { anyOf: [string, { type: 'null' }, { type: 'array', items: { type: 'object', required: ['type'], properties: { type: string }, additionalProperties: true } }] },
            tool_calls: { type: 'array' }, function_call: object, name: string, tool_call_id: string,
            refusal: { anyOf: [string, { type: 'null' }] }, reasoning: {}, reasoning_content: {},
          },
        },
      },
      stream: bool, stream_options: { type: 'object', additionalProperties: false, properties: { include_usage: bool } },
      max_tokens: positiveInteger, max_completion_tokens: positiveInteger,
      temperature: { type: 'number', minimum: 0, maximum: 2 }, top_p: { type: 'number', minimum: 0, maximum: 1 },
      stop: { anyOf: [string, { type: 'array', maxItems: 4, items: string }] },
      frequency_penalty: { type: 'number', minimum: -2, maximum: 2 }, presence_penalty: { type: 'number', minimum: -2, maximum: 2 },
      seed: { type: 'integer' }, logprobs: bool, top_logprobs: { type: 'integer', minimum: 0, maximum: 20 },
      logit_bias: object,
      response_format: { oneOf: [
        { type: 'object', required: ['type'], properties: { type: { const: 'text' } }, additionalProperties: true },
        { type: 'object', required: ['type'], properties: { type: { const: 'json_object' } }, additionalProperties: true },
        { type: 'object', required: ['type', 'json_schema'], properties: { type: { const: 'json_schema' }, json_schema: { type: 'object', required: ['name', 'schema'], properties: { name: string, schema: object, strict: bool }, additionalProperties: true } }, additionalProperties: true },
      ] },
      tools: { type: 'array', items: { type: 'object', required: ['type', 'function'], properties: { type: { const: 'function' }, function: { type: 'object', required: ['name'], properties: { name: string, description: string, parameters: object, strict: bool }, additionalProperties: true } }, additionalProperties: true } },
      tool_choice: { anyOf: [{ type: 'string', enum: ['none', 'auto', 'required'] }, { type: 'object', required: ['type', 'function'], properties: { type: { const: 'function' }, function: { type: 'object', required: ['name'], properties: { name: string }, additionalProperties: true } }, additionalProperties: true }] },
      parallel_tool_calls: bool, reasoning: object, reasoning_effort: string, user: string, service_tier: string,
      metadata: { type: 'object', additionalProperties: string }, n: { type: 'integer', const: 1 },
      top_k: { type: 'number' }, min_p: { type: 'number' }, repetition_penalty: { type: 'number' },
    },
  },
} as const;
