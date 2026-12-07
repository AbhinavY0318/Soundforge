# SoundForge — 7-Minute Live Screen-Share Demo Script

> Follow this exact 15-step sequence during your technical interview screen share. **Do NOT open `.env`, paste live secret keys, or display database URIs/passwords.**

---

## 0. Pre-Demo Checklist (Verify 5 Minutes Before Interview)

- [ ] **Docker infrastructure running:** Run `docker ps` and verify `soundforge-redis` (`6379`) and `soundforge-minio` (`9000` / `9001`) are UP.
- [ ] **Backend starts cleanly:** Run `npm run dev:backend` (starts Express on `:4000`, seeds `SANDBOX`/`STARTER`/`GROWTH`, checks MinIO bucket, and starts embedded BullMQ worker).
- [ ] **Frontend starts cleanly:** Run `npm run dev:frontend` (Vite on `:5173`).
- [ ] **Database connected:** Check backend log `"MongoDB connected successfully"`.
- [ ] **Demo account ready:** `developer@soundforge.ai` / `SoundForge2026!` (seeded via `npm run seed --workspace=backend` if fresh DB).
- [ ] **Generation & audio verified:** Queue one test track beforehand to confirm status transitions `queued` -> `running` -> `succeeded` and audio plays in `AudioPlayer`.
- [ ] **Swagger UI opens:** Open `http://localhost:4000/docs` in a background tab to verify OpenAPI renders cleanly.
- [ ] **Secret hygiene:** Close `.env`, clear terminal history of any sensitive strings, and disable browser password-manager popups.
- [ ] **Clean browser console & terminal:** Zero red uncaught errors in DevTools console or backend terminal.

---

## 1. Seven-Minute Live Demo Walkthrough (Steps 1–15)

### Minutes 0:00 – 1:15 | Browser: Landing, Login & Overview
1. **Open `http://localhost:5173` ([`LandingPage.tsx`](file:///d:/Soundforge/frontend/src/pages/LandingPage.tsx))**
   - **Say:** *"SoundForge is a self-service developer API platform for asynchronous music generation. Rather than building just a prompt box, it provides multi-tenant API keys, atomic credit reservations, BullMQ queueing, S3 audio persistence, and signed webhooks."*
2. **Navigate to `http://localhost:5173/auth/login` ([`LoginPage.tsx`](file:///d:/Soundforge/frontend/src/pages/auth/LoginPage.tsx))**
   - Click **Auto-fill** (`developer@soundforge.ai` — pre-seeded safe demo account; never use personal credentials) and click **Sign In**.
   - **Say:** *"Authentication issues a 15-minute JWT access token and a 7-day refresh token, with an Axios response interceptor that queues concurrent 401 calls during token refresh."*
3. **Overview Dashboard: `http://localhost:5173/dashboard` ([`OverviewPage.tsx`](file:///d:/Soundforge/frontend/src/pages/dashboard/OverviewPage.tsx))**
   - **Say:** *"The Overview polls live account stats (`GET /api/v1/generations/stats`): total tracks, success rate, active parallel jobs against the plan limit, and remaining monthly credits."* *(Note honestly if asked: Mon–Sat telemetry points in the preview chart are demo curve points while Sunday reflects live database totals; the Usage & Billing page shows full live ledger aggregations.)*

### Minutes 1:15 – 3:00 | Music Generation Workflow & Playback
4. **Generation Studio: `http://localhost:5173/dashboard/generations` ([`GenerationsPage.tsx`](file:///d:/Soundforge/frontend/src/pages/dashboard/GenerationsPage.tsx))**
   - Pick a preset prompt, select `60s (1 Duration Unit)`, `Royalty-Free (1 cr / unit)`, and show the real-time formula preview (`1 unit × 1 cr = 1 credit`).
   - Click **Queue Generation Job**.
   - **Say:** *"Notice the UI returns immediately with `queued` status instead of blocking HTTP for seconds. Behind the scenes, `CreditService` locked this account in-process and in Redis, verified parallel limit (`3` on Starter) and remaining allowance, wrote a `reservation` entry in `UsageLedger`, and dispatched a BullMQ job."*
5. **Observe Status & Play Audio ([`AudioPlayer.tsx`](file:///d:/Soundforge/frontend/src/components/AudioPlayer.tsx))**
   - Wait ~2–5 seconds as polling switches status `queued` -> `running` -> `succeeded`.
   - Click **Play** on the waveform player (warn interviewer politely that mock mode outputs a brief synthesized sine tone!).
   - **Say:** *"The worker synthesized a real playable 16-bit PCM WAV file in mock mode, uploaded it to MinIO under `accounts/{accountId}/generations/{id}.wav`, returned a 15-minute presigned URL, and settled the `charge` in `UsageLedger`."*

### Minutes 3:00 – 4:15 | API Keys, Usage Ledger & API Docs
6. **API Keys: `http://localhost:5173/dashboard/api-keys` ([`ApiKeysPage.tsx`](file:///d:/Soundforge/frontend/src/pages/dashboard/ApiKeysPage.tsx))**
   - Click **Create API Key**, choose `Test Mode` (`sf_test_`), name it `"Demo Key"`, and show the one-time secret modal (click **Close** without saving or delete afterward).
   - **Say:** *"Raw keys (`sf_test_` / `sf_live_`) are revealed strictly once and stored only as SHA-256 hashes in MongoDB. We also support zero-downtime key rotation with a 24-hour overlap window where both keys authenticate."*
7. **Usage & Billing: `http://localhost:5173/dashboard/usage` ([`UsagePage.tsx`](file:///d:/Soundforge/frontend/src/pages/dashboard/UsagePage.tsx))**
   - Point out the live `UsageLedger` audit trail (`reservation` followed by `charge` or `refund`), per-API-key breakdown, and plan tiers (`SANDBOX`, `STARTER`, `GROWTH`).
8. **API Documentation: `http://localhost:5173/dashboard/docs` ([`DocsPage.tsx`](file:///d:/Soundforge/frontend/src/pages/dashboard/DocsPage.tsx)) -> click `Interactive Swagger UI (/docs)`**
   - Opens `http://localhost:4000/docs` showing OpenAPI 3.1 endpoints (`/v1/generations`, `/v1/usage`, `/v1/webhook_endpoints`).
   - *(Tip: Mention `/dashboard/webhooks` briefly too if time permits: HMAC-SHA256 signing + SSRF IP blocking.)*

### Minutes 4:15 – 7:00 | VS Code Code Walkthrough
9. **Main Backend Route: [`backend/src/routes/developer/index.ts`](file:///d:/Soundforge/backend/src/routes/developer/index.ts)**
   - Show lines 13–19: `apiKeyAuth('generations:write')` -> `rateLimiter()` -> `idempotencyMiddleware()` -> `DeveloperGenerationController.create`.
10. **Generation & Credit Lock Services: [`backend/src/services/generationService.ts`](file:///d:/Soundforge/backend/src/services/generationService.ts) & [`backend/src/services/creditService.ts`](file:///d:/Soundforge/backend/src/services/creditService.ts)**
    - Show `CreditService.reserveCreditsAndSlot` (in-process `AccountMutex` + Redis `SET NX PX` + Lua unlock, `parallelLimit` count, `UsageLedger` aggregation & `reservation` creation).
11. **Music Synthesis & Provider Abstraction: [`backend/src/providers/index.ts`](file:///d:/Soundforge/backend/src/providers/index.ts), [`mockProvider.ts`](file:///d:/Soundforge/backend/src/providers/mockProvider.ts), [`elevenLabsProvider.ts`](file:///d:/Soundforge/backend/src/providers/elevenLabsProvider.ts)**
    - Show `createSyntheticWav` (lines 34–72) honestly explaining the 440 Hz PCM WAV tone formula vs. `ElevenLabsMusicProvider`'s REST call behind `MusicProvider`.
12. **Database Model & Background Worker: [`backend/src/models/UsageLedger.ts`](file:///d:/Soundforge/backend/src/models/UsageLedger.ts) & [`backend/src/workers/generationWorker.ts`](file:///d:/Soundforge/backend/src/workers/generationWorker.ts)**
    - Show how the worker moves `queued` -> `running` -> provider -> `StorageService.uploadAudio` -> `settleGenerationSuccess` (or `releaseGenerationReservation` refund on catch) -> `WebhookService.triggerAccountWebhooks`.

---

## 2. Backup Plan (If Docker, Internet, or External Provider Fails)

1. **If External Provider (ElevenLabs) fails or has no internet:**
   - Keep `MUSIC_PROVIDER=mock` in `.env` — `MockMusicProvider` is 100% offline and deterministic.
2. **If Redis stops mid-demo:**
   - SoundForge remains functional for single-node demos: `rateLimiter.ts` falls back to its in-memory `Map`, `CreditService` falls back to `AccountMutex`, and `GenerationService` falls back to `processJobDirectly()`.
3. **If MinIO stops mid-demo:**
   - You can still walk through `queued` -> `succeeded` status transitions and show the `UsageLedger` entries in MongoDB + Swagger UI + code walkthrough + tests (`npx --workspace=backend vitest run`).
4. **If Live Browser Server crashes:**
   - Walk through [`docs/openapi.yaml`](file:///d:/Soundforge/docs/openapi.yaml), [`backend/src/tests/acceptance.test.ts`](file:///d:/Soundforge/backend/src/tests/acceptance.test.ts), and run the automated test suite in terminal to prove all 16 acceptance invariants pass.
