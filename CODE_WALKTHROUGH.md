# SoundForge — File-by-File Code Walkthrough

> Every symbol, input, output, caller, and snippet below is verified against the actual source files in `d:\Soundforge`.

---

## 1. Backend Entry Points & Configuration

### [`backend/src/index.ts`](file:///d:/Soundforge/backend/src/index.ts)
- **Purpose:** Primary backend startup entry point (`npm run dev` / `node dist/index.js`). Connects MongoDB, seeds plans, creates the MinIO bucket, starts an **in-process BullMQ worker**, boots Express on `env.PORT` (4000), and handles `SIGTERM`/`SIGINT` graceful shutdown.
- **Important Functions:** `startServer()`, `gracefulShutdown(signal)`
- **Dependencies:** `app.ts`, `config/env.ts`, `config/database.ts`, `PlanService`, `config/minio.ts`, `createGenerationWorker`
- **If removed:** The Express HTTP server would never start.
- **Likely Question:** *"Why did you call `createGenerationWorker()` inside `index.ts` if `worker.ts` also exists?"*
  - **Answer:** So local demos run in one backend terminal (`npm run dev`), while `worker.ts` (`start:worker` in `docker-compose.yml`) still allows running dedicated worker containers separately.

### [`backend/src/worker.ts`](file:///d:/Soundforge/backend/src/worker.ts)
- **Purpose:** Standalone worker process entry point (`npm run dev:worker` / `npm run start:worker`). Connects MongoDB + MinIO and registers `createGenerationWorker()`.
- **If removed:** `docker-compose.yml`'s `worker` service (`npm run start:worker`) would crash on startup.

### [`backend/src/app.ts`](file:///d:/Soundforge/backend/src/app.ts)
- **Purpose:** Express application factory (`createApp()`). Separated from `index.ts` so Supertest integration tests can import `createApp()` without binding a real TCP port or starting a live worker.
- **Middleware pipeline order:** `helmet` -> `cors` -> `requestIdMiddleware` -> `morgan` (skipped in `test`) -> `express.json({ limit: '10mb' })` -> `/health` & `/healthz` -> Swagger UI (`/docs`, `/api-docs`) -> `/v1` (`developerRouter`) & `/api/v1` (`dashboardRouter`) -> 404 handler -> `errorHandler`.
- **Called by:** `backend/src/index.ts`, `backend/src/tests/helpers.ts`

### [`backend/src/config/env.ts`](file:///d:/Soundforge/backend/src/config/env.ts)
- **Purpose:** Loads `.env` (root then backend) and parses all environment variables with Zod (`envSchema.parse(process.env)`), failing fast at boot if types are invalid.
- **Key defaults:** `PORT=4000`, `MUSIC_PROVIDER='mock'`, `EMAIL_SERVICE_PROVIDER='mock'`, `MOCK_PROVIDER_LATENCY_MS=1500`.

### [`backend/src/config/redis.ts`](file:///d:/Soundforge/backend/src/config/redis.ts)
- **Purpose:** Singleton `ioredis` connection (`getRedisClient()`, `closeRedis()`). Automatically switches to `ioredis-mock` when `NODE_ENV === 'test'`, supports either `REDIS_URL` (e.g., Upstash `rediss://`) or `REDIS_HOST`/`REDIS_PORT`/`REDIS_PASSWORD`, and sets `maxRetriesPerRequest: null` (required by BullMQ).

### [`backend/src/config/minio.ts`](file:///d:/Soundforge/backend/src/config/minio.ts)
- **Purpose:** Singleton MinIO SDK client (`getMinioClient()`) and `ensureBucketExists()` which checks `bucketExists(env.MINIO_BUCKET_NAME)` and creates it if missing (catching errors as warnings if MinIO is still booting).

---

## 2. API Routes & Middleware

### [`backend/src/routes/developer/index.ts`](file:///d:/Soundforge/backend/src/routes/developer/index.ts)
- **Purpose:** Public Developer REST API (`/v1/*`).
- **Key Routes:**
  - `POST /v1/generations`: `apiKeyAuth('generations:write')` -> `rateLimiter()` -> `idempotencyMiddleware()` -> `DeveloperGenerationController.create`
  - `GET /v1/generations`, `GET /v1/generations/:id`: `apiKeyAuth('generations:read')` -> `rateLimiter()`
  - `POST /v1/generations/:id/cancel`: `apiKeyAuth('generations:write')` -> `rateLimiter()`
  - `GET /v1/usage`: `apiKeyAuth('generations:read')` -> `rateLimiter()`
  - `/v1/webhook_endpoints*` & `/v1/webhook_deliveries*`: `apiKeyAuth()` -> `rateLimiter()`

### [`backend/src/routes/dashboard/index.ts`](file:///d:/Soundforge/backend/src/routes/dashboard/index.ts)
- **Purpose:** Web Console API (`/api/v1/*`).
- **Key Groups:** `/auth/*` (public except `/auth/me`), `/api-keys*`, `/generations*`, `/usage`, `/plans*`, `/webhooks*`, `/team*` (all protected by `dashboardAuth`).

### [`backend/src/middleware/apiKeyAuth.ts`](file:///d:/Soundforge/backend/src/middleware/apiKeyAuth.ts)
- **Purpose:** Authenticates developer API keys from `Authorization: Bearer sf_...` or `X-API-Key`.
- **Flow:** Checks prefix (`sf_test_` or `sf_live_`) -> `hashSha256(rawKey)` -> `ApiKey.findOne({ hashedSecret })` -> enforces `revoked`, `rotating` (`rotatesAt` auto-revocation), `expiresAt`, `requiredScope`, active `Account`, and blocks `live` keys on `SANDBOX` plans (`403 live_mode_restricted`). Attaches `req.apiKey`, `req.account`, `req.plan`.

### [`backend/src/middleware/auth.ts`](file:///d:/Soundforge/backend/src/middleware/auth.ts)
- **Purpose:** `dashboardAuth` verifies JWT access token (`env.JWT_ACCESS_SECRET`), loads `User`, `Account`, and `Plan`, attaching `req.user`, `req.account`, `req.plan`, `req.authPayload`.

### [`backend/src/middleware/idempotency.ts`](file:///d:/Soundforge/backend/src/middleware/idempotency.ts)
- **Purpose:** Deduplicates `POST /v1/generations` requests carrying an `Idempotency-Key` header.
- **Important Functions:** `canonicalizeJson(obj)` (recursive key sorting so `{a:1,b:2}` and `{b:2,a:1}` produce the same hash), `idempotencyMiddleware()`.
- **Behavior:** Inserts `IdempotencyRecord` (`status: 'processing'`, 24h TTL). If duplicate key + different `requestHash` -> `409 idempotency_conflict`. If `completed` -> sets `Idempotent-Replay: true` and returns cached JSON. If `processing` -> polls up to 3 seconds (15 × 200ms) or throws `409`.

### [`backend/src/middleware/rateLimiter.ts`](file:///d:/Soundforge/backend/src/middleware/rateLimiter.ts)
- **Purpose:** Enforces `plan.requestsPerHour` per account using Redis `MULTI INCR + EXPIRE` on fixed hourly keys (`ratelimit:hour:{accountId}:{hourBucket}`), with an in-memory `Map` fallback if Redis is not ready. Sets `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, and `Retry-After` on `429`.

### [`backend/src/middleware/errorHandler.ts`](file:///d:/Soundforge/backend/src/middleware/errorHandler.ts) & [`backend/src/utils/errors.ts`](file:///d:/Soundforge/backend/src/utils/errors.ts)
- **Purpose:** Standardizes all errors into `{ error: { type, code, message, request_id, param } }` for `AppError` (via `Errors.*` factory), `ZodError` (400), and unexpected exceptions (500 without leaking stack traces to clients).

---

## 3. Core Services, Providers & Workers

### [`backend/src/services/creditService.ts`](file:///d:/Soundforge/backend/src/services/creditService.ts)
- **Purpose:** Enforces parallel job limits, license permissions, and atomic credit reservations/charges/refunds.
- **Important Classes/Methods:**
  - `AccountMutex` + `acquireAccountLock(accountId)`: Combines intra-process promise-chain mutex with Redis `SET lock:account:{id} {token} PX 8000 NX` and Lua atomic unlock.
  - `getCurrentPeriodUsage(accountId, periodMonth)`: MongoDB aggregation on `UsageLedger` computing `charged + Math.max(0, reserved - refunded) + adjustments`.
  - `reserveCreditsAndSlot(params)`: Inside lock, checks `plan.allowedLicenses`, `Generation.countDocuments({ status: { $in: ['queued', 'running'] } }) < plan.parallelLimit`, and credit balance (supporting `plan.overageAllowed && account.overageEnabled`), then creates `Generation` (`queued`) + `UsageLedger` (`reservation`).
  - `settleGenerationSuccess(generationId)`: Marks `Generation` `succeeded` and writes `UsageLedger` (`charge`).
  - `releaseGenerationReservation(generationId, reasonStatus, errorDetails)`: Marks `failed`/`canceled` and writes `UsageLedger` (`refund`).

### [`backend/src/services/generationService.ts`](file:///d:/Soundforge/backend/src/services/generationService.ts)
- **Purpose:** Orchestrates generation creation, BullMQ dispatch (with direct fallback `processJobDirectly` if Redis queue fails), tenant-isolated reads (`findOne({ _id, accountId })` with signed URL refresh), list pagination, and job cancellation.

### [`backend/src/queues/generationQueue.ts`](file:///d:/Soundforge/backend/src/queues/generationQueue.ts) & [`backend/src/workers/generationWorker.ts`](file:///d:/Soundforge/backend/src/workers/generationWorker.ts)
- **Purpose:** BullMQ queue `'generation-jobs'` (3 attempts, 2s exponential backoff) and worker (`concurrency: 5`).
- **Worker Pipeline:** `queued` -> check if `canceled` -> mark `running` (`progress: 10`) -> `getMusicProvider().generateMusic(...)` -> `progress: 75` -> `StorageService.uploadAudio(...)` -> `StorageService.getSignedAudioUrl(..., 900)` -> `progress: 100` -> `CreditService.settleGenerationSuccess` -> `WebhookService.triggerAccountWebhooks(..., 'generation.succeeded')`. On catch: `releaseGenerationReservation(..., 'failed')` + `'generation.failed'` webhook.

### [`backend/src/providers/`](file:///d:/Soundforge/backend/src/providers/index.ts)
- [`types.ts`](file:///d:/Soundforge/backend/src/providers/types.ts): `MusicProvider` interface (`name`, `defaultModel`, `generateMusic`, optional `cancelGeneration`).
- [`index.ts`](file:///d:/Soundforge/backend/src/providers/index.ts): Singleton factory returning `ElevenLabsMusicProvider` if `MUSIC_PROVIDER === 'elevenlabs' && ELEVENLABS_API_KEY`, else `MockMusicProvider`.
- [`mockProvider.ts`](file:///d:/Soundforge/backend/src/providers/mockProvider.ts): `createSyntheticWav(durationSec)` synthesizes a 440 Hz decaying sine wave PCM WAV buffer (capped at 5 seconds) after optional simulated latency/failure rate.
- [`elevenLabsProvider.ts`](file:///d:/Soundforge/backend/src/providers/elevenLabsProvider.ts): Calls `POST https://api.elevenlabs.io/v1/sound-generation` with `xi-api-key` and `responseType: 'arraybuffer'`.

### [`backend/src/services/storageService.ts`](file:///d:/Soundforge/backend/src/services/storageService.ts)
- **Purpose:** Persists audio under `accounts/{accountId}/generations/{generationId}.{ext}` in MinIO and generates 900s presigned GET URLs (returning synthetic URLs in `NODE_ENV === 'test'`).
- **Caveat:** Catches upload errors with a warning and returns `{ storageKey, bucket }` rather than failing the generation.

### [`backend/src/services/webhookService.ts`](file:///d:/Soundforge/backend/src/services/webhookService.ts) & [`backend/src/utils/ssrf.ts`](file:///d:/Soundforge/backend/src/utils/ssrf.ts)
- **Purpose:** Dispatches `generation.succeeded` / `generation.failed` webhooks with `SoundForge-Signature: t={ts},v1={hmac}`, records `WebhookDelivery` logs, validates replay windows (`verifySignature`, 300s), supports manual `retryDelivery`, and runs SSRF validation (`validateWebhookUrl` blocking non-http/https, localhost/`.local`/`.internal`, and private/link-local/loopback/CGNAT/metadata IPs via `dns.lookup` + `ipaddr.js`).

### [`backend/src/services/apiKeyService.ts`](file:///d:/Soundforge/backend/src/services/apiKeyService.ts), [`authService.ts`](file:///d:/Soundforge/backend/src/services/authService.ts), [`planService.ts`](file:///d:/Soundforge/backend/src/services/planService.ts)
- **Purpose:** Key creation/revocation/rotation (`overlapHours`), bcrypt auth + JWT pair issuance + verification/reset tokens, and plan seeding (`SANDBOX`, `STARTER`, `GROWTH`) + downgrade over-allowance policy.

---

## 4. Database Models (`backend/src/models/`)

| Model | Purpose | Key Indexes / Fields |
| :--- | :--- | :--- |
| [`User.ts`](file:///d:/Soundforge/backend/src/models/User.ts) | Dashboard user identity | `email` (unique), `passwordHash`, `isEmailVerified`, `currentAccountId` |
| [`Account.ts`](file:///d:/Soundforge/backend/src/models/Account.ts) | Tenant workspace | `ownerId`, `planId`, `overageEnabled`, `status` |
| [`Plan.ts`](file:///d:/Soundforge/backend/src/models/Plan.ts) | Tier rules | `name` (`SANDBOX`/`STARTER`/`GROWTH`), `monthlyAllowance`, `parallelLimit`, `requestsPerHour`, `requestsPerDay`, `allowedLicenses`, `allowTestKeysOnly`, `overageAllowed` |
| [`ApiKey.ts`](file:///d:/Soundforge/backend/src/models/ApiKey.ts) | Hashed API keys | `hashedSecret` (unique), `keyPrefix`, `mode`, `scopes`, `status`, `rotatesAt`, `{ accountId, status }` |
| [`Generation.ts`](file:///d:/Soundforge/backend/src/models/Generation.ts) | Track generation job | `status`, `creditsReserved`, `creditsCharged`, `storageKey`, `audioUrl`, `{ accountId, status }`, `{ accountId, createdAt: -1 }` |
| [`UsageLedger.ts`](file:///d:/Soundforge/backend/src/models/UsageLedger.ts) | Immutable credit ledger | `eventType` (`reservation`/`charge`/`refund`/`adjustment`), `periodMonth`, `{ accountId, periodMonth, eventType }` |
| [`IdempotencyRecord.ts`](file:///d:/Soundforge/backend/src/models/IdempotencyRecord.ts) | Duplicate request guard | Unique `{ accountId, idempotencyKey }`, `requestHash`, TTL `expiresAt` (`expires: 0`) |
| [`WebhookEndpoint.ts`](file:///d:/Soundforge/backend/src/models/WebhookEndpoint.ts) | Registered URLs | `accountId`, `url`, `signingSecret`, `events`, `active` |
| [`WebhookDelivery.ts`](file:///d:/Soundforge/backend/src/models/WebhookDelivery.ts) | Delivery audit logs | `deliveryId` (unique), `status`, `statusCode`, `attempt`, `signature`, `durationMs` |
| [`TeamMember.ts`](file:///d:/Soundforge/backend/src/models/TeamMember.ts) | Org memberships | Unique `{ accountId, userId }`, `role` (`owner`/`admin`/`member`) |
| [`AuthTokens.ts`](file:///d:/Soundforge/backend/src/models/AuthTokens.ts) | Email verify & password reset | `tokenHash`, TTL `expiresAt` (`expires: 0`) |
| [`AuditLog.ts`](file:///d:/Soundforge/backend/src/models/AuditLog.ts) | Audit schema | Defined (`accountId`, `action`, `resourceType`), currently unused |

---

## 5. Frontend (`frontend/src/`)

- [`main.tsx`](file:///d:/Soundforge/frontend/src/main.tsx) & [`App.tsx`](file:///d:/Soundforge/frontend/src/App.tsx): React root, `QueryClientProvider`, `AuthProvider`, `BrowserRouter` routes (`/`, `/auth/*`, `/dashboard/*`).
- [`services/api.ts`](file:///d:/Soundforge/frontend/src/services/api.ts): Axios instance (`VITE_API_URL` or `http://localhost:4000`) attaching Bearer access token + 401 refresh queue interceptor (`/api/v1/auth/refresh`).
- [`context/AuthContext.tsx`](file:///d:/Soundforge/frontend/src/context/AuthContext.tsx): Stores tokens in `localStorage`, hydrates `user`, `account`, and `plan` via `GET /api/v1/auth/me`.
- [`components/AudioPlayer.tsx`](file:///d:/Soundforge/frontend/src/components/AudioPlayer.tsx): HTML5 `<audio>` wrapper with clickable waveform progress bar (static array visual heights), mute, time tracking, and WAV download link.
- **Dashboard Pages:** [`OverviewPage.tsx`](file:///d:/Soundforge/frontend/src/pages/dashboard/OverviewPage.tsx) (10s stats polling; Mon–Sat chart points static, Sun synced to live totals), [`GenerationsPage.tsx`](file:///d:/Soundforge/frontend/src/pages/dashboard/GenerationsPage.tsx) (Studio form + 5s polling + player), [`ApiKeysPage.tsx`](file:///d:/Soundforge/frontend/src/pages/dashboard/ApiKeysPage.tsx), [`UsagePage.tsx`](file:///d:/Soundforge/frontend/src/pages/dashboard/UsagePage.tsx), [`WebhooksPage.tsx`](file:///d:/Soundforge/frontend/src/pages/dashboard/WebhooksPage.tsx), [`DocsPage.tsx`](file:///d:/Soundforge/frontend/src/pages/dashboard/DocsPage.tsx), [`SettingsPage.tsx`](file:///d:/Soundforge/frontend/src/pages/dashboard/SettingsPage.tsx).
