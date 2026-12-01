import { heuristicSchema } from '../domain/schemas';
import { NIELSEN_HEURISTICS, ISO_9241_210_PRINCIPLES } from '../domain/criteria';
import { shouldFallback } from './ai.service';
import { GeminiQuotaError } from './gemini.service';
import { chooseVisionModel, pickLocalImages, toJsonSchema } from './local-llm.service';
import { NvidiaQuotaError } from './nvidia.service';
import { extractHtml, redesignPrompt } from './redesign.service';

describe('toJsonSchema (Gemini → JSON Schema estándar)', () => {
  const schema = toJsonSchema(heuristicSchema(NIELSEN_HEURISTICS, ISO_9241_210_PRINCIPLES.filter((c) => c.verifiableFromUI)));

  it('pasa los tipos a minúsculas y cierra los objetos', () => {
    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
    const item = schema.properties.nielsen.items;
    expect(item.type).toBe('object');
    expect(item.additionalProperties).toBe(false);
    expect(item.properties.severity).toEqual({ type: 'integer' });
    expect(item.properties.id.enum).toContain('H10');
  });

  it('quita propertyOrdering pero respeta el orden (evidencia antes del resultado)', () => {
    const item = schema.properties.nielsen.items;
    expect(JSON.stringify(schema)).not.toContain('propertyOrdering');
    expect(Object.keys(item.properties)).toEqual(['id', 'evidence', 'location', 'result', 'severity', 'recommendation']);
  });
});

describe('pickLocalImages', () => {
  const img = (caption: string) => ({ mimeType: 'image/jpeg' as const, data: Buffer.alloc(1), caption });
  const all = [
    img('Captura de ESCRITORIO (1366 px de ancho), parte 1 de 3:'),
    img('Captura de ESCRITORIO (1366 px de ancho), parte 2 de 3:'),
    img('Captura de ESCRITORIO (1366 px de ancho), parte 3 de 3:'),
    img('Captura MÓVIL (390 px de ancho), pantalla 1 de 2:'),
    img('Captura MÓVIL (390 px de ancho), pantalla 2 de 2:'),
  ];

  it('deja solo la primera captura de escritorio y la primera de móvil', () => {
    expect(pickLocalImages(all).map((i) => i.caption)).toEqual([all[0].caption, all[3].caption]);
  });

  it('se puede ampliar con LOCAL_LLM_MAX_IMAGES_PER_DEVICE', () => {
    process.env.LOCAL_LLM_MAX_IMAGES_PER_DEVICE = '2';
    try {
      expect(pickLocalImages(all)).toHaveLength(4);
    } finally {
      delete process.env.LOCAL_LLM_MAX_IMAGES_PER_DEVICE;
    }
  });
});

describe('shouldFallback (cuándo pasar al siguiente proveedor: Gemini → NVIDIA → local)', () => {
  it.each([
    [new GeminiQuotaError(), true],
    [new Error('Gemini respondió 429: Too many requests'), true],
    [new Error('Gemini respondió 503: overloaded'), true],
    [Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }), true],
    [new Error('fetch failed'), true],
    [new Error('Gemini respondió 400: invalid argument'), false],
    [new Error('La respuesta de la IA no es JSON válido'), true],
    [new NvidiaQuotaError(), true],
    [new Error('NVIDIA respondió 429: rate limit'), true],
    [new Error('NVIDIA respondió 502: bad gateway'), true],
    [new Error('NVIDIA respondió 400: bad request'), false],
  ])('%s → %s', (err, expected) => {
    expect(shouldFallback(err)).toBe(expected);
  });
});

describe('chooseVisionModel (elegir un modelo local que vea imágenes)', () => {
  const models = [
    { id: 'qwen/qwen3.5-9b', type: 'llm', state: 'loaded' },
    { id: 'qwen3.5-9b-vision', type: 'vlm', state: 'not-loaded' },
    { id: 'otro-vlm', type: 'vlm', state: 'not-loaded' },
  ];

  it('usa el configurado si tiene visión', () => {
    expect(chooseVisionModel(models, 'qwen3.5-9b-vision')).toEqual({ id: 'qwen3.5-9b-vision' });
  });

  it('si el configurado no ve imágenes, elige uno con visión y lo avisa', () => {
    const r = chooseVisionModel(models, 'qwen/qwen3.5-9b');
    expect(r.id).toBe('qwen3.5-9b-vision');
    expect(r.reason).toContain('no puede ver imágenes');
  });

  it('prefiere un modelo con visión ya cargado', () => {
    expect(chooseVisionModel([...models, { id: 'cargado-vlm', type: 'vlm', state: 'loaded' }]).id).toBe('cargado-vlm');
  });

  it('sin modelos con visión no está disponible y explica por qué', () => {
    const r = chooseVisionModel([{ id: 'qwen/qwen3.5-9b', type: 'llm', state: 'loaded' }], 'qwen/qwen3.5-9b');
    expect(r.id).toBeNull();
    expect(r.reason).toContain('mmproj');
  });

  it('con un servidor que no informa tipos (Ollama) confía en el configurado', () => {
    expect(chooseVisionModel([{ id: 'qwen2.5vl:7b' }], 'qwen2.5vl:7b')).toEqual({ id: 'qwen2.5vl:7b' });
  });
});

describe('heuristicSchema por partes (consultas separadas para el modelo local)', () => {
  const iso = ISO_9241_210_PRINCIPLES.filter((c) => c.verifiableFromUI);
  it('solo Nielsen', () => {
    const s: any = heuristicSchema(NIELSEN_HEURISTICS, [], false);
    expect(s.required).toEqual(['nielsen']);
  });
  it('ISO y matriz', () => {
    const s: any = heuristicSchema([], iso, true);
    expect(s.required).toEqual(['iso', 'courseMatrix']);
  });
  it('completo (Gemini)', () => {
    expect((heuristicSchema(NIELSEN_HEURISTICS, iso) as any).required).toEqual(['nielsen', 'iso', 'courseMatrix']);
  });
});

describe('rediseño con IA', () => {
  it('extrae el HTML aunque venga dentro de ``` y con texto antes', () => {
    const raw = ['Aquí está:', '```html', '<!doctype html><html><body><div>Hola</div></body></html>', '```', 'Listo.'].join('\n');
    expect(extractHtml(raw)).toBe('<!doctype html><html><body><div>Hola</div></body></html>');
  });

  it('rechaza respuestas sin HTML', () => {
    expect(extractHtml('No puedo hacerlo.')).toBeNull();
  });

  it('numera las recomendaciones para las etiquetas "Mejora N"', () => {
    const rec = { title: 'Botón visible', problem: 'p', actions: ['Aumentar contraste.'], impact: 'Alto' as const, effort: 'Bajo' as const, area: 'Diseño visual', sourceCriteria: [] };
    const prompt = redesignPrompt({ pageTitle: 'Tienda', finalUrl: 'https://x.test' }, [rec, { ...rec, title: 'Menú claro' }]);
    expect(prompt).toContain('1. Botón visible (Diseño visual): Aumentar contraste.');
    expect(prompt).toContain('2. Menú claro');
    expect(prompt).toContain('"Mejora N"');
  });
});
