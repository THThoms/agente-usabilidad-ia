/**
 * Esquemas de respuesta para Gemini (responseSchema, subconjunto de OpenAPI).
 * Con ellos la IA no puede inventar ids ni resultados fuera de la lista: el formato lo garantiza la API.
 * El backend igual valida todo (scoring.ts), por si el modelo no admite esquemas.
 */
import { COMPLIANCE_RESULTS, COURSE_MATRIX_DIMENSIONS, Criterion } from './criteria';

const STRING = { type: 'STRING' };
const INTEGER = { type: 'INTEGER' };

function criterionArray(criteria: Criterion[]) {
  return {
    type: 'ARRAY',
    minItems: criteria.length,
    maxItems: criteria.length,
    items: {
      type: 'OBJECT',
      properties: {
        id: { type: 'STRING', enum: criteria.map((c) => c.id) },
        evidence: STRING,
        location: STRING,
        result: { type: 'STRING', enum: COMPLIANCE_RESULTS },
        severity: INTEGER,
        recommendation: STRING,
      },
      required: ['id', 'evidence', 'location', 'result', 'severity', 'recommendation'],
      // La evidencia va antes del resultado: el modelo primero observa y luego decide
      propertyOrdering: ['id', 'evidence', 'location', 'result', 'severity', 'recommendation'],
    },
  };
}

export function heuristicSchema(nielsen: Criterion[], iso: Criterion[], includeMatrix = true, contextChecks: Criterion[] = []) {
  const properties: Record<string, object> = {};
  if (nielsen.length) properties.nielsen = criterionArray(nielsen);
  if (iso.length) properties.iso = criterionArray(iso);
  if (contextChecks.length) properties.contextChecks = criterionArray(contextChecks);
  if (includeMatrix) {
    properties.courseMatrix = {
      type: 'ARRAY',
      minItems: COURSE_MATRIX_DIMENSIONS.length,
      maxItems: COURSE_MATRIX_DIMENSIONS.length,
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING', enum: COURSE_MATRIX_DIMENSIONS.map((d) => d.id) },
          justification: STRING,
          score: INTEGER,
        },
        required: ['id', 'justification', 'score'],
        propertyOrdering: ['id', 'justification', 'score'],
      },
    };
  }
  const keys = Object.keys(properties);
  return { type: 'OBJECT', properties, required: keys, propertyOrdering: keys };
}

export function gestaltSchema(gestalt: Criterion[]) {
  return {
    type: 'OBJECT',
    properties: { gestalt: criterionArray(gestalt) },
    required: ['gestalt'],
  };
}

export const SYNTHESIS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    executiveSummary: STRING,
    recommendations: {
      type: 'ARRAY',
      minItems: 3,
      maxItems: 8,
      items: {
        type: 'OBJECT',
        properties: {
          title: STRING,
          problem: STRING,
          actions: { type: 'ARRAY', items: STRING, minItems: 1, maxItems: 4 },
          impact: { type: 'STRING', enum: ['Alto', 'Medio', 'Bajo'] },
          effort: { type: 'STRING', enum: ['Bajo', 'Medio', 'Alto'] },
          area: STRING,
          sourceCriteria: { type: 'ARRAY', items: STRING },
        },
        required: ['title', 'problem', 'actions', 'impact', 'effort', 'area', 'sourceCriteria'],
        propertyOrdering: ['title', 'problem', 'actions', 'impact', 'effort', 'area', 'sourceCriteria'],
      },
    },
    backlog: {
      type: 'ARRAY',
      minItems: 1,
      maxItems: 10,
      items: {
        type: 'OBJECT',
        properties: {
          finding: STRING,
          story: STRING,
          acceptanceCriteria: { type: 'ARRAY', items: STRING, minItems: 1, maxItems: 5 },
          priority: { type: 'STRING', enum: ['Alta', 'Media', 'Baja'] },
          severity: INTEGER,
          sourceCriteria: { type: 'ARRAY', items: STRING },
        },
        required: ['finding', 'story', 'acceptanceCriteria', 'priority', 'severity', 'sourceCriteria'],
        propertyOrdering: ['finding', 'story', 'acceptanceCriteria', 'priority', 'severity', 'sourceCriteria'],
      },
    },
  },
  required: ['executiveSummary', 'recommendations', 'backlog'],
  propertyOrdering: ['executiveSummary', 'recommendations', 'backlog'],
};
