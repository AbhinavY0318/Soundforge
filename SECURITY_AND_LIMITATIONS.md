# SoundForge — Security, Reliability & Scalability Audit

> **Honest engineering review** inspecting every control directly in `d:\Soundforge`.

---

## 1. Comprehensive 20-Point Audit Matrix

| # | Area | Classification | Code Evidence & Details |
| :--- | :--- | :--- | :--- |
| 1 | **Password hashing** | **Implemented correctly** | `bcryptjs` cost factor `12` in `AuthService.register` & `resetPassword` (`authService.ts`); compared with `bcrypt.compare` on login. |
| 2 | **JWT validation** | **Implemented but needs improvement** | Access (`15m`) & refresh (`7d`) tokens use separate secrets (`authService.ts`, `auth.ts`). Improvement: no Redis `jti` blocklist on logout/password reset; refresh does not verify user active status/token version; `AuthContext` stores tokens in `localStorage` (XSS-accessible vs `HttpOnly` cookies). |
| 3 | **Authorization checks** | **Partially implemented** | API keys enforce `scopes` (`generations:write` / `generations:read`) & block `live` keys on `SANDBOX` (`apiKeyAuth.ts`). However, `TeamMember` RBAC roles (`owner`, `admin`, `member`) are **not** enforced via middleware on dashboard endpoints, and `isEmailVerified` does not gate actions. |
| 4 | **API key hashing** | **Implemented correctly** | Raw keys use 24 random bytes (`crypto.randomBytes(24)`), stored only as SHA-256 (`hashedSecret` unique index in `ApiKey.ts`). |
| 5 | **API key exposure** | **Implemented correctly** | Raw `secret` returned strictly once on creation/rotation (`apiKeyController.ts`); `ApiKeyService.listAccountKeys` uses `.select('-hashedSecret')` returning only `keyPrefix` (`sf_live_xxxxxxxx...`). Seed script (`seed.ts`) logs demo keys in dev seeding output only. |
| 6 | **Tenant isolation** | **Implemented correctly** | All queries scope by `accountId: account._id` (`GenerationService`, `ApiKeyService`, `DeveloperWebhookController`, `DashboardUsageController`); cross-tenant lookup returns `404` (`acceptance.test.ts` Test 9). |
| 7 | **Input validation** | **Implemented correctly** | Zod schemas validate generation, auth, API key, plan, team, and webhook payloads; `errorHandler.ts` maps `ZodError` cleanly to `400 validation_error`. (`validate.ts` helper exists, though controllers call `schema.parse(req.body)` directly.) |
| 8 | **Rate limiting** | **Partially implemented** | `rateLimiter.ts` enforces `plan.requestsPerHour` on `/v1/*` routes using Redis `MULTI INCR/EXPIRE` (fixed 1h window, with in-memory fallback) and sets `X-RateLimit-*` + `Retry-After`. **Gaps:** `requestsPerDay` is never enforced; dashboard `/api/v1/*` and `/auth/*` routes have no rate limiter. |
| 9 | **Credit reservation** | **Implemented correctly** | `CreditService.reserveCreditsAndSlot` atomically checks `allowedLicenses`, `parallelLimit`, and `UsageLedger` balance before writing `Generation` (`queued`) and `UsageLedger` (`reservation`), settling (`charge`) or refunding (`refund`) afterward. |
| 10 | **Duplicate requests** | **Implemented but needs improvement** | Canonical JSON SHA-256 hashing + unique compound index `{ accountId, idempotencyKey }` handles replay (`Idempotent-Replay: true`) and payload mismatch (`409`). **Gap:** Applied only to `POST /v1/generations` (not dashboard `/api/v1/generations`), and if `createGeneration` throws (e.g., `429`), the `'processing'` `IdempotencyRecord` is left behind for 24h instead of cleaned up. |
| 11 | **Idempotency** | **Implemented but needs improvement** | Same as #10 (`idempotency.ts`). Works across Tests 6 & 7; needs cleanup hook on downstream controller errors. |
| 12 | **Concurrent generation requests** | **Implemented but needs improvement** | Single-node concurrency is rock-solid (`AccountMutex` + Redis `SET NX PX`). **Multi-node gap:** In `CreditService.acquireAccountLock`, if Redis `SET NX` fails to acquire (because another server owns the lock), it does **not** retry/wait—it continues with `redisLocked = false`! |
| 13 | **Worker failures** | **Implemented but needs improvement** | Worker `try/catch` refunds credits (`releaseGenerationReservation`) and triggers `generation.failed` webhooks. **Gap:** If the process crashes with `SIGKILL` during `processJobDirectly` fallback or mid-attempt exhaustion, no periodic stale-job reaper resets orphaned `'running'` jobs. Also `generationWorker.ts` does not race provider calls against `MOCK_PROVIDER_TIMEOUT_MS`. |
| 14 | **Job retries** | **Implemented correctly** | `generationQueue.ts` configures `attempts: 3` with exponential backoff (`delay: 2000ms`), `removeOnComplete` (24h), and `removeOnFail` (7d). |
| 15 | **Webhook signature validation** | **Implemented correctly** | `WebhookService` generates `SoundForge-Signature: t={ts},v1={hmac}` (`HMAC-SHA256(secret, ts + '.' + json)`), verifies 300s timestamp tolerance, and compares via `crypto.timingSafeEqual` (`secureCompare`). |
| 16 | **Webhook retry behavior** | **Partially implemented** | `WebhookDelivery` tracks `attempt` and `maxRetries: 5`, and manual retries work (`retryDelivery` via `/retry`). **Missing:** Automatic background retry worker/cron on `nextRetryAt` is not implemented (Test 11 calls `retryDelivery` directly). |
| 17 | **Storage access permissions** | **Implemented but needs improvement** | Keys are isolated by `accounts/{accountId}/generations/{generationId}.{ext}` with 900s presigned GET URLs. **Improvements:** `StorageService.uploadAudio` catches MinIO failures with a warning instead of failing the job, and `getSignedAudioUrl` falls back to an unsigned public URL on presign failure. |
| 18 | **Secret management** | **Implemented but needs improvement** | `.env` is gitignored; `.env.example` holds placeholders; `env.ts` validates config. **Improvements:** `env.ts` and `docker-compose.yml` provide hardcoded default JWT secrets—safe for local dev, must require non-default secrets in `NODE_ENV === 'production'`. Also `WebhookEndpoint.signingSecret` is stored in plaintext in MongoDB (needed to compute HMACs, though ideally envelope-encrypted at rest). |
| 19 | **Error responses** | **Implemented correctly** | Centralized `errorHandler.ts` maps `AppError`, `ZodError`, and unhandled 500s cleanly into Stripe-style JSON with `request_id` and hides stack traces from clients. |
| 20 | **Logging of sensitive data** | **Implemented but needs improvement** | `logger.ts` emits structured JSON; API keys/passwords/JWTs are not logged by controllers. **Gap:** `seed.ts` logs raw seeded API key secrets (`logger.info('Seeded demo account...', { testKey, liveKey })`), and `morgan` logs URLs (no headers, which is good, though error objects should be scrubbed carefully). |

---

## 2. Top 10 Technical Weaknesses an Interviewer Might Spot (And How to Answer Honestly)

1. **Redis distributed lock doesn't wait on contention across multiple nodes (`creditService.ts:53-58`):**
   - *Weakness:* `redis.set(lockKey, token, 'PX', timeoutMs, 'NX')` attempts once; if Redis already has a lock from another server, `redisLocked` stays `false` and it proceeds without waiting!
   - *How to explain honestly:* "Inside one Node process, `AccountMutex` serializes requests 100%, which is why our 20-request concurrency test passes. For multi-pod horizontal scaling, I need to add a brief exponential-backoff spin-wait loop around `redis.set(... NX)` (or Redlock) so Server B waits for Server A's Redis lock rather than falling through."

2. **`MockMusicProvider` is a fixed 440 Hz tone, not AI or complex music synthesis (`mockProvider.ts:34-72`):**
   - *Weakness:* Generates a 5-second max 440 Hz sine tone ignoring prompt/duration.
   - *How to explain honestly:* "I intentionally kept the mock provider lightweight and deterministic so acceptance tests finish cleanly without external API cost, while isolating the provider contract in `MusicProvider` so ElevenLabs or another model plugs straight in."

3. **`IdempotencyRecord` left in `'processing'` if controller throws (`idempotency.ts` + `developerGenerationController.ts`):**
   - *Weakness:* If `createGeneration` fails validation or credit checks, the `'processing'` record isn't rolled back.
   - *How to explain honestly:* "Right now idempotency marks `'completed'` on success, so an early error leaves `'processing'` until the 24h TTL expires. In production, I would delete or clear failed non-5xx `IdempotencyRecord`s in a `catch` block so clients can fix their payload and retry cleanly."

4. **`requestsPerDay` and auth-endpoint rate limiting aren't enforced (`rateLimiter.ts`):**
   - *Weakness:* Only `requestsPerHour` on `/v1/*` is checked; `requestsPerDay` is unused and `/api/v1/auth/login` lacks brute-force throttling.
   - *How to explain honestly:* "The `Plan` model already carries `requestsPerDay`, and adding a second Redis `MULTI INCR` key for `ratelimit:day:...` plus `express-rate-limit` on `/auth/*` is straightforward—I prioritized the hourly API key limiter first."

5. **Webhook auto-retries aren't scheduled (`webhookService.ts`):**
   - *Weakness:* `WebhookDelivery` stores `maxRetries: 5` and `nextRetryAt`, but only manual retries via `POST .../retry` exist.
   - *How to explain honestly:* "Webhook dispatch logs every delivery attempt and exposes a manual retry endpoint used in Test 11. Next step is pushing failed deliveries onto a BullMQ `webhook-retries` queue with exponential backoff."

6. **Cross-node DNS rebinding edge case in SSRF (`ssrf.ts`):**
   - *Weakness:* `validateWebhookUrl` calls `dns.lookup` before `axios.post`, which theoretically leaves a tiny TOCTOU window if an attacker's DNS returns a public IP on lookup and `127.0.0.1` milliseconds later during Axios's TCP dial.
   - *How to explain honestly:* "We documented this exact nuance in `SECURITY.md` Section 8. For strict zero-trust production, I would pin the validated IP using a custom Node `http.Agent` `lookup` callback so Axios dials the exact IP that passed `ipaddr.js`."

7. **RBAC roles (`owner`/`admin`/`member`) and email verification gates aren't enforced on routes (`routes/dashboard/index.ts`, `authService.ts`):**
   - *Weakness:* Any logged-in team member can hit key/plan/team routes, and `register`/`forgotPassword` return raw tokens in JSON rather than sending emails via Resend/SMTP.
   - *How to explain honestly:* "Token hashing, TTL schemas, and team roles are modeled in MongoDB, and returning raw tokens enabled zero-config local/CI onboarding. In production, I'd add a `requireRole(['owner', 'admin'])` middleware and wire the Resend SDK under `EMAIL_SERVICE_PROVIDER=resend`."

8. **`StorageService.uploadAudio` catches upload errors silently (`storageService.ts:35-38`):**
   - *Weakness:* If MinIO is unreachable, the warning is logged and the job still succeeds with an unplayable URL.
   - *How to explain honestly:* "That catch was added as a local resiliency fallback, but in strict production it should rethrow so the worker marks the job `failed` and refunds credits instead of charging for missing audio."

9. **Dual worker registration when running `docker-compose up` (`index.ts` + `worker.ts`):**
   - *Weakness:* Both `index.ts` (API) and `worker.ts` call `createGenerationWorker()`.
   - *How to explain honestly:* "Embedding `createGenerationWorker()` in `index.ts` made single-command local demos reliable. In multi-container Docker/Render production, I'd gate it behind `ENABLE_EMBEDDED_WORKER=true` so API servers handle HTTP only and dedicated workers handle queues."

10. **Dashboard UX rough edges (`DocsPage.tsx`, `SettingsPage.tsx`, `OverviewPage.tsx`):**
    - *Weakness:* `DocsPage` links to `/docs` (port 5173 instead of backend port 4000), `SettingsPage` password update submits a placeholder token (`'user_authenticated_update'`) that fails validation, and `OverviewPage` uses static Mon–Sat chart numbers.
    - *How to explain honestly:* "Those are UI polish/wiring bugs in secondary views; the core Studio, API Keys, Usage & Plans, and Webhooks pages all talk to real backend endpoints."
