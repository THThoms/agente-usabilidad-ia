import { ComplianceResult, Framework, ScoreLevel } from './criteria';
import type { EvaluationContext } from './page-context';

export interface CriterionEvaluation {
  id: string;
  framework: Framework;
  name: string;
  result: ComplianceResult;
  /** 0 a 4, escala de severidad de Nielsen. */
  severity: number;
  evidence: string;
  location: string;
  recommendation: string;
  /** Solo en criterios ISO no verificables desde la interfaz. */
  requiredEvidence?: string;
  source: 'IA' | 'IA (no concluyente)' | 'Regla' | 'Sin evaluar';
  /** false si las dos corridas de la IA dieron resultados distintos. */
  consistent?: boolean;
}

export interface MatrixScore {
  id: string;
  name: string;
  /** 1 a 5 */
  score: number;
  justification: string;
}

export interface AxeViolationSummary {
  ruleId: string;
  impact: 'minor' | 'moderate' | 'serious' | 'critical' | null;
  wcag: string[];
  description: string;
  help: string;
  helpUrl: string;
  nodesCount: number;
  exampleSelectors: string[];
  exampleHtml: string;
}

export interface KeyboardResult {
  /** Paradas de tabulación recorridas antes de volver al inicio o llegar al límite. */
  tabStops: number;
  /** Elementos enfocables visibles en la página. */
  focusableCount: number;
  withoutVisibleFocus: number;
  examplesWithoutFocus: string[];
  trapDetected: boolean;
  trapElement: string | null;
  firstIsSkipLink: boolean;
  /** true si el recorrido con Tab volvió al primer elemento (se recorrió toda la página). */
  completedCycle: boolean;
  /** 0-100 */
  score: number;
}

export interface AccessibilityResult {
  violations: AxeViolationSummary[];
  passesCount: number;
  incompleteCount: number;
  /** Puntaje solo de axe-core. */
  axeScore: number;
  keyboard: KeyboardResult | null;
  /** Puntaje combinado: 80 % axe-core + 20 % prueba de teclado (si se ejecutó). */
  score: number;
}

export type VitalRating = 'Bueno' | 'Mejorable' | 'Deficiente' | 'Sin dato';

export interface PerformanceMetrics {
  /** Largest Contentful Paint (ms) */
  lcpMs: number | null;
  /** Cumulative Layout Shift */
  cls: number | null;
  /** First Contentful Paint (ms) */
  fcpMs: number | null;
  /** Time To First Byte (ms) */
  ttfbMs: number | null;
  domContentLoadedMs: number | null;
  requests: number;
  transferKb: number;
  ratings: { lcp: VitalRating; cls: VitalRating; fcp: VitalRating; ttfb: VitalRating };
}

/** 'evaluate' marca una página del recorrido que se evalúa (value = etiqueta opcional). */
export type FlowAction = 'goto' | 'click' | 'fill' | 'press' | 'wait' | 'evaluate';

export interface FlowStep {
  action: FlowAction;
  selector?: string;
  value?: string;
}

export interface SuggestedUserStory {
  code: string;
  finding: string;
  story: string;
  acceptanceCriteria: string[];
  priority: 'Alta' | 'Media' | 'Baja';
  severity: number;
  sourceCriteria: string[];
}

export type ImpactLevel = 'Alto' | 'Medio' | 'Bajo';
export type EffortLevel = 'Bajo' | 'Medio' | 'Alto';

/** Recomendación concreta para mejorar la página, priorizada por impacto y esfuerzo. */
export interface ImprovementRecommendation {
  title: string;
  /** Qué problema resuelve, con evidencia. */
  problem: string;
  /** Pasos concretos para implementarla. */
  actions: string[];
  impact: ImpactLevel;
  effort: EffortLevel;
  /** Navegación, Contenido, Diseño visual, Accesibilidad, Formularios, Móvil, Rendimiento… */
  area: string;
  sourceCriteria: string[];
}

export interface PageSnapshot {
  requestedUrl: string;
  finalUrl: string;
  title: string;
  loadTimeMs: number;
  httpStatus: number | null;
  desktopScreenshot: Buffer;
  mobileScreenshot: Buffer;
  /** Trozos de la captura de escritorio para la IA (más legibles que una imagen muy alta). */
  desktopTiles: Buffer[];
  mobileTiles: Buffer[];
  /** Una pantalla por imagen, en alta resolución, para mostrar al usuario. */
  desktopSections: Buffer[];
  mobileSections: Buffer[];
  dom: DomSummary;
  consoleErrors: string[];
  performance: PerformanceMetrics;
  /** Solicitudes a redes privadas bloqueadas durante la carga. */
  blockedRequests: string[];
}

export interface DomSummary {
  lang: string | null;
  metaDescription: string | null;
  hasViewportMeta: boolean;
  headings: { level: number; text: string }[];
  landmarks: { header: number; nav: number; main: number; footer: number; aside: number };
  navLinks: string[];
  linksCount: number;
  emptyLinks: number;
  buttons: string[];
  iconOnlyButtons: number;
  forms: {
    fields: { tag: string; type: string; label: string | null; placeholder: string | null; required: boolean }[];
    submitText: string | null;
  }[];
  images: { total: number; withoutAlt: number };
  hasSearch: boolean;
  hasBreadcrumb: boolean;
  hasSkipLink: boolean;
  fontSizesPx: Record<string, number>;
  fontFamilies: string[];
  textColors: string[];
  backgroundColors: string[];
  horizontalScrollOnMobile: boolean;
  smallTapTargetsOnMobile: number;
  visibleTextSample: string;
}

export type ReportScores = EvaluationReport['scores'];

/** Informe de una página. Los informes guardados antes de los recorridos no traen `kind`. */
export interface EvaluationReport {
  kind?: 'page';
  id: string;
  createdAt: string;
  /** Solo si la página es parte de un recorrido. */
  journey?: { id: string; index: number; label: string };
  url: string;
  finalUrl: string;
  pageTitle: string;
  loadTimeMs: number;
  model: string;
  aiUsed: boolean;
  warnings: string[];
  /** Cantidad de secciones guardadas por dispositivo (informes anteriores no lo tienen). */
  screenshots?: { desktop: number; mobile: number };
  /** Pasos ejecutados antes de evaluar (los valores de 'fill' se guardan enmascarados). */
  flow: FlowStep[];
  performance: PerformanceMetrics;
  consistency: { runs: number; agreementPct: number | null };
  executiveSummary: string;
  nielsen: CriterionEvaluation[];
  gestalt: CriterionEvaluation[];
  iso: CriterionEvaluation[];
  accessibility: AccessibilityResult;
  courseMatrix: MatrixScore[];
  backlog: SuggestedUserStory[];
  /** Plan de mejora priorizado (informes anteriores no lo tienen). */
  recommendations?: ImprovementRecommendation[];
  /** Imagen de la página con las mejoras aplicadas, generada por IA (si se generó). */
  redesign?: { model: string; createdAt: string };
  /** La página se evaluó después de iniciar sesión (las credenciales no se guardan). */
  login?: { used: true; loginUrl?: string };
  /** Tipo de página y usuario objetivo elegidos antes de evaluar (informes anteriores no lo tienen). */
  context?: EvaluationContext;
  /** Criterios propios del tipo de página (no entran en la nota global). */
  contextChecks?: CriterionEvaluation[];
  /** Puntaje 0-100 de esos criterios. */
  contextScore?: number | null;
  scores: {
    nielsen: number | null;
    gestalt: number | null;
    iso: number | null;
    accessibility: number;
    courseMatrix: number | null;
    overall: number;
    level: ScoreLevel;
  };
}

/** Resumen de una página dentro del informe de recorrido; el detalle está en su propio EvaluationReport. */
export interface JourneyPageSummary {
  reportId: string;
  index: number;
  label: string;
  finalUrl: string;
  pageTitle: string;
  scores: ReportScores;
  performance: PerformanceMetrics;
  keyboardScore: number | null;
  /** Criterios con "No cumple" o "Cumple parcialmente". */
  problems: number;
  wcagViolations: number;
}

/** Recorrido de varias páginas (flujo con pasos `evaluate`). */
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
  /** Promedio de las páginas por sección; el global usa los mismos pesos que una página. */
  scores: ReportScores;
  /** Índice de la página con menor puntaje global. */
  weakestPage: number;
  consistency: { runs: number; agreementPct: number | null };
  executiveSummary: string;
  /** Historias de todo el recorrido; sourceCriteria usa el prefijo de la página, p. ej. "P2·H5". */
  backlog: SuggestedUserStory[];
  /** Plan de mejora del recorrido completo. */
  recommendations?: ImprovementRecommendation[];
  context?: EvaluationContext;
}

export type StoredReport = EvaluationReport | JourneyReport;

export function isJourney(r: StoredReport): r is JourneyReport {
  return r.kind === 'journey';
}

export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

/** Estado de una evaluación en curso; se envía al frontend por SSE. */
export interface JobState {
  id: string;
  url: string;
  kind: 'page' | 'journey';
  /** Páginas a evaluar (1 si no es recorrido). */
  pagesTotal: number;
  status: JobStatus;
  /** 0-100 */
  progress: number;
  step: string;
  queuePosition: number | null;
  error: string | null;
  createdAt: string;
  /** Cuándo empezó a ejecutarse (null mientras espera en la cola). Sirve para estimar el tiempo restante. */
  startedAt: string | null;
}
