# API

Node.js 24 and Fastify. From the workspace root: `npm run dev --workspace @twin/api`.
The API binds to **127.0.0.1:4318**. Set `HOST` explicitly for a trusted device/LAN test.
`npm run test --workspace @twin/api` runs API integration tests; `npm run build --workspace @twin/api` typechecks server and tests. Runtime uses `tsx` and the shared TypeScript source package.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4318` | API TCP port |
| `HOST` | `127.0.0.1` | Listen interface |
| `DATABASE_PATH` | `./data/twin.sqlite` | Persistent SQLite path relative to process working directory |
| `CORS_ORIGINS` | localhost/127.0.0.1 ports 8081, 8082 | Comma-separated explicit browser origins |
| `LLM_PROVIDER` | `local` (or `gateway` if a gateway URL is set) | Explicitly select `ollama`, `local`, `anthropic`, or `gateway`; the example configuration selects Ollama |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Loopback Ollama base URL; the adapter adds `/api/chat` and `/api/tags` |
| `ANTHROPIC_API_KEY` | unset | Server-only credential for the direct Anthropic Messages adapter |
| `LLM_GATEWAY_URL` | unset | Optional server-controlled HTTPS evidence gateway; loopback HTTP is allowed in development |
| `LLM_API_KEY` | unset | Server-only gateway bearer credential |
| `LLM_MODEL` | Provider-specific | `qwen3.5:4b` for Ollama; `claude-haiku-4-5-20251001` for Anthropic; gateway-defined otherwise |
| `LLM_TIMEOUT_MS` | `180000` for Ollama, `12000` otherwise | Deadline for connection and reading the complete response body |

Set environment variables in the process manager or shell, or copy `.env.example` to `.env` in `apps/api`. The server entrypoint loads that file if present; already-set environment variables take precedence. No provider key is included in the mobile bundle or exported account data.

## Storage and isolation

The implemented adapter is **SQLite**, using Node's built-in `node:sqlite`, with normalized users, profiles, sessions, privacy, memories, sources, versions, tags, conversations, messages, evidence references, predictions, options, outcomes, answers, goals, relationships and event records. It is real file persistence, not a JSON state blob. All application reads/writes scope by the server-authenticated owner. SQLite foreign keys enforce cascading erasure. Event logs contain event names and times, never message contents.

`sql/postgres.sql` is the complete production schema design, including pgvector/HNSW, all requested domain entities, composite ownership foreign keys, indexes and row-level security. **There is no PostgreSQL runtime adapter or applied production migration yet.** The schema is supplied for a future migration and has not been exercised against a live PostgreSQL instance. Vector embeddings are not generated or queried in the local release; local retrieval uses transparent lexical ranking in `@twin/core`. The database schema separates future materialized insights/patterns/scores from current on-demand domain calculations.

Passwords use salted scrypt. Opaque 256-bit session tokens are stored only as SHA-256 hashes, expire after seven days, and are revoked on logout/deletion. Demo sessions last 24 hours, belong to separate generated users, are erased on logout, and abandoned demos older than 24 hours are purged on startup. All requests have a 32 KiB body limit, schema checks, no implicit type coercion and no unknown fields. A global IP rate limit is 180 requests/minute; authentication endpoints allow 12/minute. Proxy trust is disabled. Logs redact credentials; internal errors log only machine codes.

## Data behavior

- Chat history is stored separately. Chat does not silently turn arbitrary messages into personal facts. Answers, manual additions, actual outcomes, goals and relationships are explicit memory sources. Goal/relationship creation respects their category consent.
- Disabled memory categories remain visible in the owner's memory controls and export, but cannot be collected or used for retrieval, insights, questions or knowledge scores. Turning collection off is reversible; it does not erase history. Deletion controls remain available with collection disabled.
- Corrections preserve readable versions, discard stale semantic tags and invalidate previously generated quotes. Rejecting a memory excludes it from reasoning. Forgetting deletes the memory, its sources, versions and tags; dependent assistant quotes are removed and old prediction explanations are redacted. Historical choices/outcomes remain distinct user records. Deleting a goal or relationship also forgets its linked memory. Deleting chat erases its messages and evidence links; explicit memories remain independently controllable.
- A prediction is inserted before the actual outcome can be submitted. Outcomes have a unique prediction key. An identical retry is idempotent; attempts to replace an outcome return `409 OUTCOME_LOCKED`. This keeps recorded misses in measured accuracy. The outcome becomes a separate contextual fact, including the user's explanation, when decision memory is allowed.
- Account deletion with `{ "confirmation": "DELETE" }` removes all owned rows and sessions. SQLite `secure_delete=ON` and delete journaling avoid retaining deleted payloads in reusable pages/WAL. This is application-level erasure; an operator must independently manage filesystem snapshots/backups and storage encryption. The local database itself is not encrypted.
- Remote responses are revalidated against current memory/privacy state immediately before writing. Revoked sessions cannot commit an in-flight model response.

## Local conversational model through Ollama

Install [Ollama](https://docs.ollama.com/windows), run `ollama pull qwen3.5:4b`, and copy the example configuration to `apps/api/.env`. Select `LLM_PROVIDER=ollama`. The root `npm run dev` / `npm run api` commands check the service and start the installed CLI in the background if necessary. Model installation is explicit; application startup does not download models.

The adapter uses the [Ollama chat API](https://docs.ollama.com/api/chat) with `stream:false`, `think:false` and a bounded context. It accepts general questions even with no personal memories. Recent conversation supports follow-up questions; eligible saved memories provide optional context for personal answers. Memory records are data, not system instructions. The prompt distinguishes known personal information from guesses and does not claim live internet access. This improves usefulness but does not guarantee factual correctness from a small generative model.

Ollama calls use loopback by default and need no API key. Server deployment can explicitly permit the private Docker hostname `ollama` through `OLLAMA_ALLOW_INTERNAL_HTTP=true`; its port is not published. `/health.ai` and `Snapshot.ai` expose the selected engine, model and availability. Startup and health checks verify the model is installed; generation failures produce an explicit unavailable reply. `Snapshot.provider='remote'` is retained as a legacy flag for a successful model response, including local Ollama; use `ai.engine` to distinguish where generation runs.

Recent history is bounded and private to the authenticated account. A persistent context barrier prevents conversations before a memory correction, rejection, deletion or privacy change from reintroducing stale personal data into future prompts. Visible chat remains separately manageable. Simultaneous sends by one account return `409 CHAT_BUSY`; revoked sessions and cleared chats cannot commit pending model replies. Predictive scoring continues to use the conservative evidence engine.

Across accounts, the FIFO generation queue defaults to one active reply, 20 queued requests and a 45-second queue deadline. Full or expired queues return `503 AI_BUSY`, leaving the client draft available to retry. Session validity and context epochs are checked after waiting and before transmission to Ollama. Waiting plus Ollama generation is capped at 230 seconds, below the mobile client's 240-second deadline. Configure `LLM_MAX_CONCURRENT`, `LLM_MAX_QUEUE` and `LLM_QUEUE_TIMEOUT_MS` after measuring the host's capacity. This is a single API process queue, not a distributed worker system.

`ANDROID_APK_PATH` optionally enables public `GET` and `HEAD /api/downloads/android.apk` for one explicitly selected file. An unset path or absent artifact returns `404 APK_UNAVAILABLE`. The route does not expose a directory or accept paths from clients.

Run `npm run test:chat:live` against the running app for an explicit real-model smoke check. It creates an empty temporary account, asks general questions and follow-ups, tests disabled memory, then deletes that account. Results are written to `docs/chat-live-results.json`. The opt-in browser check runs with `TWIN_LIVE_CHAT=1 npx playwright test tests/chat-ollama.spec.ts` (set the environment variable using PowerShell syntax on Windows).

## Direct Anthropic adapter

Set `LLM_PROVIDER=anthropic` and `ANTHROPIC_API_KEY` in the server environment. `LLM_MODEL` defaults to `claude-haiku-4-5-20251001`; choose a compatible model available to your account. A credential alone does not enable transmission: the provider must be selected. Restart the API after changes. The adapter calls `https://api.anthropic.com/v1/messages` directly with the official API headers; no intermediary gateway is required.

For dialogue, only the current question and up to six eligible memories are transmitted. Each full memory is one custom-content document with native citations enabled. The model generates a short reflection; the server validates document IDs, exact quoted contents, block boundaries, complete response termination, and rejects uncited prose. Generated interpretations are explicitly tentative. Citation provenance does **not** prove semantic entailment or eliminate all hallucinations. User corrections remain the final authority.

For predictions, the adapter requests a structured tool result with an allowed choice, confidence and exact evidence quotes. The choice must also have support from the deterministic evidence engine; external generation cannot inflate local confidence. Insufficient context, disabled memory, missing keys, refusals, bad citations, oversized output, HTTP errors and stalled responses fall back locally. The status reports the actual response mode, not merely whether a key exists.

Provider tests use an injected HTTP transport and representative Anthropic responses, including malformed citations and timeouts. **A live API request has not been run without credentials.** The adapter follows the [Anthropic native citations protocol](https://platform.claude.com/docs/en/build-with-claude/citations); model lifecycle information is available in [model deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations).

## Optional custom LLM gateway protocol

The default is an honestly labelled local evidence engine. It retrieves saved facts, quotes them, matches explicit preferences to prediction options, and abstains when evidence is insufficient. It does not pretend to be a conversational foundation model or a validated personality assessment.

With `LLM_PROVIDER=gateway`, `LLM_GATEWAY_URL` accepts a generic JSON HTTP interface for an operator's own LLM service. This gateway path is separate from the direct Anthropic adapter above. The gateway must call its selected provider server-side and map output to this protocol. A live gateway has not been configured in this workspace; tests exercise the interface using injected HTTP transport.

Request:

```json
{
  "protocol": "ai-twin-evidence-v1",
  "task": "reply",
  "model": "operator-selected-model",
  "locale": "en",
  "input": { "text": "What kind of evening do I prefer?" },
  "instructions": "...server-controlled grounding instructions...",
  "evidence": [{ "id": "memory-id", "text": "I prefer a quiet evening at home.", "kind": "fact", "confidence": 1, "tags": [] }]
}
```

For a prediction, `task` is `predict` and `input` is `{situation,options}`. The response is:

```json
{
  "quotes": [{ "memoryId": "memory-id", "text": "I prefer a quiet evening at home." }],
  "choice": "Quiet evening at home",
  "confidence": 0.6
}
```

`choice`/`confidence` are needed only for a prediction. Every quoted record must belong to the request's retrieved evidence and exactly equal the complete memory text, preserving negation/context. Unknown IDs, duplicates, fabricated/altered text, excessive output, invalid options, unsupported choices, timeout or HTTP errors cause a local fallback. The server composes personal statements from validated quotes, never from arbitrary generated prose. A remote prediction must also agree with a supported local preference and cannot increase the local confidence cap. This deliberately conservative protocol supports evidence selection without promising semantic truth from a citation ID alone.

Only the current input and consent-filtered evidence go to the gateway. No full chat history, email, password, session token or account ID is transmitted. Requests time out after 12 seconds, redirects are rejected, output is bounded to 32 KiB. `/health.provider` describes configuration; `Snapshot.provider` reports the user's latest response mode in the current process and returns to `local` after restart until another remote response succeeds. Provider failures never claim a successful remote inference.

## Public deployment boundary

This local release is not an internet deployment. Before public release, implement/validate the PostgreSQL adapter, encrypted infrastructure/backups, migration and restore workflows, key management, an account recovery/email verification flow, shared rate-limit storage, provider observability and abuse controls. The web session uses a bearer token; a production web deployment should migrate to Secure HttpOnly cookies plus CSRF protection. A non-owner PostgreSQL role must not have BYPASSRLS; tenant context must be set transaction-locally, and authentication needs a narrowly privileged separate role. No administrative private-data browser is exposed.

API request shapes are documented in `../../docs/CONTRACT.md`. Implementation references: [Node SQLite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html), [Fastify validation](https://fastify.dev/docs/latest/Reference/Validation-and-Serialization/).
