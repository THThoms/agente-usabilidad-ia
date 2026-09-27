import { ComplianceResult, Framework } from './criteria';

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
  source: 'IA' | 'Regla' | 'Sin evaluar';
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

export interface AccessibilityResult {
  violations: AxeViolationSummary[];
  passesCount: number;
  incompleteCount: number;
  score: number;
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

export interface PageSnapshot {
  requestedUrl: string;
  finalUrl: string;
  title: string;
  loadTimeMs: number;
  httpStatus: number | null;
  desktopScreenshot: Buffer;
  mobileScreenshot: Buffer;
  dom: DomSummary;
  consoleErrors: string[];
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

export interface EvaluationReport {
  id: string;
  createdAt: string;
  url: string;
  finalUrl: string;
  pageTitle: string;
  loadTimeMs: number;
  model: string;
  aiUsed: boolean;
  warnings: string[];
  executiveSummary: string;
  nielsen: CriterionEvaluation[];
  gestalt: CriterionEvaluation[];
  iso: CriterionEvaluation[];
  accessibility: AccessibilityResult;
  courseMatrix: MatrixScore[];
  backlog: SuggestedUserStory[];
  scores: {
    nielsen: number | null;
    gestalt: number | null;
    iso: number | null;
    accessibility: number;
    courseMatrix: number | null;
    overall: number;
    level: 'Excelente' | 'Bueno' | 'Regular' | 'Deficiente';
  };
}
