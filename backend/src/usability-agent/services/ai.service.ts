import { Injectable, Logger } from '@nestjs/common';
import { GeminiImage, GeminiQuotaError, GeminiService } from './gemini.service';
import { LocalLlmService } from './local-llm.service';

export type AiProvider = 'gemini' | 'local';

export interface AiResult<T> {
  data: T;
  provider: AiProvider;
  /** Nombre del modelo que respondió, para el informe. */
  model: string;
  /** Motivo por el que se usó el modelo local en vez de Gemini (si pasó). */
  fallbackReason?: string;
}

/**
 * Decide qué IA responde cada consulta:
 * 1. Gemini, si hay API key y no se agotó la cuota.
 * 2. Si Gemini no está disponible o falla por cuota, límite, error del servidor o de red,
 *    el modelo local (LM Studio), si está encendido.
 * Los errores de Gemini que no se arreglan cambiando de modelo (p. ej. 400) no pasan al local.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    private readonly gemini: GeminiService,
    private readonly local: LocalLlmService,
  ) {}

  /** ¿Se va a usar Gemini en la próxima consulta? */
  get geminiUsable(): boolean {
    return this.gemini.isConfigured && !this.gemini.quotaExhausted;
  }

  /** ¿Hay alguna IA disponible? */
  async isAvailable(): Promise<boolean> {
    return this.geminiUsable || (await this.local.isAvailable());
  }

  /** Proveedor que se usará en la próxima consulta (para ajustar corridas y mensajes). */
  async nextProvider(): Promise<AiProvider | null> {
    if (this.geminiUsable) return 'gemini';
    return (await this.local.isAvailable()) ? 'local' : null;
  }

  /** Aviso para el informe cuando no respondió ninguna IA. */
  unavailableReason(): string {
    const gemini = !this.gemini.isConfigured ? 'GEMINI_API_KEY no está configurada' : new GeminiQuotaError().message.replace(/\.$/, '');
    return `${gemini}. Tampoco está disponible el modelo local (${this.local.unavailableReason ?? this.local.baseUrl}), así que solo se ejecutó el análisis automático ` +
      '(axe-core y teclado): las heurísticas, Gestalt e ISO quedan "No verificable". Para usar el modelo local, abra LM Studio y ejecute "npm run ia-local".';
  }

  get localModelName(): string {
    return `${this.local.model} (local)`;
  }

  async generateJson<T = unknown>(systemPrompt: string, userPrompt: string, images: GeminiImage[] = [], schema?: object): Promise<AiResult<T>> {
    let fallbackReason: string;
    if (this.geminiUsable) {
      try {
        const data = await this.gemini.generateJson<T>(systemPrompt, userPrompt, images, schema);
        return { data, provider: 'gemini', model: this.gemini.model };
      } catch (e: any) {
        if (!shouldFallback(e)) throw e;
        // El detalle técnico va al registro; el informe solo dice el motivo en palabras simples
        this.logger.warn(`Gemini falló: ${String(e?.message).slice(0, 300)}`);
        fallbackReason = e instanceof GeminiQuotaError ? 'se agotó la cuota de Gemini' : 'Gemini no respondió';
      }
    } else {
      fallbackReason = this.gemini.isConfigured ? 'se agotó la cuota de Gemini' : 'no hay GEMINI_API_KEY';
    }

    if (!(await this.local.isAvailable())) {
      throw new Error(
        `${capitalize(fallbackReason)} y el modelo local no está disponible (${this.local.baseUrl}, modelo ${this.local.model}). ` +
          'Abra LM Studio y cargue el modelo con "npm run ia-local".',
      );
    }
    this.logger.warn(`Usando el modelo local porque ${fallbackReason}.`);
    const data = await this.local.generateJson<T>(systemPrompt, userPrompt, images, schema);
    return { data, provider: 'local', model: this.localModelName, fallbackReason };
  }
}

/** Errores de Gemini que justifican pasar al modelo local. */
export function shouldFallback(e: unknown): boolean {
  if (e instanceof GeminiQuotaError) return true;
  const msg = String((e as any)?.message ?? '');
  if ((e as any)?.name === 'AbortError' || /timeout|aborted/i.test(msg)) return true;
  if (/fetch failed|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT/i.test(msg)) return true;
  const status = /Gemini respondió (\d{3})/.exec(msg)?.[1];
  return !!status && (status === '429' || status.startsWith('5'));
}

function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
