# Synthetic upstream wire fixtures

Each SSE array entry is one event without its terminating blank line; append `

` when replaying. All identifiers, content, prices, and telemetry are synthetic. The `source` field cites the relevant public documentation, not a captured response. `path` disambiguates endpoint variants; `models` extends the endpoint enum for the GET model catalog, whose request body is empty. `messages-count-tokens` uses the messages endpoint with an explicit path.

| Fixture | Exercises | Source |
|---|---|---|
| `chat-basic` | chat basic | [Documentation](https://platform.openai.com/docs/api-reference/chat/create) |
| `chat-content-filter` | chat content filter | [Documentation](https://platform.openai.com/docs/api-reference/chat/create) |
| `chat-error-400-unsupported-param` | chat error 400 unsupported param | [Documentation](https://platform.openai.com/docs/api-reference/chat/create) |
| `chat-error-429` | chat error 429 | [Documentation](https://platform.openai.com/docs/api-reference/chat/create) |
| `chat-error-503-all-targets-skipped` | chat error 503 all targets skipped | [Documentation](https://platform.openai.com/docs/api-reference/chat/create) |
| `chat-estimated-usage` | chat estimated usage | [Documentation](https://platform.openai.com/docs/api-reference/chat/create) |
| `chat-json-schema` | chat json schema | [Documentation](https://platform.openai.com/docs/api-reference/chat/create) |
| `chat-length` | chat length | [Documentation](https://platform.openai.com/docs/api-reference/chat/create) |
| `chat-reasoning-stream` | chat reasoning stream | [Documentation](https://omniroute.bitkonek.com/docs) |
| `chat-stream-basic` | chat stream basic | [Documentation](https://platform.openai.com/docs/api-reference/chat/create) |
| `chat-stream-midstream-error` | chat stream midstream error | [Documentation](https://omniroute.bitkonek.com/docs) |
| `chat-stream-no-usage` | chat stream no usage | [Documentation](https://platform.openai.com/docs/api-reference/chat/create) |
| `chat-stream-tools` | chat stream tools | [Documentation](https://omniroute.bitkonek.com/docs) |
| `chat-tool-result-roundtrip` | chat tool result roundtrip | [Documentation](https://platform.openai.com/docs/api-reference/chat/create) |
| `chat-tools` | chat tools | [Documentation](https://platform.openai.com/docs/api-reference/chat/create) |
| `chat-vision` | chat vision | [Documentation](https://platform.openai.com/docs/api-reference/chat/create) |
| `embeddings-basic` | embeddings basic | [Documentation](https://platform.openai.com/docs/api-reference/embeddings/create) |
| `messages-basic` | messages basic | [Documentation](https://docs.anthropic.com/en/api/messages) |
| `messages-count-tokens` | messages count tokens | [Documentation](https://docs.anthropic.com/en/api/messages-count-tokens) |
| `messages-stream-error` | messages stream error | [Documentation](https://docs.anthropic.com/en/docs/build-with-claude/streaming) |
| `messages-stream-tool-use` | messages stream tool use | [Documentation](https://docs.anthropic.com/en/docs/build-with-claude/streaming) |
| `messages-stream` | messages stream | [Documentation](https://docs.anthropic.com/en/docs/build-with-claude/streaming) |
| `models-list` | models list | [Documentation](https://raw.githubusercontent.com/cheaper-inference/OmniRoute/release/v3.8.55/docs/openapi.yaml) |
| `responses-basic` | responses basic | [Documentation](https://platform.openai.com/docs/api-reference/responses) |
| `responses-failed-stream` | responses failed stream | [Documentation](https://platform.openai.com/docs/api-reference/responses-streaming) |
| `responses-previous-id` | responses previous id | [Documentation](https://platform.openai.com/docs/api-reference/responses) |
| `responses-stream-function-call` | responses stream function call | [Documentation](https://platform.openai.com/docs/api-reference/responses-streaming) |
| `responses-stream` | responses stream | [Documentation](https://platform.openai.com/docs/api-reference/responses-streaming) |

## Ambiguities and synthetic extensions

- The requested `models` endpoint is outside the stated four-value enum; this fixture uses `models` plus an explicit path rather than falsely identifying the route as chat. Count tokens likewise requires its explicit path.
- OpenAI usage-only chat chunks use `choices: []`; a no-usage empty-choices heartbeat is an OmniRoute-specific extension, not an OpenAI completion. Heartbeat timing is not represented by this event-only fixture.
- `reasoning_content` and `usage.estimated` are provider/router extensions, not guaranteed OpenAI fields. Missing usage is distinct from zero usage.
- OmniRoute error diagnostics, provider-specific headers, and model catalog fields can vary by deployment and version. The all-targets-skipped diagnostics and errors are synthetic examples, not verified captures; consumers should not treat them as normative schemas.
- OmniRoute documents telemetry headers primarily for non-streaming responses; their presence on streams is not guaranteed. HTTP header names are case-insensitive.
- Responses streams use named events and sequence numbers; Anthropic streams use their own named events and do not use OpenAI `[DONE]`.
