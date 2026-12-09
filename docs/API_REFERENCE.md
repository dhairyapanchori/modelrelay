# ModelRelay — API Reference (Phase 2)

> **Important Disclosures:**
>
> - **Local Development Only:** Authentication and API key enforcement are **not yet implemented** (scheduled for later phases). Do not expose this API directly to untrusted public networks.
> - **Mock Provider Only:** Real LLM provider integrations (OpenAI, Anthropic, etc.) are scheduled for **Phase 3**. In Phase 2, `modelrelay/mock` routes to `MockProvider`, which returns deterministic placeholder responses and **simulated/estimated token counts** (not real provider measurements).

## Request Tracking & Logging

- Every HTTP response includes an `x-request-id` header (UUID).
- Error responses include the same `requestId` in the JSON body.
- Structured Pino logs redact `Authorization`, `x-api-key`, `x-admin-secret`, `cookie`, and `req.body.messages` so user prompts and credentials are not written to logs.

---

## Endpoints

### 1. Create Chat Completion

`POST /v1/chat/completions`

Executes a non-streaming chat completion through the ModelRelay gateway pipeline:
`Fastify route -> Zod validation -> ModelResolver -> ProviderRegistry -> ProviderAdapter -> Response normalization`.

#### Request Body

| Field         | Type      | Required | Constraints                                                                                      |
| ------------- | --------- | -------- | ------------------------------------------------------------------------------------------------ |
| `model`       | `string`  | Yes      | Non-empty, max 128 chars (`modelrelay/mock` in Phase 2)                                          |
| `messages`    | `array`   | Yes      | 1 to 64 messages; each `{ role: "system" \| "user" \| "assistant", content: string (1..32768) }` |
| `temperature` | `number`  | No       | `0` to `2`                                                                                       |
| `max_tokens`  | `integer` | No       | `1` to `16384`                                                                                   |
| `stream`      | `boolean` | No       | Defaults to `false`. `stream: true` returns `400 UNSUPPORTED_FEATURE`.                           |

#### Example Request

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

#### Example Response (`200 OK`)

```json
{
  "id": "chatcmpl_a1b2c3d4e5f64789901234567890abcd",
  "object": "chat.completion",
  "created": 1796823000,
  "model": "modelrelay/mock",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "[mock-response] Deterministic output from mock-1 (messages=1, system=0 temperature=0.2): Explain what an API gateway is."
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 8,
    "completion_tokens": 29,
    "total_tokens": 37
  }
}
```

---

### 2. List Configured Models

`GET /v1/models`

Returns all model aliases currently registered in `ModelResolver`.

#### Example Request

```bash
curl http://localhost:3001/v1/models
```

#### Example Response (`200 OK`)

```json
{
  "object": "list",
  "data": [
    {
      "id": "modelrelay/mock",
      "object": "model",
      "created": 1796823000,
      "owned_by": "modelrelay",
      "provider": "mock"
    }
  ]
}
```

---

### 3. Health Endpoints (Phase 1)

- `GET /health/live` — Process liveness check (`200 OK`).
- `GET /health/ready` — PostgreSQL & Redis readiness check (`200 OK` when both are up, `503 Service Unavailable` when degraded).

---

## Error Format

All errors are normalized into a consistent JSON envelope:

```json
{
  "error": {
    "code": "MODEL_NOT_FOUND",
    "message": "Unknown model: openai/gpt-4o",
    "requestId": "9c3f8a1e-2b4d-4c8f-9a10-123456789abc"
  }
}
```

| HTTP Status | Code                  | Cause                                                                                            |
| ----------- | --------------------- | ------------------------------------------------------------------------------------------------ |
| `400`       | `INVALID_REQUEST`     | Missing/invalid `model`, empty `messages`, invalid `temperature`/`max_tokens`, or malformed JSON |
| `400`       | `UNSUPPORTED_FEATURE` | `stream: true` requested in Phase 2                                                              |
| `404`       | `MODEL_NOT_FOUND`     | Requested model alias is not registered in `ModelResolver`                                       |
| `404`       | `NOT_FOUND`           | Unknown HTTP route                                                                               |
| `502`       | `PROVIDER_NOT_FOUND`  | Alias points to an unregistered provider                                                         |
| `502`       | `PROVIDER_ERROR`      | Normalized provider execution failure (no internal stack trace leaked)                           |
| `500`       | `INTERNAL_ERROR`      | Unexpected server error                                                                          |

---

## Provider Abstraction & Model Resolution

- `ProviderAdapter` (`packages/providers/src/types.ts`) defines the vendor-neutral interface (`descriptor`, `supportedModels`, `validateConfig`, `completeChat`).
- `ProviderRegistry` (`packages/providers/src/registry.ts`) stores registered adapters by `ProviderId` and prevents duplicate registrations.
- `ModelResolver` maps external gateway aliases (e.g., `modelrelay/mock`) to `{ adapter, targetModel }`.

## Running & Testing the Mock Gateway

```bash
pnpm install
pnpm build
pnpm test
```

To run the API locally (health readiness requires Postgres/Redis, while `/v1/chat/completions` and `/v1/models` work standalone with `MockProvider`):

```bash
pnpm --filter @modelrelay/api dev
```
