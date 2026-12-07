# SoundForge — 55+ Technical Interview Questions & Answers (Categories A–S)

> Every answer includes: **(1) 20–30s spoken answer**, **(2) deeper technical details**, and **(3) exact repository reference & honest caveats**.

---

## A. Project Overview

### Q1. What is SoundForge in one sentence?
- **20s Answer:** SoundForge is a self-service B2B developer API platform for asynchronous AI music generation, combining API keys, atomic credit metering, background job queues, S3 audio storage, and SSRF-protected webhooks.
- **Deep Answer:** It exposes `/v1/*` developer endpoints alongside an `/api/v1/*` React console so developers can programmatically generate music, enforce plan/parallel/credit constraints under concurrency, and receive results via polling or HMAC-signed webhooks.
- **Code Ref:** `backend/src/app.ts`, `frontend/src/App.tsx`.

### Q2. What makes SoundForge different from a simple Suno/ChatGPT wrapper UI?
- **20s Answer:** A wrapper UI sends a prompt to an API and plays audio for one user; SoundForge handles multi-tenancy, SHA-256 hashed keys with overlap rotation, Redis distributed credit locks, idempotency keys, and signed webhooks.
- **Deep Answer:** Everything touching money, licensing, or access (`CreditService`, `apiKeyAuth`, `idempotencyMiddleware`, `PlanService`) is enforced server-side with atomic locks and an immutable `UsageLedger`.
- **Code Ref:** `backend/src/services/creditService.ts`, `backend/src/middleware/idempotency.ts`.

### Q3. Who are the two main personas using SoundForge?
- **20s Answer:** Human developers/founders using the React dashboard (`/dashboard/*`) and external backend applications calling `/v1/*` programmatically with `sf_live_` or `sf_test_` API keys.
- **Deep Answer:** Dashboard users authenticate via JWT (`dashboardAuth`) to manage keys, test prompts in Studio, and inspect billing; external apps authenticate via `apiKeyAuth` with scoped permissions (`generations:read`, `generations:write`).
- **Code Ref:** `backend/src/routes/dashboard/index.ts`, `backend/src/routes/developer/index.ts`.

---

## B. Problem Statement & Requirements

### Q4. Why must billing and credit checks never rely only on frontend checks or naive database reads?
- **20s Answer:** Frontend JavaScript can be bypassed with `curl`, and naive `read -> check -> write` queries suffer from race conditions when parallel requests hit at the exact same millisecond.
- **Deep Answer:** Under `Promise.all` bursts, 10 requests read the same positive credit balance before any writes back (TOCTOU). SoundForge enforces all checks server-side inside an `AccountMutex` + Redis `SET PX NX` critical section.
- **Code Ref:** `backend/src/services/creditService.ts` (`acquireAccountLock`), `backend/src/tests/acceptance.test.ts` (Tests 4 & 5).

### Q5. How do subscription plans enforce different capabilities?
- **20s Answer:** Three seeded plans—`SANDBOX`, `STARTER`, and `GROWTH`—control monthly credits, parallel job slots, hourly rate limits, allowed license tiers, and whether `sf_live_` keys are permitted.
- **Deep Answer:** `PlanService.seedPlans()` upserts `SANDBOX` (0 credits, 1 parallel, 60 req/hr, `royalty_free`, test keys only), `STARTER` (200 credits, 3 parallel, 300 req/hr, `royalty_free` + `sync`), and `GROWTH` (2000 credits, 10 parallel, 2000 req/hr, all 3 licenses + overage).
- **Code Ref:** `backend/src/services/planService.ts`, `backend/src/models/Plan.ts`.
- **Honest Note:** `requestsPerDay` is defined on `Plan` and returned by `/v1/usage`, but only `requestsPerHour` is currently enforced in `rateLimiter.ts`.

---

## C. Architecture & System Design

### Q6. Why did you choose a modular monolith over microservices?
- **20s Answer:** A modular monolith gives clean separation between routes, controllers, services, workers, and providers without the network latency, distributed tracing, and DevOps overhead of separate microservices.
- **Deep Answer:** While the API (`index.ts`) and worker (`worker.ts`) can scale as separate OS processes sharing MongoDB, Redis, and MinIO, keeping them in one TypeScript codebase lets them share Mongoose models, error factories, and `CreditService` safely.
- **Code Ref:** `backend/src/index.ts`, `backend/src/worker.ts`, `docker-compose.yml`.

### Q7. How does the backend communicate with the frontend?
- **20s Answer:** Via JSON over HTTP REST APIs (`/api/v1/*`) using a configured Axios client with JWT access/refresh interceptors and short-interval polling for job status.
- **Deep Answer:** `frontend/src/services/api.ts` attaches `soundforge_access_token` from `localStorage`. On a `401`, it queues concurrent failed requests, calls `POST /api/v1/auth/refresh`, updates tokens, and replays them. `GenerationsPage.tsx` polls every 5s and `OverviewPage.tsx` polls every 10s.
- **Code Ref:** `frontend/src/services/api.ts`, `frontend/src/pages/dashboard/GenerationsPage.tsx`.
- **Honest Note:** WebSockets/SSE are not implemented for the dashboard; status updates use polling.

### Q8. What happens if Redis is temporarily unavailable during local development?
- **20s Answer:** Rate limiting degrades gracefully to an in-memory `Map`, locking falls back to the in-process `AccountMutex`, and `GenerationService` runs the job directly via `processJobDirectly()`.
- **Deep Answer:** That resilience keeps single-instance apps alive, though in multi-instance production Redis must be up so distributed locks, rate counters, and BullMQ queues are shared across servers.
- **Code Ref:** `backend/src/middleware/rateLimiter.ts` (`inMemoryCounters`), `backend/src/services/creditService.ts`, `backend/src/services/generationService.ts` (`catch` fallback lines 98–101).

---

## D. Frontend

### Q9. How is routing and authentication state managed in the React frontend?
- **20s Answer:** `App.tsx` wraps the app in `QueryClientProvider`, `AuthProvider`, and `BrowserRouter`, and `DashboardLayout` guards `/dashboard/*` routes by checking the authenticated `user`.
- **Deep Answer:** On mount, `AuthContext` reads `soundforge_access_token` and hydrates `user`, `account`, and `plan` from `GET /api/v1/auth/me`, redirecting to `/auth/login` if missing or invalid.
- **Code Ref:** `frontend/src/App.tsx`, `frontend/src/context/AuthContext.tsx`, `frontend/src/layouts/DashboardLayout.tsx`.

### Q10. How does the audio waveform player work?
- **20s Answer:** `AudioPlayer.tsx` wraps a native HTML5 `<audio>` element bound to the 15-minute presigned MinIO URL, with play/pause, mute, seek bar, and WAV download.
- **Deep Answer:** Clicking the progress bar computes click ratio (`clickX / rect.width`) and updates `audioRef.current.currentTime`.
- **Code Ref:** `frontend/src/components/AudioPlayer.tsx`.
- **Honest Note:** The 36 vertical waveform bar heights are a fixed visual array (`waveformBars`) rather than Web Audio API FFT spectrum extraction from the audio file.

### Q11. Does the Overview page telemetry chart show 100% live database metrics?
- **20s Answer:** Partially—the KPI cards and Sunday data point come live from `GET /api/v1/generations/stats`, while Monday–Saturday chart points in `OverviewPage.tsx` are placeholder demo values.
- **Deep Answer:** In contrast, `UsagePage.tsx` (`GET /api/v1/usage`) computes live `dailyUsage` and `perKeyUsage` directly via MongoDB `$group` aggregations on `UsageLedger`.
- **Code Ref:** `frontend/src/pages/dashboard/OverviewPage.tsx` (lines 65–73), `backend/src/controllers/dashboard/usageController.ts`.

---

## E. Backend

### Q12. How do you validate incoming API requests?
- **20s Answer:** Every endpoint validates payloads with Zod schemas (e.g., `createGenerationSchema`, `registerSchema`), throwing structured `400` errors formatted by the centralized `errorHandler`.
- **Deep Answer:** Zod coerces types (like `duration` strings to numbers), enforces bounds (`prompt` 1–1000 chars, `duration` 5–600s), and triggers `ZodError` handling in `errorHandler.ts` which returns `type: 'invalid_request_error'`, `code: 'validation_error'`, and `param`.
- **Code Ref:** `backend/src/controllers/developerGenerationController.ts`, `backend/src/middleware/errorHandler.ts`.

### Q13. Why does `backend/src/app.ts` exist separately from `backend/src/index.ts`?
- **20s Answer:** Separating Express app construction (`createApp()`) from server startup (`app.listen()` + DB/worker boot) lets Supertest run full HTTP integration tests in memory without binding ports.
- **Code Ref:** `backend/src/app.ts`, `backend/src/tests/helpers.ts`.

### Q14. How do you trace a request across logs and error responses?
- **20s Answer:** `requestIdMiddleware` attaches a unique `req_...` ID (or preserves an incoming `X-Request-Id` header), returns it in `X-Request-Id`, and embeds it in Morgan logs and every JSON error response.
- **Code Ref:** `backend/src/middleware/requestId.ts`, `backend/src/middleware/errorHandler.ts`.

---

## F. Database & Data Modeling

### Q15. Why did you choose MongoDB instead of PostgreSQL?
- **20s Answer:** Because the project uses the MERN stack, and MongoDB's flexible schemas, native TTL indexes (for idempotency and auth tokens), and aggregation pipelines fit document-heavy metadata and ledger records well.
- **Deep Answer:** Dynamic webhook payloads, provider metadata, and error objects fit MongoDB `Mixed` fields naturally without migrations. For multi-collection credit atomicity where SQL has `SELECT FOR UPDATE`, we compensate cleanly with our Redis+mutex lock and append-only `UsageLedger`.
- **Code Ref:** `backend/src/models/IdempotencyRecord.ts`, `backend/src/models/UsageLedger.ts`, `DECISIONS.md`.

### Q16. What indexes did you create in Mongoose and why?
- **20s Answer:** Compound and TTL indexes prevent full collection scans on hot paths like parallel-job checks, usage aggregations, API key lookups, and expired idempotency cleanup.
- **Deep Answer:** Specifically: `{ accountId: 1, status: 1 }` on `Generation` and `ApiKey`; `{ accountId: 1, periodMonth: 1, eventType: 1 }` on `UsageLedger`; unique `{ accountId: 1, idempotencyKey: 1 }` + TTL `expiresAt: { expires: 0 }` on `IdempotencyRecord`; unique `hashedSecret` on `ApiKey`.
- **Code Ref:** `backend/src/models/Generation.ts`, `UsageLedger.ts`, `IdempotencyRecord.ts`, `ApiKey.ts`.

### Q17. Why use an append-only `UsageLedger` instead of updating a `creditsRemaining` column on `Account`?
- **20s Answer:** An append-only ledger preserves a full financial audit trail (`reservation`, `charge`, `refund`, `adjustment`), handles plan downgrades fairly, and makes reconciliation provable.
- **Deep Answer:** On success we append `charge`; on failure/cancellation we append `refund`. Net usage is `charged + max(0, reserved - refunded) + adjustments`. If a Growth user consumes 1,500 credits and downgrades to Starter (200 allowance), the 1,500 history remains intact so they cannot reset credits by switching plans.
- **Code Ref:** `backend/src/services/creditService.ts`, `backend/src/services/planService.ts`, `acceptance.test.ts` (Test 14).

---

## G. REST APIs & OpenAPI

### Q18. Why expose both `/v1/*` and `/api/v1/*`?
- **20s Answer:** To cleanly separate public developer API contracts (`/v1/generations`, `/v1/usage`, `/v1/webhook_endpoints`) authenticated by API keys from internal dashboard UI endpoints (`/api/v1/*`) authenticated by user JWTs.
- **Code Ref:** `backend/src/app.ts` (lines 110–113), `docs/openapi.yaml`.

### Q19. Why does `GET /v1/generations/:id` return `404` instead of `403` when Account B requests Account A's generation?
- **20s Answer:** Returning `404` prevents ID enumeration—Account B cannot even confirm whether a given generation ID exists for another tenant.
- **Code Ref:** `backend/src/services/generationService.ts` (`findOne({ _id: generationId, accountId })`), `acceptance.test.ts` (Test 9).

### Q20. What does `GET /v1/generations/:id` do with audio URLs?
- **20s Answer:** Polling a succeeded job automatically refreshes a fresh 15-minute (900s) MinIO presigned URL without consuming parallel slots or billing extra credits.
- **Code Ref:** `backend/src/services/generationService.ts` (lines 180–183), `acceptance.test.ts` (Test 16).

---

## H. Authentication & Authorization

### Q21. How are user passwords stored?
- **20s Answer:** Hashed with `bcryptjs` using a cost factor of 12 (`bcrypt.hash(password, 12)`); plaintext passwords are never persisted or returned.
- **Code Ref:** `backend/src/services/authService.ts` (lines 55, 152, 235).

### Q22. How does your JWT authentication and token refresh work?
- **20s Answer:** Login issues a 15-minute access token and 7-day refresh token signed with separate secrets; the Axios response interceptor automatically refreshes expired access tokens and queues concurrent 401 requests.
- **Code Ref:** `backend/src/services/authService.ts`, `backend/src/middleware/auth.ts`, `frontend/src/services/api.ts`.

### Q23. Does email verification or team RBAC block actions right now?
- **20s Answer:** Honestly, `isEmailVerified` is tracked in `User` and verified via `EmailVerificationToken` (returning the raw token in API responses instead of sending emails), and `TeamMember` stores `owner`/`admin`/`member` roles, **but** dashboard routes don't yet enforce role-based middleware or email-verified gates—something I plan to add next.
- **Code Ref:** `backend/src/services/authService.ts`, `backend/src/routes/dashboard/index.ts`, `backend/src/controllers/dashboard/teamController.ts`.

---

## I. API Keys & Security

### Q24. How do you prevent API keys from leaking in the database or dashboard?
- **20s Answer:** Keys are generated with 24 random bytes (`sf_test_...` / `sf_live_...`), shown raw **strictly once** at creation/rotation, and stored in MongoDB only as a SHA-256 hash (`hashedSecret`) plus a short display prefix (`sf_live_xxxx...`).
- **Code Ref:** `backend/src/utils/crypto.ts`, `backend/src/services/apiKeyService.ts`, `acceptance.test.ts` (Test 1).

### Q25. Why use SHA-256 for API keys instead of bcrypt?
- **20s Answer:** Bcrypt intentionally takes 100–300ms per check, which adds huge latency to every API request and prevents fast indexed DB lookups, whereas SHA-256 is sub-millisecond and safe here because 24 random bytes (192 bits of entropy) cannot be brute-forced.
- **Code Ref:** `backend/src/middleware/apiKeyAuth.ts` (line 41), `DECISIONS.md`.

### Q26. How does zero-downtime key rotation work?
- **20s Answer:** Rotating a key marks the old key `'rotating'` with a `rotatesAt` deadline (default 24h) and issues a new key immediately; both work during the overlap window, and after `rotatesAt`, `apiKeyAuth` auto-revokes the old key on its next call.
- **Code Ref:** `backend/src/services/apiKeyService.ts` (`rotateApiKey`), `backend/src/middleware/apiKeyAuth.ts` (lines 54–60), `acceptance.test.ts` (Test 3).

### Q27. How do you prevent users from using live keys on the free Sandbox plan or using someone else's key?
- **20s Answer:** `apiKeyAuth` looks up the key's `hashedSecret`, attaches only the owning `apiKey.accountId` (`req.account`), checks `scopes`, and blocks `apiKey.mode === 'live'` when `plan.allowTestKeysOnly` is true (`403 live_mode_restricted`).
- **Code Ref:** `backend/src/middleware/apiKeyAuth.ts` (lines 67–97).

### Q28. How do you protect outbound webhooks against SSRF and replay attacks?
- **20s Answer:** Before sending HTTP POSTs, `validateWebhookUrl` checks protocol (`http`/`https`), blocks local hostnames, resolves DNS IPs, and rejects loopback/private/CGNAT/link-local/`169.254.169.254` ranges via `ipaddr.js`. Signatures embed `t=timestamp,v1=hmac` with a 300-second replay window and `crypto.timingSafeEqual`.
- **Code Ref:** `backend/src/utils/ssrf.ts`, `backend/src/services/webhookService.ts`, `acceptance.test.ts` (Tests 12 & 13).

---

## J & K. AI & Mathematical Music Generation

### Q29. Is SoundForge currently generating real AI music or using an algorithm?
- **20s Answer:** In default local mode (`MUSIC_PROVIDER=mock`), it uses **MockMusicProvider**, which mathematically synthesizes a valid 16-bit 44.1kHz mono PCM WAV sine wave (440 Hz tone, capped at 5s) directly in Node.js memory—not neural AI. A real external adapter (`ElevenLabsMusicProvider`) is built behind the same interface for when an ElevenLabs API key is enabled.
- **Code Ref:** `backend/src/providers/mockProvider.ts`, `backend/src/providers/elevenLabsProvider.ts`, `backend/src/providers/index.ts`.

### Q30. Does the current mathematical generator create melodies, chords, or prompt-based music?
- **20s Answer:** No—being completely honest, `MockMusicProvider.createSyntheticWav` creates a single fixed 440 Hz sine tone with exponential decay (`Math.sin(2 * Math.PI * 440 * t) * 0.3 * Math.exp(-t * 0.5)`) inside a binary RIFF/WAVE header, ignoring `prompt` and `instrumental` during synthesis so tests stay fast and deterministic.
- **Code Ref:** `backend/src/providers/mockProvider.ts` (lines 34–72).

### Q31. How would you switch SoundForge to ElevenLabs without rewriting the rest of the backend?
- **20s Answer:** Because workers call `getMusicProvider()`, setting `MUSIC_PROVIDER=elevenlabs` and `ELEVENLABS_API_KEY=...` in `.env` automatically injects `ElevenLabsMusicProvider`. *(With one real fix needed for durations >30s if using `/v1/sound-generation`, documented in Stage 4!)*
- **Code Ref:** `backend/src/providers/index.ts` (lines 8–20).

### Q32. What is the difference between your `createSyntheticWav` DSP code and a text-to-music neural model?
- **20s Answer:** `createSyntheticWav` computes raw waveform amplitudes directly from a closed-form sine formula without semantic understanding, whereas text-to-music AI models encode text prompts with transformers and generate multi-instrument audio tokens or spectrograms via diffusion/autoregressive decoding.
- **Code Ref:** `MUSIC_GENERATION_EXPLANATION.md`.

---

## L. Queue & Background Processing

### Q33. Why use BullMQ on top of Redis instead of calling the provider directly or using `setTimeout`?
- **20s Answer:** In-memory `setTimeout` jobs disappear if Node crashes or restarts; BullMQ persists jobs in Redis, gives deterministic deduplication via `jobId: generation._id.toString()`, supports retries with exponential backoff (`3` attempts, `2000ms`), and scales horizontally across workers (`concurrency: 5`).
- **Code Ref:** `backend/src/queues/generationQueue.ts`, `backend/src/workers/generationWorker.ts`.

### Q34. What happens if a worker crashes mid-generation?
- **20s Answer:** BullMQ detects stalled jobs via lock expiration and retries up to 3 times (`exponential` 2s backoff). If all attempts fail inside the worker `try/catch`, `CreditService.releaseGenerationReservation` marks the job `failed`, refunds reserved credits, frees the parallel slot, and fires a `generation.failed` webhook.
- **Deep Honest Caveat:** If the OS kills the process (`SIGKILL`) during `processJobDirectly` fallback (when Redis is down) or mid-job before BullMQ exhausts retries, a generation could stay `running` until BullMQ's stalled-job recovery runs or a reconciliation sweeper cleans up stale `running` records (a sweeper cron is a planned improvement).
- **Code Ref:** `backend/src/workers/generationWorker.ts` (lines 91–110).

### Q35. How do you handle cancellation of a queued or running job?
- **20s Answer:** `GenerationService.cancelGeneration` checks tenant ownership, rejects already-succeeded jobs, tries `queue.getJob(id)?.remove()` from BullMQ, and calls `releaseGenerationReservation(..., 'canceled')` to refund credits. The worker also checks `if (generation.status === 'canceled') return;` before starting.
- **Code Ref:** `backend/src/services/generationService.ts` (lines 232–272), `backend/src/workers/generationWorker.ts` (line 27).

---

## M. Usage Tracking & Billing

### Q36. How are generation credits calculated?
- **20s Answer:** `durationUnits = Math.ceil(durationSec / 60)`, multiplied by license tier (`royalty_free: 1`, `sync: 6`, `full_ownership: 14`). So 61 seconds under `sync` costs `2 * 6 = 12` credits.
- **Code Ref:** `backend/src/utils/creditCalculator.ts`.

### Q37. How do you handle concurrent requests (e.g., 20 simultaneous requests on Starter, or 10 requests with 5 credits left)?
- **20s Answer:** `CreditService.reserveCreditsAndSlot` serializes requests per `accountId` using an in-process `AccountMutex` plus Redis `SET lock:account:{id} ... NX PX 8000` with a safe Lua release script. Inside the lock, it checks active jobs vs `parallelLimit` (3 on Starter) and ledger balance vs `monthlyAllowance`.
- **Code Ref:** `backend/src/services/creditService.ts`, `backend/src/tests/acceptance.test.ts` (Tests 4 & 5).

### Q38. How do you prevent duplicate billing when a client retries a failed network call?
- **20s Answer:** Clients send an `Idempotency-Key` header. `idempotencyMiddleware` canonicalizes and SHA-256 hashes the request body, storing an `IdempotencyRecord` with a unique `{ accountId, idempotencyKey }` index. Identical retries return the cached response (`Idempotent-Replay: true`) without creating a second job; mismatched bodies return `409`.
- **Code Ref:** `backend/src/middleware/idempotency.ts`, `backend/src/tests/acceptance.test.ts` (Tests 6 & 7).

### Q39. What happens if a Growth user consumes 1,500 credits and downgrades to Starter (200 allowance)?
- **20s Answer:** Historical `UsageLedger` entries are preserved (1,500 consumed), `PlanService.changeAccountPlan` returns a downgrade notice, and new generation requests are blocked (`429 insufficient_credits`) until the next monthly UTC period (`YYYY-MM`).
- **Code Ref:** `backend/src/services/planService.ts` (lines 82–107), `acceptance.test.ts` (Test 14).

### Q40. How does overage billing work?
- **20s Answer:** `GROWTH` sets `overageAllowed: true`. Users on Growth can toggle `account.overageEnabled` via `POST /api/v1/plans/overage`, letting `CreditService` allow requests past `monthlyAllowance` while still recording charges in `UsageLedger`. (`STARTER`/`SANDBOX` return `422` if they try to enable it.)
- **Code Ref:** `backend/src/controllers/dashboard/planController.ts`, `backend/src/services/creditService.ts` (line 215).

---

## N. Error Handling

### Q41. How are errors structured across the API?
- **20s Answer:** All errors serialize to `{ error: { type, code, message, request_id, param } }` via `AppError` and `errorHandler.ts`, preventing raw stack traces from leaking in HTTP responses.
- **Code Ref:** `backend/src/utils/errors.ts`, `backend/src/middleware/errorHandler.ts`.

### Q42. What happens if the provider fails during worker execution?
- **20s Answer:** The worker catches the exception, calls `CreditService.releaseGenerationReservation(id, 'failed', errorDetails)` to refund credits and release the parallel slot, triggers `generation.failed` webhooks, and rethrows so BullMQ logs/handles job failure.
- **Code Ref:** `backend/src/workers/generationWorker.ts` (lines 91–110).

---

## O. Testing

### Q43. What tests exist in the repository and how do they run?
- **20s Answer:** Backend uses Vitest + Supertest + `mongodb-memory-server` + `ioredis-mock` across 3 suites (`acceptance.test.ts` with 16 scenarios, `auth.test.ts` with 6 tests, `creditCalculator.test.ts` with 4 tests = 26 backend tests) plus `frontend/src/App.test.ts` (2 tests).
- **Code Ref:** `backend/src/tests/`, `backend/vitest.config.ts`, `frontend/src/App.test.ts`.
- **Honest Note on Running Tests:** In this workspace's restricted terminal sandbox, `creditCalculator.test.ts` (4/4) and `App.test.ts` (2/2) run directly, whereas `MongoMemoryServer`-backed tests require unsandboxed local daemon execution.

### Q44. Why did you configure `fileParallelism: false` in `backend/vitest.config.ts`?
- **20s Answer:** Running multiple Vitest files concurrently spins up competing `MongoMemoryServer` instances that contend for memory and startup time, so serializing test files (`fileParallelism: false` + 60s timeouts) keeps concurrency tests deterministic.
- **Code Ref:** `backend/vitest.config.ts`, `AI_USAGE.md`.

---

## P. Docker & Deployment

### Q45. Explain your `docker-compose.yml` architecture.
- **20s Answer:** It orchestrates 5 services (`mongodb` with replica set `rs0`, `redis:7-alpine`, `cgr.dev/chainguard/minio`, `backend`, `worker`, and `frontend` via Nginx) on a shared bridge network with persistent volumes.
- **Honest Fix History:** We replaced `minio/minio` on Docker Hub/Quay with `cgr.dev/chainguard/minio:latest` after MinIO restricted anonymous public pulls, relying on `ensureBucketExists()` in backend code instead of an `mc` init container.
- **Code Ref:** `docker-compose.yml`, `backend/src/config/minio.ts`, `DEPLOYMENT.md`.

### Q46. How does your local setup work vs. your cloud deployment plan?
- **20s Answer:** Locally we use Docker Redis + MinIO (with MongoDB Atlas or local Mongo) and `MUSIC_PROVIDER=mock`; `DEPLOYMENT.md` documents deploying frontend to Vercel, backend + worker to Render, MongoDB Atlas, Upstash Redis (`REDIS_URL`), and S3/R2 storage.
- **Code Ref:** `LOCAL_SETUP.md`, `DEPLOYMENT.md`, `backend/src/config/env.ts`.

---

## Q. Scalability & Performance

### Q47. How would you scale SoundForge to 10,000+ concurrent users?
- **20s Answer:** Run stateless Express API pods behind a load balancer, disable the embedded worker in `index.ts` so separate BullMQ worker pods autoscale on Redis queue depth, move idempotency cache hot-reads to Redis, enforce daily rate limits, and put MinIO/R2 behind a CDN.
- **Deep Honest Analysis:** Currently `AccountMutex` + `Redis SET NX` serializes *per account*, so 10,000 different tenants stay completely parallel! The real bottleneck at scale would be `UsageLedger.aggregate` scanning thousands of rows per month—we'd maintain a rolling monthly summary document or cached Redis balance synchronized atomically, plus MongoDB transactions.
- **Code Ref:** `backend/src/services/creditService.ts`, `backend/src/index.ts`.

### Q48. Why isn't `AccountMutex` alone enough across multiple backend containers?
- **20s Answer:** `AccountMutex` lives inside one Node process's heap (`localMutexes` Map). Across 3 Render/Kubernetes replicas, two simultaneous requests for the same account would hit different Node heaps—that's why `CreditService` pairs it with a Redis distributed lock (`SET lock:account:{id} ... PX 8000 NX`).
- **Code Ref:** `backend/src/services/creditService.ts` (lines 30–61).
- **Honest Caveat:** Notice in lines 53–58 that if Redis `SET ... NX` returns `null` (another container holds the lock), the current implementation does not retry/spin-wait on Redis—it falls through with `redisLocked = false`! Adding a short backoff retry loop (Redlock-style spin) is a great production improvement to mention honestly.

---

## R. Challenges & Debugging

### Q49. What was the hardest bug you debugged while building SoundForge?
- **20s Answer:** Three real issues: (1) BullMQ hanging indefinitely in unit tests when paired with `ioredis-mock`, (2) Mongoose `Document.model` method clashing with our `model: string` field in TypeScript, and (3) jobs staying stuck in `queued` locally because `worker.ts` wasn't running alongside `npm run dev`.
- **Deep Answer:** We solved (1) by gating BullMQ behind `NODE_ENV !== 'test'` with `processJobDirectly()` fallback, (2) with `Omit<Document, 'model'>` in `Generation.ts`, and (3) by calling `createGenerationWorker()` inside `backend/src/index.ts` (commit `76565b2`).
- **Code Ref:** `AI_USAGE.md`, `backend/src/models/Generation.ts`, `backend/src/index.ts`.

### Q50. Why did your Docker MinIO pull fail initially and how did you fix it?
- **20s Answer:** MinIO restricted anonymous pulls for `minio/minio` on Docker Hub and `quay.io/minio/mc`, returning `401 Unauthorized`. We switched `docker-compose.yml` to `cgr.dev/chainguard/minio:latest` and relied on our backend's `ensureBucketExists()` startup check.
- **Code Ref:** `docker-compose.yml`, `backend/src/config/minio.ts`.

---

## S. Future Improvements

### Q51. What would you improve if you had another week?
- **20s Answer:** (1) Enforce `requestsPerDay` in `rateLimiter.ts`, (2) add a BullMQ retry queue for failed webhook deliveries + egress IP pinning against DNS rebinding, (3) swap `MockMusicProvider` to an asynchronous real music generation adapter (supporting >30s tracks), (4) wire Resend email delivery and RBAC role guards, and (5) fix dashboard rough edges (`/docs` link port, live Overview chart, authenticated password change).
- **Code Ref:** `SECURITY_AND_LIMITATIONS.md`.

### Q52. What happens if `Idempotency-Key` is reused after a `POST /v1/generations` call throws an error before completion?
- **20s Answer:** Right now, `idempotencyMiddleware` creates the `IdempotencyRecord` in `'processing'` state, and `DeveloperGenerationController.create` only updates it to `'completed'` after `createGeneration` succeeds. If `createGeneration` throws (e.g. `400` or `429`), the `'processing'` record stays for up to 24h TTL unless cleaned up on error! Fixing that via cleanup on `catch` is a smart edge-case improvement.
- **Code Ref:** `backend/src/middleware/idempotency.ts`, `backend/src/controllers/developerGenerationController.ts` (lines 70–88).

### Q53. What happens if `StorageService.uploadAudio` fails when MinIO is offline?
- **20s Answer:** Currently (changed for local resiliency), `uploadAudio` catches the MinIO error, logs a warning, and returns `{ storageKey, bucket }` anyway—so the generation still marks `succeeded` even though the `.wav` object wasn't uploaded. In strict production, `uploadAudio` should rethrow so the worker fails cleanly and refunds credits.
- **Code Ref:** `backend/src/services/storageService.ts` (lines 35–38).
