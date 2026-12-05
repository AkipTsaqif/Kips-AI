export type DocSection = { id: string; title: string; body: string; code?: { label: string; language: string; code: string }[] };

export const docSections: DocSection[] = [
  {
    id: 'model-names',
    title: 'Model names',
    body: 'Use names in the form `kips/<tier>/<name>`. The tier is `reg` for Regular, `pre` for Premium, or `unc` for Unrestricted. Examples are `kips/reg/gpt-5.6-luna`, `kips/pre/gpt-5.5`, and `kips/unc/uc-gemma-4`. List the current names with `GET /v1/models`. Replace `YOUR_MODEL` in the examples with a name from that list. Other names return an unknown-model error.\n\nThe model name selects the tier balance for the call. Kips does not show provider internal model IDs; replies and errors use the Kips name.',
  },
  {
    id: 'models-page',
    title: 'Models page',
    body: "Open **Models** in the sidebar to search and filter by tier and status. It shows each model's multiplier and, when one has been measured, its estimated extra input. Status is Available (has a price and no recent upstream failures; this is not a live check), Degraded (recent upstream failures), or Unavailable (no price yet).\n\nSelect ▶ to run a tiny paid test. It sends a short fixed prompt and allows at most 16 output tokens. Like a Playground call, it charges the tier balance and appears in history. You can test each model once every 10 seconds. If a test is rejected before it reaches the provider (for example, not enough tokens), you can retry immediately.",
  },
  {
    id: 'hidden-input-tokens',
    title: 'Hidden input tokens',
    body: 'Providers may add built-in instructions or other processing to a call. All provider-reported input tokens are billed like your own tokens, multiplied by the model multiplier. Owner tests estimate extra input by subtracting a heuristic prompt token count from reported usage; this does not establish the exact cause or a fixed overhead. Values can vary by request and upstream route. See the estimates in GET `/v1/models` (`kips.input_overhead_tokens` and `kips.stream_input_overhead_tokens`) and in the Playground. Zero may mean no estimate is available. Chat, Messages and Responses holds include the saved estimate for the requested mode; embeddings holds do not. Final billing uses actual reported usage, not the estimate.',
  },
  {
    "id": "quick-start",
    "title": "Quick start",
    "body": "1. Open the portal and go to **API keys**.\n2. Create a key and save it. The portal shows it only once.\n3. Top up the tier for your model.\n4. Set `KIPS_API_KEY` in your environment.\n5. Send a request to the base URL `{{BASE_URL}}/v1`.\n\n{{CODE_1}}\n\nInstall the OpenAI Python SDK with `pip install openai`.\n\n{{CODE_2}}\n\nInstall the OpenAI Node SDK with `npm install openai`.\n\n{{CODE_3}}",
    "code": [
      {
        "label": "Example 1",
        "language": "bash",
        "code": "curl {{BASE_URL}}/v1/chat/completions \\\n  -H \"Authorization: Bearer $KIPS_API_KEY\" \\\n  -H \"Content-Type: application/json\" \\\n  -d '{\"model\":\"YOUR_MODEL\",\"messages\":[{\"role\":\"user\",\"content\":\"Hello!\"}]}'"
      },
      {
        "label": "Example 2",
        "language": "python",
        "code": "import os\nfrom openai import OpenAI\n\nclient = OpenAI(api_key=os.environ[\"KIPS_API_KEY\"], base_url=\"{{BASE_URL}}/v1\")\nresult = client.chat.completions.create(\n    model=\"YOUR_MODEL\", messages=[{\"role\": \"user\", \"content\": \"Hello!\"}]\n)\nprint(result.choices[0].message.content)"
      },
      {
        "label": "Example 3",
        "language": "javascript",
        "code": "import OpenAI from \"openai\";\n\nconst client = new OpenAI({ apiKey: process.env.KIPS_API_KEY, baseURL: \"{{BASE_URL}}/v1\" });\nconst result = await client.chat.completions.create({\n  model: \"YOUR_MODEL\", messages: [{ role: \"user\", content: \"Hello!\" }],\n});\nconsole.log(result.choices[0].message.content);"
      }
    ]
  },
  {
    "id": "tiers-and-tokens",
    "title": "Tiers and tokens",
    "body": "Kips has three token tiers: Regular, Premium, and Unrestricted. Each model belongs to one tier. A call uses only tokens in that tier. Use `GET /v1/models` to list models available to your key.\n\nThe charge is `(input tokens + output tokens) × model multiplier`. Cached input tokens are part of input tokens. Reasoning tokens are part of output tokens. They are not added a second time.\n\nBefore a call, Kips holds tokens for estimated input and the requested maximum output, subject to tier bounds. If you omit the maximum output, the default output hold is 1,024 tokens. The owner can change this default per tier. Kips blocks a call if the balance cannot cover its hold.\n\nAfter the call, Kips charges the reported usage even if it exceeds the hold. This can make the tier balance negative. A zero or negative balance blocks new calls in that tier until you top it up."
  },
  {
    "id": "endpoints",
    "title": "Endpoints",
    "body": "Use bearer authentication with your Kips API key for OpenAI-compatible endpoints. Anthropic clients use their normal API key authentication.\n\n| Method and path | Purpose |\n| --- | --- |\n| `POST /v1/chat/completions` | Create a chat completion. Set `stream: true` for SSE, or omit it for a non-streaming response. |\n| `POST /v1/embeddings` | Create embeddings. Input tokens are charged at the model multiplier. |\n| `POST /v1/messages` | Create a message in Anthropic format. |\n| `POST /v1/messages/count_tokens` | Count tokens in Anthropic format. |\n| `POST /v1/responses` | Create an OpenAI-format response. |\n| `GET /v1/responses/{id}` | Retrieve a response owned by your account. |\n| `DELETE /v1/responses/{id}` | Delete a response owned by your account. |\n| `GET /v1/models` | List models available to your key. |\n| `GET /api/v1/generation?id=<request id>` | Get OpenRouter-style statistics for one of your requests. |\n\nA `previous_response_id` must belong to your account. Save the `X-Generation-Id` response header to look up generation statistics. The upstream response `id` is a different identifier; use it for Responses retrieval and `previous_response_id`.\n\n{{CODE_1}}",
    "code": [
      {
        "label": "Example 1",
        "language": "bash",
        "code": "curl \"{{BASE_URL}}/api/v1/generation?id=YOUR_REQUEST_ID\" \\\n  -H \"Authorization: Bearer $KIPS_API_KEY\""
      }
    ]
  },
  {
    "id": "chat-request-parameters",
    "title": "Chat request parameters",
    "body": "Model support varies. A model may reject or ignore a parameter it does not support.\n\n| Parameter | Purpose |\n| --- | --- |\n| `model` | Model ID. |\n| `messages` | Messages with `system`, `developer`, `user`, `assistant`, `tool`, or `function` roles. Content is required and may be a string, null, or an array of objects with a `type` field. |\n| `stream`, `stream_options.include_usage` | Enable streaming and request the final usage chunk. |\n| `max_tokens`, `max_completion_tokens` | Limit output tokens. |\n| `temperature`, `top_p`, `stop` | Control sampling or stop sequences. |\n| `frequency_penalty`, `presence_penalty`, `seed`, `logit_bias` | Control repetition or sampling behavior. |\n| `logprobs`, `top_logprobs` | Request token log probabilities. |\n| `response_format` | Request structured output, including `json_object` or `json_schema`. |\n| `tools`, `tool_choice`, `parallel_tool_calls` | Configure tool calls. |\n| `reasoning`, `reasoning_effort` | Configure model reasoning. |\n| `user`, `service_tier`, `metadata`, `top_k`, `min_p`, `repetition_penalty` | Supply user or service-tier request fields. |\n| `n` | Number of choices. Must be `1`. |\n\nFor chat, unknown top-level parameters are rejected with HTTP 400 `unsupported_parameter`, including `provider`, `models`, `route`, `plugins`, and `transforms`. Nested message and content-part properties are passed through. Embeddings, Messages and Responses accept only their documented top-level fields; any other field, including Responses `background`, is rejected with HTTP 400 `unsupported_parameter`."
  },
  {
    "id": "streaming",
    "title": "Streaming",
    "body": "Set `stream: true` to receive server-sent events (SSE). Each event has a `data:` line. Chat streams normally end with `data: [DONE]`; Messages and Responses use their respective event formats. Tool calls, reasoning, and other model deltas can arrive in chunks.\n\nSet `stream_options.include_usage: true` to receive a final usage chunk on successful completion. A mid-stream error arrives in a chunk with an `error` object and `finish_reason: \"error\"`. Handle errors as well as normal finish reasons. The connection can stay open without content while the upstream sends keep-alive events. Kips does not forward upstream heartbeats.\n\nClose the connection to cancel a stream. A cancelled stream releases the hold. Successful completed streams are charged using upstream usage; interrupted or failed streams release their hold without a customer charge, even if upstream incurred costs. Check the request log for the recorded outcome and charge.\n\n{{CODE_1}}",
    "code": [
      {
        "label": "Example 1",
        "language": "bash",
        "code": "curl -N {{BASE_URL}}/v1/chat/completions \\\n  -H \"Authorization: Bearer $KIPS_API_KEY\" \\\n  -H \"Content-Type: application/json\" \\\n  -d '{\"model\":\"YOUR_MODEL\",\"messages\":[{\"role\":\"user\",\"content\":\"Hello!\"}],\"stream\":true,\"stream_options\":{\"include_usage\":true}}'"
      }
    ]
  },
  {
    "id": "errors",
    "title": "Errors",
    "body": "Errors use this envelope. `metadata` is optional.\n\n{{CODE_1}}\n\n| HTTP | Type or code | Action |\n| --- | --- | --- |\n| 400 | `invalid_request_error`, including `context_length_exceeded`, `invalid_max_tokens`, and `unsupported_parameter` | Check the request and model limits. |\n| 401 | `authentication_error` | Check your API key. |\n| 402 | `insufficient_balance`, `negative_balance`, or `key_limit_exceeded` | Top up the tier or adjust the key limit. Metadata can identify the tier or limit. |\n| 403 | `model_not_allowed` | Check the key's model allowlist. |\n| 404 | `model_not_found` | Choose a model available to your key. |\n| 408 or 504 | Timeout | Retry when appropriate. |\n| 429 | `rate_limit_error` | Wait for the `Retry-After` interval before retrying. |\n| 502 | `missing_usage`, `upstream_auth_error` (chat), or `upstream_error` | Retry when appropriate. |\n| 503 | `model_unavailable` | The model is unavailable or has no price. Choose another model or contact support. |",
    "code": [
      {
        "label": "Example 1",
        "language": "json",
        "code": "{\"error\":{\"message\":\"Explanation\",\"type\":\"invalid_request_error\",\"code\":\"invalid_max_tokens\",\"metadata\":{}}}"
      }
    ]
  },
  {
    "id": "api-keys",
    "title": "API keys",
    "body": "Create and name keys in the portal. You can rename or revoke a key there. Save a new key when it is shown. You cannot view the secret again.\n\nYou can set a model allowlist for each key. You can also set a token cap for each tier on each key. Choose a daily, weekly, monthly, or lifetime period. Requests that exceed a key cap are blocked. Revoking a key prevents further use."
  },
  {
    "id": "usage-and-statistics",
    "title": "Usage and statistics",
    "body": "The **Activity** page shows 1-day, 7-day, 30-day, and lifetime activity. Group results by model, key, tier, or day. The request log supports filters for date, model, key, tier, status, endpoint, and source. Export the log as CSV.\n\nEach request can show input and output tokens, cached input tokens, reasoning output tokens, and charged tokens. It can also show latency, time to first token, tokens per second, finish reason, whether it streamed, whether it was cancelled, and whether usage was estimated. Latency is the request duration. Time to first token is the wait for the first token. Tokens per second describes generation speed. Estimated usage means the upstream estimated usage instead of reporting exact usage.\n\nKips never stores prompts or replies. The request log stores metadata only."
  },
  {
    "id": "client-setup",
    "title": "Client setup",
    "body": "Use a model ID from `GET /v1/models`. Replace `YOUR_KIPS_API_KEY` with your key. Client features depend on the selected model. See Quick start for complete OpenAI Python, OpenAI Node, and curl examples.\n\n### Anthropic Python SDK\n\nInstall with `pip install anthropic`. Use the origin without `/v1` because the SDK adds the endpoint path.\n\n{{CODE_1}}\n\n### Cursor\n\nIn Cursor settings, set your OpenAI API key to your Kips key. Enable the custom OpenAI base URL and set it to `{{BASE_URL}}/v1`. Select an available model. Check your tool's docs for the exact field name. Some Cursor features may require Cursor's own service.\n\n### Cline and Roo Code\n\nSelect the OpenAI-compatible provider in the extension settings. Set the base URL to `{{BASE_URL}}/v1`, the API key to your Kips key, and the model ID to an available model. For Roo Code, check your tool's docs for the exact field name.\n\n### Continue\n\nAdd a model to Continue's `config.yaml`. Protect this file because it contains a key.\n\n{{CODE_2}}\n\n### Claude Code\n\nSet these environment variables before you start Claude Code. Select an available model that supports the Anthropic Messages API.\n\n{{CODE_3}}\n\n### OpenAI Codex CLI\n\nSet `KIPS_API_KEY` in your environment. Add a provider to `~/.codex/config.toml`. Use the Responses wire API.\n\n{{CODE_4}}\n\n### Aider\n\nSet `KIPS_API_KEY` in your environment. Start Aider with an available model.\n\n{{CODE_5}}",
    "code": [
      {
        "label": "Example 1",
        "language": "python",
        "code": "import os\nfrom anthropic import Anthropic\n\nclient = Anthropic(api_key=os.environ[\"KIPS_API_KEY\"], base_url=\"{{BASE_URL}}\")\nmessage = client.messages.create(\n    model=\"YOUR_MODEL\", max_tokens=256,\n    messages=[{\"role\": \"user\", \"content\": \"Hello!\"}],\n)\nprint(message.content)"
      },
      {
        "label": "Example 2",
        "language": "yaml",
        "code": "name: Kips\nversion: 1.0.0\nschema: v1\nmodels:\n  - name: Kips model\n    provider: openai\n    model: YOUR_MODEL\n    apiBase: {{BASE_URL}}/v1\n    apiKey: YOUR_KIPS_API_KEY\n    roles: [chat, edit, apply]"
      },
      {
        "label": "Example 3",
        "language": "bash",
        "code": "export ANTHROPIC_BASE_URL=\"{{BASE_URL}}\"\nexport ANTHROPIC_AUTH_TOKEN=\"$KIPS_API_KEY\"\nclaude --model YOUR_MODEL"
      },
      {
        "label": "Example 4",
        "language": "toml",
        "code": "model = \"YOUR_MODEL\"\nmodel_provider = \"kips\"\n\n[model_providers.kips]\nname = \"Kips\"\nbase_url = \"{{BASE_URL}}/v1\"\nenv_key = \"KIPS_API_KEY\"\nwire_api = \"responses\""
      },
      {
        "label": "Example 5",
        "language": "bash",
        "code": "OPENAI_API_KEY=\"$KIPS_API_KEY\" aider --openai-api-base {{BASE_URL}}/v1 --model openai/YOUR_MODEL"
      }
    ]
  },
  {
    "id": "limits-privacy-and-support",
    "title": "Limits, privacy, and support",
    "body": "The default account limits are 60 requests per minute and four concurrent requests. Limits apply across keys on the account. Respect `Retry-After` and avoid repeated immediate retries. Model limits and availability can differ.\n\nKips does not store prompts or replies. Kips forwards a hashed account ID to the upstream for cost attribution. Request metadata and usage statistics are stored.\n\nFor help, contact `support@example.com`.\n"
  }
];
