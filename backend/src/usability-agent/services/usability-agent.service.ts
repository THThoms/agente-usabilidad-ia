import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { BehaviorSubject, Observable, of } from 'rxjs';
import {
  Criterion, GESTALT_LAWS, ISO_9241_210_PRINCIPLES, NIELSEN_HEURISTICS,
} from '../domain/criteria';
import { gestaltPrompt, heuristicPrompt, journeySynthesisPrompt, synthesisPrompt, SYSTEM_PROMPT } from '../domain/prompts';
import {
  AccessibilityResult, CriterionEvaluation, EvaluationReport, FlowStep, JobState, JourneyReport, MatrixScore, PageSnapshot,
  StoredReport,
} from '../domain/report.types';
import { gestaltSchema, heuristicSchema, SYNTHESIS_SCHEMA } from '../domain/schemas';
import { contextCriteria, EvaluationContext } from '../domain/page-context';
import {
  aggregateJourneyScores, asArray, computeScores, fallbackBacklog, journeyFallbackBacklog, mergeCriteriaRuns, mergeMatrixRuns,
  normalizeBacklog, normalizeCriteria, normalizeMatrix, normalizeRecommendations, summarizePage, weakestPageIndex,
  fallbackRecommendations, journeyFallbackRecommendations, sectionScore,
} from '../domain/scoring';
import { EvaluationStoreService, StoredEvaluation } from './evaluation-store.service';
import { AiResult, AiService } from './ai.service';
import { GeminiImage, GeminiQuotaError } from './gemini.service';
import { Checkpoint, LoginCredentials, PageCrawlerService, ProgressFn } from './page-crawler.service';
import { RedesignService } from './redesign.service';

/** Evaluaciones que corren a la vez (cada una abre 2 navegadores y hace varias consultas a la IA). */
const MAX_CONCURRENT = Math.max(1, Number(process.env.USABILITY_MAX_CONCURRENT ?? 2));
/** Evaluaciones que pueden esperar en cola; más allá se responde 503. */
const MAX_QUEUE = Math.max(0, Number(process.env.USABILITY_MAX_QUEUE ?? 10));
/** 1 = una corrida de IA; 2 = dos corridas y se marcan los criterios en los que la IA no coincide consigo misma. */
const CONSISTENCY_RUNS = Math.min(3, Math.max(1, Number(process.env.USABILITY_CONSISTENCY_RUNS ?? 1)));
/** Corridas cuando responde el modelo local (lento): 1 por defecto. */
/** Corridas cuando responde NVIDIA (temperatura 0, respuestas iguales): 1 por defecto. */
const NVIDIA_CONSISTENCY_RUNS = Math.min(3, Math.max(1, Number(process.env.NVIDIA_CONSISTENCY_RUNS ?? 1)));
const LOCAL_CONSISTENCY_RUNS = Math.min(3, Math.max(1, Number(process.env.LOCAL_LLM_CONSISTENCY_RUNS ?? 1)));
/** Tiempo que un trabajo terminado sigue en memoria para que el frontend lea su estado. */
const JOB_TTL_MS = 15 * 60 * 1000;
/** Máximo de páginas (pasos `evaluate`) en un recorrido. */
export const MAX_JOURNEY_PAGES = 5;
/** Genera la imagen del rediseño al terminar cada evaluación de una página (si NVIDIA está configurado). */
const REDESIGN_AUTO = process.env.REDESIGN_AUTO !== 'false';

interface Job {
  state: BehaviorSubject<JobState>;
  url: string;
  steps: FlowStep[];
  /** Solo en memoria y solo hasta terminar la captura; luego se borran. */
  credentials?: LoginCredentials;
  /** Para el informe: solo se anota que se inició sesión (y en qué URL), nunca el usuario ni la contraseña. */
  loginUsed?: boolean;
  loginUrl?: string;
  /** El usuario pidió detenerla: se corta en el siguiente punto de avance. */
  cancelled?: boolean;
  /** Tipo de página y usuario objetivo. */
  context?: EvaluationContext;
}

/** Se lanza en el siguiente punto de avance después de que el usuario detiene la evaluación. */
class EvaluationCancelled extends Error {
  constructor() {
    super('Evaluación detenida por el usuario.');
  }
}

/** Tramo de la barra de progreso: convierte una fracción 0-1 en porcentaje. */
type Span = [number, number];
const within = ([a, b]: Span, frac: number) => Math.round(a + (b - a) * frac);

/**
 * Orquestador del agente:
 * 1. Recibe la URL y crea un trabajo en segundo plano (cola con límite de concurrencia).
 * 2. Captura la página, o cada página marcada con `evaluate` en el flujo (recorrido).
 * 3. Por cada página: la IA evalúa Nielsen + ISO + matriz y Gestalt (N corridas si USABILITY_CONSISTENCY_RUNS > 1),
 *    el backend calcula los puntajes (no los decide la IA) y la IA redacta el resumen y el backlog.
 * 4. En un recorrido, además: puntaje promedio, página más débil y una síntesis del recorrido completo.
 * 5. Guarda todo en SQLite. El progreso se emite por SSE.
 */
@Injectable()
export class UsabilityAgentService {
  private readonly logger = new Logger(UsabilityAgentService.name);
  private readonly jobs = new Map<string, Job>();
  private running = 0;
  private readonly waiting: { id: string; start: () => void }[] = [];

  constructor(
    private readonly crawler: PageCrawlerService,
    private readonly ai: AiService,
    private readonly store: EvaluationStoreService,
    private readonly redesign: RedesignService,
  ) {}

  // ------------------------------------------------------------------ trabajos

  /** Crea la evaluación y responde al instante; el trabajo sigue en segundo plano. */
  start(url: string, steps: FlowStep[] = [], credentials?: LoginCredentials, context?: EvaluationContext): JobState {
    if (this.running >= MAX_CONCURRENT && this.waiting.length >= MAX_QUEUE) {
      throw new ServiceUnavailableException('Hay demasiadas evaluaciones en curso. Intente de nuevo en unos minutos.');
    }
    // Con inicio de sesión se evalúa también la pantalla de login: siempre es un recorrido
    const evaluates = steps.filter((s) => s.action === 'evaluate').length;
    const pagesTotal = credentials ? Math.max(1, evaluates) + 1 : Math.max(1, evaluates);
    const id = randomUUID();
    const state = new BehaviorSubject<JobState>({
      id, url, kind: evaluates > 0 || credentials ? 'journey' : 'page', pagesTotal,
      status: 'queued', progress: 0, step: 'En cola…', queuePosition: null, error: null, createdAt: new Date().toISOString(), startedAt: null,
    });
    const job: Job = { state, url, steps, credentials: credentials ? { ...credentials } : undefined, context };
    this.jobs.set(id, job);

    const run = () => void this.runJob(id, job);
    if (this.running < MAX_CONCURRENT) {
      this.running++;
      run();
    } else {
      this.waiting.push({ id, start: run });
      this.updateQueuePositions();
    }
    return state.value;
  }

  private updateQueuePositions() {
    this.waiting.forEach((w, i) => {
      const job = this.jobs.get(w.id);
      job && this.emit(job, { queuePosition: i + 1, step: `En cola (posición ${i + 1})…` });
    });
  }

  private emit(job: Job, patch: Partial<JobState>) {
    job.state.next({ ...job.state.value, ...patch });
  }

  private async runJob(id: string, job: Job) {
    const progress: ProgressFn = (p, step) => {
      if (job.cancelled) throw new EvaluationCancelled();
      this.emit(job, { status: 'running', progress: p, step, queuePosition: null });
    };
    try {
      this.emit(job, { startedAt: new Date().toISOString() });
      progress(3, 'Iniciando…');
      if (job.state.value.kind === 'journey') await this.evaluateJourney(id, job, progress);
      else await this.evaluatePage(id, job, progress);
      this.emit(job, { status: 'done', progress: 100, step: 'Evaluación terminada.' });
    } catch (e: any) {
      if (job.cancelled) {
        // No se guarda nada a medias: se borran las páginas ya guardadas de un recorrido o el informe recién guardado
        await this.store.delete(id).catch(() => undefined);
        this.logger.log(`Evaluación ${id} detenida por el usuario.`);
        this.emit(job, { status: 'cancelled', step: 'Evaluación detenida.', error: null });
        return;
      }
      const message = e?.response?.message ?? e?.message ?? 'No se pudo completar la evaluación.';
      this.logger.error(`Evaluación ${id} falló: ${message}`);
      this.emit(job, { status: 'error', step: 'Error', error: Array.isArray(message) ? message.join(' ') : String(message) });
    } finally {
      job.credentials = undefined;
      job.state.complete();
      setTimeout(() => this.jobs.delete(id), JOB_TTL_MS).unref();
      const next = this.waiting.shift();
      if (next) {
        next.start(); // el cupo pasa directamente al siguiente
        this.updateQueuePositions();
      } else {
        this.running--;
      }
    }
  }

  /** Detiene una evaluación: si espera en la cola sale de ella; si está corriendo se corta en el siguiente paso. */
  cancel(id: string): JobState {
    const job = this.jobs.get(id);
    if (!job) throw new NotFoundException('La evaluación ya terminó o no existe.');
    const st = job.state.value.status;
    if (st === 'done' || st === 'error' || st === 'cancelled') return job.state.value;
    job.credentials = undefined;
    const queued = this.waiting.findIndex((w) => w.id === id);
    if (queued >= 0) {
      this.waiting.splice(queued, 1);
      this.emit(job, { status: 'cancelled', step: 'Evaluación detenida.', queuePosition: null });
      job.state.complete();
      setTimeout(() => this.jobs.delete(id), JOB_TTL_MS).unref();
      this.updateQueuePositions();
    } else {
      job.cancelled = true;
      this.emit(job, { step: 'Deteniendo la evaluación…' });
    }
    return job.state.value;
  }

  status(id: string): JobState {
    const job = this.jobs.get(id);
    if (job) return job.state.value;
    const report = this.store.getReport(id);
    if (report) return doneState(report);
    throw new NotFoundException('Evaluación no encontrada.');
  }

  /** Flujo de estados para SSE: emite el estado actual y cada cambio hasta terminar. */
  watch(id: string): Observable<JobState> {
    const job = this.jobs.get(id);
    if (job) return job.state.asObservable();
    return of(this.status(id));
  }

  // ------------------------------------------------------------- consultas

  /** Informe JSON de una página o de un recorrido. */
  getReport(id: string): StoredReport {
    const report = this.store.getReport(id);
    if (report) return report;
    if (this.jobs.has(id)) throw new NotFoundException('La evaluación aún está en curso.');
    throw new NotFoundException('Evaluación no encontrada.');
  }

  /** Página con capturas, o recorrido con cada una de sus páginas (para Excel y PDF). */
  async getForExport(id: string): Promise<{ journey: JourneyReport; pages: StoredEvaluation[] } | { page: StoredEvaluation }> {
    const report = this.getReport(id);
    if (report.kind === 'journey') return { journey: report, pages: await this.store.journeyPages(id) };
    const page = await this.store.get(id);
    if (!page) throw new NotFoundException('Evaluación no encontrada.');
    return { page };
  }

  list() {
    return this.store.list();
  }

  async delete(id: string) {
    if (!(await this.store.delete(id))) throw new NotFoundException('Evaluación no encontrada.');
  }

  screenshot(id: string, device: 'desktop' | 'mobile', section?: number) {
    return this.store.screenshot(id, device, section);
  }

  private saveCheckpoint(report: EvaluationReport, cp: Checkpoint) {
    const { desktopScreenshot, mobileScreenshot, desktopSections, mobileSections } = cp.snapshot;
    return this.store.save({ report, desktopScreenshot, mobileScreenshot, desktopSections, mobileSections });
  }

  // ------------------------------------------------------------- evaluación

  /** Una sola página: la URL, o la página a la que se llega tras el flujo. */
  private async evaluatePage(id: string, job: Job, progress: ProgressFn) {
    const { url, steps } = job;
    const cp = (await this.capture(job, progress, [8, 45]))[0];
    let report = await this.analyze(id, cp, steps, (frac, text) => progress(within([47, 88], frac), text), undefined, job.context);
    report = withLogin(report, job);
    await this.saveCheckpoint(report, cp);
    if (REDESIGN_AUTO && this.redesign.available && report.recommendations?.length) {
      progress(90, 'Generando la imagen de la página con las mejoras aplicadas…');
      try {
        report = await this.redesign.generate(report);
      } catch (e: any) {
        this.logger.warn(`No se pudo generar el rediseño de ${url}: ${e?.message}`);
        report = { ...report, warnings: [...report.warnings, `No se pudo generar la imagen del rediseño: ${e?.response?.message ?? e?.message}. Puede intentarlo de nuevo desde la pestaña Mejoras.`] };
        await this.saveCheckpoint(report, cp);
      }
    }
    return report;
  }

  /** Captura las páginas; las credenciales se descartan apenas termina la captura (con o sin error). */
  private async capture(job: Job, progress: ProgressFn, span: Span) {
    const credentials = job.credentials;
    job.credentials = undefined;
    job.loginUsed = !!credentials;
    job.loginUrl = credentials?.loginUrl;
    return this.crawler.captureCheckpoints(job.url, job.steps, progress, span, credentials);
  }

  /** Vuelve a generar la imagen del rediseño de una página ya evaluada. */
  async regenerateRedesign(id: string): Promise<EvaluationReport> {
    const report = this.getReport(id);
    if (report.kind === 'journey') throw new NotFoundException('El rediseño se genera por página: abra una página del recorrido.');
    return this.redesign.generate(report);
  }

  redesignImage(id: string) {
    return this.store.redesign(id);
  }

  /**
   * Recorrido: el flujo se ejecuta una vez en el mismo navegador (se conserva la sesión) y se captura cada
   * página marcada con `evaluate`. Luego cada página se analiza por separado y al final se sintetiza el recorrido.
   */
  private async evaluateJourney(id: string, job: Job, progress: ProgressFn) {
    const { url, steps } = job;
    const checkpoints = await this.capture(job, progress, [5, 35]);
    // Con sesión iniciada se descubren los paneles del menú: se informa el total real de páginas
    if (checkpoints.length !== job.state.value.pagesTotal) this.emit(job, { pagesTotal: checkpoints.length });
    const n = checkpoints.length;
    const createdAt = new Date().toISOString();
    const pages: EvaluationReport[] = [];

    for (const [i, cp] of checkpoints.entries()) {
      const span: Span = [within([36, 90], i / n), within([36, 90], (i + 1) / n)];
      let report = await this.analyze(randomUUID(), cp, steps, (frac, text) => progress(within(span, frac), `Página ${i + 1} de ${n} (${cp.label}): ${lower(text)}`), {
        id, index: i, label: cp.label,
      }, job.context);
      report = withLogin(report, job);
      await this.saveCheckpoint(report, cp);
      pages.push(report);
    }

    // Imagen "así se vería con las mejoras" de cada página (los fallos solo se avisan)
    if (REDESIGN_AUTO && this.redesign.available) {
      for (const [i, p] of pages.entries()) {
        if (!p.recommendations?.length) continue;
        progress(90, `Generando la imagen con las mejoras: página ${i + 1} de ${n} (${checkpoints[i].label})…`);
        try {
          pages[i] = await this.redesign.generate(p);
        } catch (e: any) {
          this.logger.warn(`No se pudo generar el rediseño de ${p.finalUrl}: ${e?.message}`);
        }
      }
    }

    progress(92, 'Redactando la síntesis del recorrido completo…');
    const summaries = pages.map((p, i) => summarizePage(p, i, checkpoints[i].label));
    const scores = aggregateJourneyScores(pages.map((p) => p.scores));
    const weakestPage = weakestPageIndex(summaries);
    const aiUsed = pages.some((p) => p.aiUsed);
    const warnings: string[] = [];
    const everywhere = pages[0].warnings.filter((w) => pages.every((p) => p.warnings.includes(w)));
    warnings.push(...everywhere);
    pages.forEach((p, i) =>
      p.warnings.filter((w) => !everywhere.includes(w)).forEach((w) => warnings.push(`[P${i + 1} · ${checkpoints[i].label}] ${w}`)),
    );

    const agreements = pages.map((p) => p.consistency.agreementPct).filter((v): v is number => v !== null);
    const consistency = {
      runs: Math.max(...pages.map((p) => p.consistency.runs)),
      agreementPct: agreements.length ? Math.round(agreements.reduce((a, b) => a + b, 0) / agreements.length) : null,
    };

    const weakest = summaries[weakestPage];
    let executiveSummary =
      `Se evaluó un recorrido de ${n} páginas que empieza en ${url}. Puntaje promedio ${scores.overall}/100 (${scores.level}). ` +
      `La página más débil es "${weakest.label}" (${weakest.scores.overall}/100) y la más fuerte obtuvo ${Math.max(...summaries.map((s) => s.scores.overall))}/100.`;
    let backlog = journeyFallbackBacklog(pages.map((p, i) => ({ index: i, label: checkpoints[i].label, backlog: p.backlog })));
    let recommendations = journeyFallbackRecommendations(pages.map((p, i) => ({ index: i, label: checkpoints[i].label, recommendations: p.recommendations ?? [] })));

    const models = new Set(pages.map((p) => p.model).filter((m) => m !== 'sin IA').flatMap((m) => m.split(' + ')));
    if (aiUsed && (await this.ai.isAvailable())) {
      try {
        const result = await this.ai.generateJson<any>(
          SYSTEM_PROMPT,
          journeySynthesisPrompt({
            context: job.context,
            startUrl: url,
            journeyScores: { ...scores },
            pages: pages.map((p, i) => ({
              code: `P${i + 1}`,
              label: checkpoints[i].label,
              url: p.finalUrl,
              scores: { ...p.scores },
              problems: [...p.nielsen, ...p.gestalt, ...p.iso]
                .filter((c) => c.result === 'No cumple' || c.result === 'Cumple parcialmente')
                .map(({ id: cid, name, result, severity, evidence }) => ({ id: cid, name, result, severity, evidence: evidence.slice(0, 220) })),
              accessibility: p.accessibility.violations.map((v) => ({ rule: v.ruleId, impact: v.impact, help: v.help })),
              keyboard: keyboardIssues(p.accessibility),
            })),
          }),
          [],
          SYNTHESIS_SCHEMA,
        );
        models.add(result.model);
        const synth = result.data;
        if (typeof synth?.executiveSummary === 'string' && synth.executiveSummary.trim()) executiveSummary = synth.executiveSummary.trim();
        const aiBacklog = normalizeBacklog(synth?.backlog);
        if (aiBacklog.length) backlog = aiBacklog;
        const aiRecommendations = normalizeRecommendations(synth?.recommendations);
        if (aiRecommendations.length) recommendations = aiRecommendations;
      } catch (e: any) {
        warnings.push(`La síntesis del recorrido con IA falló; se unieron los backlogs de cada página. (${e.message})`);
      }
    }

    progress(97, 'Guardando el recorrido…');
    const journey: JourneyReport = {
      kind: 'journey',
      id,
      createdAt,
      url,
      model: models.size ? [...models].join(' + ') : 'sin IA',
      aiUsed,
      warnings,
      flow: maskFlow(steps),
      pages: summaries,
      scores,
      weakestPage,
      consistency,
      executiveSummary,
      backlog,
      recommendations,
      ...(job.context ? { context: job.context } : {}),
    };
    this.store.saveJourney(journey);
    return journey;
  }

  /** Análisis de una página capturada: IA, puntajes, resumen y backlog. */
  private async analyze(
    id: string,
    cp: Checkpoint,
    steps: FlowStep[],
    progress: (frac: number, text: string) => void,
    journey?: EvaluationReport['journey'],
    ctx?: EvaluationContext,
  ): Promise<EvaluationReport> {
    const typeCriteria = ctx ? contextCriteria(ctx) : [];
    const { snapshot, accessibility } = cp;
    const warnings: string[] = [];
    if (cp.loginWall) {
      warnings.push('La página pidió iniciar sesión, así que se evaluó la pantalla de acceso. Para evaluar el contenido privado marque «La página requiere iniciar sesión» e ingrese un usuario de prueba.');
    }
    if (snapshot.httpStatus && snapshot.httpStatus >= 400) {
      warnings.push(`La página respondió con estado HTTP ${snapshot.httpStatus}; la evaluación puede no representar el sitio real.`);
    }
    if (snapshot.blockedRequests.length) {
      warnings.push(`Se bloquearon ${snapshot.blockedRequests.length} solicitud(es) de la página a redes privadas o locales (protección de seguridad).`);
    }
    if (!accessibility.keyboard) {
      warnings.push('No se pudo ejecutar la prueba de teclado; el puntaje de accesibilidad solo refleja axe-core.');
    }

    const images = buildImages(snapshot);
    const isoVerifiable = ISO_9241_210_PRINCIPLES.filter((c) => c.verifiableFromUI);

    const nielsenRuns: CriterionEvaluation[][] = [];
    const isoRuns: CriterionEvaluation[][] = [];
    const gestaltRuns: CriterionEvaluation[][] = [];
    const matrixRuns: MatrixScore[][] = [];
    const contextRuns: CriterionEvaluation[][] = [];
    let aiUsed = false;
    const models = new Set<string>();
    const fallbackReasons = new Set<string>();
    const fallbackProviders = new Set<string>();
    const track = <T>(r: AiResult<T>) => {
      models.add(r.model);
      if (r.fallbackReason) {
        fallbackReasons.add(r.fallbackReason);
        fallbackProviders.add(r.provider);
      }
      return r.data;
    };

    const provider = await this.ai.nextProvider();
    if (!provider) {
      warnings.push(this.ai.unavailableReason());
    } else {
      const local = provider === 'local';
      // NVIDIA y el modelo local responden siempre igual (temperatura 0): una segunda corrida no aporta nada
      const runCount = local ? LOCAL_CONSISTENCY_RUNS : provider === 'nvidia' ? NVIDIA_CONSISTENCY_RUNS : CONSISTENCY_RUNS;
      // Un modelo pequeño rinde mejor con tareas cortas: Nielsen, ISO + matriz y Gestalt en consultas separadas
      const split = local && process.env.LOCAL_LLM_SPLIT !== 'false';
      progress(0.05, local
        ? `El modelo local (${this.ai.localModelName}) evalúa Nielsen, ISO y Gestalt; puede tardar unos minutos…`
        : provider === 'nvidia'
          ? `NVIDIA (${this.ai.nvidiaModelName}) evalúa Nielsen, ISO y Gestalt…`
          : runCount > 1
          ? `La IA evalúa Nielsen, ISO y Gestalt (${runCount} corridas para comprobar consistencia)…`
          : 'La IA evalúa Nielsen, ISO 9241-210 y Gestalt…');
      const parts: { kind: string; prompt: string; schema: object }[] = split
        ? [
            { kind: 'Nielsen', prompt: heuristicPrompt(snapshot, accessibility, NIELSEN_HEURISTICS, [], false, ctx), schema: heuristicSchema(NIELSEN_HEURISTICS, [], false) },
            { kind: 'ISO 9241-210 y matriz', prompt: heuristicPrompt(snapshot, accessibility, [], isoVerifiable, true, ctx), schema: heuristicSchema([], isoVerifiable, true) },
            { kind: 'Gestalt', prompt: gestaltPrompt(snapshot, GESTALT_LAWS, ctx), schema: gestaltSchema(GESTALT_LAWS) },
            ...(typeCriteria.length
              ? [{ kind: 'criterios del tipo de página', prompt: heuristicPrompt(snapshot, accessibility, [], [], false, ctx, typeCriteria), schema: heuristicSchema([], [], false, typeCriteria) }]
              : []),
          ]
        : [
            {
              kind: 'Nielsen/ISO',
              prompt: heuristicPrompt(snapshot, accessibility, NIELSEN_HEURISTICS, isoVerifiable, true, ctx, typeCriteria),
              schema: heuristicSchema(NIELSEN_HEURISTICS, isoVerifiable, true, typeCriteria),
            },
            { kind: 'Gestalt', prompt: gestaltPrompt(snapshot, GESTALT_LAWS, ctx), schema: gestaltSchema(GESTALT_LAWS) },
          ];
      const runsResults = await Promise.all(
        Array.from({ length: runCount }, () =>
          Promise.allSettled(parts.map((p) => this.ai.generateJson<any>(SYSTEM_PROMPT, p.prompt, images, p.schema))),
        ),
      );
      // Si todo lo respondió una IA determinista (NVIDIA o local, p. ej. porque Gemini falló a mitad), las corridas son idénticas: se deja una
      const allLocal = runsResults.flat().every((r) => r.status === 'rejected' || r.value.provider !== 'gemini');
      const effective = allLocal ? runsResults.slice(0, 1) : runsResults;

      effective.forEach((results, run) => {
        const combined: any = {};
        results.forEach((r, k) => {
          const kind = parts[k].kind;
          if (r.status === 'rejected') {
            this.logger.error(`Evaluación ${kind} falló: ${r.reason?.message}`);
            const msg = r.reason instanceof GeminiQuotaError
              ? r.reason.message
              : `La IA no pudo evaluar ${kind}${effective.length > 1 ? ` (corrida ${run + 1})` : ''}: ${r.reason?.message}`;
            if (!warnings.includes(msg)) warnings.push(msg); // el mismo error se informa una sola vez
            return;
          }
          aiUsed = true;
          Object.assign(combined, track(r.value));
        });
        if (combined.nielsen) nielsenRuns.push(normalizeCriteria(NIELSEN_HEURISTICS, asArray(combined.nielsen)));
        if (combined.iso) isoRuns.push(normalizeCriteria(ISO_9241_210_PRINCIPLES, asArray(combined.iso)));
        if (combined.courseMatrix) matrixRuns.push(normalizeMatrix(asArray(combined.courseMatrix)));
        if (combined.gestalt) gestaltRuns.push(normalizeCriteria(GESTALT_LAWS, asArray(combined.gestalt)));
        if (combined.contextChecks && typeCriteria.length) contextRuns.push(normalizeCriteria(typeCriteria, asArray(combined.contextChecks)));
      });
    }

    const merge = (catalog: typeof NIELSEN_HEURISTICS, runs: CriterionEvaluation[][]) =>
      runs.length ? mergeCriteriaRuns(runs) : { merged: normalizeCriteria(catalog, []), agreed: 0, compared: 0 };
    const n = merge(NIELSEN_HEURISTICS, nielsenRuns);
    const g = merge(GESTALT_LAWS, gestaltRuns);
    const i = merge(ISO_9241_210_PRINCIPLES, isoRuns);
    const nielsen = n.merged;
    const gestalt = g.merged;
    const iso = i.merged;
    const courseMatrix = matrixRuns.length ? mergeMatrixRuns(matrixRuns) : normalizeMatrix([]);
    const contextChecks = typeCriteria.length ? merge(typeCriteria, contextRuns).merged : [];

    // Criterios que la IA omitió (le pasa más al modelo local): se piden de nuevo, solo esos, en una consulta corta
    if (aiUsed) {
      const missing = (list: CriterionEvaluation[]) => list.filter((c) => c.source === 'Sin evaluar').map((c) => c.id);
      const pick = (catalog: Criterion[], ids: string[]) => catalog.filter((c) => ids.includes(c.id));
      const apply = (list: CriterionEvaluation[], catalog: Criterion[], raw: unknown) => {
        for (const c of normalizeCriteria(catalog, asArray(raw))) {
          const idx = list.findIndex((x) => x.id === c.id);
          if (c.source === 'IA' && idx >= 0 && list[idx].source === 'Sin evaluar') list[idx] = c;
        }
      };
      const mN = pick(NIELSEN_HEURISTICS, missing(nielsen));
      const mI = pick(isoVerifiable, missing(iso));
      const mG = pick(GESTALT_LAWS, missing(gestalt));
      const mT = pick(typeCriteria, missing(contextChecks));
      const fixes: Promise<void>[] = [];
      if (mN.length || mI.length || mT.length) {
        fixes.push(
          this.ai.generateJson<any>(SYSTEM_PROMPT, heuristicPrompt(snapshot, accessibility, mN, mI, false, ctx, mT), images, heuristicSchema(mN, mI, false, mT))
            .then((r) => {
              const v = track(r);
              apply(nielsen, NIELSEN_HEURISTICS, v?.nielsen);
              apply(iso, ISO_9241_210_PRINCIPLES, v?.iso);
              if (mT.length) apply(contextChecks, typeCriteria, v?.contextChecks);
            })
            .catch((e) => this.logger.warn(`No se pudieron completar los criterios faltantes: ${e?.message}`)),
        );
      }
      if (mG.length) {
        fixes.push(
          this.ai.generateJson<any>(SYSTEM_PROMPT, gestaltPrompt(snapshot, mG), images, gestaltSchema(mG))
            .then((r) => apply(gestalt, GESTALT_LAWS, track(r)?.gestalt))
            .catch((e) => this.logger.warn(`No se pudieron completar las leyes de la Gestalt faltantes: ${e?.message}`)),
        );
      }
      if (fixes.length) {
        progress(0.6, `Completando ${mN.length + mI.length + mG.length + mT.length} criterio(s) que la IA no evaluó…`);
        await Promise.all(fixes);
      }
    }
    const compared = n.compared + g.compared + i.compared;
    const agreed = n.agreed + g.agreed + i.agreed;
    const runs = Math.max(nielsenRuns.length, gestaltRuns.length);
    const consistency = { runs, agreementPct: compared ? Math.round((agreed / compared) * 100) : null };
    if (consistency.agreementPct !== null && consistency.agreementPct < 100) {
      const doubtful = [...nielsen, ...gestalt, ...iso].filter((c) => c.consistent === false).map((c) => c.id);
      warnings.push(`La IA coincidió consigo misma en el ${consistency.agreementPct} % de los criterios. Revisar manualmente: ${doubtful.join(', ')}.`);
    }

    const scores = computeScores(nielsen, gestalt, iso, accessibility, courseMatrix);
    let executiveSummary = defaultSummary(snapshot, scores, accessibility, aiUsed);
    let backlog = fallbackBacklog([...nielsen, ...gestalt, ...iso], accessibility);
    let recommendations = fallbackRecommendations([...nielsen, ...gestalt, ...iso], accessibility, snapshot.performance);

    if (aiUsed) {
      progress(0.7, 'Redactando resumen ejecutivo e historias de usuario…');
      try {
        const problems = [...nielsen, ...gestalt, ...iso, ...contextChecks]
          .filter((c) => c.result === 'No cumple' || c.result === 'Cumple parcialmente')
          .map(({ id: cid, name, result, severity, evidence, recommendation }) => ({ id: cid, name, result, severity, evidence, recommendation }));
        const synth = track(await this.ai.generateJson<any>(
          SYSTEM_PROMPT,
          synthesisPrompt({
            context: ctx,
            url: snapshot.finalUrl,
            title: snapshot.title,
            problems,
            accessibility: accessibility.violations.map((v) => ({ rule: v.ruleId, impact: v.impact, help: v.help, nodes: v.nodesCount })),
            keyboard: keyboardIssues(accessibility),
            performance: { ...snapshot.performance },
            scores: { ...scores, level: undefined } as any,
          }),
          [],
          SYNTHESIS_SCHEMA,
        ));
        if (typeof synth?.executiveSummary === 'string' && synth.executiveSummary.trim()) {
          executiveSummary = synth.executiveSummary.trim();
        }
        const aiBacklog = normalizeBacklog(synth?.backlog);
        if (aiBacklog.length) backlog = aiBacklog;
        const aiRecommendations = normalizeRecommendations(synth?.recommendations);
        if (aiRecommendations.length) recommendations = aiRecommendations;
      } catch (e: any) {
        warnings.push(`La síntesis del backlog con IA falló; se generó un backlog automático. (${e.message})`);
      }
    }

    if (fallbackReasons.size) {
      warnings.unshift(
        fallbackProviders.has('local')
          ? `Evaluado con el modelo local porque ${[...fallbackReasons].join('; ')}. Es menos preciso que Gemini: revise la evidencia.`
          : `Evaluado con NVIDIA (${this.ai.nvidiaModelName}) porque ${[...fallbackReasons].join('; ')}.`,
      );
    }

    progress(1, 'Guardando el informe…');
    return {
      kind: 'page',
      id,
      createdAt: new Date().toISOString(),
      ...(journey ? { journey } : {}),
      url: snapshot.requestedUrl,
      finalUrl: snapshot.finalUrl,
      pageTitle: snapshot.title,
      loadTimeMs: snapshot.loadTimeMs,
      screenshots: { desktop: snapshot.desktopSections.length, mobile: snapshot.mobileSections.length },
      model: models.size ? [...models].join(' + ') : 'sin IA',
      aiUsed,
      warnings,
      flow: maskFlow(steps),
      performance: snapshot.performance,
      consistency,
      executiveSummary,
      nielsen,
      gestalt,
      iso,
      accessibility,
      courseMatrix,
      backlog,
      recommendations,
      ...(ctx ? { context: ctx, contextChecks, contextScore: sectionScore(contextChecks) } : {}),
      scores,
    };
  }
}

// ----------------------------------------------------------------------------

function lower(text: string) {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** Los valores escritos en formularios no se guardan (pueden ser credenciales de prueba). */
/** Marca que la página se evaluó con sesión iniciada (sin guardar el usuario ni la contraseña). */
function withLogin(report: EvaluationReport, job: Job): EvaluationReport {
  return job.loginUsed ? { ...report, login: { used: true, ...(job.loginUrl ? { loginUrl: job.loginUrl } : {}) } } : report;
}

function maskFlow(steps: FlowStep[]): FlowStep[] {
  return steps.map((s) => (s.action === 'fill' ? { ...s, value: '••••' } : s));
}

function doneState(r: StoredReport): JobState {
  return {
    id: r.id, url: r.url, kind: r.kind === 'journey' ? 'journey' : 'page', pagesTotal: r.kind === 'journey' ? r.pages.length : 1,
    status: 'done', progress: 100, step: 'Evaluación terminada.', queuePosition: null, error: null, createdAt: r.createdAt, startedAt: null,
  };
}

function buildImages(snap: PageSnapshot): GeminiImage[] {
  const d = snap.desktopTiles.length;
  const m = snap.mobileTiles.length;
  return [
    ...snap.desktopTiles.map((data, i): GeminiImage => ({
      mimeType: 'image/jpeg', data, caption: `Captura de ESCRITORIO (1366 px de ancho), parte ${i + 1} de ${d}:`,
    })),
    ...snap.mobileTiles.map((data, i): GeminiImage => ({
      mimeType: 'image/jpeg', data, caption: `Captura MÓVIL (390 px de ancho), pantalla ${i + 1} de ${m}:`,
    })),
  ];
}

function keyboardIssues(a11y: AccessibilityResult): string[] {
  const k = a11y.keyboard;
  if (!k) return [];
  const out: string[] = [];
  if (k.trapDetected) out.push(`Trampa de foco en ${k.trapElement}.`);
  if (k.withoutVisibleFocus) out.push(`${k.withoutVisibleFocus} de ${k.tabStops} elementos sin foco visible (ej.: ${k.examplesWithoutFocus.join('; ')}).`);
  if (!k.firstIsSkipLink && k.focusableCount > 15) out.push('No hay enlace "saltar al contenido" al inicio.');
  return out;
}

function defaultSummary(
  snap: PageSnapshot, scores: EvaluationReport['scores'], a11y: AccessibilityResult, aiUsed: boolean,
): string {
  const crit = a11y.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').length;
  return `Se evaluó ${snap.finalUrl} ("${snap.title}"). Puntaje global ${scores.overall}/100 (${scores.level}). ` +
    `Accesibilidad automática: ${a11y.score}/100 con ${a11y.violations.length} reglas WCAG incumplidas (${crit} de impacto grave o crítico)` +
    (a11y.keyboard ? ` y prueba de teclado ${a11y.keyboard.score}/100. ` : '. ') +
    (aiUsed ? '' : 'La evaluación heurística con IA no se ejecutó.');
}
