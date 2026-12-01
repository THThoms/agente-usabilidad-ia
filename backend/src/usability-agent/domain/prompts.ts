import { COURSE_MATRIX_DIMENSIONS, Criterion } from './criteria';
import { contextBlock, EvaluationContext } from './page-context';
import { AccessibilityResult, DomSummary, PageSnapshot } from './report.types';

export const SYSTEM_PROMPT = `Eres un evaluador experto en usabilidad y experiencia de usuario (UX) que realiza inspecciones heurísticas de sitios web para un curso universitario de Interacción Humano-Computador.
Reglas obligatorias:
- Responde SIEMPRE en español y SOLO con un objeto JSON válido que siga exactamente el esquema pedido. Sin texto adicional ni markdown.
- Basa cada juicio en evidencia observable en las capturas, el resumen del DOM o los resultados de accesibilidad entregados. Cita elementos concretos (texto del botón, sección, posición en la pantalla).
- No inventes funcionalidades que no se ven. Si algo no puede comprobarse con lo entregado (por ejemplo, mensajes de error de un formulario que no se envió), usa "No verificable" y explica por qué.
- Resultado permitido: "Cumple", "Cumple parcialmente", "No cumple", "No verificable".
- Severidad (escala de Nielsen): 0 = no es problema, 1 = cosmético, 2 = menor, 3 = mayor, 4 = catastrófico. Si el resultado es "Cumple", la severidad es 0 o 1.
- Recomendaciones concretas y accionables, en una o dos frases.`;

function criteriaBlock(criteria: Criterion[]): string {
  return criteria
    .map((c) => `- ${c.id} | ${c.name}: ${c.description} Observar: ${c.lookFor}`)
    .join('\n');
}

function domBlock(dom: DomSummary, snap: PageSnapshot): string {
  const compact = {
    url: snap.finalUrl,
    titulo: snap.title,
    estadoHttp: snap.httpStatus,
    tiempoCargaMs: snap.loadTimeMs,
    erroresConsola: snap.consoleErrors.length,
    ...dom,
  };
  return JSON.stringify(compact);
}

function axeBlock(a: AccessibilityResult): string {
  return JSON.stringify({
    puntaje: a.axeScore,
    reglasAprobadas: a.passesCount,
    incumplimientos: a.violations.map((v) => ({
      regla: v.ruleId, impacto: v.impact, wcag: v.wcag, ayuda: v.help, elementos: v.nodesCount,
    })),
  });
}

function keyboardBlock(a: AccessibilityResult): string {
  const k = a.keyboard;
  if (!k) return 'No se pudo ejecutar.';
  return JSON.stringify({
    paradasDeTab: k.tabStops,
    elementosEnfocables: k.focusableCount,
    sinFocoVisible: k.withoutVisibleFocus,
    ejemplosSinFoco: k.examplesWithoutFocus,
    trampaDeFoco: k.trapDetected ? k.trapElement : false,
    primerElementoEsSaltarAlContenido: k.firstIsSkipLink,
    recorridoCompleto: k.completedCycle,
  });
}

function performanceBlock(snap: PageSnapshot): string {
  const p = snap.performance;
  return JSON.stringify({
    LCP_ms: p.lcpMs, CLS: p.cls, FCP_ms: p.fcpMs, TTFB_ms: p.ttfbMs,
    solicitudes: p.requests, transferidoKB: p.transferKb, valoracion: p.ratings,
  });
}

/**
 * Evaluación heurística. Las tres partes (Nielsen, ISO y matriz del curso) pueden pedirse juntas (Gemini)
 * o por separado: un modelo local pequeño rinde mejor con tareas más cortas.
 */
export function heuristicPrompt(
  snap: PageSnapshot,
  a11y: AccessibilityResult,
  nielsen: Criterion[],
  iso: Criterion[],
  includeMatrix = true,
  ctx?: EvaluationContext,
  contextChecks: Criterion[] = [],
): string {
  const sections: string[] = [];
  const example: string[] = [];
  const letter = () => String.fromCharCode(65 + sections.length);
  if (nielsen.length) {
    sections.push(`${letter()}) Evalúa ${nielsen.length === 10 ? 'las 10 heurísticas' : 'estas heurísticas'} de Jakob Nielsen:\n${criteriaBlock(nielsen)}`);
    example.push(`  "nielsen": [{"id": "${nielsen[0].id}", "evidence": "...", "location": "...", "result": "...", "severity": 0, "recommendation": "..."}]`);
  }
  if (iso.length) {
    sections.push(`${letter()}) Evalúa estos principios de ISO 9241-210 que pueden observarse en la interfaz:\n${criteriaBlock(iso)}`);
    example.push(`  "iso": [{"id": "${iso[0].id}", "evidence": "...", "location": "...", "result": "...", "severity": 0, "recommendation": "..."}]`);
  }
  if (includeMatrix) {
    sections.push(`${letter()}) Puntúa de 1 (muy deficiente) a 5 (excelente) cada dimensión de la matriz de usability test:
${COURSE_MATRIX_DIMENSIONS.map((d) => `- ${d.id} | ${d.name}: ${d.lookFor}`).join('\n')}
Esta es una estimación experta desde la inspección, no una prueba con usuarios; justifica cada puntaje.`);
    example.push('  "courseMatrix": [{"id": "M1", "justification": "...", "score": 3}]');
  }
  if (contextChecks.length) {
    sections.push(`${letter()}) Evalúa estos criterios propios del tipo de página (mismo formato que las heurísticas):\n${criteriaBlock(contextChecks)}`);
    example.push(`  "contextChecks": [{"id": "${contextChecks[0].id}", "evidence": "...", "location": "...", "result": "...", "severity": 0, "recommendation": "..."}]`);
  }
  return `Evalúa la página web mostrada en las capturas (escritorio y móvil; cada una puede venir en varios trozos consecutivos, de arriba hacia abajo).
${ctx ? `\n${contextBlock(ctx)}\n` : ''}
RESUMEN DEL DOM (extraído automáticamente):
${domBlock(snap.dom, snap)}

RESULTADOS AUTOMÁTICOS DE ACCESIBILIDAD (axe-core, WCAG 2.x):
${axeBlock(a11y)}

PRUEBA AUTOMÁTICA DE NAVEGACIÓN CON TECLADO (Tab):
${keyboardBlock(a11y)}

RENDIMIENTO (Core Web Vitals de la carga real; úsalo para H1 y la eficiencia):
${performanceBlock(snap)}

${sections.join('\n\n')}

Para cada criterio: primero describe la evidencia concreta que ves (texto, botón, sección, posición), después decide el resultado.

Devuelve este JSON:
{
${example.join(',\n')}
}
Incluye exactamente un elemento por cada id pedido.`;
}

export function gestaltPrompt(snap: PageSnapshot, gestalt: Criterion[], ctx?: EvaluationContext): string {
  const visual = {
    url: snap.finalUrl,
    tamanosFuente: snap.dom.fontSizesPx,
    familiasFuente: snap.dom.fontFamilies,
    coloresTexto: snap.dom.textColors,
    coloresFondo: snap.dom.backgroundColors,
    encabezados: snap.dom.headings.slice(0, 15),
    scrollHorizontalMovil: snap.dom.horizontalScrollOnMobile,
    objetivosTactilesPequenosMovil: snap.dom.smallTapTargetsOnMobile,
  };
  return `Analiza la composición visual de la página en las capturas aplicando las leyes de la Gestalt.
Céntrate en lo que se VE: agrupación, espaciado, alineación, contraste, jerarquía y consistencia visual.
${ctx ? `\n${contextBlock(ctx)}\n` : ''}
Datos de estilo extraídos:
${JSON.stringify(visual)}

Leyes a evaluar:
${criteriaBlock(gestalt)}

Devuelve este JSON:
{
  "gestalt": [{"id": "G1", "result": "...", "severity": 0, "evidence": "...", "location": "...", "recommendation": "..."}]
}
Incluye exactamente un elemento por cada id pedido.`;
}

export function synthesisPrompt(input: {
  url: string;
  title: string;
  problems: { id: string; name: string; result: string; severity: number; evidence: string; recommendation: string }[];
  accessibility: { rule: string; impact: string | null; help: string; nodes: number }[];
  keyboard: string[];
  performance: Record<string, unknown>;
  scores: Record<string, number | null>;
  context?: EvaluationContext;
}): string {
  return `A partir de los hallazgos de una evaluación de usabilidad de ${input.url} ("${input.title}"), redacta:
${input.context ? `\n${contextBlock(input.context)}\nEn el resumen menciona si la página sirve a este usuario para su tarea; las historias deben usar este tipo de usuario y las recomendaciones priorizar lo que más le afecta.\n` : ''}
1) "executiveSummary": un resumen ejecutivo de 4 a 6 oraciones para el docente: estado general, principales fortalezas, problemas más graves y prioridad de mejora.
2) "backlog": entre 4 y 10 historias de usuario para el Product Backlog (SCRUM), agrupando hallazgos relacionados. Cada una con:
   - "finding": el problema detectado, breve.
   - "story": formato "Como <tipo de usuario>, quiero <acción> para <beneficio>".
   - "acceptanceCriteria": 2 a 4 criterios verificables.
   - "priority": "Alta" (severidad 3-4), "Media" (2) o "Baja" (0-1).
   - "severity": la severidad máxima de los hallazgos agrupados (0-4).
   - "sourceCriteria": ids de origen (por ejemplo "H5", "G1", "ISO-5.6" o "WCAG:color-contrast").
Ordena el backlog de mayor a menor severidad.
3) "recommendations": entre 3 y 8 recomendaciones para MEJORAR la página, dirigidas al equipo que la desarrolla. Cada una con:
   - "title": la mejora en pocas palabras, en imperativo (p. ej. "Agregar un enlace para saltar al contenido").
   - "problem": qué problema resuelve y dónde se ve (evidencia concreta).
   - "actions": 1 a 4 pasos concretos y técnicos para implementarla (qué cambiar en el diseño, el contenido o el código).
   - "impact": "Alto", "Medio" o "Bajo" (cuánto mejora la experiencia de los usuarios).
   - "effort": "Bajo", "Medio" o "Alto" (cuánto trabajo cuesta).
   - "area": una de Navegación, Contenido, Diseño visual, Accesibilidad, Formularios, Móvil, Rendimiento.
   - "sourceCriteria": ids de origen.
   Agrupa los hallazgos relacionados en una sola recomendación y empieza por las de mayor impacto y menor esfuerzo.

Puntajes (0-100): ${JSON.stringify(input.scores)}
Hallazgos heurísticos, Gestalt e ISO con problemas:
${JSON.stringify(input.problems)}
Incumplimientos de accesibilidad:
${JSON.stringify(input.accessibility)}
Problemas de navegación con teclado (en sourceCriteria usa "WCAG 2.1.2" o "WCAG 2.4.7"):
${JSON.stringify(input.keyboard)}
Rendimiento (Core Web Vitals):
${JSON.stringify(input.performance)}

Devuelve este JSON:
{"executiveSummary": "...", "recommendations": [{"title": "...", "problem": "...", "actions": ["..."], "impact": "Alto", "effort": "Bajo", "area": "Accesibilidad", "sourceCriteria": ["H5"]}], "backlog": [{"finding": "...", "story": "...", "acceptanceCriteria": ["..."], "priority": "Alta", "severity": 3, "sourceCriteria": ["H5"]}]}`;
}

export function journeySynthesisPrompt(input: {
  startUrl: string;
  pages: {
    code: string;
    label: string;
    url: string;
    scores: Record<string, number | string | null>;
    problems: { id: string; name: string; result: string; severity: number; evidence: string }[];
    accessibility: { rule: string; impact: string | null; help: string }[];
    keyboard: string[];
  }[];
  journeyScores: Record<string, number | string | null>;
  context?: EvaluationContext;
}): string {
  return `Se evaluó un RECORRIDO de usuario de ${input.pages.length} páginas que empieza en ${input.startUrl}.
${input.context ? `${contextBlock(input.context)}\n` : ''}
Cada página se evaluó por separado; ahora redacta la visión del recorrido completo:

1) "executiveSummary": 5 a 7 oraciones para el docente: cómo es la experiencia a lo largo del recorrido, en qué paso
   se complica más (compara los puntajes entre páginas), problemas que se repiten en varias páginas y prioridad de mejora.
2) "backlog": entre 4 y 10 historias de usuario para el Product Backlog (SCRUM). Prioriza los problemas que se repiten
   en varias páginas y los del paso más débil. Cada una con:
   - "finding": el problema, indicando la(s) página(s) entre corchetes, p. ej. "[P2 · Resultados] ...".
   - "story": formato "Como <tipo de usuario>, quiero <acción> para <beneficio>".
   - "acceptanceCriteria": 2 a 4 criterios verificables.
   - "priority": "Alta" (severidad 3-4), "Media" (2) o "Baja" (0-1).
   - "severity": la severidad máxima de los hallazgos agrupados (0-4).
   - "sourceCriteria": ids con el código de la página, p. ej. "P2·H5", "P1·G1", "P3·WCAG:color-contrast".
Ordena el backlog de mayor a menor severidad.
3) "recommendations": entre 3 y 8 recomendaciones para MEJORAR el recorrido completo (prioriza lo que se repite en varias páginas y el paso más débil; en "sourceCriteria" usa el código de página, p. ej. "P2·H5"), dirigidas al equipo que la desarrolla. Cada una con:
   - "title": la mejora en pocas palabras, en imperativo (p. ej. "Agregar un enlace para saltar al contenido").
   - "problem": qué problema resuelve y dónde se ve (evidencia concreta).
   - "actions": 1 a 4 pasos concretos y técnicos para implementarla (qué cambiar en el diseño, el contenido o el código).
   - "impact": "Alto", "Medio" o "Bajo" (cuánto mejora la experiencia de los usuarios).
   - "effort": "Bajo", "Medio" o "Alto" (cuánto trabajo cuesta).
   - "area": una de Navegación, Contenido, Diseño visual, Accesibilidad, Formularios, Móvil, Rendimiento.
   - "sourceCriteria": ids de origen.
   Agrupa los hallazgos relacionados en una sola recomendación y empieza por las de mayor impacto y menor esfuerzo.

Puntaje del recorrido (promedio de las páginas): ${JSON.stringify(input.journeyScores)}
Páginas, en el orden del recorrido:
${JSON.stringify(input.pages)}

Devuelve este JSON:
{"executiveSummary": "...", "recommendations": [{"title": "...", "problem": "...", "actions": ["..."], "impact": "Alto", "effort": "Bajo", "area": "Navegación", "sourceCriteria": ["P2·H5"]}], "backlog": [{"finding": "...", "story": "...", "acceptanceCriteria": ["..."], "priority": "Alta", "severity": 3, "sourceCriteria": ["P2·H5"]}]}`;
}
