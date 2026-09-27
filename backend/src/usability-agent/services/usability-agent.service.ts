import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  ComplianceResult, COURSE_MATRIX_DIMENSIONS, Criterion, GESTALT_LAWS, ISO_9241_210_PRINCIPLES,
  NIELSEN_HEURISTICS, RESULT_POINTS,
} from '../domain/criteria';
import { gestaltPrompt, heuristicPrompt, synthesisPrompt, SYSTEM_PROMPT } from '../domain/prompts';
import {
  AccessibilityResult, CriterionEvaluation, EvaluationReport, MatrixScore, PageSnapshot, SuggestedUserStory,
} from '../domain/report.types';
import { GeminiImage, GeminiService } from './gemini.service';
import { PageCrawlerService } from './page-crawler.service';

interface StoredEvaluation {
  report: EvaluationReport;
  desktopScreenshot: Buffer;
  mobileScreenshot: Buffer;
}

const MAX_STORED = 50;
const WEIGHTS = { nielsen: 0.35, gestalt: 0.2, iso: 0.1, accessibility: 0.25, courseMatrix: 0.1 };
const VALID_RESULTS: ComplianceResult[] = ['Cumple', 'Cumple parcialmente', 'No cumple', 'No verificable'];

/**
 * Orquestador del agente:
 * 1. Captura la página (Playwright + axe-core).
 * 2. En paralelo: IA evalúa Nielsen + ISO + matriz del curso, e IA evalúa Gestalt con las capturas.
 * 3. Calcula los puntajes en código (no los decide la IA).
 * 4. IA sintetiza el resumen ejecutivo y las historias de usuario del backlog.
 */
@Injectable()
export class UsabilityAgentService {
  private readonly logger = new Logger(UsabilityAgentService.name);
  private readonly store = new Map<string, StoredEvaluation>();

  constructor(
    private readonly crawler: PageCrawlerService,
    private readonly gemini: GeminiService,
  ) {}

  async evaluate(url: string): Promise<EvaluationReport> {
    const { snapshot, accessibility } = await this.crawler.capture(url);
    const warnings: string[] = [];
    if (snapshot.httpStatus && snapshot.httpStatus >= 400) {
      warnings.push(`La página respondió con estado HTTP ${snapshot.httpStatus}; la evaluación puede no representar el sitio real.`);
    }

    const images: GeminiImage[] = [
      { mimeType: 'image/jpeg', data: snapshot.desktopScreenshot, caption: 'Captura de escritorio (1366 px de ancho, página completa):' },
      { mimeType: 'image/jpeg', data: snapshot.mobileScreenshot, caption: 'Captura móvil (390 px de ancho, primera pantalla):' },
    ];
    const isoVerifiable = ISO_9241_210_PRINCIPLES.filter((c) => c.verifiableFromUI);

    let nielsenRaw: any[] = [];
    let isoRaw: any[] = [];
    let gestaltRaw: any[] = [];
    let matrixRaw: any[] = [];
    let aiUsed = false;

    if (!this.gemini.isConfigured) {
      warnings.push('GEMINI_API_KEY no está configurada: solo se ejecutó el análisis automático de accesibilidad (axe-core). Las heurísticas, Gestalt e ISO quedan "No verificable".');
    } else {
      const [heur, gest] = await Promise.allSettled([
        this.gemini.generateJson<any>(SYSTEM_PROMPT, heuristicPrompt(snapshot, accessibility, NIELSEN_HEURISTICS, isoVerifiable), images),
        this.gemini.generateJson<any>(SYSTEM_PROMPT, gestaltPrompt(snapshot, GESTALT_LAWS), images),
      ]);
      if (heur.status === 'fulfilled') {
        aiUsed = true;
        nielsenRaw = asArray(heur.value?.nielsen);
        isoRaw = asArray(heur.value?.iso);
        matrixRaw = asArray(heur.value?.courseMatrix);
      } else {
        this.logger.error(`Evaluación heurística falló: ${heur.reason?.message}`);
        warnings.push(`La IA no pudo evaluar Nielsen/ISO: ${heur.reason?.message}`);
      }
      if (gest.status === 'fulfilled') {
        aiUsed = true;
        gestaltRaw = asArray(gest.value?.gestalt);
      } else {
        this.logger.error(`Evaluación Gestalt falló: ${gest.reason?.message}`);
        warnings.push(`La IA no pudo evaluar Gestalt: ${gest.reason?.message}`);
      }
    }

    const nielsen = normalizeCriteria(NIELSEN_HEURISTICS, nielsenRaw);
    const gestalt = normalizeCriteria(GESTALT_LAWS, gestaltRaw);
    const iso = normalizeCriteria(ISO_9241_210_PRINCIPLES, isoRaw);
    const courseMatrix = normalizeMatrix(matrixRaw);
    const scores = computeScores(nielsen, gestalt, iso, accessibility, courseMatrix);

    let executiveSummary = defaultSummary(snapshot, scores, accessibility, aiUsed);
    let backlog = fallbackBacklog([...nielsen, ...gestalt, ...iso], accessibility);

    if (aiUsed) {
      try {
        const problems = [...nielsen, ...gestalt, ...iso]
          .filter((c) => c.result === 'No cumple' || c.result === 'Cumple parcialmente')
          .map(({ id, name, result, severity, evidence, recommendation }) => ({ id, name, result, severity, evidence, recommendation }));
        const synth = await this.gemini.generateJson<any>(
          SYSTEM_PROMPT,
          synthesisPrompt({
            url: snapshot.finalUrl,
            title: snapshot.title,
            problems,
            accessibility: accessibility.violations.map((v) => ({ rule: v.ruleId, impact: v.impact, help: v.help, nodes: v.nodesCount })),
            scores: { ...scores, level: undefined } as any,
          }),
        );
        if (typeof synth?.executiveSummary === 'string' && synth.executiveSummary.trim()) {
          executiveSummary = synth.executiveSummary.trim();
        }
        const aiBacklog = normalizeBacklog(synth?.backlog);
        if (aiBacklog.length) backlog = aiBacklog;
      } catch (e: any) {
        warnings.push(`La síntesis del backlog con IA falló; se generó un backlog automático. (${e.message})`);
      }
    }

    const report: EvaluationReport = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      url: snapshot.requestedUrl,
      finalUrl: snapshot.finalUrl,
      pageTitle: snapshot.title,
      loadTimeMs: snapshot.loadTimeMs,
      model: aiUsed ? this.gemini.model : 'sin IA',
      aiUsed,
      warnings,
      executiveSummary,
      nielsen,
      gestalt,
      iso,
      accessibility,
      courseMatrix,
      backlog,
      scores,
    };

    this.save({ report, desktopScreenshot: snapshot.desktopScreenshot, mobileScreenshot: snapshot.mobileScreenshot });
    return report;
  }

  get(id: string): StoredEvaluation {
    const found = this.store.get(id);
    if (!found) throw new NotFoundException('Evaluación no encontrada (puede haber expirado; vuelva a ejecutarla).');
    return found;
  }

  list(): Pick<EvaluationReport, 'id' | 'createdAt' | 'url' | 'pageTitle' | 'scores'>[] {
    return [...this.store.values()].reverse().map(({ report: r }) => ({
      id: r.id, createdAt: r.createdAt, url: r.url, pageTitle: r.pageTitle, scores: r.scores,
    }));
  }

  private save(entry: StoredEvaluation) {
    this.store.set(entry.report.id, entry);
    while (this.store.size > MAX_STORED) this.store.delete(this.store.keys().next().value!);
  }
}

// ----------------------------------------------------------------------------
// Normalización: la salida de la IA nunca se confía tal cual.

function asArray(v: unknown): any[] {
  return Array.isArray(v) ? v : [];
}

function str(v: unknown, max = 600): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function clampSeverity(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(4, Math.max(0, n)) : 0;
}

export function normalizeCriteria(catalog: Criterion[], raw: any[]): CriterionEvaluation[] {
  const byId = new Map(raw.filter((r) => r && typeof r.id === 'string').map((r) => [r.id.trim().toUpperCase(), r]));
  return catalog.map((c) => {
    const base = { id: c.id, framework: c.framework, name: c.name };
    if (!c.verifiableFromUI) {
      return {
        ...base, result: 'No verificable', severity: 0, source: 'Regla',
        evidence: 'Principio de proceso: no se puede comprobar inspeccionando la página.',
        location: '—', recommendation: 'Adjuntar la evidencia del proceso indicada.',
        requiredEvidence: c.requiredEvidence,
      };
    }
    const r = byId.get(c.id.toUpperCase());
    if (!r) {
      return {
        ...base, result: 'No verificable', severity: 0, source: 'Sin evaluar',
        evidence: 'No evaluado por la IA.', location: '—', recommendation: 'Revisar manualmente.',
      };
    }
    const result: ComplianceResult = VALID_RESULTS.includes(r.result) ? r.result : 'No verificable';
    let severity = clampSeverity(r.severity);
    if (result === 'Cumple') severity = Math.min(severity, 1);
    if (result === 'Cumple parcialmente') severity = Math.max(severity, 1);
    if (result === 'No cumple') severity = Math.max(severity, 2);
    if (result === 'No verificable') severity = 0;
    return {
      ...base, result, severity, source: 'IA',
      evidence: str(r.evidence) || 'Sin evidencia reportada.',
      location: str(r.location, 200) || '—',
      recommendation: str(r.recommendation) || '—',
    };
  });
}

function normalizeMatrix(raw: any[]): MatrixScore[] {
  const byId = new Map(raw.filter((r) => r?.id).map((r) => [String(r.id).toUpperCase(), r]));
  return COURSE_MATRIX_DIMENSIONS.map((d) => {
    const r = byId.get(d.id);
    const n = Math.round(Number(r?.score));
    return {
      id: d.id,
      name: d.name,
      score: Number.isFinite(n) ? Math.min(5, Math.max(1, n)) : 0,
      justification: str(r?.justification) || 'No evaluado.',
    };
  });
}

function normalizeBacklog(raw: unknown): SuggestedUserStory[] {
  return asArray(raw)
    .filter((b) => b && typeof b.story === 'string')
    .slice(0, 12)
    .map((b, i) => {
      const severity = clampSeverity(b.severity);
      const priority = ['Alta', 'Media', 'Baja'].includes(b.priority)
        ? b.priority
        : severity >= 3 ? 'Alta' : severity === 2 ? 'Media' : 'Baja';
      return {
        code: `HU-IA-${String(i + 1).padStart(2, '0')}`,
        finding: str(b.finding, 300),
        story: str(b.story, 400),
        acceptanceCriteria: asArray(b.acceptanceCriteria).map((x) => str(x, 250)).filter(Boolean).slice(0, 5),
        priority,
        severity,
        sourceCriteria: asArray(b.sourceCriteria).map((x) => str(x, 40)).filter(Boolean),
      };
    })
    .sort((a, b) => b.severity - a.severity)
    .map((b, i) => ({ ...b, code: `HU-IA-${String(i + 1).padStart(2, '0')}` }));
}

function sectionScore(items: CriterionEvaluation[]): number | null {
  const pts = items.map((i) => RESULT_POINTS[i.result]).filter((p): p is number => p !== null);
  return pts.length ? Math.round(pts.reduce((a, b) => a + b, 0) / pts.length) : null;
}

export function computeScores(
  nielsen: CriterionEvaluation[], gestalt: CriterionEvaluation[], iso: CriterionEvaluation[],
  a11y: AccessibilityResult, matrix: MatrixScore[],
): EvaluationReport['scores'] {
  const valid = matrix.filter((m) => m.score > 0);
  const courseMatrix = valid.length
    ? Math.round((valid.reduce((a, m) => a + (m.score - 1) / 4, 0) / valid.length) * 100)
    : null;
  const parts = {
    nielsen: sectionScore(nielsen),
    gestalt: sectionScore(gestalt),
    iso: sectionScore(iso),
    accessibility: a11y.score,
    courseMatrix,
  };
  let sum = 0;
  let weight = 0;
  for (const [k, w] of Object.entries(WEIGHTS)) {
    const v = parts[k as keyof typeof parts];
    if (v !== null) {
      sum += v * w;
      weight += w;
    }
  }
  const overall = weight ? Math.round(sum / weight) : 0;
  const level = overall >= 85 ? 'Excelente' : overall >= 70 ? 'Bueno' : overall >= 50 ? 'Regular' : 'Deficiente';
  return { ...parts, overall, level };
}

function defaultSummary(
  snap: PageSnapshot, scores: EvaluationReport['scores'], a11y: AccessibilityResult, aiUsed: boolean,
): string {
  const crit = a11y.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').length;
  return `Se evaluó ${snap.finalUrl} ("${snap.title}"). Puntaje global ${scores.overall}/100 (${scores.level}). ` +
    `Accesibilidad automática: ${a11y.score}/100 con ${a11y.violations.length} reglas WCAG incumplidas (${crit} de impacto grave o crítico). ` +
    (aiUsed ? '' : 'La evaluación heurística con IA no se ejecutó.');
}

const IMPACT_SEVERITY: Record<string, number> = { critical: 4, serious: 3, moderate: 2, minor: 1 };

/** Backlog de respaldo generado sin IA a partir de los hallazgos disponibles. */
function fallbackBacklog(criteria: CriterionEvaluation[], a11y: AccessibilityResult): SuggestedUserStory[] {
  const fromCriteria = criteria
    .filter((c) => c.source === 'IA' && (c.result === 'No cumple' || c.result === 'Cumple parcialmente'))
    .map((c) => ({
      finding: `${c.name}: ${c.evidence}`,
      story: `Como usuario del sitio, quiero que se corrija "${c.name.toLowerCase()}" para usar la interfaz sin fricción.`,
      acceptanceCriteria: [c.recommendation],
      severity: c.severity,
      sourceCriteria: [c.id],
    }));
  const fromAxe = a11y.violations.map((v) => ({
    finding: `${v.help} (${v.nodesCount} elemento(s))`,
    story: `Como usuario con discapacidad, quiero que la página cumpla "${v.help}" para acceder al contenido.`,
    acceptanceCriteria: [`La regla axe "${v.ruleId}" no reporta incumplimientos.`, ...v.wcag.filter((w) => w.startsWith('WCAG')).map((w) => `Se cumple ${w}.`)],
    severity: v.impact ? IMPACT_SEVERITY[v.impact] : 1,
    sourceCriteria: [`WCAG:${v.ruleId}`],
  }));
  return [...fromCriteria, ...fromAxe]
    .sort((a, b) => b.severity - a.severity)
    .slice(0, 10)
    .map((b, i) => ({
      code: `HU-IA-${String(i + 1).padStart(2, '0')}`,
      ...b,
      priority: b.severity >= 3 ? 'Alta' : b.severity === 2 ? 'Media' : 'Baja',
    }));
}
