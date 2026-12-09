import axios from 'axios';
import { MusicProvider, GenerateMusicOptions, GenerateMusicResult } from './types.js';
import { env } from '../config/env.js';
import { Errors } from '../utils/errors.js';
import { logger } from '../config/logger.js';

const MAX_SOUND_GENERATION_SEC = 30;
const MIN_SOUND_GENERATION_SEC = 0.5;

function parseProviderErrorMessage(data: unknown, fallback: string): string {
  if (!data) return fallback;
  try {
    const raw =
      Buffer.isBuffer(data) || data instanceof ArrayBuffer || ArrayBuffer.isView(data)
        ? Buffer.from(data as ArrayBufferLike).toString('utf8')
        : typeof data === 'string'
        ? data
        : JSON.stringify(data);

    const parsed = JSON.parse(raw);
    if (typeof parsed?.detail?.message === 'string') return parsed.detail.message;
    if (typeof parsed?.detail === 'string') return parsed.detail;
    if (typeof parsed?.message === 'string') return parsed.message;
    return raw || fallback;
  } catch {
    return fallback;
  }
}

export class ElevenLabsMusicProvider implements MusicProvider {
  public readonly name = 'elevenlabs';
  public readonly defaultModel: string;
  private apiKey: string;

  constructor() {
    this.apiKey = env.ELEVENLABS_API_KEY || '';
    const configuredModel = env.ELEVENLABS_MODEL_ID;
    // /v1/sound-generation uses sound-generation models (v2/v3), not music_v1
    this.defaultModel =
      configuredModel && configuredModel.startsWith('eleven_text_to_sound')
        ? configuredModel
        : 'eleven_text_to_sound_v2';
  }

  async generateMusic(options: GenerateMusicOptions): Promise<GenerateMusicResult> {
    if (!this.apiKey) {
      throw Errors.providerError(
        'ElevenLabs API key is not configured on this server.',
        'provider_unconfigured',
        500
      );
    }

    const effectiveDurationSec = Math.min(
      MAX_SOUND_GENERATION_SEC,
      Math.max(MIN_SOUND_GENERATION_SEC, Number(options.durationSec) || 10)
    );

    if (effectiveDurationSec !== options.durationSec) {
      logger.warn('Clamped duration_seconds to ElevenLabs /v1/sound-generation 30s limit', {
        requestedDurationSec: options.durationSec,
        effectiveDurationSec,
      });
    }

    try {
      logger.info('Calling ElevenLabs Sound Generation API', {
        prompt: options.prompt,
        requestedDurationSec: options.durationSec,
        durationSeconds: effectiveDurationSec,
        modelId: this.defaultModel,
      });

      const response = await axios.post(
        'https://api.elevenlabs.io/v1/sound-generation',
        {
          text: options.prompt,
          duration_seconds: effectiveDurationSec,
          prompt_influence: 0.7,
          model_id: this.defaultModel,
        },
        {
          headers: {
            'xi-api-key': this.apiKey,
            'Content-Type': 'application/json',
          },
          responseType: 'arraybuffer',
          timeout: 45000,
        }
      );

      const audioBuffer = Buffer.from(response.data);

      return {
        audioBuffer,
        contentType: 'audio/mpeg',
        provider: this.name,
        model: this.defaultModel,
        durationSec: effectiveDurationSec,
        metadata: {
          prompt: options.prompt,
          externalProvider: 'elevenlabs',
          modelId: this.defaultModel,
          requestedDurationSec: options.durationSec,
          effectiveDurationSec,
        },
      };
    } catch (err: any) {
      const status = err.response?.status || 502;
      const message = parseProviderErrorMessage(
        err.response?.data,
        err.message || 'ElevenLabs API error'
      );
      logger.error('ElevenLabs provider error', { status, message });
      throw Errors.providerError(`ElevenLabs generation failed: ${message}`, 'provider_api_error', status);
    }
  }

  async cancelGeneration(): Promise<boolean> {
    return true;
  }
}
