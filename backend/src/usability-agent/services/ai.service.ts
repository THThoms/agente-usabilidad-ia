import { Injectable, Logger } from '@nestjs/common';
import { GeminiImage, GeminiQuotaError, GeminiService } from './gemini.service';
import { LocalLlmService } from './local-llm.service';
import { NvidiaQuotaError, NvidiaService } from './nvidia.service';

export type AiProvider = 'gemini' | 'nvidia' | 'local';

export interface AiResult<T> {
  data: T;
  provider: AiProvider;
  /** Nombre del modelo que respondió, para el informe. */
  model: string;
  /** Motivo por el que no respondió Gemini (si pasó). */
  fallbackReason?: string;
}

/**
 * Decide qué IA responde cada consulta, en este orden:
 * 1. Gemini, si hay API key y no se agotó la cuota.
 * 2. NVIDIA (modelo con visión en la nube), si hay NVIDIA_API_KEY.
 * 3. El modelo local (LM Studio), si está encendido.
 * Se pasa al siguiente ante cuota agotada, límite, error del servidor o de red. Los errores que no se
 * arreglan cambiando de modelo (p. ej. un 400 de una petición mal formada) no pasan al siguiente.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    private readonly gemini: GeminiService,
    private readonly nvidia: NvidiaService,
    private readonly local: LocalLlmService,
  ) {}

  /** ¿Se va a usar Gemini en la próxima consulta? */
  get geminiUsable(): boolean {
    return this.gemini.isConfigured && !this.gemini.quotaExhausted;
  }

  /** ¿Hay alguna IA disponible? */
  async isAvailable(): Promise<boolean> {
    return this.geminiUsable || this.nvidia.usable || (await this.local.isAvailable());
  }

  /** Proveedor que se usará en la próxima consulta (para ajustar corridas y mensajes). */
  async nextProvider(): Promise<AiProvider | null> {
    if (this.geminiUsable) return 'gemini';
    if (this.nvidia.usable) return 'nvidia';
    return (await this.local.isAvailable()) ? 'local' : null;
  }

  /** Aviso para el informe cuando no respondió ninguna IA. */
  unavailableReason(): string {
    const gemini = !this.gemini.isConfigured ? 'GEMINI_API_KEY no está configurada' : new GeminiQuotaError().message.replace(/\.$/, '');
    const nvidia = !this.nvidia.isConfigured ? 'no hay NVIDIA_API_KEY' : 'NVIDIA no tiene créditos';
    return `${gemini}; ${nvidia}. Tampoco está disponible el modelo local (${this.local.unavailableReason ?? this.local.baseUrl}), así que solo se ejecutó el análisis automático ` +
      '(axe-core y teclado): las heurísticas, Gestalt e ISO quedan "No verificable". Para usar el modelo local, abra LM Studio y ejecute "npm run ia-local".';
  }

  get localModelName(): string {
    return `${this.local.model} (local)`;
  }

  get nvidiaModelName(): string {
    return `${this.nvidia.model} (NVIDIA)`;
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

    if (this.nvidia.usable) {
      try {
        const data = await this.nvidia.generateJson<T>(systemPrompt, userPrompt, images, schema);
        return { data, provider: 'nvidia', model: this.nvidiaModelName, fallbackReason };
      } catch (e: any) {
        if (!(e instanceof NvidiaQuotaError) && !shouldFallback(e)) throw e;
        this.logger.warn(`NVIDIA falló: ${String(e?.message).slice(0, 300)}`);
        fallbackReason += e instanceof NvidiaQuotaError ? ' y NVIDIA no tiene créditos' : ' y NVIDIA no respondió';
      }
    }

    if (!(await this.local.isAvailable())) {
      throw new Error(
        `${capitalize(fallbackReason)}, y el modelo local no está disponible (${this.local.unavailableReason ?? this.local.baseUrl}). ` +
          'Abra LM Studio y cargue el modelo con "npm run ia-local".',
      );
    }
    this.logger.warn(`Usando el modelo local porque ${fallbackReason}.`);
    const data = await this.local.generateJson<T>(systemPrompt, userPrompt, images, schema);
    return { data, provider: 'local', model: this.localModelName, fallbackReason };
  }
}

/** Errores que justifican pasar a la siguiente IA (cuota, límite, servidor, red o tiempo agotado). */
export function shouldFallback(e: unknown): boolean {
  if (e instanceof GeminiQuotaError || e instanceof NvidiaQuotaError) return true;
  const msg = String((e as any)?.message ?? '');
  if ((e as any)?.name === 'AbortError' || (e as any)?.name === 'TimeoutError' || /timeout|aborted/i.test(msg)) return true;
  if (/fetch failed|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT/i.test(msg)) return true;
  if (/se quedó sin tokens|no devolvió texto|no es JSON válido/i.test(msg)) return true;
  const status = /(?:Gemini|NVIDIA) respondió (\d{3})/.exec(msg)?.[1];
  return !!status && (status === '429' || status.startsWith('5'));
}

function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
