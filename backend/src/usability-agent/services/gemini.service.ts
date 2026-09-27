import { Injectable, Logger } from '@nestjs/common';

export interface GeminiImage {
  mimeType: 'image/jpeg' | 'image/png';
  data: Buffer;
  caption: string;
}

/**
 * Cliente mínimo de la API REST de Gemini (generateContent).
 * Fuerza salida JSON y reintenta ante errores 429/5xx.
 */
@Injectable()
export class GeminiService {
  private readonly logger = new Logger(GeminiService.name);

  get apiKey(): string | undefined {
    return process.env.GEMINI_API_KEY || undefined;
  }

  get model(): string {
    return process.env.GEMINI_MODEL || 'gemini-3.5-flash';
  }

  get isConfigured(): boolean {
    return !!this.apiKey;
  }

  async generateJson<T = unknown>(systemPrompt: string, userPrompt: string, images: GeminiImage[] = []): Promise<T> {
    if (!this.apiKey) throw new Error('GEMINI_API_KEY no está configurada');
    const base = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta';
    const endpoint = `${base}/models/${encodeURIComponent(this.model)}:generateContent`;

    const parts: any[] = [];
    for (const img of images) {
      parts.push({ text: img.caption });
      parts.push({ inlineData: { mimeType: img.mimeType, data: img.data.toString('base64') } });
    }
    parts.push({ text: userPrompt });

    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
    });

    const maxAttempts = 3;
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Number(process.env.GEMINI_TIMEOUT_MS ?? 120000));
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
          body,
          signal: controller.signal,
        });
        if (res.status === 429 || res.status >= 500) {
          lastError = new Error(`Gemini respondió ${res.status}: ${(await res.text()).slice(0, 300)}`);
          await sleep(2000 * attempt);
          continue;
        }
        if (!res.ok) {
          throw new Error(`Gemini respondió ${res.status}: ${(await res.text()).slice(0, 500)}`);
        }
        const json: any = await res.json();
        const text: string = (json?.candidates?.[0]?.content?.parts ?? [])
          .filter((p: any) => typeof p.text === 'string' && !p.thought)
          .map((p: any) => p.text)
          .join('');
        if (!text) {
          const reason = json?.candidates?.[0]?.finishReason ?? json?.promptFeedback?.blockReason ?? 'sin contenido';
          throw new Error(`Gemini no devolvió texto (${reason})`);
        }
        return parseJsonLoose<T>(text);
      } catch (e: any) {
        lastError = e;
        const retriable = e?.name === 'AbortError' || /fetch failed|ECONNRESET|JSON/i.test(String(e?.message));
        if (!retriable || attempt === maxAttempts) break;
        this.logger.warn(`Intento ${attempt} fallido: ${e.message}`);
        await sleep(1500 * attempt);
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Acepta JSON puro o envuelto en ```json ... ``` */
export function parseJsonLoose<T>(text: string): T {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.search(/[\[{]/);
    const end = Math.max(cleaned.lastIndexOf('}'), cleaned.lastIndexOf(']'));
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1)) as T;
    throw new Error('La respuesta de la IA no es JSON válido');
  }
}
