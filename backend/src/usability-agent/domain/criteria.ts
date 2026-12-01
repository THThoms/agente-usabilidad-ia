/**
 * Catálogo de criterios que evalúa el agente.
 * Cada criterio tiene un id estable: la IA debe devolver exactamente estos ids
 * y el backend completa lo que falte, así el Excel siempre sale completo.
 */

export type Framework = 'NIELSEN' | 'GESTALT' | 'ISO_9241_210' | 'CONTEXTO';

export interface Criterion {
  id: string;
  framework: Framework;
  name: string;
  description: string;
  /** Qué debe observar la IA en la interfaz para decidir. */
  lookFor: string;
  /**
   * false = no se puede comprobar mirando la página (es un principio de proceso).
   * El agente no lo inventa: lo marca "No verificable" y deja la evidencia requerida.
   */
  verifiableFromUI: boolean;
  /** Solo para criterios no verificables: qué evidencia debe adjuntar el equipo. */
  requiredEvidence?: string;
  reference?: string;
}

export const NIELSEN_HEURISTICS: Criterion[] = [
  {
    id: 'H1', framework: 'NIELSEN', verifiableFromUI: true,
    name: 'Visibilidad del estado del sistema',
    description: 'El sistema mantiene informado al usuario sobre lo que ocurre mediante retroalimentación oportuna.',
    lookFor: 'Indicadores de página/sección activa, migas de pan, estados de carga, mensajes de confirmación, indicadores de progreso, estado de botones (hover/foco/deshabilitado).',
  },
  {
    id: 'H2', framework: 'NIELSEN', verifiableFromUI: true,
    name: 'Relación entre el sistema y el mundo real',
    description: 'El sistema habla el lenguaje del usuario, con conceptos y convenciones familiares.',
    lookFor: 'Lenguaje claro y sin jerga técnica, iconos reconocibles, orden lógico de la información, idioma consistente con el público.',
  },
  {
    id: 'H3', framework: 'NIELSEN', verifiableFromUI: true,
    name: 'Control y libertad del usuario',
    description: 'El usuario dispone de salidas claras para deshacer, cancelar o volver.',
    lookFor: 'Botones cancelar/volver, cerrar en modales, enlace al inicio desde el logo, navegación que permite retroceder sin perder datos.',
  },
  {
    id: 'H4', framework: 'NIELSEN', verifiableFromUI: true,
    name: 'Consistencia y estándares',
    description: 'Elementos iguales se ven y se comportan igual; se respetan las convenciones web.',
    lookFor: 'Estilos de botones y enlaces uniformes, terminología constante, ubicación convencional de logo, menú, búsqueda y pie de página.',
  },
  {
    id: 'H5', framework: 'NIELSEN', verifiableFromUI: true,
    name: 'Prevención de errores',
    description: 'El diseño evita que los errores ocurran.',
    lookFor: 'Campos con tipo adecuado (email, número, fecha), restricciones, valores por defecto, confirmación en acciones destructivas, campos obligatorios marcados.',
  },
  {
    id: 'H6', framework: 'NIELSEN', verifiableFromUI: true,
    name: 'Reconocer antes que recordar',
    description: 'Las opciones y acciones son visibles; el usuario no debe memorizar información.',
    lookFor: 'Menús visibles, etiquetas persistentes (no solo placeholder), iconos con texto, ayudas contextuales, historial o sugerencias.',
  },
  {
    id: 'H7', framework: 'NIELSEN', verifiableFromUI: true,
    name: 'Flexibilidad y eficiencia de uso',
    description: 'La interfaz sirve tanto a novatos como a expertos.',
    lookFor: 'Buscador, atajos, filtros, accesos directos a tareas frecuentes, diseño responsive para móvil.',
  },
  {
    id: 'H8', framework: 'NIELSEN', verifiableFromUI: true,
    name: 'Diseño estético y minimalista',
    description: 'No se muestra información irrelevante que compita con la relevante.',
    lookFor: 'Densidad de contenido, espacio en blanco, jerarquía visual clara, ausencia de elementos decorativos que distraigan.',
  },
  {
    id: 'H9', framework: 'NIELSEN', verifiableFromUI: true,
    name: 'Ayudar a reconocer, diagnosticar y recuperarse de errores',
    description: 'Los mensajes de error usan lenguaje claro, indican el problema y sugieren una solución.',
    lookFor: 'Mensajes de validación visibles junto al campo, página 404 útil, textos de error comprensibles. Si no hay formularios, indicarlo en la evidencia.',
  },
  {
    id: 'H10', framework: 'NIELSEN', verifiableFromUI: true,
    name: 'Ayuda y documentación',
    description: 'Existe ayuda fácil de encontrar y centrada en la tarea.',
    lookFor: 'Enlaces a ayuda, FAQ, contacto, tooltips, textos de guía en formularios.',
  },
];

export const GESTALT_LAWS: Criterion[] = [
  {
    id: 'G1', framework: 'GESTALT', verifiableFromUI: true,
    name: 'Ley de proximidad',
    description: 'Los elementos cercanos se perciben como un grupo.',
    lookFor: 'Etiquetas pegadas a su campo, espaciado que agrupa elementos relacionados y separa los que no lo están.',
  },
  {
    id: 'G2', framework: 'GESTALT', verifiableFromUI: true,
    name: 'Ley de similitud',
    description: 'Los elementos parecidos (color, forma, tamaño) se perciben como relacionados.',
    lookFor: 'Botones de igual función con igual estilo, enlaces distinguibles y uniformes, tarjetas homogéneas.',
  },
  {
    id: 'G3', framework: 'GESTALT', verifiableFromUI: true,
    name: 'Ley de región común',
    description: 'Los elementos dentro de un mismo contenedor se perciben como grupo.',
    lookFor: 'Uso de tarjetas, fondos o bordes para agrupar contenido relacionado.',
  },
  {
    id: 'G4', framework: 'GESTALT', verifiableFromUI: true,
    name: 'Ley de continuidad',
    description: 'El ojo sigue líneas y alineaciones continuas.',
    lookFor: 'Alineación en rejilla, flujo de lectura claro (F o Z), listas y menús alineados.',
  },
  {
    id: 'G5', framework: 'GESTALT', verifiableFromUI: true,
    name: 'Ley de cierre',
    description: 'La mente completa formas incompletas.',
    lookFor: 'Iconos y logotipos legibles, indicios de contenido desplazable (carruseles cortados), formas reconocibles.',
  },
  {
    id: 'G6', framework: 'GESTALT', verifiableFromUI: true,
    name: 'Ley de figura-fondo',
    description: 'Se distingue claramente el elemento principal del fondo.',
    lookFor: 'Contraste suficiente entre texto y fondo, modales con overlay, llamadas a la acción que destacan.',
  },
  {
    id: 'G7', framework: 'GESTALT', verifiableFromUI: true,
    name: 'Ley de simetría y orden',
    description: 'Las composiciones simétricas y ordenadas se perciben como estables.',
    lookFor: 'Composición equilibrada, márgenes consistentes, ausencia de elementos desalineados o flotantes.',
  },
  {
    id: 'G8', framework: 'GESTALT', verifiableFromUI: true,
    name: 'Ley de pregnancia (simplicidad)',
    description: 'Se percibe la forma más simple posible; el diseño debe entenderse de un vistazo.',
    lookFor: 'Propósito de la página comprensible en 5 segundos, pocas jerarquías compitiendo, formas simples.',
  },
];

export const ISO_9241_210_PRINCIPLES: Criterion[] = [
  {
    id: 'ISO-5.2', framework: 'ISO_9241_210', verifiableFromUI: true, reference: 'ISO 9241-210:2019 §5.2',
    name: 'Diseño basado en la comprensión explícita de usuarios, tareas y entornos',
    description: 'La interfaz refleja quiénes son los usuarios, qué tareas realizan y en qué contexto.',
    lookFor: 'Tareas principales accesibles desde el inicio, lenguaje acorde al público objetivo, adaptación a móvil (contexto de uso).',
  },
  {
    id: 'ISO-5.3', framework: 'ISO_9241_210', verifiableFromUI: false, reference: 'ISO 9241-210:2019 §5.3',
    name: 'Usuarios involucrados durante el diseño y desarrollo',
    description: 'Los usuarios participan activamente en el diseño.',
    lookFor: '',
    requiredEvidence: 'Registro de entrevistas, encuestas o sesiones con usuarios; personas (mapa de personalidad) y actas.',
  },
  {
    id: 'ISO-5.4', framework: 'ISO_9241_210', verifiableFromUI: false, reference: 'ISO 9241-210:2019 §5.4',
    name: 'Diseño impulsado y refinado por evaluación centrada en el usuario',
    description: 'Las decisiones de diseño se validan con evaluaciones con usuarios.',
    lookFor: '',
    requiredEvidence: 'Resultados de pruebas de usabilidad con usuarios reales (tareas, tiempos, errores, satisfacción) y cambios derivados.',
  },
  {
    id: 'ISO-5.5', framework: 'ISO_9241_210', verifiableFromUI: false, reference: 'ISO 9241-210:2019 §5.5',
    name: 'El proceso es iterativo',
    description: 'El diseño se mejora en ciclos sucesivos.',
    lookFor: '',
    requiredEvidence: 'Versiones de prototipos (baja, media, alta fidelidad), sprints y comparativa antes/después.',
  },
  {
    id: 'ISO-5.6', framework: 'ISO_9241_210', verifiableFromUI: true, reference: 'ISO 9241-210:2019 §5.6',
    name: 'El diseño aborda toda la experiencia del usuario',
    description: 'Se consideran aspectos funcionales, estéticos, emocionales, de accesibilidad y de rendimiento.',
    lookFor: 'Estética coherente, accesibilidad (ver resultados axe), tiempos de carga, tono de los textos, confianza (datos de contacto, políticas).',
  },
  {
    id: 'ISO-5.7', framework: 'ISO_9241_210', verifiableFromUI: false, reference: 'ISO 9241-210:2019 §5.7',
    name: 'El equipo de diseño incluye habilidades y perspectivas multidisciplinares',
    description: 'El equipo combina perfiles de UX, desarrollo, negocio, etc.',
    lookFor: '',
    requiredEvidence: 'Matriz RACI o de roles del equipo mostrando perfiles y responsabilidades.',
  },
];

/** Dimensiones de la matriz de usability test del curso (documento del proyecto integrador). */
export const COURSE_MATRIX_DIMENSIONS = [
  { id: 'M1', name: 'Claridad', lookFor: 'Se entiende qué es el sitio y qué se puede hacer.' },
  { id: 'M2', name: 'Facilidad de aprendizaje', lookFor: 'Un usuario nuevo aprende a usarlo sin ayuda.' },
  { id: 'M3', name: 'Eficiencia', lookFor: 'Las tareas frecuentes requieren pocos pasos y la página carga rápido.' },
  { id: 'M4', name: 'Eficacia', lookFor: 'Las tareas principales se pueden completar correctamente.' },
  { id: 'M5', name: 'Prevención de errores', lookFor: 'El diseño evita equivocaciones y ayuda a corregirlas.' },
  { id: 'M6', name: 'Satisfacción', lookFor: 'La experiencia percibida es agradable y confiable.' },
] as const;

export const ALL_CRITERIA: Criterion[] = [
  ...NIELSEN_HEURISTICS,
  ...GESTALT_LAWS,
  ...ISO_9241_210_PRINCIPLES,
];

export const SEVERITY_LABELS: Record<number, string> = {
  0: '0 - No es un problema',
  1: '1 - Cosmético',
  2: '2 - Menor',
  3: '3 - Mayor',
  4: '4 - Catastrófico',
};

export type ComplianceResult = 'Cumple' | 'Cumple parcialmente' | 'No cumple' | 'No verificable';

export const RESULT_POINTS: Record<ComplianceResult, number | null> = {
  'Cumple': 100,
  'Cumple parcialmente': 50,
  'No cumple': 0,
  'No verificable': null,
};

export const COMPLIANCE_RESULTS: ComplianceResult[] = ['Cumple', 'Cumple parcialmente', 'No cumple', 'No verificable'];

/**
 * Pesos del puntaje global. Única fuente de verdad: los usan el backend, el Excel y el PDF.
 * Deben sumar 1.
 */
export const SCORE_WEIGHTS = { nielsen: 0.35, gestalt: 0.2, iso: 0.1, accessibility: 0.25, courseMatrix: 0.1 } as const;

export const SCORE_SECTION_LABELS: Record<keyof typeof SCORE_WEIGHTS, string> = {
  nielsen: 'Nielsen',
  gestalt: 'Gestalt',
  iso: 'ISO 9241-210',
  accessibility: 'Accesibilidad',
  courseMatrix: 'Matriz',
};

export type ScoreLevel = 'Excelente' | 'Bueno' | 'Regular' | 'Deficiente';

export function levelOf(score: number): ScoreLevel {
  return score >= 85 ? 'Excelente' : score >= 70 ? 'Bueno' : score >= 50 ? 'Regular' : 'Deficiente';
}

/** "Nielsen 35 %, Accesibilidad 25 %, …" ordenado de mayor a menor peso. */
export function weightsDescription(): string {
  return (Object.entries(SCORE_WEIGHTS) as [keyof typeof SCORE_WEIGHTS, number][])
    .sort((a, b) => b[1] - a[1])
    .map(([k, w]) => `${SCORE_SECTION_LABELS[k]} ${Math.round(w * 100)} %`)
    .join(', ');
}
