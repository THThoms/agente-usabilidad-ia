import { Injectable, Logger } from '@nestjs/common';
import type { GeminiImage } from './gemini.service';
import { parseJsonLoose } from './gemini.service';
import { toJsonSchema } from './local-llm.service';

/** Los créditos o el límite de NVIDIA se agotaron: reintentar no sirve hasta que se renueven. */
export class NvidiaQuotaError extends Error {
  constructor() {
    super('Se agotaron los créditos o el límite de la API de NVIDIA.');
  }
}

const QUOTA_COOLDOWN_MS = 10 * 60 * 1000;

/**
 * Modelos de NVIDIA (build.nvidia.com, API compatible con OpenAI).
 * - Evaluación: modelo con visión (por defecto Nemotron 3.5 Super VL, 120B), segunda opción cuando Gemini no responde.
 * - Rediseño: el mismo modelo escribe la página con las mejoras aplicadas (ver RedesignService).
 * Sin "pensamiento" (chat_template_kwargs.enable_thinking = false): responde en segundos y no gasta tokens en razonar.
 */
@Injectable()
export class NvidiaService {
  private readonly logger = new Logger(NvidiaService.name);
  private exhaustedUntil = 0;

  get apiKey(): string | undefined {
    return process.env.NVIDIA_API_KEY || undefined;
  }

  get baseUrl(): string {
    return (process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, '');
  }

  get model(): string {
    return process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b';
  }

  get redesignModel(): string {
    return process.env.NVIDIA_REDESIGN_MODEL || this.model;
  }

  get isConfigured(): boolean {
    return !!this.apiKey && process.env.NVIDIA_ENABLED !== 'false';
  }

  get quotaExhausted(): boolean {
    return Date.now() < this.exhaustedUntil;
  }

  get usable(): boolean {
    return this.isConfigured && !this.quotaExhausted;
  }

  async generateJson<T = unknown>(systemPrompt: string, userPrompt: string, images: GeminiImage[] = [], schema?: object): Promise<T> {
    const text = await this.chat({
      model: this.model,
      system: systemPrompt,
      user: userPrompt,
      images,
      maxTokens: Number(process.env.NVIDIA_MAX_TOKENS ?? 8000),
      temperature: 0,
      schema,
    });
    return parseJsonLoose<T>(text);
  }

  /** Texto libre (p. ej. el HTML del rediseño). */
  completeText(userPrompt: string, images: GeminiImage[], maxTokens = 12000): Promise<string> {
    return this.chat({ model: this.redesignModel, user: userPrompt, images, maxTokens, temperature: 0.2, timeoutMs: 300_000 });
  }

  private async chat(o: {
    model: string; system?: string; user: string; images: GeminiImage[]; maxTokens: number; temperature: number;
    schema?: object; timeoutMs?: number;
  }): Promise<string> {
    if (!this.apiKey) throw new Error('NVIDIA_API_KEY no está configurada');
    if (this.quotaExhausted) throw new NvidiaQuotaError();
    const content: any[] = [];
    for (const img of o.images) {
      content.push({ type: 'text', text: img.caption });
      content.push({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.data.toString('base64')}` } });
    }
    content.push({ type: 'text', text: o.user });
    const body = JSON.stringify({
      model: o.model,
      temperature: o.temperature,
      max_tokens: o.maxTokens,
      chat_template_kwargs: { enable_thinking: false },
      messages: [...(o.system ? [{ role: 'system', content: o.system }] : []), { role: 'user', content }],
      ...(o.schema ? { response_format: { type: 'json_schema', json_schema: { name: 'respuesta', strict: true, schema: toJsonSchema(o.schema) } } } : {}),
    });

    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const started = Date.now();
      try {
        const res = await fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
          body,
          signal: AbortSignal.timeout(o.timeoutMs ?? Number(process.env.NVIDIA_TIMEOUT_MS ?? 180_000)),
        });
        const raw = await res.text();
        if (res.status === 402 || (res.status === 429 && /credit|quota|limit exceeded/i.test(raw))) {
          this.exhaustedUntil = Date.now() + QUOTA_COOLDOWN_MS;
          this.logger.warn(`NVIDIA sin créditos o en el límite (${res.status}); sin llamadas durante 10 min.`);
          throw new NvidiaQuotaError();
        }
        if (res.status === 429 || res.status >= 500) {
          lastError = new Error(nvidiaErrorMessage(res.status, raw));
          await new Promise((r) => setTimeout(r, 2000 * attempt));
          continue;
        }
        if (!res.ok) throw new Error(nvidiaErrorMessage(res.status, raw));
        const json = JSON.parse(raw);
        const choice = json?.choices?.[0];
        const text: string = choice?.message?.content ?? '';
        this.logger.log(
          `NVIDIA ${o.model}: ${json?.usage?.prompt_tokens ?? '?'} tokens de entrada, ${json?.usage?.completion_tokens ?? '?'} de salida, ${((Date.now() - started) / 1000).toFixed(1)} s`,
        );
        if (choice?.finish_reason === 'length') throw new Error('NVIDIA se quedó sin tokens antes de terminar la respuesta.');
        if (!text) throw new Error('NVIDIA no devolvió texto.');
        return text;
      } catch (e: any) {
        if (e instanceof NvidiaQuotaError) throw e;
        lastError = e;
        const retriable = e?.name === 'TimeoutError' || e?.name === 'AbortError' || /fetch failed|ECONNRESET/i.test(String(e?.message));
        if (!retriable || attempt === 3) break;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

export function nvidiaErrorMessage(status: number, body: string): string {
  let message = body;
  try {
    const j = JSON.parse(body);
    message = j?.error?.message ?? j?.detail ?? j?.title ?? body;
    if (typeof message !== 'string') message = JSON.stringify(message);
  } catch {
    /* no es JSON */
  }
  return `NVIDIA respondió ${status}: ${String(message).replace(/\s+/g, ' ').trim().slice(0, 220)}`;
}
