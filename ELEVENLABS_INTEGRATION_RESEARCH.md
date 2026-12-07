# ElevenLabs AI Integration Research (Stage 4 — Clarification Applied)

> **Clarification Note:** In Part 7, "Pine Labs AI" was clarified by the user as **ElevenLabs** (`elevenlabs.io`), matching the partial `ElevenLabsMusicProvider` adapter already present in [`backend/src/providers/elevenLabsProvider.ts`](file:///d:/Soundforge/backend/src/providers/elevenLabsProvider.ts). Per Stage 4 rules, this document investigates official ElevenLabs free-tier availability, compares it against existing code, and waits for your approval/key before changing any integration code.

---

## 1. Investigation Report (10 Core Questions)

1. **Does ElevenLabs offer a public developer API?**
   **Yes.** ElevenLabs exposes official REST APIs (`https://api.elevenlabs.io/v1/*`) and official TypeScript (`@elevenlabs/elevenlabs-js`) and Python (`elevenlabs`) SDKs.
2. **Does it provide AI sound/music-generation capabilities?**
   **Yes — via TWO distinct endpoints (important distinction!):**
   - **Sound Effects / Sound Generation API:** `POST https://api.elevenlabs.io/v1/sound-generation` — converts text prompts into short audio clips / soundscapes / ambient effects (`0.5s`–`30s`, optional `loop`).
   - **Eleven Music API:** Dedicated full-length music composition API (SDK `elevenlabs.music.compose` / models `music_v1`, `music_v2`), supporting `3s`–`300s` (`musicLengthMs`).
3. **Official API Documentation Pages:**
   - Main API Docs: `https://elevenlabs.io/docs/api-reference/introduction`
   - Sound Generation API Reference: `https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert`
   - Eleven Music Overview/Docs: `https://elevenlabs.io/docs/overview/capabilities/music`
   - Pricing & Plans: `https://elevenlabs.io/pricing`
4. **Is there a free tier / free trial?**
   **Yes for `/v1/sound-generation`, NO for the dedicated Music API:**
   - **Free Plan ($0/mo):** Includes **10,000 monthly shared credits**. API access works on `/v1/sound-generation` (Sound Effects) and Text-to-Speech using those free monthly credits.
   - **Eleven Music API:** Restricted to **paid plans starting at Starter and above** (not available on the Free tier).
5. **What are the Free Tier usage limits?**
   - **10,000 shared credits/month** across tools/endpoints (audio/sound generation consumes credits rapidly depending on duration/model weight).
   - **Duration limit on `/v1/sound-generation`:** Maximum **`30` seconds** per request (`duration_seconds` between `0.5` and `30`, or `null` for auto).
   - **Licensing restriction on Free Tier:** **Non-commercial personal use only**, and public use requires attribution to ElevenLabs.
   - Once the 10,000 monthly credits run out, API calls fail unless upgraded or Pay-As-You-Go is enabled.
6. **Does the Free Tier require a credit card?**
   **No.** Account signup via email or OAuth (Google/GitHub/Apple) gives Free tier access without a credit card, and it does not auto-charge.
7. **Is it suitable for SoundForge's use case?**
   - **For free developer testing/demo (`/v1/sound-generation`):** **Yes**, great for real AI ambient/synth audio clips up to 30 seconds — *provided we clamp duration to `<= 30`s and update docs to reflect non-commercial Free tier terms*.
   - **For full commercial music tracks (up to 5 minutes, `sync` / `full_ownership`):** Requires upgrading to an ElevenLabs **paid Starter+ plan** to access the Eleven Music API and commercial rights.
8. **What authentication does it require?**
   HTTP header **`xi-api-key: <YOUR_ELEVENLABS_API_KEY>`** sent from the backend only (never exposed in React frontend code).
9. **What does the current codebase already have vs. what needs fixing?**
   Inspecting [`backend/src/providers/elevenLabsProvider.ts`](file:///d:/Soundforge/backend/src/providers/elevenLabsProvider.ts):
   - **Already implemented:** `ElevenLabsMusicProvider` implements `MusicProvider`, reads `env.ELEVENLABS_API_KEY` & `env.ELEVENLABS_MODEL_ID`, posts `{ text, duration_seconds, prompt_influence: 0.7 }` to `https://api.elevenlabs.io/v1/sound-generation` with `xi-api-key` and `responseType: 'arraybuffer'`, returning `audio/mpeg`.
   - **Two bugs found in `elevenLabsProvider.ts` (do not use blindly without fixing!):**
     1. **Duration > 30s failure:** SoundForge's default studio duration is `60s` (`GenerationsPage.tsx:24`, API allows `5`–`600s`), whereas `/v1/sound-generation` rejects `duration_seconds > 30`. Calling it with 60s will return HTTP `400`/`422` from ElevenLabs!
     2. **Broken error message parsing:** Because `responseType: 'arraybuffer'` is set, on HTTP 4xx/5xx `err.response.data` is a `Buffer`/`ArrayBuffer`, so `err.response?.data?.detail?.message` evaluates to `undefined` instead of decoding the JSON error message.
     3. **Model mismatch:** `env.ELEVENLABS_MODEL_ID` defaults to `'music_v1'`, which is a Music API parameter, even though the URL called is `/v1/sound-generation` (which doesn't accept `music_v1`).
10. **Are there other free-tier music/audio alternatives?**
    - **Hugging Face Serverless Inference API (Free Tier / Rate-limited):** Supports open models like `facebook/musicgen-small` with an HF access token (free tier rate-limited; cold starts on small models, subject to current model availability on HF Inference Providers).
    - **Existing Local `MockMusicProvider`:** Zero-cost offline deterministic PCM WAV tone already working reliably for demos and tests.

---

## 2. Step-by-Step Guide to Obtain a Free-Tier ElevenLabs API Key (No Credit Card)

Follow steps **A–G** only if you want to connect your own free-tier ElevenLabs key for `/v1/sound-generation`:

- **A. Official Signup URL:** Go to [https://elevenlabs.io/](https://elevenlabs.io/) and click **Get Started Free** / **Sign Up**.
- **B. Account Creation:** Sign up with your email or Google/GitHub account. You stay on the **Free** plan (`$0/mo`, 10,000 credits/month).
- **C. Billing Requirement:** **No credit card required** for the Free tier (skip any optional upgrade prompts; do not enable Pay-As-You-Go if you want strictly $0 spending).
- **D. Locate API Key Management:** After logging in, open the bottom-left profile/workspace menu -> click **Developers** (or **Profile + API Key** -> **API Keys**).
- **E. Generate API Key:** Click **Create API Key**, name it `soundforge-local-dev`, keep permissions scoped (or Sound Effects enabled), and copy the key starting with `sk_...` immediately. *(Never paste this key into chat or commit it to Git!)*
- **F. Check Free Usage Limits:** Open **Subscription** / **Usage** in the ElevenLabs dashboard to see your remaining **10,000 monthly credits** and reset date.
- **G. Local `.env` Configuration (Not committed to Git):**
  In your local untracked `d:\Soundforge\.env`:
  ```env
  MUSIC_PROVIDER=elevenlabs
  ELEVENLABS_API_KEY=your_local_key_here
  ```

---

## 3. Recommended Code Improvements (Waiting for Your Approval Before Editing)

If you decide you want to enable ElevenLabs `/v1/sound-generation` on the Free tier right now, here is the minimal, safe change I would propose in Stage 5 (keeping `MockMusicProvider` intact as default):
1. Clamp `duration_seconds` passed to `/v1/sound-generation` (`Math.min(30, Math.max(0.5, options.durationSec))`) and note the effective clip length in `metadata` so SoundForge's 60s Studio default doesn't 400-fail against ElevenLabs' 30s cap.
2. Decode `Buffer.from(err.response.data).toString('utf8')` JSON errors properly when `responseType: 'arraybuffer'` throws.
3. Update `.env.example` comments to clarify Free tier (`30s` `/v1/sound-generation`) vs. paid Eleven Music API.

> **Decision Needed:** Do you want to obtain a free ElevenLabs key and have me apply those `elevenLabsProvider.ts` fixes, **OR** keep `MUSIC_PROVIDER=mock` for your 30-minute interview demo (guaranteed zero latency/network failures on screen-share)?
