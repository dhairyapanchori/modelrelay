# ModelRelay — API Reference (Phase 3)

> **Important Disclosures:**
>
> - **Local Development Only:** API key authentication, tenant isolation, rate limiting, failover, budgets, and circuit breakers are **not yet implemented** (scheduled for later phases). Do not expose this API directly to untrusted public networks.
> - **Local Provider Keys:** Real OpenAI and Anthropic integrations are enabled when `OPENAI_API_KEY` and/or `ANTHROPIC_API_KEY` are configured in your local `.env` file. **Never commit real API keys.**
> - **Mock Provider:** `modelrelay/mock` is always registered and returns deterministic placeholder responses with **simulated/estimated token counts** (not real provider measurements).

## Request Tracking & Logging

- Every HTTP response includes an `x-request-id` header (UUID).
- Error responses include the same `requestId` in the JSON body.
- Structured Pino logs redact `Authorization`, `x-api-key`, `x-admin-secret`, `cookie`, and `req.body.messages` so user prompts and credentials are not written to logs.

---

## Model Aliases & Provider Registration

`createDefaultModelResolver(env)` registers providers based on environment configuration:

| Alias                                                                 | Provider Adapter    | Upstream SDK / API                             | Registration Condition           |
| --------------------------------------------------------------------- | ------------------- | ---------------------------------------------- | -------------------------------- |
| `modelrelay/mock`                                                     | `MockProvider`      | Deterministic local mock                       | Always registered                |
| `openai/<OPENAI_MODEL>` (default `openai/gpt-6.2-sol`)                | `OpenAIProvider`    | `openai` SDK (`client.responses.create`)       | `OPENAI_API_KEY` is non-empty    |
| `anthropic/<ANTHROPIC_MODEL>` (default `anthropic/claude-sonnet-5-5`) | `AnthropicProvider` | `@anthropic-ai/sdk` (`client.messages.create`) | `ANTHROPIC_API_KEY` is non-empty |

---

## Endpoints

### 1. Create Chat Completion

`POST /v1/chat/completions`

Executes a non-streaming chat completion through the ModelRelay gateway pipeline:
`Fastify route -> Zod validation -> GatewayService -> ModelResolver -> ProviderRegistry -> ProviderAdapter -> Response normalization`.

#### Request Body

| Field         | Type      | Required | Constraints                                                                                                                                                |
| ------------- | --------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`       | `string`  | Yes      | Non-empty, max 128 chars (e.g., `modelrelay/mock`, `openai/gpt-6.2-sol`, `anthropic/claude-sonnet-5-5`)                                                    |
| `messages`    | `array`   | Yes      | 1 to 64 messages; each `{ role: "system" \| "user" \| "assistant", content: string (1..32768) }`                                                           |
| `temperature` | `number`  | No       | `0` to `2`                                                                                                                                                 |
| `max_tokens`  | `integer` | No       | `16` to `16384` (minimum `16` matches the OpenAI Responses API `max_output_tokens` constraint; defaults to `PROVIDER_DEFAULT_MAX_TOKENS=1024` in adapters) |
| `stream`      | `boolean` | No       | Defaults to `false`. `stream: true` returns `400 UNSUPPORTED_FEATURE`.                                                                                     |

#### Example Request — OpenAI

```bash
curl -X POST http://localhost:3001/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openai/gpt-6.2-sol",
    "messages": [
      { "role": "user", "content": "Explain how an API gateway works." }
    ],
    "temperature": 0.2,
    "max_tokens": 256
  }'
```

#### Example Request — Anthropic

```bash
curl -X POST http://localhost:3001/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "anthropic/claude-sonnet-5-5",
    "messages": [
      { "role": "user", "content": "Explain how an API gateway works." }
    ],
    "temperature": 0.2,
    "max_tokens": 256
  }'
```

#### Example Request — Mock Provider

```bash
curl -X POST http://localhost:3001/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "modelrelay/mock",
    "messages": [
      { "role": "user", "content": "Explain what an API gateway is." }
    ],
    "temperature": 0.2,
    "max_tokens": 256,
    "stream": false
  }'
```

#### Normalized Response (`200 OK`)

All providers return the exact same OpenAI-compatible response shape, with `model` set to the ModelRelay alias:

```json
{
  "id": "chatcmpl_a1b2c3d4e5f64789901234567890abcd",
  "object": "chat.completion",
  "created": 1796823000,
  "model": "openai/gpt-6.2-sol",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "An API gateway acts as a single entry point..."
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 14,
    "completion_tokens": 42,
    "total_tokens": 56
  }
}
```

#### Token Usage Normalization

- **OpenAI:** `usage.input_tokens -> prompt_tokens`, `usage.output_tokens -> completion_tokens`, `usage.total_tokens -> total_tokens`.
- **Anthropic:** `usage.input_tokens -> prompt_tokens`, `usage.output_tokens -> completion_tokens`, `input_tokens + output_tokens -> total_tokens`.
- **MockProvider:** Simulated character-length estimates (`estimated: true`).

---

### 2. List Configured Models

`GET /v1/models`

Returns only the model aliases currently registered in `ModelResolver`. When no external provider API keys are configured, only `modelrelay/mock` is returned.

```bash
curl http://localhost:3001/v1/models
```

---

### 3. Health Endpoints

- `GET /health/live` — Process liveness check (`200 OK`).
- `GET /health/ready` — PostgreSQL & Redis readiness check (`200 OK` when both are up, `503 Service Unavailable` when degraded).

---

## Error Format

All errors are normalized into a consistent JSON envelope without leaking upstream payloads, API keys, or stack traces:

```json
{
  "error": {
    "code": "PROVIDER_RATE_LIMITED",
    "message": "OpenAI rate limit exceeded",
    "requestId": "9c3f8a1e-2b4d-4c8f-9a10-123456789abc"
  }
}
```

| HTTP Status | Code                        | Cause                                                                         |
| ----------- | --------------------------- | ----------------------------------------------------------------------------- |
| `400`       | `INVALID_REQUEST`           | Validation error (missing `model`, empty `messages`, `max_tokens < 16`, etc.) |
| `400`       | `UNSUPPORTED_FEATURE`       | `stream: true` requested                                                      |
| `400`       | `PROVIDER_REQUEST_REJECTED` | Upstream provider rejected request parameters                                 |
| `404`       | `MODEL_NOT_FOUND`           | Model alias not registered (or provider API key not configured)               |
| `404`       | `NOT_FOUND`                 | Unknown HTTP route                                                            |
| `429`       | `PROVIDER_RATE_LIMITED`     | Upstream provider rate limit exceeded                                         |
| `502`       | `PROVIDER_AUTH_ERROR`       | Upstream provider API key invalid or lacks permission                         |
| `502`       | `PROVIDER_NOT_FOUND`        | Alias points to an unregistered provider                                      |
| `502`       | `PROVIDER_ERROR`            | Normalized unexpected provider failure                                        |
| `503`       | `PROVIDER_UNAVAILABLE`      | Upstream network error or 5xx outage                                          |
| `504`       | `PROVIDER_TIMEOUT`          | Upstream request exceeded `PROVIDER_TIMEOUT_MS`                               |
| `500`       | `INTERNAL_ERROR`            | Unexpected server error                                                       |

---

## Local `.env` Configuration

```bash
cp .env.example .env
# Optionally set OPENAI_API_KEY and/or ANTHROPIC_API_KEY in .env
```

Never commit `.env` or real API keys to version control.
