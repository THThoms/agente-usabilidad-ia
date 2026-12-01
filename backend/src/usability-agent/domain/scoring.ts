/**
 * Funciones puras de puntaje y normalización. No dependen de Nest, Playwright ni de la IA,
 * por eso se prueban con tests unitarios (scoring.spec.ts).
 */
import {
  COMPLIANCE_RESULTS, ComplianceResult, COURSE_MATRIX_DIMENSIONS, Criterion, levelOf, RESULT_POINTS, SCORE_WEIGHTS,
} from './criteria';
import {
  AccessibilityResult, AxeViolationSummary, CriterionEvaluation, EvaluationReport, KeyboardResult, MatrixScore,
  EffortLevel, ImpactLevel, ImprovementRecommendation, JourneyPageSummary, PerformanceMetrics, ReportScores, SuggestedUserStory,
  VitalRating,
} from './report.types';

// ------------------------------------------------------------------ utilidades

export function asArray(v: unknown): any[] {
  return Array.isArray(v) ? v : [];
}

export function str(v: unknown, max = 600): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

export function clampSeverity(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(4, Math.max(0, n)) : 0;
}

// ------------------------------------------------------ normalizar salida IA
// La salida de la IA nunca se confía tal cual.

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
    const result: ComplianceResult = COMPLIANCE_RESULTS.includes(r.result) ? r.result : 'No verificable';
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

export function normalizeMatrix(raw: any[]): MatrixScore[] {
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

export function normalizeBacklog(raw: unknown): SuggestedUserStory[] {
  return asArray(raw)
    .filter((b) => b && typeof b.story === 'string')
    .slice(0, 12)
    .map((b) => {
      const severity = clampSeverity(b.severity);
      const priority: SuggestedUserStory['priority'] = ['Alta', 'Media', 'Baja'].includes(b.priority)
        ? b.priority
        : severity >= 3 ? 'Alta' : severity === 2 ? 'Media' : 'Baja';
      return {
        code: '',
        finding: str(b.finding, 300),
        story: str(b.story, 400),
        acceptanceCriteria: asArray(b.acceptanceCriteria).map((x) => str(x, 250)).filter(Boolean).slice(0, 5),
        priority,
        severity,
        sourceCriteria: asArray(b.sourceCriteria).map((x) => str(x, 40)).filter(Boolean),
      };
    })
    .sort((a, b) => b.severity - a.severity)
    .map((b, i) => ({ ...b, code: storyCode(i) }));
}

function storyCode(i: number) {
  return `HU-IA-${String(i + 1).padStart(2, '0')}`;
}

// ------------------------------------------------------ consistencia de la IA

/**
 * Combina varias corridas de la IA sobre los mismos criterios.
 * Si coinciden, se conserva el resultado. Si no, se toma el más conservador (menos puntos),
 * se marca "IA (no concluyente)" y se pide revisión manual.
 */
export function mergeCriteriaRuns(runs: CriterionEvaluation[][]): { merged: CriterionEvaluation[]; agreed: number; compared: number } {
  if (runs.length <= 1) return { merged: runs[0] ?? [], agreed: 0, compared: 0 };
  let agreed = 0;
  let compared = 0;
  const merged = runs[0].map((_, i) => {
    const items = runs.map((r) => r[i]);
    const ai = items.filter((c) => c.source === 'IA');
    if (ai.length === 0) return items[0]; // reglas fijas o sin evaluar
    if (ai.length < items.length) return ai[0]; // una corrida omitió el criterio: usar la que respondió
    compared++;
    const severity = Math.max(...ai.map((c) => c.severity));
    if (ai.every((c) => c.result === ai[0].result)) {
      agreed++;
      return { ...ai[0], severity, consistent: true };
    }
    const points = (c: CriterionEvaluation) => RESULT_POINTS[c.result] ?? Number.POSITIVE_INFINITY;
    const chosen = [...ai].sort((a, b) => points(a) - points(b))[0];
    return {
      ...chosen,
      severity: chosen.result === 'No verificable' ? 0 : Math.max(severity, chosen.severity),
      source: 'IA (no concluyente)' as const,
      consistent: false,
      evidence: `⚠ Las corridas de la IA no coincidieron (${ai.map((c) => c.result).join(' / ')}); revisar manualmente. ${chosen.evidence}`,
    };
  });
  return { merged, agreed, compared };
}

export function mergeMatrixRuns(runs: MatrixScore[][]): MatrixScore[] {
  if (runs.length <= 1) return runs[0] ?? [];
  return runs[0].map((m, i) => {
    const scores = runs.map((r) => r[i].score).filter((s) => s > 0);
    if (!scores.length) return m;
    const avg = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
    const spread = Math.max(...scores) - Math.min(...scores);
    return {
      ...m,
      score: avg,
      justification: spread >= 2 ? `⚠ Puntajes distintos entre corridas (${scores.join(' / ')}); revisar. ${m.justification}` : m.justification,
    };
  });
}

// --------------------------------------------------------------- accesibilidad

/**
 * Puntaje de axe-core (0-100): reglas aprobadas frente a reglas incumplidas
 * ponderadas por impacto (crítico 4, grave 3, moderado 2, menor 1).
 */
export function accessibilityScore(passes: number, violations: Pick<AxeViolationSummary, 'impact'>[]): number {
  const weight = { critical: 4, serious: 3, moderate: 2, minor: 1 } as const;
  const penalty = violations.reduce((acc, v) => acc + (v.impact ? weight[v.impact] : 1), 0);
  if (passes + penalty === 0) return 100;
  return Math.round((100 * passes) / (passes + penalty));
}

/**
 * Puntaje de la prueba de teclado (0-100):
 * trampa de foco −50; hasta −40 según la proporción de elementos sin foco visible;
 * −10 si hay muchos enfocables y no existe enlace "saltar al contenido".
 */
export function keyboardScore(k: Omit<KeyboardResult, 'score'>): number {
  if (k.focusableCount > 0 && k.tabStops === 0) return 0;
  let score = 100;
  if (k.trapDetected) score -= 50;
  if (k.tabStops > 0) score -= 40 * (k.withoutVisibleFocus / k.tabStops);
  if (!k.firstIsSkipLink && k.focusableCount > 15) score -= 10;
  return Math.max(0, Math.min(100, Math.round(score)));
}

/** 80 % axe-core + 20 % teclado (si la prueba de teclado se ejecutó). */
export function combinedAccessibilityScore(axeScore: number, keyboard: KeyboardResult | null): number {
  return keyboard ? Math.round(axeScore * 0.8 + keyboard.score * 0.2) : axeScore;
}

// ---------------------------------------------------------------- rendimiento

/** Umbrales de Core Web Vitals de Google (bueno / mejorable). */
export const VITAL_THRESHOLDS = {
  lcp: [2500, 4000],
  cls: [0.1, 0.25],
  fcp: [1800, 3000],
  ttfb: [800, 1800],
} as const;

export function rateVital(metric: keyof typeof VITAL_THRESHOLDS, value: number | null): VitalRating {
  if (value === null || !Number.isFinite(value)) return 'Sin dato';
  const [good, poor] = VITAL_THRESHOLDS[metric];
  return value <= good ? 'Bueno' : value <= poor ? 'Mejorable' : 'Deficiente';
}

export function buildPerformance(raw: Omit<PerformanceMetrics, 'ratings'>): PerformanceMetrics {
  return {
    ...raw,
    ratings: {
      lcp: rateVital('lcp', raw.lcpMs),
      cls: rateVital('cls', raw.cls),
      fcp: rateVital('fcp', raw.fcpMs),
      ttfb: rateVital('ttfb', raw.ttfbMs),
    },
  };
}

// ------------------------------------------------------------------- puntajes

export function sectionScore(items: CriterionEvaluation[]): number | null {
  const pts = items.map((i) => RESULT_POINTS[i.result]).filter((p): p is number => p !== null);
  return pts.length ? Math.round(pts.reduce((a, b) => a + b, 0) / pts.length) : null;
}

export function computeScores(
  nielsen: CriterionEvaluation[], gestalt: CriterionEvaluation[], iso: CriterionEvaluation[],
  a11y: Pick<AccessibilityResult, 'score'>, matrix: MatrixScore[],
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
  for (const [k, w] of Object.entries(SCORE_WEIGHTS)) {
    const v = parts[k as keyof typeof parts];
    if (v !== null) {
      sum += v * w;
      weight += w;
    }
  }
  const overall = weight ? Math.round(sum / weight) : 0;
  return { ...parts, overall, level: levelOf(overall) };
}

// ---------------------------------------------------------- backlog de respaldo

const IMPACT_SEVERITY: Record<string, number> = { critical: 4, serious: 3, moderate: 2, minor: 1 };

/** Backlog generado sin IA a partir de los hallazgos disponibles. */
export function fallbackBacklog(criteria: CriterionEvaluation[], a11y: AccessibilityResult): SuggestedUserStory[] {
  type Draft = Omit<SuggestedUserStory, 'code' | 'priority'>;
  const fromCriteria: Draft[] = criteria
    .filter((c) => c.source.startsWith('IA') && (c.result === 'No cumple' || c.result === 'Cumple parcialmente'))
    .map((c) => ({
      finding: `${c.name}: ${c.evidence}`,
      story: `Como usuario del sitio, quiero que se corrija "${c.name.toLowerCase()}" para usar la interfaz sin fricción.`,
      acceptanceCriteria: [c.recommendation],
      severity: c.severity,
      sourceCriteria: [c.id],
    }));
  const fromAxe: Draft[] = a11y.violations.map((v) => ({
    finding: `${v.help} (${v.nodesCount} elemento(s))`,
    story: `Como usuario con discapacidad, quiero que la página cumpla "${v.help}" para acceder al contenido.`,
    acceptanceCriteria: [`La regla axe "${v.ruleId}" no reporta incumplimientos.`, ...v.wcag.filter((w) => w.startsWith('WCAG')).map((w) => `Se cumple ${w}.`)],
    severity: v.impact ? IMPACT_SEVERITY[v.impact] : 1,
    sourceCriteria: [`WCAG:${v.ruleId}`],
  }));
  const k = a11y.keyboard;
  const fromKeyboard: Draft[] = [];
  if (k?.trapDetected) {
    fromKeyboard.push({
      finding: `Trampa de foco: con Tab el foco queda atrapado en ${k.trapElement ?? 'un elemento'}.`,
      story: 'Como usuario que navega solo con teclado, quiero poder salir de cualquier componente con Tab para recorrer toda la página.',
      acceptanceCriteria: ['Con Tab y Shift+Tab se puede entrar y salir de todos los componentes.', 'Se cumple WCAG 2.1.2 (sin trampas de teclado).'],
      severity: 4,
      sourceCriteria: ['WCAG 2.1.2'],
    });
  }
  if (k && k.withoutVisibleFocus > 0) {
    fromKeyboard.push({
      finding: `${k.withoutVisibleFocus} de ${k.tabStops} elementos no muestran foco visible al navegar con Tab.`,
      story: 'Como usuario que navega con teclado, quiero ver en todo momento qué elemento tiene el foco para no perderme.',
      acceptanceCriteria: ['Todo elemento enfocable muestra un indicador de foco visible (:focus-visible).', 'Se cumple WCAG 2.4.7 (foco visible).'],
      severity: 3,
      sourceCriteria: ['WCAG 2.4.7'],
    });
  }
  return [...fromKeyboard, ...fromCriteria, ...fromAxe]
    .sort((a, b) => b.severity - a.severity)
    .slice(0, 10)
    .map((b, i) => ({
      code: storyCode(i),
      ...b,
      priority: b.severity >= 3 ? 'Alta' : b.severity === 2 ? 'Media' : 'Baja',
    }));
}

// ------------------------------------------------------------------ recorridos

/** Resumen de una página para el informe de recorrido. */
export function summarizePage(r: EvaluationReport, index: number, label: string): JourneyPageSummary {
  return {
    reportId: r.id,
    index,
    label,
    finalUrl: r.finalUrl,
    pageTitle: r.pageTitle,
    scores: r.scores,
    performance: r.performance,
    keyboardScore: r.accessibility.keyboard?.score ?? null,
    problems: [...r.nielsen, ...r.gestalt, ...r.iso].filter((c) => c.result === 'No cumple' || c.result === 'Cumple parcialmente').length,
    wcagViolations: r.accessibility.violations.length,
  };
}

/**
 * Puntaje del recorrido: promedio de las páginas en cada sección (las secciones sin dato no cuentan)
 * y global con los mismos pesos que una página.
 */
export function aggregateJourneyScores(pages: ReportScores[]): ReportScores {
  const avg = (vals: (number | null)[]) => {
    const nums = vals.filter((v): v is number => v !== null);
    return nums.length ? Math.round(nums.reduce((a, b) => a + b, 0) / nums.length) : null;
  };
  const parts = {
    nielsen: avg(pages.map((p) => p.nielsen)),
    gestalt: avg(pages.map((p) => p.gestalt)),
    iso: avg(pages.map((p) => p.iso)),
    accessibility: avg(pages.map((p) => p.accessibility)) ?? 0,
    courseMatrix: avg(pages.map((p) => p.courseMatrix)),
  };
  let sum = 0;
  let weight = 0;
  for (const [k, w] of Object.entries(SCORE_WEIGHTS)) {
    const v = parts[k as keyof typeof parts];
    if (v !== null) {
      sum += v * w;
      weight += w;
    }
  }
  const overall = weight ? Math.round(sum / weight) : 0;
  return { ...parts, overall, level: levelOf(overall) };
}

/** Índice de la página con menor puntaje global (la primera si hay empate). */
export function weakestPageIndex(pages: Pick<JourneyPageSummary, 'index' | 'scores'>[]): number {
  return pages.reduce((min, p) => (p.scores.overall < min.scores.overall ? p : min), pages[0]).index;
}

/** Backlog del recorrido sin IA: une los de cada página, marca de qué página viene cada historia y deja las 10 más graves. */
export function journeyFallbackBacklog(pages: { index: number; label: string; backlog: SuggestedUserStory[] }[]): SuggestedUserStory[] {
  return pages
    .flatMap((p) =>
      p.backlog.map((b) => ({
        ...b,
        finding: `[P${p.index + 1} · ${p.label}] ${b.finding}`,
        sourceCriteria: b.sourceCriteria.map((c) => `P${p.index + 1}·${c}`),
      })),
    )
    .sort((a, b) => b.severity - a.severity)
    .slice(0, 10)
    .map((b, i) => ({ ...b, code: storyCode(i) }));
}

// ------------------------------------------------------- recomendaciones de mejora

const IMPACTS: ImpactLevel[] = ['Alto', 'Medio', 'Bajo'];
const EFFORTS: EffortLevel[] = ['Bajo', 'Medio', 'Alto'];
const MAX_RECOMMENDATIONS = 8;

/** Mayor impacto primero; a igual impacto, menor esfuerzo primero (las "mejoras rápidas" quedan arriba). */
export function sortRecommendations(list: ImprovementRecommendation[]): ImprovementRecommendation[] {
  return [...list].sort((a, b) => IMPACTS.indexOf(a.impact) - IMPACTS.indexOf(b.impact) || EFFORTS.indexOf(a.effort) - EFFORTS.indexOf(b.effort));
}

/** Mejora rápida: impacto alto o medio con poco esfuerzo. */
export function isQuickWin(r: Pick<ImprovementRecommendation, 'impact' | 'effort'>): boolean {
  return r.effort === 'Bajo' && r.impact !== 'Bajo';
}

export function normalizeRecommendations(raw: unknown): ImprovementRecommendation[] {
  const list: ImprovementRecommendation[] = asArray(raw)
    .filter((r) => r && typeof r.title === 'string' && r.title.trim())
    .map((r) => ({
      title: str(r.title, 140),
      problem: str(r.problem, 400),
      actions: asArray(r.actions).map((x) => str(x, 300)).filter(Boolean).slice(0, 4),
      impact: IMPACTS.includes(r.impact) ? r.impact : 'Medio',
      effort: EFFORTS.includes(r.effort) ? r.effort : 'Medio',
      area: str(r.area, 40) || 'General',
      sourceCriteria: asArray(r.sourceCriteria).map((x) => str(x, 40)).filter(Boolean),
    }))
    .filter((r) => r.actions.length > 0);
  return sortRecommendations(list).slice(0, MAX_RECOMMENDATIONS);
}

const AREA_BY_FRAMEWORK: Record<string, string> = { NIELSEN: 'Usabilidad', GESTALT: 'Diseño visual', ISO_9241_210: 'Diseño centrado en el usuario' };
const impactFromSeverity = (sev: number): ImpactLevel => (sev >= 3 ? 'Alto' : sev === 2 ? 'Medio' : 'Bajo');

/**
 * Plan de mejora sin IA, a partir de lo que se midió: teclado, accesibilidad (axe), rendimiento
 * y los criterios con problemas (con la recomendación que dio cada uno).
 */
export function fallbackRecommendations(
  criteria: CriterionEvaluation[],
  a11y: AccessibilityResult,
  performance?: PerformanceMetrics,
): ImprovementRecommendation[] {
  const out: ImprovementRecommendation[] = [];
  const k = a11y.keyboard;
  if (k?.trapDetected) {
    out.push({
      title: 'Eliminar la trampa de foco del teclado',
      problem: `Al navegar con Tab el foco queda atrapado en ${k.trapElement ?? 'un componente'} y no se puede seguir recorriendo la página.`,
      actions: ['Permitir salir del componente con Tab y Shift+Tab.', 'Si es un modal, cerrarlo con Esc y devolver el foco al botón que lo abrió.'],
      impact: 'Alto', effort: 'Medio', area: 'Accesibilidad', sourceCriteria: ['WCAG 2.1.2'],
    });
  }
  if (k && k.withoutVisibleFocus > 0) {
    out.push({
      title: 'Mostrar siempre el foco del teclado',
      problem: `${k.withoutVisibleFocus} de ${k.tabStops} elementos no muestran qué está seleccionado al navegar con Tab${k.examplesWithoutFocus.length ? ` (por ejemplo ${k.examplesWithoutFocus.slice(0, 2).join('; ')})` : ''}.`,
      actions: ['Agregar un estilo :focus-visible con contorno de al menos 2 px y buen contraste.', 'No usar outline: none sin un reemplazo visible.'],
      impact: k.withoutVisibleFocus / Math.max(1, k.tabStops) > 0.3 ? 'Alto' : 'Medio',
      effort: 'Bajo', area: 'Accesibilidad', sourceCriteria: ['WCAG 2.4.7'],
    });
  }
  if (k && !k.firstIsSkipLink && k.focusableCount > 15) {
    out.push({
      title: 'Agregar un enlace "Saltar al contenido"',
      problem: `Hay ${k.focusableCount} elementos enfocables; quien usa teclado debe recorrerlos todos antes de llegar al contenido.`,
      actions: ['Poner como primer elemento un enlace a #contenido que se muestre al recibir el foco.', 'Marcar el contenido principal con <main id="contenido">.'],
      impact: 'Medio', effort: 'Bajo', area: 'Accesibilidad', sourceCriteria: ['WCAG 2.4.1'],
    });
  }
  const IMPACT_BY_AXE: Record<string, ImpactLevel> = { critical: 'Alto', serious: 'Alto', moderate: 'Medio', minor: 'Bajo' };
  for (const v of a11y.violations) {
    out.push({
      title: `Corregir: ${v.help}`,
      problem: `${v.description} Afecta a ${v.nodesCount} elemento(s)${v.exampleSelectors[0] ? `, por ejemplo ${v.exampleSelectors[0]}` : ''}.`,
      actions: [`Revisar los ${v.nodesCount} elemento(s) señalados por axe-core (regla ${v.ruleId}).`, `Seguir la guía: ${v.helpUrl}`],
      impact: v.impact ? IMPACT_BY_AXE[v.impact] : 'Bajo',
      effort: v.nodesCount > 10 ? 'Medio' : 'Bajo', area: 'Accesibilidad', sourceCriteria: [`WCAG:${v.ruleId}`],
    });
  }
  if (performance) {
    const r = performance.ratings;
    if (r.lcp === 'Deficiente' || r.lcp === 'Mejorable') {
      out.push({
        title: 'Acelerar la carga del contenido principal',
        problem: `El contenido principal tarda ${((performance.lcpMs ?? 0) / 1000).toFixed(1)} s en aparecer (bueno: hasta 2,5 s).`,
        actions: ['Comprimir y redimensionar las imágenes grandes (WebP/AVIF) y precargar la principal.', 'Diferir los scripts que no se necesitan al inicio.', 'Usar caché y una CDN para los recursos estáticos.'],
        impact: r.lcp === 'Deficiente' ? 'Alto' : 'Medio', effort: 'Medio', area: 'Rendimiento', sourceCriteria: ['LCP'],
      });
    }
    if (r.cls === 'Deficiente' || r.cls === 'Mejorable') {
      out.push({
        title: 'Evitar que el contenido se mueva al cargar',
        problem: `La página se desplaza mientras carga (CLS ${performance.cls}; bueno: hasta 0,1).`,
        actions: ['Indicar ancho y alto en imágenes, videos e iframes.', 'Reservar espacio para anuncios, banners y contenido que llega tarde.'],
        impact: r.cls === 'Deficiente' ? 'Alto' : 'Medio', effort: 'Bajo', area: 'Rendimiento', sourceCriteria: ['CLS'],
      });
    }
    if (r.ttfb === 'Deficiente') {
      out.push({
        title: 'Reducir el tiempo de respuesta del servidor',
        problem: `El servidor tarda ${performance.ttfbMs} ms en responder (bueno: hasta 800 ms).`,
        actions: ['Activar caché de página o de consultas en el servidor.', 'Revisar las consultas lentas y usar una CDN.'],
        impact: 'Medio', effort: 'Alto', area: 'Rendimiento', sourceCriteria: ['TTFB'],
      });
    }
  }
  for (const c of criteria) {
    if (!c.source.startsWith('IA') || (c.result !== 'No cumple' && c.result !== 'Cumple parcialmente')) continue;
    if (!c.recommendation || c.recommendation === '—') continue;
    out.push({
      title: `Mejorar: ${c.name}`,
      problem: c.evidence,
      actions: [c.recommendation],
      impact: impactFromSeverity(c.severity), effort: 'Medio', area: AREA_BY_FRAMEWORK[c.framework] ?? 'Usabilidad',
      sourceCriteria: [c.id],
    });
  }
  return sortRecommendations(out).slice(0, MAX_RECOMMENDATIONS);
}

/** Plan del recorrido sin IA: une los de cada página y marca de qué página viene cada recomendación. */
export function journeyFallbackRecommendations(
  pages: { index: number; label: string; recommendations: ImprovementRecommendation[] }[],
): ImprovementRecommendation[] {
  const all = pages.flatMap((p) =>
    p.recommendations.map((r) => ({
      ...r,
      problem: `[P${p.index + 1} · ${p.label}] ${r.problem}`,
      sourceCriteria: r.sourceCriteria.map((c) => `P${p.index + 1}·${c}`),
    })),
  );
  return sortRecommendations(all).slice(0, MAX_RECOMMENDATIONS);
}
