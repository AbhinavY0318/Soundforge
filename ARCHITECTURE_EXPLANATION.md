# SoundForge — System Architecture & Technology Justification

> Built from actual repository evidence in `d:\Soundforge`.

---

## 1. High-Level Architecture Diagram

```mermaid
flowchart TB
    subgraph Clients["Client Layer"]
        Dev["External Developer App / cURL / SDK"]
        Browser["React 18 + Vite Dashboard (:5173)"]
    end

    subgraph Express["Express API Server (:4000) - backend/src/app.ts"]
        MW["Helmet + CORS + RequestID + Morgan + JSON"]
        DevRoutes["/v1/* (apiKeyAuth -> rateLimiter -> idempotencyMiddleware)"]
        DashRoutes["/api/v1/* (dashboardAuth JWT)"]
        Swagger["/docs & /api-docs (docs/openapi.yaml)"]
    end

    subgraph Services["Domain Services - backend/src/services/"]
        AuthSvc["AuthService (bcrypt + JWT)"]
        KeySvc["ApiKeyService (SHA-256 + overlap rotation)"]
        PlanSvc["PlanService (SANDBOX / STARTER / GROWTH)"]
        CreditSvc["CreditService (AccountMutex + Redis Lock + Ledger)"]
        GenSvc["GenerationService"]
        WebhookSvc["WebhookService + ssrf.ts"]
        StorageSvc["StorageService"]
    end

    subgraph Worker["BullMQ Worker - generationWorker.ts (embedded in index.ts or standalone worker.ts)"]
        WorkerLoop["Worker ('generation-jobs', concurrency: 5)"]
        Provider["MusicProvider Interface"]
        Mock["MockMusicProvider (440Hz PCM WAV)"]
        EL["ElevenLabsMusicProvider (/v1/sound-generation)"]
    end

    subgraph Infra["Persistence, Queue & Storage"]
        Mongo[("MongoDB / Atlas")]
        Redis[("Redis (:6379)")]
        MinIO[("MinIO S3 (:9000)")]
    end

    Dev --> MW --> DevRoutes
    Browser --> MW --> DashRoutes
    Browser --> Swagger

    DashRoutes --> AuthSvc & KeySvc & PlanSvc & GenSvc & WebhookSvc
    DevRoutes --> GenSvc & WebhookSvc
    GenSvc --> CreditSvc
    CreditSvc <-->|"Lock SET PX NX + Lua"| Redis
    CreditSvc <-->|"Generation + UsageLedger"| Mongo
    GenSvc -->|"queue.add (or fallback)"| Redis
    Redis -->|"BullMQ dequeue"| WorkerLoop
    WorkerLoop --> Provider
    Provider --> Mock
    Provider --> EL
    WorkerLoop -->|"putObject + presignedGetObject"| StorageSvc --> MinIO
    WorkerLoop -->|"settle / release"| CreditSvc
    WorkerLoop -->|"HMAC POST + SSRF check"| WebhookSvc --> Dev
```

---

## 2. Frontend-Backend Communication Flow

```mermaid
sequenceDiagram
    participant UI as React UI (Axios api.ts)
    participant API as Express (/api/v1/*)
    participant DB as MongoDB
    participant Q as Redis / BullMQ + MinIO

    UI->>API: POST /api/v1/auth/login { email, password }
    API->>DB: Verify bcrypt hash, load User + Account
    API-->>UI: { tokens: { accessToken (15m), refreshToken (7d) }, user, account }
    Note over UI: Saved in localStorage; Axios attaches Bearer token

    UI->>API: POST /api/v1/generations { prompt, durationSec, license, instrumental }
    API->>DB: Reserve slot & credits via CreditService
    API->>Q: Enqueue 'generation-jobs'
    API-->>UI: 201 Created { generation (status: 'queued') }

    loop Every 5 seconds (GenerationsPage.tsx)
        UI->>API: GET /api/v1/generations
        API->>DB: Fetch account generations
        API->>Q: Refresh 900s presigned MinIO URLs if 'succeeded'
        API-->>UI: Updated generations list (audioUrl)
    end

    Note over UI,API: If accessToken expires (401), api.ts queues parallel requests,<br/>calls POST /api/v1/auth/refresh, and replays failed requests.
```

---

## 3. Database Relationship Diagram (MongoDB Collections)

```mermaid
erDiagram
    User ||--o{ Account : "owns (ownerId)"
    User ||--o{ TeamMember : "belongs to"
    Account }o--|| Plan : "subscribes to (planId)"
    Account ||--o{ TeamMember : "has members"
    Account ||--o{ ApiKey : "owns"
    Account ||--o{ Generation : "creates"
    Account ||--o{ UsageLedger : "records"
    Account ||--o{ IdempotencyRecord : "tracks"
    Account ||--o{ WebhookEndpoint : "configures"
    ApiKey ||--o{ Generation : "optional trigger (apiKeyId)"
    Generation ||--o{ UsageLedger : "generates ledger events"
    WebhookEndpoint ||--o{ WebhookDelivery : "attempts"
    User ||--o{ EmailVerificationToken : "verifies"
    User ||--o{ PasswordResetToken : "resets"
```

---

## 4. Background Job Processing & Generation Sequence

```mermaid
sequenceDiagram
    autonumber
    participant Client as Developer Client
    participant Auth as apiKeyAuth + rateLimiter + idempotency
    participant Lock as CreditService (AccountMutex + Redis Lock)
    participant Mongo as MongoDB
    participant BullMQ as BullMQ ('generation-jobs')
    participant Worker as generationWorker.ts
    participant Prov as MusicProvider
    participant S3 as MinIO S3
    participant Hook as WebhookEndpoint

    Client->>Auth: POST /v1/generations (Bearer sf_live_..., Idempotency-Key)
    Auth->>Mongo: Verify SHA-256 ApiKey + Account + Plan
    Auth->>BullMQ: INCR ratelimit:hour:{acct}:{bucket}
    Auth->>Mongo: Check/Create IdempotencyRecord ('processing')
    Auth->>Lock: reserveCreditsAndSlot()
    Lock->>Mongo: Count active ['queued','running'] < parallelLimit
    Lock->>Mongo: Aggregate UsageLedger <= monthlyAllowance
    Lock->>Mongo: Insert Generation ('queued') + UsageLedger ('reservation')
    Lock-->>BullMQ: queue.add('generate-music', jobData, { jobId })
    Lock-->>Client: 201 Created { id, status: 'queued', credits_reserved }

    BullMQ->>Worker: Dequeue job (concurrency: 5)
    Worker->>Mongo: Update status = 'running', progress = 10
    Worker->>Prov: generateMusic({ prompt, durationSec, ... })
    Prov-->>Worker: { audioBuffer, contentType }
    Worker->>S3: putObject(accounts/{acct}/generations/{id}.wav)
    Worker->>S3: presignedGetObject(..., 900s)
    Worker->>Mongo: settleGenerationSuccess(): status='succeeded', UsageLedger ('charge')
    Worker->>Hook: Validate SSRF -> POST HMAC-signed payload -> save WebhookDelivery
```

---

## 5. Technology Choices (Actual Evidence & Trade-offs)

| Technology | Why Selected & Problem Solved | Advantages | Disadvantages | Alternatives Considered | Why Reasonable Here & What Changes in Prod |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **React 18 + Vite + Tailwind + Framer Motion** | Fast TypeScript SPA for developer console + dashboard analytics without SSR complexity. | Fast HMR, strong TS ecosystem, Recharts integration, modular `components/`. | Client-side only (no SSR SEO for landing page); `OverviewPage` chart has static Mon–Sat filler data. | Next.js (SSR), Vue, plain HTML. | Ideal for a self-service SaaS dashboard. In production, add code-splitting and replace static overview chart points with live daily `UsageLedger` aggregations. |
| **Node.js + Express 4 + TypeScript** | Non-blocking I/O API server sharing TypeScript types and Zod patterns across full stack. | Simple middleware pipeline (`apiKeyAuth -> rateLimiter -> idempotencyMiddleware`), lightweight, Swagger UI via `swagger-ui-express`. | Express 4 requires explicit `try/catch` + `next(error)` in async handlers; single-threaded CPU bottlenecks if audio synthesis stays in-process. | NestJS, Fastify, Go/Gin. | Fits MERN stack requirements while staying modular (`routes -> controllers -> services -> models`). Move to Express 5 or Fastify + separate worker cluster at scale. |
| **MongoDB + Mongoose** | Document store for evolving generation metadata, ledger events, TTL tokens, and JSON idempotency responses. | Native TTL indexes (`expires: 0` on `IdempotencyRecord` and `AuthTokens`), compound indexes, flexible `metadata`/`payload` Mixed fields. | Weak multi-table transactional guarantees without replica set overhead; ledger aggregations scan per-period rows as history grows. | PostgreSQL (ACID relational + `SELECT FOR UPDATE`), MySQL. | Matches MERN requirement cleanly. In production, run MongoDB Atlas replica set with transactions wrapping `Generation` + `UsageLedger` writes and periodic monthly rollups. |
| **JWT (`15m`/`7d`) + SHA-256 API Keys** | Separates human browser sessions (short-lived JWT + auto-refresh) from machine-to-machine API keys (`sf_test_` / `sf_live_`). | Fast SHA-256 lookup per API request (vs 100ms+ bcrypt), safe prefix display, zero-downtime key rotation (`overlapHours`). | Stateless JWT cannot be revoked mid-15m window without a Redis blocklist; SHA-256 relies on high-entropy random bytes (24 bytes = 192 bits). | OAuth2/OIDC, opaque Redis sessions, bcrypt API keys. | Standard Stripe-like developer auth split. In production, add JWT `jti` revocation blocklist in Redis and enforce team RBAC roles per route. |
| **BullMQ + Redis (`ioredis`)** | Decouples slow audio generation from HTTP request lifecycle + provides shared memory for locks and counters. | Persistent jobs survive restarts (`attempts: 3`, 2s exponential backoff), atomic `SET NX PX` locks, `INCR` rate counters, `ioredis-mock` in tests. | Adds operational dependency; if Redis fails in dev, `GenerationService` falls back to `processJobDirectly` (in-process). | RabbitMQ, AWS SQS, Mongo-polling worker. | Essential for non-blocking APIs and multi-instance locking. In production, run separate autoscaled worker pods + Redis Cluster/Sentinel + BullMQ webhook retry queue. |
| **Provider Abstraction (`MusicProvider`)** | Prevents vendor lock-in and keeps local tests/demos free while supporting real AI adapters. | Clean strategy interface (`types.ts`); swaps `MockMusicProvider` and `ElevenLabsMusicProvider` via `MUSIC_PROVIDER` env var. | Currently only `MockMusicProvider` (440 Hz WAV tone) and `ElevenLabsMusicProvider` (`/v1/sound-generation`) are implemented (`minimax` in env is unimplemented). | Hardcoding ElevenLabs SDK directly in worker. | Keeps CI/CD free and deterministic. In production, add async polling/webhook adapters for real music generation APIs and enforce `timeoutMs` on `Promise.race`. |
| **MinIO S3 + Presigned URLs** | Keeps multi-MB audio files out of MongoDB (16MB doc cap) and off Node.js memory/bandwidth. | S3-compatible API, tenant-scoped keys (`accounts/{id}/generations/{id}.wav`), 900s expiring URLs refreshed on read. | Requires MinIO reachable at both `MINIO_ENDPOINT` (backend) and `MINIO_PUBLIC_URL` (browser); `uploadAudio` currently swallows errors silently. | MongoDB GridFS, local `./uploads` disk, AWS S3 / Cloudflare R2. | Zero-cost local S3 parity via Docker. In production, point identical S3 credentials at Cloudflare R2 / managed S3 over HTTPS and fail jobs on upload errors. |
| **Asynchronous API + Webhooks** | Prevents 30s HTTP timeouts and eliminates excessive polling for 3rd-party developers. | Returns `201 queued` in <50ms; HMAC-SHA256 `SoundForge-Signature` + SSRF DNS/IP filtering protects internal networks. | Requires webhook retry queue in prod (only manual retries exist today); DNS rebinding needs egress IP pinning in extreme zero-trust setups. | Synchronous HTTP streaming or WebSockets/SSE only. | Industry standard for media generation APIs. Add BullMQ webhook retry queue and optional SSE/WebSocket updates for the web dashboard. |
| **Docker Compose / Atlas + Render + Vercel** | Local dev parity (MongoDB/Redis/MinIO containers) and simple low-cost cloud path (`DEPLOYMENT.md`). | `cgr.dev/chainguard/minio` + `redis:7-alpine` work locally; `REDIS_URL` supports Upstash in cloud. | Free Render instances spin down on inactivity; running `createGenerationWorker()` in both `index.ts` and `worker.ts` doubles worker threads when Docker Compose runs both. | Kubernetes, AWS ECS/EKS, Terraform. | Ideal for an assignment & low-cost MVP. Disable embedded worker in `index.ts` via env flag when deploying dedicated worker services. |
