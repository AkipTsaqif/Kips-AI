# Kips AI API

Use your Kips API key to call available models. Replace `YOUR_MODEL` with a model ID from `GET /v1/models`. Keep your key secret. Do not put it in client-side code.

## Model names

Use names in the form `kips/<tier>/<name>`. The tier is `reg` for Regular, `pre` for Premium, or `unc` for Unrestricted. Examples are `kips/reg/gpt-5.6-luna`, `kips/pre/gpt-5.5`, and `kips/unc/uc-gemma-4`. List the current names with `GET /v1/models`. Replace `YOUR_MODEL` in the examples with a name from that list. Other names return an unknown-model error.

The model name selects the tier balance for the call. Kips does not show provider internal model IDs; replies and errors use the Kips name.

## Models page

Open **Models** in the sidebar to search and filter by tier and status. It shows each model's multiplier and, when one has been measured, its estimated extra input. Status is Available (has a price and no recent upstream failures; this is not a live check), Degraded (recent upstream failures), or Unavailable (no price yet).

Select ▶ to run a tiny paid test. It sends a short fixed prompt and allows at most 16 output tokens. Like a Playground call, it charges the tier balance and appears in history. You can test each model once every 10 seconds. If a test is rejected before it reaches the provider (for example, not enough tokens), you can retry immediately.

## Hidden input tokens

Providers may add built-in instructions or other processing to a call. All provider-reported input tokens are billed like your own tokens, multiplied by the model multiplier. Owner tests estimate extra input by subtracting a heuristic prompt token count from reported usage; this does not establish the exact cause or a fixed overhead. Values can vary by request and upstream route. See the estimates in GET `/v1/models` (`kips.input_overhead_tokens` and `kips.stream_input_overhead_tokens`) and in the Playground. Zero may mean no estimate is available. Chat, Messages and Responses holds include the saved estimate for the requested mode; embeddings holds do not. Final billing uses actual reported usage, not the estimate.

## Quick start

1. Open the portal and go to **API keys**.
2. Create a key and save it. The portal shows it only once.
3. Top up the tier for your model.
4. Set `KIPS_API_KEY` in your environment.
5. Send a request to the base URL `https://kips.example.com/v1`.

```bash
curl https://kips.example.com/v1/chat/completions \
  -H "Authorization: Bearer $KIPS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"YOUR_MODEL","messages":[{"role":"user","content":"Hello!"}]}'
```

Install the OpenAI Python SDK with `pip install openai`.

```python
import os
from openai import OpenAI

client = OpenAI(api_key=os.environ["KIPS_API_KEY"], base_url="https://kips.example.com/v1")
result = client.chat.completions.create(
    model="YOUR_MODEL", messages=[{"role": "user", "content": "Hello!"}]
)
print(result.choices[0].message.content)
```

Install the OpenAI Node SDK with `npm install openai`.

```javascript
import OpenAI from "openai";

const client = new OpenAI({ apiKey: process.env.KIPS_API_KEY, baseURL: "https://kips.example.com/v1" });
const result = await client.chat.completions.create({
  model: "YOUR_MODEL", messages: [{ role: "user", content: "Hello!" }],
});
console.log(result.choices[0].message.content);
```

## Tiers and tokens

Kips has three token tiers: Regular, Premium, and Unrestricted. Each model belongs to one tier. A call uses only tokens in that tier. Use `GET /v1/models` to list models available to your key.

The charge is `(input tokens + output tokens) × model multiplier`. Cached input tokens are part of input tokens. Reasoning tokens are part of output tokens. They are not added a second time.

Before a call, Kips holds tokens for estimated input and the requested maximum output, subject to tier bounds. If you omit the maximum output, the default output hold is 1,024 tokens. The owner can change this default per tier. Kips blocks a call if the balance cannot cover its hold.

After the call, Kips charges the reported usage even if it exceeds the hold. This can make the tier balance negative. A zero or negative balance blocks new calls in that tier until you top it up.

## Endpoints

Use bearer authentication with your Kips API key for OpenAI-compatible endpoints. Anthropic clients use their normal API key authentication.

| Method and path | Purpose |
| --- | --- |
| `POST /v1/chat/completions` | Create a chat completion. Set `stream: true` for SSE, or omit it for a non-streaming response. |
| `POST /v1/embeddings` | Create embeddings. Input tokens are charged at the model multiplier. |
| `POST /v1/messages` | Create a message in Anthropic format. |
| `POST /v1/messages/count_tokens` | Count tokens in Anthropic format. |
| `POST /v1/responses` | Create an OpenAI-format response. |
| `GET /v1/responses/{id}` | Retrieve a response owned by your account. |
| `DELETE /v1/responses/{id}` | Delete a response owned by your account. |
| `GET /v1/models` | List models available to your key. |
| `GET /api/v1/generation?id=<request id>` | Get OpenRouter-style statistics for one of your requests. |

A `previous_response_id` must belong to your account. Save the `X-Generation-Id` response header to look up generation statistics. The upstream response `id` is a different identifier; use it for Responses retrieval and `previous_response_id`.

```bash
curl "https://kips.example.com/api/v1/generation?id=YOUR_REQUEST_ID" \
  -H "Authorization: Bearer $KIPS_API_KEY"
```

## Chat request parameters

Model support varies. A model may reject or ignore a parameter it does not support.

| Parameter | Purpose |
| --- | --- |
| `model` | Model ID. |
| `messages` | Messages with `system`, `developer`, `user`, `assistant`, `tool`, or `function` roles. Content is required and may be a string, null, or an array of objects with a `type` field. |
| `stream`, `stream_options.include_usage` | Enable streaming and request the final usage chunk. |
| `max_tokens`, `max_completion_tokens` | Limit output tokens. |
| `temperature`, `top_p`, `stop` | Control sampling or stop sequences. |
| `frequency_penalty`, `presence_penalty`, `seed`, `logit_bias` | Control repetition or sampling behavior. |
| `logprobs`, `top_logprobs` | Request token log probabilities. |
| `response_format` | Request structured output, including `json_object` or `json_schema`. |
| `tools`, `tool_choice`, `parallel_tool_calls` | Configure tool calls. |
| `reasoning`, `reasoning_effort` | Configure model reasoning. |
| `user`, `service_tier`, `metadata`, `top_k`, `min_p`, `repetition_penalty` | Supply user or service-tier request fields. |
| `n` | Number of choices. Must be `1`. |

For chat, unknown top-level parameters are rejected with HTTP 400 `unsupported_parameter`, including `provider`, `models`, `route`, `plugins`, and `transforms`. Nested message and content-part properties are passed through. Embeddings, Messages and Responses accept only their documented top-level fields; any other field, including Responses `background`, is rejected with HTTP 400 `unsupported_parameter`.

## Streaming

Set `stream: true` to receive server-sent events (SSE). Each event has a `data:` line. Chat streams normally end with `data: [DONE]`; Messages and Responses use their respective event formats. Tool calls, reasoning, and other model deltas can arrive in chunks.

Set `stream_options.include_usage: true` to receive a final usage chunk on successful completion. A mid-stream error arrives in a chunk with an `error` object and `finish_reason: "error"`. Handle errors as well as normal finish reasons. The connection can stay open without content while the upstream sends keep-alive events. Kips does not forward upstream heartbeats.

Close the connection to cancel a stream. A cancelled stream releases the hold. Successful completed streams are charged using upstream usage; interrupted or failed streams release their hold without a customer charge, even if upstream incurred costs. Check the request log for the recorded outcome and charge.

```bash
curl -N https://kips.example.com/v1/chat/completions \
  -H "Authorization: Bearer $KIPS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"YOUR_MODEL","messages":[{"role":"user","content":"Hello!"}],"stream":true,"stream_options":{"include_usage":true}}'
```

## Errors

Errors use this envelope. `metadata` is optional.

```json
{"error":{"message":"Explanation","type":"invalid_request_error","code":"invalid_max_tokens","metadata":{}}}
```

| HTTP | Type or code | Action |
| --- | --- | --- |
| 400 | `invalid_request_error`, including `context_length_exceeded`, `invalid_max_tokens`, and `unsupported_parameter` | Check the request and model limits. |
| 401 | `authentication_error` | Check your API key. |
| 402 | `insufficient_balance`, `negative_balance`, or `key_limit_exceeded` | Top up the tier or adjust the key limit. Metadata can identify the tier or limit. |
| 403 | `model_not_allowed` | Check the key's model allowlist. |
| 404 | `model_not_found` | Choose a model available to your key. |
| 408 or 504 | Timeout | Retry when appropriate. |
| 429 | `rate_limit_error` | Wait for the `Retry-After` interval before retrying. |
| 502 | `missing_usage`, `upstream_auth_error` (chat), or `upstream_error` | Retry when appropriate. |
| 503 | `model_unavailable` | The model is unavailable or has no price. Choose another model or contact support. |

## API keys

Create and name keys in the portal. You can rename or revoke a key there. Save a new key when it is shown. You cannot view the secret again.

You can set a model allowlist for each key. You can also set a token cap for each tier on each key. Choose a daily, weekly, monthly, or lifetime period. Requests that exceed a key cap are blocked. Revoking a key prevents further use.

## Usage and statistics

The **Activity** page shows 1-day, 7-day, 30-day, and lifetime activity. Group results by model, key, tier, or day. The request log supports filters for date, model, key, tier, status, endpoint, and source. Export the log as CSV.

Each request can show input and output tokens, cached input tokens, reasoning output tokens, and charged tokens. It can also show latency, time to first token, tokens per second, finish reason, whether it streamed, whether it was cancelled, and whether usage was estimated. Latency is the request duration. Time to first token is the wait for the first token. Tokens per second describes generation speed. Estimated usage means the upstream estimated usage instead of reporting exact usage.

Kips never stores prompts or replies. The request log stores metadata only.

## Client setup

Use a model ID from `GET /v1/models`. Replace `YOUR_KIPS_API_KEY` with your key. Client features depend on the selected model. See Quick start for complete OpenAI Python, OpenAI Node, and curl examples.

### Anthropic Python SDK

Install with `pip install anthropic`. Use the origin without `/v1` because the SDK adds the endpoint path.

```python
import os
from anthropic import Anthropic

client = Anthropic(api_key=os.environ["KIPS_API_KEY"], base_url="https://kips.example.com")
message = client.messages.create(
    model="YOUR_MODEL", max_tokens=256,
    messages=[{"role": "user", "content": "Hello!"}],
)
print(message.content)
```

### Cursor

In Cursor settings, set your OpenAI API key to your Kips key. Enable the custom OpenAI base URL and set it to `https://kips.example.com/v1`. Select an available model. Check your tool's docs for the exact field name. Some Cursor features may require Cursor's own service.

### Cline and Roo Code

Select the OpenAI-compatible provider in the extension settings. Set the base URL to `https://kips.example.com/v1`, the API key to your Kips key, and the model ID to an available model. For Roo Code, check your tool's docs for the exact field name.

### Continue

Add a model to Continue's `config.yaml`. Protect this file because it contains a key.

```yaml
name: Kips
version: 1.0.0
schema: v1
models:
  - name: Kips model
    provider: openai
    model: YOUR_MODEL
    apiBase: https://kips.example.com/v1
    apiKey: YOUR_KIPS_API_KEY
    roles: [chat, edit, apply]
```

### Claude Code

Set these environment variables before you start Claude Code. Select an available model that supports the Anthropic Messages API.

```bash
export ANTHROPIC_BASE_URL="https://kips.example.com"
export ANTHROPIC_AUTH_TOKEN="$KIPS_API_KEY"
claude --model YOUR_MODEL
```

### OpenAI Codex CLI

Set `KIPS_API_KEY` in your environment. Add a provider to `~/.codex/config.toml`. Use the Responses wire API.

```toml
model = "YOUR_MODEL"
model_provider = "kips"

[model_providers.kips]
name = "Kips"
base_url = "https://kips.example.com/v1"
env_key = "KIPS_API_KEY"
wire_api = "responses"
```

### Aider

Set `KIPS_API_KEY` in your environment. Start Aider with an available model.

```bash
OPENAI_API_KEY="$KIPS_API_KEY" aider --openai-api-base https://kips.example.com/v1 --model openai/YOUR_MODEL
```

## Limits, privacy, and support

The default account limits are 60 requests per minute and four concurrent requests. Limits apply across keys on the account. Respect `Retry-After` and avoid repeated immediate retries. Model limits and availability can differ.

Kips does not store prompts or replies. Kips forwards a hashed account ID to the upstream for cost attribution. Request metadata and usage statistics are stored.

For help, contact `support@example.com`.

<!-- Client configuration sources: https://github.com/openai/openai-python ; https://github.com/openai/openai-node ; https://github.com/anthropics/anthropic-sdk-python ; https://docs.cline.bot/provider-config/openai-compatible ; https://docs.continue.dev/reference ; https://code.claude.com/docs/en/llm-gateway ; https://github.com/openai/codex/blob/main/codex-rs/core/config.schema.json ; https://aider.chat/docs/llms/openai-compat.html ; https://cursor.com/docs/settings/models ; https://docs.roocode.com/providers/openai-compatible -->
