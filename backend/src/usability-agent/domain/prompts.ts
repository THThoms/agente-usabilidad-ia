import { COURSE_MATRIX_DIMENSIONS, Criterion } from './criteria';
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
    puntaje: a.score,
    reglasAprobadas: a.passesCount,
    incumplimientos: a.violations.map((v) => ({
      regla: v.ruleId, impacto: v.impact, wcag: v.wcag, ayuda: v.help, elementos: v.nodesCount,
    })),
  });
}

export function heuristicPrompt(
  snap: PageSnapshot,
  a11y: AccessibilityResult,
  nielsen: Criterion[],
  iso: Criterion[],
): string {
  return `Evalúa la página web mostrada en las capturas (escritorio y móvil).

RESUMEN DEL DOM (extraído automáticamente):
${domBlock(snap.dom, snap)}

RESULTADOS AUTOMÁTICOS DE ACCESIBILIDAD (axe-core, WCAG 2.x):
${axeBlock(a11y)}

A) Evalúa las 10 heurísticas de Jakob Nielsen:
${criteriaBlock(nielsen)}

B) Evalúa estos principios de ISO 9241-210 que pueden observarse en la interfaz:
${criteriaBlock(iso)}

C) Puntúa de 1 (muy deficiente) a 5 (excelente) cada dimensión de la matriz de usability test:
${COURSE_MATRIX_DIMENSIONS.map((d) => `- ${d.id} | ${d.name}: ${d.lookFor}`).join('\n')}
Esta es una estimación experta desde la inspección, no una prueba con usuarios; justifica cada puntaje.

Devuelve este JSON:
{
  "nielsen": [{"id": "H1", "result": "...", "severity": 0, "evidence": "...", "location": "...", "recommendation": "..."}],
  "iso": [{"id": "ISO-5.2", "result": "...", "severity": 0, "evidence": "...", "location": "...", "recommendation": "..."}],
  "courseMatrix": [{"id": "M1", "score": 3, "justification": "..."}]
}
Incluye exactamente un elemento por cada id pedido.`;
}

export function gestaltPrompt(snap: PageSnapshot, gestalt: Criterion[]): string {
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
  scores: Record<string, number | null>;
}): string {
  return `A partir de los hallazgos de una evaluación de usabilidad de ${input.url} ("${input.title}"), redacta:

1) "executiveSummary": un resumen ejecutivo de 4 a 6 oraciones para el docente: estado general, principales fortalezas, problemas más graves y prioridad de mejora.
2) "backlog": entre 4 y 10 historias de usuario para el Product Backlog (SCRUM), agrupando hallazgos relacionados. Cada una con:
   - "finding": el problema detectado, breve.
   - "story": formato "Como <tipo de usuario>, quiero <acción> para <beneficio>".
   - "acceptanceCriteria": 2 a 4 criterios verificables.
   - "priority": "Alta" (severidad 3-4), "Media" (2) o "Baja" (0-1).
   - "severity": la severidad máxima de los hallazgos agrupados (0-4).
   - "sourceCriteria": ids de origen (por ejemplo "H5", "G1", "ISO-5.6" o "WCAG:color-contrast").
Ordena el backlog de mayor a menor severidad.

Puntajes (0-100): ${JSON.stringify(input.scores)}
Hallazgos heurísticos, Gestalt e ISO con problemas:
${JSON.stringify(input.problems)}
Incumplimientos de accesibilidad:
${JSON.stringify(input.accessibility)}

Devuelve este JSON:
{"executiveSummary": "...", "backlog": [{"finding": "...", "story": "...", "acceptanceCriteria": ["..."], "priority": "Alta", "severity": 3, "sourceCriteria": ["H5"]}]}`;
}
