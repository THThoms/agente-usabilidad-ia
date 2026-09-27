import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import type { GeminiImage } from './gemini.service';
import { parseJsonLoose } from './gemini.service';

interface LocalModelInfo {
  id: string;
  type?: string;
  state?: string;
}

/** Elige el modelo: el configurado si ve imágenes; si no, uno con visión (cargado primero). */
export function chooseVisionModel(models: LocalModelInfo[], preferred?: string): { id: string | null; reason?: string } {
  const typed = models.some((m) => m.type);
  if (!typed) {
    // Servidor sin información de tipo (p. ej. Ollama): se confía en el modelo configurado
    const id = preferred && models.some((m) => m.id === preferred) ? preferred : null;
    return id ? { id } : { id: null, reason: `el servidor no tiene el modelo "${preferred}"` };
  }
  const vision = models.filter((m) => m.type === 'vlm');
  if (preferred && vision.some((m) => m.id === preferred)) return { id: preferred };
  const pick = vision.find((m) => m.state === 'loaded') ?? vision.find((m) => /qwen/i.test(m.id)) ?? vision[0];
  if (!pick) return { id: null, reason: 'LM Studio no tiene ningún modelo con visión (falta el archivo mmproj del modelo)' };
  return {
    id: pick.id,
    reason: preferred ? `"${preferred}" no puede ver imágenes; se usa "${pick.id}"` : undefined,
  };
}

/**
 * Modelo local con visión servido por LM Studio (o cualquier servidor compatible con la API de OpenAI,
 * p. ej. Ollama en /v1). Se usa como respaldo cuando Gemini no está disponible.
 *
 * Medido con Qwen3.5-9B en una RTX 5060 de 8 GB (ver README, "IA de respaldo local"):
 * - Cargado con --parallel 1: Qwen3.5 usa atención híbrida y el contexto ocupa poca VRAM; con 32k va a ~35 tokens/s.
 * - reasoning_effort "none": sin él, Qwen3.5 "piensa" cientos de tokens antes de responder (x10 más lento).
 * - El modelo se elige solo entre los que ven imágenes (tipo "vlm" en LM Studio).
 * - Consultas idénticas se responden una vez (temperatura 0: la respuesta sería la misma).
 */
@Injectable()
export class LocalLlmService {
  private readonly logger = new Logger(LocalLlmService.name);
  /** Una consulta a la vez: la GPU es una sola y en paralelo solo se estorban. */
  private queue: Promise<unknown> = Promise.resolve();
  private health: { ok: boolean; at: number; model: string | null; reason?: string } | null = null;
  private readonly cache = new Map<string, { at: number; promise: Promise<unknown> }>();

  get baseUrl(): string {
    return (process.env.LOCAL_LLM_URL || 'http://localhost:1234/v1').replace(/\/$/, '');
  }

  /** Modelo en uso: el que se encontró con visión, o el configurado. */
  get model(): string {
    return this.health?.model ?? (process.env.LOCAL_LLM_MODEL || 'qwen3.5-9b-vision');
  }

  /** Por qué no está disponible (para el aviso del informe). */
  get unavailableReason(): string | undefined {
    return this.health?.ok ? undefined : this.health?.reason;
  }

  /** LOCAL_LLM_ENABLED=false desactiva el respaldo local. */
  get enabled(): boolean {
    return process.env.LOCAL_LLM_ENABLED !== 'false';
  }

  /** ¿Responde el servidor local y tiene un modelo con visión? (se revisa como máximo cada 30 s) */
  async isAvailable(): Promise<boolean> {
    if (!this.enabled) return false;
    if (this.health && Date.now() - this.health.at < 30_000) return this.health.ok;
    const preferred = process.env.LOCAL_LLM_MODEL || undefined;
    let models: LocalModelInfo[] = [];
    let reason: string | undefined;
    try {
      // LM Studio informa el tipo de cada modelo (llm / vlm) en su API propia; si no existe, se usa la de OpenAI
      const root = this.baseUrl.replace(/\/v1$/, '');
      const rich = await fetch(`${root}/api/v0/models`, { signal: AbortSignal.timeout(2500) }).catch(() => null);
      const res = rich?.ok ? rich : await fetch(`${this.baseUrl}/models`, { signal: AbortSignal.timeout(2500) });
      models = res.ok ? ((await res.json()) as any)?.data ?? [] : [];
      if (!res.ok) reason = `el servidor local respondió ${res.status}`;
    } catch {
      reason = `no responde el servidor local (${this.baseUrl})`;
    }
    const choice = models.length ? chooseVisionModel(models, preferred) : { id: null, reason: reason ?? 'el servidor local no tiene modelos' };
    if (choice.id && choice.reason) this.logger.warn(choice.reason);
    if (!choice.id) this.logger.warn(`Modelo local no disponible: ${choice.reason}`);
    this.health = { ok: !!choice.id, at: Date.now(), model: choice.id, reason: choice.reason };
    return this.health.ok;
  }

  generateJson<T = unknown>(systemPrompt: string, userPrompt: string, images: GeminiImage[] = [], schema?: object): Promise<T> {
    const picked = pickLocalImages(images);
    // Con temperatura 0 una consulta idéntica da la misma respuesta: se calcula una sola vez
    const key = createHash('sha1')
      .update(this.model).update(systemPrompt).update(userPrompt).update(JSON.stringify(schema ?? null))
      .update(picked.map((i) => i.caption + createHash('sha1').update(i.data).digest('hex')).join('|'))
      .digest('hex');
    const now = Date.now();
    for (const [k, v] of this.cache) if (now - v.at > 10 * 60_000) this.cache.delete(k);
    const hit = this.cache.get(key);
    if (hit) return hit.promise as Promise<T>;

    const run = () => this.request<T>(systemPrompt, userPrompt, picked, schema);
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    this.cache.set(key, { at: now, promise: next });
    next.catch(() => this.cache.delete(key)); // los errores no se guardan
    if (this.cache.size > 40) this.cache.delete(this.cache.keys().next().value!);
    return next;
  }

  private async request<T>(systemPrompt: string, userPrompt: string, images: GeminiImage[], schema?: object): Promise<T> {
    const content: any[] = [];
    for (const img of images) {
      content.push({ type: 'text', text: img.caption });
      content.push({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.data.toString('base64')}` } });
    }
    content.push({ type: 'text', text: userPrompt });

    const started = Date.now();
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(Number(process.env.LOCAL_LLM_TIMEOUT_MS ?? 600_000)),
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        max_tokens: Number(process.env.LOCAL_LLM_MAX_TOKENS ?? 5000),
        reasoning_effort: 'none',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content },
        ],
        ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: 'respuesta', strict: true, schema: toJsonSchema(schema) } } } : {}),
      }),
    }).catch((e) => {
      this.health = null;
      throw new Error(`No se pudo conectar con el modelo local (${this.baseUrl}): ${e.message}`);
    });

    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = String(body?.error?.message ?? body?.error ?? res.statusText);
      if (/context|n_ctx|too long|exceed/i.test(msg)) {
        throw new Error(`La consulta no cabe en el contexto del modelo local. Cárguelo con más contexto (npm run ia-local) o use menos capturas. (${msg.slice(0, 160)})`);
      }
      throw new Error(`El modelo local respondió ${res.status}: ${msg.slice(0, 200)}`);
    }
    const choice = body?.choices?.[0];
    const text: string = choice?.message?.content ?? '';
    this.logger.log(
      `Modelo local: ${body?.usage?.prompt_tokens ?? '?'} tokens de entrada, ${body?.usage?.completion_tokens ?? '?'} de salida, ${((Date.now() - started) / 1000).toFixed(1)} s`,
    );
    if (choice?.finish_reason === 'length') throw new Error('El modelo local se quedó sin tokens antes de terminar la respuesta.');
    if (!text) throw new Error('El modelo local no devolvió texto.');
    return parseJsonLoose<T>(text);
  }
}

/**
 * El modelo local recibe solo la primera parte de escritorio y la primera pantalla móvil:
 * con todas las capturas la consulta no cabe en el contexto que permite una GPU de 8 GB.
 */
export function pickLocalImages(images: GeminiImage[]): GeminiImage[] {
  const max = Math.max(0, Number(process.env.LOCAL_LLM_MAX_IMAGES_PER_DEVICE ?? 1));
  const desktop = images.filter((i) => /ESCRITORIO/.test(i.caption)).slice(0, max);
  const mobile = images.filter((i) => /MÓVIL/.test(i.caption)).slice(0, max);
  const others = images.filter((i) => !/ESCRITORIO|MÓVIL/.test(i.caption));
  return [...desktop, ...mobile, ...others];
}

/**
 * Convierte el esquema de Gemini (tipos en mayúsculas, propertyOrdering) al JSON Schema estándar
 * que usa response_format de la API de OpenAI / LM Studio.
 */
export function toJsonSchema(schema: any): any {
  if (Array.isArray(schema)) return schema.map(toJsonSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: any = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'propertyOrdering') continue;
    if (key === 'type' && typeof value === 'string') out.type = value.toLowerCase();
    else if (key === 'properties') {
      out.properties = Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, toJsonSchema(v)]));
    } else out[key] = toJsonSchema(value);
  }
  if (out.type === 'object') {
    out.additionalProperties = false;
    // El orden de las propiedades guía al modelo (evidencia antes del resultado)
    if (schema.propertyOrdering && out.properties) {
      out.properties = Object.fromEntries(
        (schema.propertyOrdering as string[]).filter((k) => k in out.properties).map((k) => [k, out.properties[k]]),
      );
    }
  }
  return out;
}
