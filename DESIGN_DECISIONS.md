# SoundForge — 20 Design Decision Questions & Implementation Answers

> Every answer distinguishes clearly between **what is implemented today** and **what would change in production**.

---

### 1. What was your overall design approach?
- **Implemented:** Contract-first, security-and-billing-first engineering. I modeled the 16 enterprise acceptance criteria first (API key security, concurrency locks, idempotency, tenant isolation, SSRF, plan downgrades) and wrapped them in a clean **Route -> Middleware -> Controller -> Service -> Model/Provider** layered monolith.
- **Future:** Extract heavy synthesis workers into dedicated autoscaling worker pools and add full Prometheus/OpenTelemetry metrics.

### 2. How did you break down the problem?
- **Implemented:** Divided into 6 bounded domains inside `backend/src/`: (1) Identity & Tenant Workspace (`AuthService`, `TeamMember`), (2) Credential Security (`ApiKeyService`, `apiKeyAuth`), (3) Plan & Financial Metering (`PlanService`, `CreditService`, `UsageLedger`), (4) Async Generation Pipeline (`GenerationService`, `generationQueue`, `generationWorker`, `MusicProvider`), (5) S3 Persistence (`StorageService`, MinIO), and (6) Outbound Webhooks (`WebhookService`, `ssrf.ts`), paired with a React console (`frontend/src/`).

### 3. How did you decide the project architecture?
- **Implemented:** A TypeScript npm-workspaces monorepo running a modular monolith Express backend (`index.ts`) + BullMQ background worker (`generationWorker.ts` / `worker.ts`) backed by MongoDB, Redis, and MinIO.
- **Why:** Keeps type contracts unified while still allowing independent worker scaling (`docker-compose.yml`'s separate `worker` service).

### 4. Why did you choose this technology stack (MERN + Redis + BullMQ + MinIO)?
- **Implemented:** MERN fulfills the core stack; Zod handles strict schema validation; `ioredis` + BullMQ solve distributed coordination and durable queues (which MongoDB alone cannot do cleanly at high concurrency); MinIO keeps multi-MB `.wav`/`.mp3` files out of MongoDB's 16MB document ceiling.

### 5. How did you make the system modular?
- **Implemented:**
  - Strict separation of HTTP parsing (`controllers/`), business logic (`services/`), persistence (`models/`), cross-cutting concerns (`middleware/`), and pure utilities (`creditCalculator.ts`, `crypto.ts`, `ssrf.ts`).
  - `MusicProvider` interface (`providers/types.ts`) decouples workers from specific AI vendors.
  - `createApp()` (`app.ts`) decouples Express routes from server/worker boot (`index.ts`) for Supertest testing.

### 6. How does the system support multiple users?
- **Implemented:** `User` represents an individual login (`email`, `passwordHash`), `Account` represents a billing/API organization (`ownerId`, `planId`), and `TeamMember` links users to accounts with roles (`owner`, `admin`, `member`), managed via `DashboardTeamController` (`/api/v1/team`).
- **Gap / Proposed:** Dashboard routes currently check `dashboardAuth` (authentication) without middleware enforcing `owner`/`admin`-only restrictions on sensitive actions like revoking keys or removing members.

### 7. How do you isolate tenant data?
- **Implemented:** Every tenant-owned collection (`ApiKey`, `Generation`, `UsageLedger`, `IdempotencyRecord`, `WebhookEndpoint`, `WebhookDelivery`, `TeamMember`, `AuditLog`) has a required `accountId` field. Every query filters explicitly by `req.account._id`, returning `404 Not Found` (not `403`) on cross-tenant lookups (verified in Acceptance Test 9), and MinIO objects live under `accounts/${accountId}/generations/`.

### 8. How do you handle API authentication?
- **Implemented:**
  - **Dashboard (`/api/v1/*`):** `dashboardAuth` verifies HS256 JWT access tokens (15m TTL) with 7d refresh rotation (`/api/v1/auth/refresh`).
  - **Developer API (`/v1/*`):** `apiKeyAuth(requiredScope)` extracts `Bearer sf_...` or `X-API-Key`, computes SHA-256 (`hashSha256`), looks up `hashedSecret`, checks `status` (`active`, `revoked`, `rotating` + `rotatesAt`), verifies `scopes`, and blocks `live` keys on `SANDBOX`.

### 9. How do you handle asynchronous operations?
- **Implemented:** `POST /v1/generations` performs fast validation, credit/slot reservation, and `queue.add('generate-music', ...)` to BullMQ, returning `HTTP 201` with `status: 'queued'` immediately. The worker processes jobs with `concurrency: 5` and transitions `queued` -> `running` -> `succeeded` (or `failed`/`canceled`). Both `/v1/generations/:id` polling and outbound webhooks deliver completion status.

### 10. How do you handle failed music generation?
- **Implemented:** Inside `generationWorker.ts` (and `processJobDirectly`), catching an error calls `CreditService.releaseGenerationReservation(generationId, 'failed', errorDetails)`, which sets `status: 'failed'`, saves `error: { code, message }`, appends a `refund` entry in `UsageLedger` (freeing both credits and the parallel slot), and triggers `generation.failed` webhooks. BullMQ also retries failed jobs up to 3 times with 2s exponential backoff (`generationQueue.ts`).

### 11. How do you prevent duplicate jobs?
- **Implemented (Two layers):**
  1. **HTTP Idempotency (`idempotencyMiddleware`):** Canonicalizes request JSON keys recursively (`canonicalizeJson`), computes SHA-256 `requestHash`, and inserts a unique `{ accountId, idempotencyKey }` `IdempotencyRecord`. Same key + same payload replays the stored response (`Idempotent-Replay: true`); same key + different payload returns `409`.
  2. **Queue Deduplication:** `queue.add(..., { jobId: generation._id.toString() })` gives BullMQ a deterministic job ID.

### 12. How do you track usage?
- **Implemented:** Immutable `UsageLedger` records every financial transition (`reservation`, `charge`, `refund`, `adjustment`) tagged with `accountId`, optional `apiKeyId` (nullable for Dashboard UI sessions), `generationId`, `periodMonth` (`YYYY-MM`), `license`, and `durationUnits`. `DashboardUsageController.getOverview` aggregates daily totals and per-API-key breakdowns for the console.

### 13. How do you calculate generation credits?
- **Implemented:** Pure function in `backend/src/utils/creditCalculator.ts` (mirrored on frontend in `GenerationsPage.tsx`):
  - `durationUnits = Math.ceil(durationSec / 60)` (every started 60-second block = 1 unit).
  - License weights: `royalty_free = 1`, `sync = 6`, `full_ownership = 14`.
  - `totalCredits = durationUnits * licenseCreditCost`.

### 14. How do you manage different subscription plans?
- **Implemented:** `Plan` documents are idempotently seeded on server startup via `PlanService.seedPlans()` (`SANDBOX`, `STARTER`, `GROWTH`). Each plan defines `monthlyAllowance`, `parallelLimit`, `requestsPerHour`, `requestsPerDay`, `allowedLicenses`, `allowTestKeysOnly`, and `overageAllowed`. Upgrades/downgrades update `account.planId` without altering past ledger entries.

### 15. What happens when a user runs out of credits?
- **Implemented:** `CreditService.reserveCreditsAndSlot` computes `remainingCredits = plan.monthlyAllowance - totalConsumed`. If `totalCredits > remainingCredits`, unless `plan.overageAllowed && account.overageEnabled` (`GROWTH` with overage opted in), it throws `Errors.creditsExhaustedError(...)` -> **HTTP 429** (`rate_limit_error`, code `insufficient_credits`). Note that `SANDBOX` (0 allowance, test keys only) creates generations with `creditsReserved: 0` without consuming paid credits.

### 16. How would you add another AI provider?
- **Implemented:** Implement the `MusicProvider` interface in `backend/src/providers/` (for example, `minimaxProvider.ts` — noting `MINIMAX_API_KEY` is already declared in `env.ts`), register it in `getMusicProvider()` inside `backend/src/providers/index.ts`, and update `MUSIC_PROVIDER` env config. No controller, queue, credit, or storage code needs to change.

### 17. How would you handle a large increase in traffic?
- **Proposed on top of current design:**
  1. Run multiple stateless Express API instances behind a load balancer while running dedicated `worker.ts` containers (disabling embedded worker in `index.ts` so HTTP pods stay responsive).
  2. Improve `acquireAccountLock` in `CreditService` with a Redis retry/spin loop instead of proceeding if Redis `SET NX` loses a cross-instance race.
  3. Cache monthly usage snapshots in Redis or atomic MongoDB balance counters so `UsageLedger.aggregate` doesn't scan growing history on every generation.
  4. Move rate limiting to a true sliding-window Lua script enforcing both `requestsPerHour` and `requestsPerDay`.

### 18. How would you improve the user experience?
- **Proposed:** Replace 5s/10s polling in `GenerationsPage` and `OverviewPage` with Server-Sent Events (SSE) or WebSockets; replace static Mon–Sat filler points in `OverviewPage` with real daily `UsageLedger` aggregates; compute real audio waveform peaks with Web Audio API inside `AudioPlayer.tsx`; fix the `/docs` link in `DocsPage.tsx` to point to `VITE_API_URL + '/docs'`.

### 19. What trade-offs did you make?
- **Implemented trade-offs:**
  1. **Embedded worker in `index.ts`:** Simplified local development to 1 backend command (`npm run dev`), at the cost of running workers inside the HTTP process unless deployed separately via `worker.ts`.
  2. **Mock DSP sine wave vs. always calling ElevenLabs:** Zero-cost offline testing and deterministic acceptance tests vs. realistic musicality in default mode.
  3. **In-process `AccountMutex` + Redis best-effort lock + `StorageService` warning fallback:** High local resilience when Docker services wobble, at the cost of weaker strict distributed locking across multi-node clusters and silent storage upload failures if MinIO is unreachable.
  4. **In-API `verificationToken` / `resetToken` return:** Enables instant end-to-end onboarding demos without SMTP/Resend DNS setup, which must be disabled in production when real emails are sent.

### 20. What would you redesign if you started again?
- **Honest reflection:**
  1. Clean up `idempotencyMiddleware` so failed requests (`400`/`422`/`429`) delete or mark `'failed'` on `IdempotencyRecord` instead of leaving `'processing'` locks behind.
  2. Put webhook retries onto a dedicated BullMQ queue (`webhook-deliveries`) with exponential backoff instead of only logging attempts and offering manual retries.
  3. Wire MongoDB multi-document transactions (when running against replica sets) around `Generation` + `UsageLedger` inserts/settlements, and enforce `TeamMember` RBAC middleware on `/api/v1/*` management routes.
