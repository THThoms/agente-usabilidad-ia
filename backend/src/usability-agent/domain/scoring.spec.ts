import { GESTALT_LAWS, ISO_9241_210_PRINCIPLES, levelOf, NIELSEN_HEURISTICS, SCORE_WEIGHTS } from './criteria';
import { CriterionEvaluation, KeyboardResult, MatrixScore } from './report.types';
import {
  accessibilityScore, aggregateJourneyScores, combinedAccessibilityScore, computeScores, fallbackBacklog, journeyFallbackBacklog,
  keyboardScore, mergeCriteriaRuns, weakestPageIndex, normalizeRecommendations, isQuickWin, fallbackRecommendations,
  journeyFallbackRecommendations,
  mergeMatrixRuns, normalizeBacklog, normalizeCriteria, normalizeMatrix, rateVital,
} from './scoring';

const crit = (id: string, result: CriterionEvaluation['result'], severity = 0, source: CriterionEvaluation['source'] = 'IA'): CriterionEvaluation => ({
  id, framework: 'NIELSEN', name: id, result, severity, evidence: `ev ${id}`, location: '—', recommendation: '—', source,
});

describe('pesos', () => {
  it('suman 1', () => {
    const total = Object.values(SCORE_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1, 10);
  });

  it('levelOf respeta los umbrales', () => {
    expect(levelOf(85)).toBe('Excelente');
    expect(levelOf(84)).toBe('Bueno');
    expect(levelOf(70)).toBe('Bueno');
    expect(levelOf(50)).toBe('Regular');
    expect(levelOf(49)).toBe('Deficiente');
  });
});

describe('normalizeCriteria', () => {
  it('completa los criterios que la IA no devolvió como "Sin evaluar"', () => {
    const out = normalizeCriteria(NIELSEN_HEURISTICS, [{ id: 'H1', result: 'Cumple', severity: 0, evidence: 'ok' }]);
    expect(out).toHaveLength(10);
    expect(out[0]).toMatchObject({ id: 'H1', result: 'Cumple', source: 'IA' });
    expect(out[1]).toMatchObject({ id: 'H2', result: 'No verificable', source: 'Sin evaluar' });
  });

  it('corrige resultados inválidos y severidades incoherentes', () => {
    const out = normalizeCriteria(NIELSEN_HEURISTICS, [
      { id: 'h1', result: 'Excelente', severity: 3 }, // resultado inválido → No verificable, sev 0
      { id: 'H2', result: 'Cumple', severity: 4 }, // Cumple → sev máx. 1
      { id: 'H3', result: 'No cumple', severity: 0 }, // No cumple → sev mín. 2
      { id: 'H4', result: 'Cumple parcialmente', severity: 99 }, // se limita a 4
    ]);
    expect(out[0]).toMatchObject({ result: 'No verificable', severity: 0 });
    expect(out[1].severity).toBe(1);
    expect(out[2].severity).toBe(2);
    expect(out[3].severity).toBe(4);
  });

  it('los principios ISO de proceso siempre quedan "No verificable" por regla', () => {
    const out = normalizeCriteria(ISO_9241_210_PRINCIPLES, [{ id: 'ISO-5.3', result: 'Cumple' }]);
    const process = out.filter((c) => c.source === 'Regla');
    expect(process.length).toBeGreaterThan(0);
    expect(process.every((c) => c.result === 'No verificable' && c.requiredEvidence)).toBe(true);
  });
});

describe('normalizeMatrix y normalizeBacklog', () => {
  it('limita los puntajes de la matriz a 1-5 y marca 0 si falta', () => {
    const m = normalizeMatrix([{ id: 'M1', score: 9 }, { id: 'm2', score: -3 }]);
    expect(m.map((x) => x.score)).toEqual([5, 1, 0, 0, 0, 0]);
  });

  it('ordena el backlog por severidad y renumera los códigos', () => {
    const b = normalizeBacklog([
      { story: 'a', severity: 1 },
      { story: 'b', severity: 4, priority: 'Baja' },
      { nostory: true },
    ]);
    expect(b.map((x) => [x.code, x.story, x.priority])).toEqual([
      ['HU-IA-01', 'b', 'Baja'],
      ['HU-IA-02', 'a', 'Baja'],
    ]);
  });
});

describe('mergeCriteriaRuns (consistencia)', () => {
  it('con una sola corrida devuelve la misma', () => {
    const run = [crit('H1', 'Cumple')];
    expect(mergeCriteriaRuns([run]).merged).toBe(run);
  });

  it('marca como no concluyente y elige el resultado más conservador', () => {
    const { merged, agreed, compared } = mergeCriteriaRuns([
      [crit('H1', 'Cumple'), crit('H2', 'Cumple parcialmente', 2)],
      [crit('H1', 'Cumple'), crit('H2', 'No cumple', 3)],
    ]);
    expect(compared).toBe(2);
    expect(agreed).toBe(1);
    expect(merged[0]).toMatchObject({ result: 'Cumple', consistent: true, source: 'IA' });
    expect(merged[1]).toMatchObject({ result: 'No cumple', severity: 3, consistent: false, source: 'IA (no concluyente)' });
    expect(merged[1].evidence).toContain('no coincidieron');
  });

  it('si una corrida omitió el criterio usa la que respondió y no cuenta como desacuerdo', () => {
    const { merged, compared } = mergeCriteriaRuns([
      [crit('H1', 'No verificable', 0, 'Sin evaluar')],
      [crit('H1', 'No cumple', 3)],
    ]);
    expect(compared).toBe(0);
    expect(merged[0].result).toBe('No cumple');
  });

  it('promedia la matriz y avisa si las corridas difieren en 2 o más', () => {
    const run = (s: number): MatrixScore[] => [{ id: 'M1', name: 'Claridad', score: s, justification: 'j' }];
    expect(mergeMatrixRuns([run(4), run(5)])[0]).toMatchObject({ score: 5, justification: 'j' });
    expect(mergeMatrixRuns([run(2), run(5)])[0].justification).toContain('⚠');
  });
});

describe('accesibilidad', () => {
  it('pondera las reglas incumplidas por impacto', () => {
    expect(accessibilityScore(0, [])).toBe(100);
    expect(accessibilityScore(36, [{ impact: 'critical' }])).toBe(90); // 36 / (36 + 4)
    expect(accessibilityScore(10, [{ impact: 'minor' }, { impact: null }])).toBe(83); // 10 / 12
  });

  const kb = (over: Partial<KeyboardResult> = {}): Omit<KeyboardResult, 'score'> => ({
    tabStops: 10, focusableCount: 10, withoutVisibleFocus: 0, examplesWithoutFocus: [], trapDetected: false,
    trapElement: null, firstIsSkipLink: true, completedCycle: true, ...over,
  });

  it('puntaje de teclado', () => {
    expect(keyboardScore(kb())).toBe(100);
    expect(keyboardScore(kb({ withoutVisibleFocus: 5 }))).toBe(80);
    expect(keyboardScore(kb({ trapDetected: true }))).toBe(50);
    expect(keyboardScore(kb({ focusableCount: 30, firstIsSkipLink: false }))).toBe(90);
    expect(keyboardScore(kb({ tabStops: 0 }))).toBe(0); // hay enfocables pero no se llega a ninguno
  });

  it('combina 80 % axe y 20 % teclado', () => {
    expect(combinedAccessibilityScore(90, null)).toBe(90);
    expect(combinedAccessibilityScore(90, { ...kb(), score: 40 })).toBe(80);
  });

  it('el backlog de respaldo incluye los problemas de teclado', () => {
    const b = fallbackBacklog([], {
      violations: [], passesCount: 1, incompleteCount: 0, axeScore: 100, score: 90,
      keyboard: { ...kb({ trapDetected: true, trapElement: 'div#modal', withoutVisibleFocus: 2 }), score: 42 },
    });
    expect(b.map((x) => x.sourceCriteria[0])).toEqual(['WCAG 2.1.2', 'WCAG 2.4.7']);
    expect(b[0]).toMatchObject({ severity: 4, priority: 'Alta' });
  });
});

describe('Core Web Vitals', () => {
  it('clasifica con los umbrales de Google', () => {
    expect(rateVital('lcp', 2500)).toBe('Bueno');
    expect(rateVital('lcp', 3000)).toBe('Mejorable');
    expect(rateVital('lcp', 4001)).toBe('Deficiente');
    expect(rateVital('cls', 0.05)).toBe('Bueno');
    expect(rateVital('cls', 0.3)).toBe('Deficiente');
    expect(rateVital('ttfb', null)).toBe('Sin dato');
  });
});

describe('computeScores', () => {
  const all = (catalog: typeof NIELSEN_HEURISTICS, result: CriterionEvaluation['result']) =>
    normalizeCriteria(catalog, catalog.map((c) => ({ id: c.id, result })));

  it('calcula el promedio ponderado con los pesos compartidos', () => {
    const matrix = normalizeMatrix(['M1', 'M2', 'M3', 'M4', 'M5', 'M6'].map((id) => ({ id, score: 5 })));
    const s = computeScores(
      all(NIELSEN_HEURISTICS, 'Cumple'), all(GESTALT_LAWS, 'No cumple'), all(ISO_9241_210_PRINCIPLES, 'Cumple parcialmente'),
      { score: 80 }, matrix,
    );
    expect(s).toMatchObject({ nielsen: 100, gestalt: 0, iso: 50, accessibility: 80, courseMatrix: 100 });
    // 100·0.35 + 0·0.2 + 50·0.1 + 80·0.25 + 100·0.1 = 70
    expect(s.overall).toBe(70);
    expect(s.level).toBe('Bueno');
  });

  it('las secciones sin datos no cuentan en el global', () => {
    const none = (catalog: typeof NIELSEN_HEURISTICS) => normalizeCriteria(catalog, []);
    const s = computeScores(none(NIELSEN_HEURISTICS), none(GESTALT_LAWS), none(ISO_9241_210_PRINCIPLES), { score: 64 }, normalizeMatrix([]));
    expect(s).toMatchObject({ nielsen: null, gestalt: null, iso: null, courseMatrix: null, overall: 64 });
  });
});

describe('recorridos', () => {
  const sc = (overall: number, over: Partial<Record<'nielsen' | 'gestalt' | 'iso' | 'courseMatrix', number | null>> = {}, accessibility = overall) => ({
    nielsen: overall, gestalt: overall, iso: overall, courseMatrix: overall, ...over, accessibility, overall, level: levelOf(overall),
  });

  it('promedia cada sección y recalcula el global con los pesos', () => {
    const j = aggregateJourneyScores([sc(90), sc(50, {}, 70)]);
    expect(j).toMatchObject({ nielsen: 70, gestalt: 70, iso: 70, accessibility: 80, courseMatrix: 70 });
    // 70·0.35 + 70·0.2 + 70·0.1 + 80·0.25 + 70·0.1 = 72.5 → 73
    expect(j.overall).toBe(73);
    expect(j.level).toBe('Bueno');
  });

  it('ignora las secciones sin dato de una página', () => {
    const j = aggregateJourneyScores([sc(80, { gestalt: null }), sc(60)]);
    expect(j.gestalt).toBe(60);
    expect(j.nielsen).toBe(70);
  });

  it('encuentra la página más débil', () => {
    expect(weakestPageIndex([{ index: 0, scores: sc(80) }, { index: 1, scores: sc(52) }, { index: 2, scores: sc(52) }])).toBe(1);
  });

  it('el backlog de respaldo marca la página de cada historia', () => {
    const story = (severity: number, src: string) => ({
      code: 'x', finding: `f${severity}`, story: 's', acceptanceCriteria: [], priority: 'Media' as const, severity, sourceCriteria: [src],
    });
    const b = journeyFallbackBacklog([
      { index: 0, label: 'Inicio', backlog: [story(2, 'H1')] },
      { index: 1, label: 'Carrito', backlog: [story(4, 'WCAG:label')] },
    ]);
    expect(b.map((x) => [x.code, x.finding, x.sourceCriteria[0]])).toEqual([
      ['HU-IA-01', '[P2 · Carrito] f4', 'P2·WCAG:label'],
      ['HU-IA-02', '[P1 · Inicio] f2', 'P1·H1'],
    ]);
  });
});

describe('recomendaciones de mejora', () => {
  const kb = { tabStops: 20, focusableCount: 40, withoutVisibleFocus: 10, examplesWithoutFocus: ['a "Inicio"'], trapDetected: false, trapElement: null, firstIsSkipLink: false, completedCycle: true, score: 60 };
  const a11y = (over = {}) => ({ violations: [], passesCount: 10, incompleteCount: 0, axeScore: 100, score: 90, keyboard: null, ...over });

  it('valida la respuesta de la IA y ordena por impacto y esfuerzo', () => {
    const recs = normalizeRecommendations([
      { title: 'B', problem: 'p', actions: ['x'], impact: 'Medio', effort: 'Alto', area: 'Contenido', sourceCriteria: ['H2'] },
      { title: 'A', problem: 'p', actions: ['x'], impact: 'Alto', effort: 'Bajo', area: 'Accesibilidad' },
      { title: 'C', problem: 'p', actions: [], impact: 'Alto', effort: 'Bajo' }, // sin pasos: se descarta
      { title: 'D', problem: 'p', actions: ['x'], impact: 'Altísimo', effort: '???' }, // valores inválidos → Medio
      { problem: 'sin título' },
    ]);
    expect(recs.map((r) => [r.title, r.impact, r.effort])).toEqual([['A', 'Alto', 'Bajo'], ['D', 'Medio', 'Medio'], ['B', 'Medio', 'Alto']]);
    expect(recs[0].sourceCriteria).toEqual([]);
  });

  it('marca como mejora rápida el impacto alto o medio con poco esfuerzo', () => {
    expect(isQuickWin({ impact: 'Alto', effort: 'Bajo' })).toBe(true);
    expect(isQuickWin({ impact: 'Medio', effort: 'Bajo' })).toBe(true);
    expect(isQuickWin({ impact: 'Bajo', effort: 'Bajo' })).toBe(false);
    expect(isQuickWin({ impact: 'Alto', effort: 'Medio' })).toBe(false);
  });

  it('sin IA arma el plan con teclado, axe, rendimiento y criterios', () => {
    const recs = fallbackRecommendations(
      [{ id: 'H4', framework: 'NIELSEN', name: 'Consistencia', result: 'No cumple', severity: 3, evidence: 'Botones distintos', location: '—', recommendation: 'Unificar estilos', source: 'IA' }],
      a11y({
        keyboard: kb,
        violations: [{ ruleId: 'image-alt', impact: 'critical', wcag: [], description: 'Imágenes sin texto alternativo.', help: 'Las imágenes deben tener texto alternativo', helpUrl: 'https://x', nodesCount: 3, exampleSelectors: ['img.logo'], exampleHtml: '' }],
      }) as any,
      { lcpMs: 5200, cls: 0.02, fcpMs: 1000, ttfbMs: 300, domContentLoadedMs: 1, requests: 1, transferKb: 1, ratings: { lcp: 'Deficiente', cls: 'Bueno', fcp: 'Bueno', ttfb: 'Bueno' } },
    );
    const titles = recs.map((r) => r.title);
    expect(titles).toContain('Mostrar siempre el foco del teclado');
    expect(titles).toContain('Agregar un enlace "Saltar al contenido"');
    expect(titles).toContain('Corregir: Las imágenes deben tener texto alternativo');
    expect(titles).toContain('Acelerar la carga del contenido principal');
    expect(titles).toContain('Mejorar: Consistencia');
    // la primera es de impacto alto y esfuerzo bajo
    expect(recs[0]).toMatchObject({ impact: 'Alto', effort: 'Bajo' });
    expect(recs.length).toBeLessThanOrEqual(8);
  });

  it('una página sin problemas no recibe recomendaciones inventadas', () => {
    expect(fallbackRecommendations([], a11y() as any)).toEqual([]);
  });

  it('en un recorrido sin IA marca la página de cada recomendación', () => {
    const r = { title: 'T', problem: 'p', actions: ['a'], impact: 'Alto' as const, effort: 'Bajo' as const, area: 'Accesibilidad', sourceCriteria: ['H1'] };
    const out = journeyFallbackRecommendations([{ index: 1, label: 'Carrito', recommendations: [r] }]);
    expect(out[0]).toMatchObject({ problem: '[P2 · Carrito] p', sourceCriteria: ['P2·H1'] });
  });
});
