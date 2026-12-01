import type { EvaluationContext } from './context';
/* Tipos (espejo de backend/src/usability-agent/domain/report.types.ts) */

export type Result = 'Cumple' | 'Cumple parcialmente' | 'No cumple' | 'No verificable';

export interface CriterionEvaluation {
  id: string;
  name: string;
  result: Result;
  severity: number;
  evidence: string;
  location: string;
  recommendation: string;
  requiredEvidence?: string;
  source: string;
  consistent?: boolean;
}

export interface Violation {
  ruleId: string;
  impact: 'minor' | 'moderate' | 'serious' | 'critical' | null;
  wcag: string[];
  help: string;
  nodesCount: number;
  helpUrl: string;
}

export interface KeyboardResult {
  tabStops: number;
  focusableCount: number;
  withoutVisibleFocus: number;
  examplesWithoutFocus: string[];
  trapDetected: boolean;
  trapElement: string | null;
  firstIsSkipLink: boolean;
  completedCycle: boolean;
  score: number;
}

export type VitalRating = 'Bueno' | 'Mejorable' | 'Deficiente' | 'Sin dato';

export interface PerformanceMetrics {
  lcpMs: number | null;
  cls: number | null;
  fcpMs: number | null;
  ttfbMs: number | null;
  requests: number;
  transferKb: number;
  ratings: { lcp: VitalRating; cls: VitalRating; fcp: VitalRating; ttfb: VitalRating };
}

export type FlowAction = 'goto' | 'click' | 'fill' | 'press' | 'wait' | 'evaluate';

export interface FlowStep {
  action: FlowAction;
  selector?: string;
  value?: string;
}

export interface ImprovementRecommendation {
  title: string;
  problem: string;
  actions: string[];
  impact: 'Alto' | 'Medio' | 'Bajo';
  effort: 'Bajo' | 'Medio' | 'Alto';
  area: string;
  sourceCriteria: string[];
}

export interface Scores {
  nielsen: number | null;
  gestalt: number | null;
  iso: number | null;
  accessibility: number;
  courseMatrix: number | null;
  overall: number;
  level: string;
}

export interface Report {
  kind?: 'page';
  id: string;
  journey?: { id: string; index: number; label: string };
  createdAt: string;
  url: string;
  finalUrl: string;
  pageTitle: string;
  loadTimeMs: number;
  /** Secciones guardadas por dispositivo (informes anteriores no lo tienen). */
  screenshots?: { desktop: number; mobile: number };
  model: string;
  aiUsed: boolean;
  warnings: string[];
  flow: FlowStep[];
  performance: PerformanceMetrics;
  consistency: { runs: number; agreementPct: number | null };
  executiveSummary: string;
  nielsen: CriterionEvaluation[];
  gestalt: CriterionEvaluation[];
  iso: CriterionEvaluation[];
  accessibility: {
    score: number;
    axeScore: number;
    passesCount: number;
    violations: Violation[];
    keyboard: KeyboardResult | null;
  };
  courseMatrix: { id: string; name: string; score: number; justification: string }[];
  backlog: { code: string; finding: string; story: string; acceptanceCriteria: string[]; priority: string; severity: number }[];
  /** Plan de mejora (informes anteriores no lo tienen). */
  recommendations?: ImprovementRecommendation[];
  /** Imagen de la página con las mejoras aplicadas, generada por IA. */
  redesign?: { model: string; createdAt: string };
  /** Se evaluó con sesión iniciada (las credenciales no se guardan). */
  login?: { used: true; loginUrl?: string };
  /** Tipo de página y usuario objetivo elegidos antes de evaluar. */
  context?: EvaluationContext;
  /** Criterios propios del tipo de página (no entran en la nota global). */
  contextChecks?: CriterionEvaluation[];
  contextScore?: number | null;
  scores: Scores;
}

/** Usuario y contraseña de un solo uso para páginas con inicio de sesión. */
export interface LoginCredentials {
  loginUrl?: string;
  username: string;
  password: string;
}

export interface JourneyPageSummary {
  reportId: string;
  index: number;
  label: string;
  finalUrl: string;
  pageTitle: string;
  scores: Scores;
  performance: PerformanceMetrics;
  keyboardScore: number | null;
  problems: number;
  wcagViolations: number;
}

export interface JourneyReport {
  kind: 'journey';
  id: string;
  createdAt: string;
  url: string;
  model: string;
  aiUsed: boolean;
  warnings: string[];
  flow: FlowStep[];
  pages: JourneyPageSummary[];
  scores: Scores;
  weakestPage: number;
  consistency: { runs: number; agreementPct: number | null };
  executiveSummary: string;
  backlog: Report['backlog'];
  recommendations?: ImprovementRecommendation[];
  context?: EvaluationContext;
}

export type StoredReport = Report | JourneyReport;

export function isJourney(r: StoredReport): r is JourneyReport {
  return r.kind === 'journey';
}

export interface EvaluationSummary {
  id: string;
  kind: 'page' | 'journey';
  createdAt: string;
  url: string;
  finalUrl: string;
  pageTitle: string;
  scores: Scores;
  pagesCount?: number;
}

export interface JobState {
  id: string;
  url: string;
  kind: 'page' | 'journey';
  pagesTotal: number;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  progress: number;
  step: string;
  queuePosition: number | null;
  error: string | null;
  createdAt: string;
  /** Cuándo empezó a ejecutarse en el servidor (null en cola). */
  startedAt?: string | null;
}

export const SECTIONS: { key: keyof Omit<Scores, 'overall' | 'level'>; label: string }[] = [
  { key: 'nielsen', label: 'Nielsen' },
  { key: 'gestalt', label: 'Gestalt' },
  { key: 'iso', label: 'ISO 9241-210' },
  { key: 'accessibility', label: 'Accesibilidad' },
  { key: 'courseMatrix', label: 'Matriz' },
];

export const IMPACT_ES: Record<string, string> = { critical: 'Crítico', serious: 'Grave', moderate: 'Moderado', minor: 'Menor' };

export function scoreClass(v: number | null) {
  return v === null ? 'na' : v >= 70 ? 'ok' : v >= 50 ? 'warn' : 'bad';
}

export function resultClass(r: Result) {
  return r === 'Cumple' ? 'ok' : r === 'Cumple parcialmente' ? 'warn' : r === 'No cumple' ? 'bad' : 'na';
}

export function vitalClass(r: VitalRating) {
  return r === 'Bueno' ? 'ok' : r === 'Mejorable' ? 'warn' : r === 'Deficiente' ? 'bad' : 'na';
}
