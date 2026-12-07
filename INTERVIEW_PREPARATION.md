# SoundForge — 30-Minute Technical Interview Preparation Guide

> **Grounded strictly in the actual repository (`d:\Soundforge`).** Every feature, limitation, and distinction below reflects what is genuinely implemented in the codebase today.

---

## 1. Core Project Overview (10 Essential Questions)

### 1. What is SoundForge?
SoundForge is a full-stack **self-service Enterprise Developer API Platform for asynchronous AI music generation**, built as an npm-workspaces monorepo (`backend` + `frontend`) using Node.js, Express, TypeScript, MongoDB/Mongoose, Redis, BullMQ, MinIO (S3-compatible storage), and React + Vite + Tailwind CSS.

### 2. What problem does it solve?
Building an AI audio generation service exposes three hard backend engineering problems that a simple CRUD REST API cannot handle:
1. **Long-running compute vs. HTTP timeouts:** Audio generation takes seconds to minutes, so synchronous HTTP endpoints tie up sockets and hit gateway timeouts.
2. **Financial race conditions (double-spending):** If an account with 1 credit left fires 10 concurrent requests, naive `read -> check -> save` logic lets all 10 succeed.
3. **Multi-tenant security & metering:** Developers need scoped, hashed API keys (`sf_test_` / `sf_live_`), idempotent retries, per-account rate limits, isolated object storage with expiring URLs, and SSRF-safe webhooks.

### 3. Who are its target users?
- **Primary users:** External software developers, indie studios, and SaaS teams integrating programmable music generation into their apps via `/v1/*` REST APIs.
- **Dashboard users:** Engineering leads and founders managing API keys, testing prompts in the Generation Studio, monitoring usage/credits, switching subscription tiers (`SANDBOX`, `STARTER`, `GROWTH`), inviting team members, and configuring webhooks.

### 4. Why would developers use this platform?
- Instant onboarding (`developer@soundforge.ai` demo account or self-service registration) with pre-seeded plans.
- Free `sf_test_...` sandbox testing without consuming paid credit allowances.
- Clean Stripe-inspired API semantics: `Authorization: Bearer sf_...` or `X-API-Key`, `Idempotency-Key` protection (`409` on mismatch, `Idempotent-Replay: true` on replay), standardized JSON errors with `request_id`, and OpenAPI 3.1 Swagger docs.

### 5. What are its main features? (Implemented vs. Partial/Mocked)
- **Implemented:**
  - User registration, login, JWT access (`15m`) + refresh (`7d`) auto-refresh interceptor, email verification token flow, forgot/reset password token flow.
  - Organization `Account` & `Plan` management (`SANDBOX`, `STARTER`, `GROWTH`), upgrade/downgrade policy preserving historical `UsageLedger`, overage toggle (Growth only).
  - API keys (`sf_test_` / `sf_live_`), SHA-256 storage, one-time secret reveal, instant revocation, and zero-downtime rotation with configurable overlap window (`overlapHours`).
  - Atomic credit reservation + parallel active-job limit enforcement (`AccountMutex` + Redis `SET NX PX` + Lua unlock) and immutable `UsageLedger` (`reservation`, `charge`, `refund`).
  - Idempotency via canonical JSON SHA-256 hashing persisted in MongoDB `IdempotencyRecord` (24h TTL).
  - Asynchronous job processing via BullMQ (`generation-jobs` queue) + Redis + worker embedded in `backend/src/index.ts` (and standalone `backend/src/worker.ts`), plus direct background fallback if Redis is down.
  - MinIO S3 upload (`accounts/{accountId}/generations/{generationId}.wav`) with 900s presigned URLs.
  - Webhooks with HMAC-SHA256 `SoundForge-Signature: t=...,v1=...`, 300s replay-protection helper, delivery logs, manual retry, and multi-layer SSRF IP/DNS validation (`ipaddr.js`).
  - Developer Dashboard (Overview, Generation Studio + custom waveform `AudioPlayer`, API Keys, Usage & Billing, Webhooks, API Docs, Settings).
- **Mocked / Partial / Missing (Be Honest!):**
  - Default `MUSIC_PROVIDER=mock` (`MockMusicProvider`) generates a **deterministic 440 Hz PCM WAV sine wave** (max 5s), **not** neural AI music or complex algorithmic melodies.
  - Real AI integration exists for **ElevenLabs** (`ElevenLabsMusicProvider` calling `/v1/sound-generation`), requires an API key, and is disabled by default. `MINIMAX_API_KEY` is in `env.ts`, but no MiniMax provider class exists.
  - Email delivery (`RESEND_API_KEY` / SMTP vars exist in `env.ts`) is not wired to send actual emails—raw tokens are returned in API responses for sandbox testing.
  - Rate limiter (`rateLimiter.ts`) enforces **hourly** limits only (`requestsPerDay` is stored on `Plan` but not enforced).
  - Webhook auto-retry scheduling via BullMQ is not wired up (only manual retry via `/v1/webhook_deliveries/:deliveryId/retry` works).
  - `AuditLog` schema exists but is not yet written to; `TeamMember` roles are not enforced by route RBAC middleware.

### 6. What makes it different from a simple music-generation website?
A consumer music website gives you one text box and one `<audio>` tag. SoundForge is a **B2B Developer API Platform**:
- Dual authentication boundary (`/v1/*` API keys vs `/api/v1/*` dashboard JWTs).
- Financial ledger (`UsageLedger`) separating *reservation* from *settlement* and *refund* rather than mutating a single fragile integer field.
- Concurrency limits, idempotency keys, key rotation overlap windows, SSRF protection, and OpenAPI 3.1 docs.

### 7. Complete Dashboard User Journey
1. Visit `/` (`LandingPage.tsx`) -> click Login or Register.
2. Register (`/auth/register`) -> backend creates `User`, `Account` (defaulting to `STARTER`, or `SANDBOX` if `STARTER` missing), `TeamMember` (`owner`), and returns JWTs + verification token -> `VerifyEmailPage.tsx` calls `POST /api/v1/auth/verify-email`.
3. Dashboard Overview (`/dashboard`) displays stats (`GET /api/v1/generations/stats`) and quick actions.
4. Studio (`/dashboard/generations`) lets the user pick a prompt, duration (30s–180s in UI; 5s–600s in API), license (`royalty_free`, `sync`, `full_ownership`), and instrumental toggle, preview exact credit cost, and submit `POST /api/v1/generations`.
5. Frontend polls `GET /api/v1/generations` every 5 seconds until status changes from `queued` -> `running` -> `succeeded`, then plays/downloads via `AudioPlayer.tsx`.
6. User manages API keys (`/dashboard/api-keys`), plans & ledger (`/dashboard/usage`), webhooks (`/dashboard/webhooks`), docs (`/dashboard/docs`), and org/team (`/dashboard/settings`).

### 8. Complete External Developer API User Journey
1. Create an API key in the dashboard (`sf_live_...` or `sf_test_...`). Copy the raw secret once.
2. (Optional) Register a webhook endpoint via `POST /v1/webhook_endpoints` (backend validates against SSRF and returns a one-time `whsec_...` secret).
3. Send `POST /v1/generations` with `Authorization: Bearer sf_live_...` and `Idempotency-Key: <unique-id>`.
4. Receive `201 Created` immediately with `{ id, status: "queued", credits_reserved, ... }` plus `X-RateLimit-*` headers.
5. Either poll `GET /v1/generations/:id` (each `GET` refreshes the 900s presigned `audio_url` if succeeded, without consuming slots/credits) **or** wait for the `generation.succeeded` / `generation.failed` webhook signed with `SoundForge-Signature`.
6. Check remaining allowance and active parallel slots anytime via `GET /v1/usage`.

### 9. What happens internally when music generation is requested?
1. Express middleware runs: `helmet`, `cors`, `requestIdMiddleware`, `morgan`, `express.json`.
2. On `/v1/generations`: `apiKeyAuth('generations:write')` hashes the bearer token with SHA-256, loads `ApiKey`, `Account`, and `Plan`, rejects revoked/expired keys, and blocks `live` keys on `SANDBOX`.
3. `rateLimiter()` increments an hourly counter in Redis (`ratelimit:hour:{accountId}:{hourBucket}`), falling back to an in-memory `Map` if Redis is down, and sets `X-RateLimit-*` headers.
4. `idempotencyMiddleware()` canonicalizes JSON body keys, hashes with SHA-256, and checks `IdempotencyRecord` in MongoDB (`409` if payload differs, replay cached response if completed).
5. `DeveloperGenerationController.create` validates body with Zod (`createGenerationSchema`) and calls `GenerationService.createGeneration`.
6. `CreditService.reserveCreditsAndSlot` acquires an in-process `AccountMutex` + Redis lock `lock:account:{accountId}`, checks active `queued`/`running` count vs `plan.parallelLimit`, checks `UsageLedger` balance vs `plan.monthlyAllowance`, creates `Generation` (`queued`) and `UsageLedger` (`reservation`), and releases the lock.
7. `GenerationService` adds the job to BullMQ `'generation-jobs'` (with `jobId = generationId`).
8. Background worker (`generationWorker.ts`) picks up the job -> marks `running` -> calls `getMusicProvider().generateMusic(...)` (440 Hz WAV in mock mode, or ElevenLabs HTTP call) -> uploads buffer to MinIO via `StorageService.uploadAudio` -> creates 900s presigned URL -> calls `CreditService.settleGenerationSuccess` (`succeeded`, creates `charge` ledger row) -> triggers `WebhookService.triggerAccountWebhooks`.

### 10. Technologies Used and Why
- **TypeScript + Zod:** End-to-end type safety and strict runtime input/env validation (`env.ts`, controller schemas).
- **MongoDB + Mongoose:** Document flexibility for generation metadata/ledger events, TTL indexes (`IdempotencyRecord`, `AuthTokens`), and compound indexes (`{ accountId: 1, status: 1 }`).
- **Redis (`ioredis`) + BullMQ:** Sub-millisecond distributed locking (`SET PX NX` + Lua), fixed-window rate limit counters, and persistent background job queueing with retries.
- **MinIO (`minio` SDK):** S3-compatible object storage isolating audio binary files outside MongoDB and issuing expiring presigned URLs.
- **React 18 + Vite + Tailwind + Framer Motion + Recharts:** Fast SPA build, developer-console dark UI, and telemetry visualization.
- **Vitest + Supertest + `mongodb-memory-server` + `ioredis-mock`:** Automated unit and API concurrency/acceptance testing.

---

## 2. Elevator Pitches (Ready to Speak Naturally)

### 30-Second Introduction
> "SoundForge is a full-stack enterprise developer API platform for asynchronous AI music generation built with the MERN stack, TypeScript, Redis, BullMQ, and MinIO. Unlike a basic website with one generate button, it solves real backend engineering challenges: decoupled background job queues so requests don't time out, Redis distributed locks and an immutable usage ledger to prevent credit double-spending under concurrent load, SHA-256 hashed API keys with zero-downtime rotation, idempotent retries, expiring S3 presigned URLs, and SSRF-protected signed webhooks."

### 1-Minute Introduction
> "I built SoundForge as a B2B developer API platform—modeled after systems like Stripe and OpenAI—specifically for asynchronous music generation. In an AI media API, generation takes seconds or minutes and credits equal money, so a simple Express route querying MongoDB directly will time out under slow compute and break under concurrent requests.
>
> So on `POST /v1/generations`, SoundForge authenticates a hashed `sf_live_` or `sf_test_` key, applies a Redis hourly rate limiter and canonical JSON idempotency check, and enters a two-phase lock (`AccountMutex` + Redis `SET NX`) inside `CreditService` to atomically check parallel slot limits and reserve credits in an immutable `UsageLedger`. It then pushes the job into a BullMQ queue and returns `201 Created` in milliseconds. A background worker synthesizes the audio via a pluggable `MusicProvider` interface—currently a deterministic PCM WAV tone generator in mock mode, with an ElevenLabs adapter ready—uploads it to tenant-isolated MinIO object storage with 15-minute presigned URLs, settles the ledger charge, and dispatches HMAC-SHA256 signed, SSRF-checked webhooks."

### 2-Minute Technical Explanation
> "Let's look at the architecture across four layers.
> First, at the **API Gateway layer** (`backend/src/app.ts` and `routes/developer/index.ts`), we separate user dashboard endpoints (`/api/v1/*` protected by short-lived JWTs) from programmatic developer endpoints (`/v1/*` protected by SHA-256 hashed API keys with `generations:read` / `generations:write` scopes and zero-downtime `rotating` overlap windows).
>
> Second, for **reliability and financial integrity** (`rateLimiter.ts`, `idempotency.ts`, `creditService.ts`), incoming requests pass through Redis hourly rate limiting and MongoDB canonical-JSON idempotency checks—returning `409` if a key is reused with a different payload. Then `CreditService.reserveCreditsAndSlot` serializes requests per `accountId` using an in-process mutex paired with a Redis distributed lock and Lua release script. Inside that critical section, we count active `queued`/`running` generations against the plan's `parallelLimit` (`1`, `3`, or `10`) and sum the `UsageLedger` (`charge + max(0, reservation - refund) + adjustment`) against `monthlyAllowance`, inserting a `reservation` record before enqueueing.
>
> Third, at the **asynchronous worker and media layer** (`generationQueue.ts`, `generationWorker.ts`, `providers/`, `storageService.ts`), BullMQ executes jobs with exponential backoff retries. `getMusicProvider()` abstracts synthesis: in local/demo mode, `MockMusicProvider` creates a valid 44.1 kHz 16-bit mono PCM WAV buffer mathematically, while `ElevenLabsMusicProvider` calls ElevenLabs' sound-generation API. The worker saves the buffer to MinIO under `accounts/{accountId}/generations/{generationId}.wav`, generates a 900-second presigned URL, settles the credit reservation, and notifies registered endpoints.
>
> Fourth, for **outbound security** (`ssrf.ts`, `webhookService.ts`), webhook URLs undergo DNS resolution and `ipaddr.js` CIDR checks to block loopback, private, and cloud metadata IPs like `169.254.169.254`, and payloads are signed with `SoundForge-Signature: t=...,v1=...` with a 300-second replay window."

### 5-Minute Detailed Walkthrough
*(Combine the 2-minute architecture with the live lifecycle trace below)*
- **Minutes 0–1 (Context & Problem):** Explain why synchronous APIs fail for audio synthesis (timeouts + TOCTOU race conditions on credits/slots + raw binary files bloating MongoDB).
- **Minutes 1–2 (Auth & Multi-Tenancy):** Contrast Dashboard JWT (`15m` access + Axios auto-refresh via `7d` refresh token) vs Developer API Keys (`sf_test_` / `sf_live_`, SHA-256, one-time reveal, `rotating` overlap, strict `accountId` tenant isolation returning `404` on cross-tenant access).
- **Minutes 2–3 (Concurrency, Idempotency & Ledger):** Walk through `CreditService` (`AccountMutex` + Redis `SET NX` + Lua script), `UsageLedger` (`reservation` -> `charge` or `refund`), and `IdempotencyRecord` (canonical JSON sorting + SHA-256 + 24h MongoDB TTL).
- **Minutes 3–4 (Queue, Worker, Provider & MinIO):** Trace BullMQ `'generation-jobs'`, explain honestly that `MockMusicProvider` synthesizes a 440 Hz PCM WAV sine wave locally (up to 5s) while `ElevenLabsMusicProvider` is ready for real API calls, and show tenant-scoped MinIO paths with 900s presigned URLs refreshed on `GET /v1/generations/:id`.
- **Minutes 4–5 (Webhooks, Testing & Honest Trade-offs):** Cover SSRF DNS/IP filtering, HMAC-SHA256 replay protection, Vitest/Supertest concurrency tests (`acceptance.test.ts` scenarios 1–16), and honest limitations (hourly-only rate limiter, manual webhook retries, mocked email sending, single-tone mock audio).

---

## 3. 30-Minute Technical Interview Plan

| Time | Segment | Show on Screen | Say / Explain | Likely Questions |
| :--- | :--- | :--- | :--- | :--- |
| **0–3 min** | Intro & Problem Statement | `README.md` or `/` Landing Page | Use the 1-minute pitch; focus on async compute, credit integrity, and multi-tenancy. | "Why did you build a developer API platform instead of a single app?" |
| **3–8 min** | Live App Walkthrough | Browser (`localhost:5173`): Login -> Overview -> Studio -> API Keys -> Webhooks -> Docs (`localhost:4000/docs`) | Demo creating a generation, watch `queued` -> `succeeded`, play audio, create/rotate a key, explain webhook SSRF. | "What happens when you click Queue? How does the player get the audio?" |
| **8–15 min** | Architecture & Code Walkthrough | VS Code: `app.ts`, `developer/index.ts`, `idempotency.ts`, `creditService.ts`, `generationWorker.ts` | Trace one `POST /v1/generations` request top-to-bottom across middleware, lock, ledger, queue, worker, MinIO. | "Walk me through what happens if 20 requests hit at the exact same millisecond." |
| **15–22 min** | Technical Questions & Design Decisions | `DECISIONS.md`, `rateLimiter.ts`, `ssrf.ts`, `acceptance.test.ts` | Explain Redis+Mongo hybrid locking, SHA-256 API keys vs bcrypt, ledger vs counter column, SSRF DNS checks. | "Why not Mongo transactions alone? What if Redis goes down? What happens if a worker crashes?" |
| **22–27 min** | Music Generation & AI Integration | `providers/types.ts`, `providers/mockProvider.ts`, `providers/elevenLabsProvider.ts` | Be completely transparent: explain `MockMusicProvider` generates a 440 Hz PCM WAV sine wave for deterministic testing, and how `ElevenLabsMusicProvider` swaps in via `MUSIC_PROVIDER`. | "Is this AI or math? How does the prompt affect the WAV right now?" |
| **27–30 min** | Challenges, Limitations & Next Steps | `SECURITY.md` / `AI_USAGE.md` / Terminal tests | Share real challenges solved (Mongoose `model` type clash, BullMQ stalling in `ioredis-mock` tests) + honest roadmap (daily rate limits, auto webhook retry worker, real Music API). | "What would you fix first if you had one more week?" |
