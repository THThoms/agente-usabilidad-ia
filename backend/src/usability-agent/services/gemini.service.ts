import { Injectable, Logger } from '@nestjs/common';

export interface GeminiImage {
  mimeType: 'image/jpeg' | 'image/png';
  data: Buffer;
  caption: string;
}

/** La cuota de la API key se agotó: reintentar no sirve hasta que se renueve. */
export class GeminiQuotaError extends Error {
  constructor() {
    super('Se agotó la cuota de la API de Gemini (límite del plan o diario). Espere a que se renueve o use otra API key; mientras tanto solo se ejecuta el análisis automático.');
  }
}

/** Minutos que se deja de llamar a Gemini tras un error de cuota. */
const QUOTA_COOLDOWN_MS = 10 * 60 * 1000;

/** Extrae el mensaje legible de una respuesta de error de Gemini ({"error": {"message": ...}}). */
export function geminiErrorMessage(status: number, body: string): string {
  let message = body;
  try {
    message = JSON.parse(body)?.error?.message ?? body;
  } catch {
    /* no es JSON */
  }
  return `Gemini respondió ${status}: ${String(message).replace(/\s+/g, ' ').trim().slice(0, 220)}`;
}

export function isQuotaExhausted(status: number, body: string): boolean {
  return status === 429 && /quota|billing|RESOURCE_EXHAUSTED.*(day|daily)/i.test(body);
}

/**
 * Cliente mínimo de la API REST de Gemini (generateContent).
 * Fuerza salida JSON (con esquema fijo si se entrega) y reintenta ante errores 429/5xx.
 * Admite varias API keys (GEMINI_API_KEY y GEMINI_API_KEYS, separadas por comas): si una agota su cuota,
 * pasa a la siguiente; solo cuando todas están agotadas deja de llamar a Gemini durante unos minutos.
 * Temperatura 0 y semilla fija para que dos evaluaciones de la misma página se parezcan lo más posible.
 */
@Injectable()
export class GeminiService {
  private readonly logger = new Logger(GeminiService.name);
  /** Hasta cuándo está agotada la cuota de cada key (por posición en la lista). */
  private exhaustedUntil: number[] = [];

  /** Todas las keys configuradas, sin repetir: GEMINI_API_KEY primero y luego GEMINI_API_KEYS. */
  get apiKeys(): string[] {
    const all = [process.env.GEMINI_API_KEY, ...(process.env.GEMINI_API_KEYS ?? '').split(',')]
      .map((k) => (k ?? '').trim())
      .filter(Boolean);
    return [...new Set(all)];
  }

  /** Índice de la primera key con cuota, o -1 si todas están agotadas. */
  private availableKey(): number {
    return this.apiKeys.findIndex((_, i) => !(Date.now() < (this.exhaustedUntil[i] ?? 0)));
  }

  /** true mientras todas las keys esperan a que se renueve su cuota (no se hacen llamadas). */
  get quotaExhausted(): boolean {
    return this.isConfigured && this.availableKey() < 0;
  }

  get apiKey(): string | undefined {
    return this.apiKeys[0];
  }

  get model(): string {
    return process.env.GEMINI_MODEL || 'gemini-3.5-flash';
  }

  get isConfigured(): boolean {
    return !!this.apiKey;
  }

  async generateJson<T = unknown>(
    systemPrompt: string,
    userPrompt: string,
    images: GeminiImage[] = [],
    schema?: object,
  ): Promise<T> {
    if (!this.apiKey) throw new Error('GEMINI_API_KEY no está configurada');
    let keyIndex = this.availableKey();
    if (keyIndex < 0) throw new GeminiQuotaError();
    const base = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta';
    const endpoint = `${base}/models/${encodeURIComponent(this.model)}:generateContent`;

    const parts: any[] = [];
    for (const img of images) {
      parts.push({ text: img.caption });
      parts.push({ inlineData: { mimeType: img.mimeType, data: img.data.toString('base64') } });
    }
    parts.push({ text: userPrompt });

    const temperature = Number(process.env.GEMINI_TEMPERATURE ?? 0);
    const seed = Number(process.env.GEMINI_SEED ?? 42);
    let useSchema = !!schema;
    const buildBody = () =>
      JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature,
          seed,
          ...(useSchema ? { responseSchema: schema } : {}),
        },
      });

    const maxAttempts = 3;
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Number(process.env.GEMINI_TIMEOUT_MS ?? 120000));
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKeys[keyIndex] },
          body: buildBody(),
          signal: controller.signal,
        });
        if (res.status === 429 || res.status >= 500) {
          const text = await res.text();
          if (isQuotaExhausted(res.status, text)) {
            this.exhaustedUntil[keyIndex] = Date.now() + QUOTA_COOLDOWN_MS;
            const next = this.availableKey();
            if (next >= 0) {
              // Otra key todavía tiene cuota: se repite la consulta con ella sin contar el intento
              this.logger.warn(`Cuota agotada en la key #${keyIndex + 1} de Gemini; se usa la key #${next + 1}.`);
              keyIndex = next;
              attempt--;
              continue;
            }
            this.logger.warn(`Cuota agotada en todas las keys de Gemini; sin llamadas durante ${QUOTA_COOLDOWN_MS / 60000} min. ${geminiErrorMessage(res.status, text)}`);
            throw new GeminiQuotaError();
          }
          lastError = new Error(geminiErrorMessage(res.status, text));
          await sleep(2000 * attempt);
          continue;
        }
        if (res.status === 400 && useSchema) {
          // Si el modelo no acepta el esquema, se reintenta sin él (el backend valida igual la respuesta)
          this.logger.warn(`Gemini rechazó el esquema; se reintenta sin él: ${(await res.text()).slice(0, 200)}`);
          useSchema = false;
          attempt--;
          continue;
        }
        if (!res.ok) {
          throw new Error(geminiErrorMessage(res.status, await res.text()));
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
