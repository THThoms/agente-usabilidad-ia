import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { EvaluateUrlDto } from '../dto/evaluate-url.dto';
import { EvaluationReport, JourneyReport } from '../domain/report.types';
import { geminiErrorMessage, isQuotaExhausted, parseJsonLoose } from './gemini.service';
import { renderHtml, renderJourneyHtml } from './pdf-report.service';

describe('parseJsonLoose', () => {
  it('acepta JSON puro, envuelto en ```json y con texto alrededor', () => {
    expect(parseJsonLoose('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonLoose('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(parseJsonLoose('Aquí está: {"a":3} fin')).toEqual({ a: 3 });
  });

  it('falla con un mensaje claro si no hay JSON', () => {
    expect(() => parseJsonLoose('sin json')).toThrow('La respuesta de la IA no es JSON válido');
  });
});

describe('EvaluateUrlDto (flujo)', () => {
  const check = async (body: object) => (await validate(plainToInstance(EvaluateUrlDto, body))).map((e) => e.property);

  it('acepta una URL con pasos válidos', async () => {
    expect(await check({
      url: 'https://ejemplo.com',
      steps: [{ action: 'click', selector: 'text=Entrar' }, { action: 'fill', selector: '#email', value: '' }, { action: 'press', value: 'Enter' }],
    })).toEqual([]);
  });

  it('rechaza acciones desconocidas, click sin selector y más de 20 pasos', async () => {
    expect(await check({ url: 'https://ejemplo.com', steps: [{ action: 'eval', selector: 'x' }] })).toEqual(['steps']);
    expect(await check({ url: 'https://ejemplo.com', steps: [{ action: 'click' }] })).toEqual(['steps']);
    expect(await check({ url: 'https://ejemplo.com', steps: Array(21).fill({ action: 'wait', value: '1' }) })).toEqual(['steps']);
  });

  it('acepta pasos evaluate con o sin etiqueta, hasta 5 páginas', async () => {
    const evaluate = (n: number) => Array.from({ length: n }, (_, i) => (i % 2 ? { action: 'evaluate', value: `P${i}` } : { action: 'evaluate' }));
    expect(await check({ url: 'https://ejemplo.com', steps: evaluate(5) })).toEqual([]);
    expect(await check({ url: 'https://ejemplo.com', steps: evaluate(6) })).toEqual(['steps']);
  });

  it('rechaza URLs sin protocolo', async () => {
    expect(await check({ url: 'ejemplo.com' })).toEqual(['url']);
  });
});

describe('renderHtml (PDF)', () => {
  const report = {
    id: 'x', createdAt: '2026-09-26T20:00:00.000Z', url: 'https://e.com', finalUrl: 'https://e.com/',
    pageTitle: '<script>alert(1)</script>', loadTimeMs: 1000, model: 'm', aiUsed: true, warnings: [], flow: [],
    performance: { lcpMs: 1200, cls: 0, fcpMs: 800, ttfbMs: 100, domContentLoadedMs: 900, requests: 3, transferKb: 20, ratings: { lcp: 'Bueno', cls: 'Bueno', fcp: 'Bueno', ttfb: 'Bueno' } },
    consistency: { runs: 1, agreementPct: null }, executiveSummary: 'Resumen "con" <b>html</b>',
    nielsen: [], gestalt: [], iso: [],
    accessibility: { violations: [], passesCount: 1, incompleteCount: 0, axeScore: 100, keyboard: null, score: 100 },
    courseMatrix: [], backlog: [],
    scores: { nielsen: null, gestalt: null, iso: null, accessibility: 100, courseMatrix: null, overall: 100, level: 'Excelente' },
  } as EvaluationReport;

  it('escapa el contenido que viene de la página o de la IA', () => {
    const html = renderHtml(report, Buffer.alloc(0), Buffer.alloc(0));
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('Resumen &quot;con&quot; &lt;b&gt;html&lt;/b&gt;');
  });

  it('muestra los pesos compartidos en la metodología', () => {
    expect(renderHtml(report, Buffer.alloc(0), Buffer.alloc(0))).toContain('Nielsen 35 %, Accesibilidad 25 %');
  });

  it('el PDF de un recorrido tiene la visión general, cada página y la metodología una sola vez', () => {
    const page = (i: number, label: string): EvaluationReport => ({ ...report, id: `p${i}`, journey: { id: 'j', index: i, label } });
    const journey = {
      kind: 'journey', id: 'j', createdAt: report.createdAt, url: 'https://e.com', model: 'm', aiUsed: true, warnings: [],
      flow: [{ action: 'evaluate', value: 'Inicio' }, { action: 'click', selector: 'text=<Ir>' }, { action: 'evaluate', value: 'Carrito' }],
      pages: [0, 1].map((i) => ({
        reportId: `p${i}`, index: i, label: i ? 'Carrito <b>' : 'Inicio', finalUrl: 'https://e.com/', pageTitle: 't',
        scores: { ...report.scores, overall: i ? 40 : 90 }, performance: report.performance, keyboardScore: null, problems: 1, wcagViolations: 0,
      })),
      scores: report.scores, weakestPage: 1, consistency: { runs: 1, agreementPct: null }, executiveSummary: 'ok', backlog: [],
    } as JourneyReport;
    const shots = { desktopScreenshot: Buffer.alloc(0), mobileScreenshot: Buffer.alloc(0) };
    const html = renderJourneyHtml(journey, [{ report: page(0, 'Inicio'), ...shots }, { report: page(1, 'Carrito'), ...shots }]);
    expect(html).toContain('Informe de recorrido de usuario');
    expect(html).toContain('Página 2 de 2 · Carrito');
    expect(html).toContain('(más débil)');
    expect(html).toContain('Carrito &lt;b&gt;');
    expect(html).toContain('text=&lt;Ir&gt;');
    expect(html.match(/<h2>Metodología<\/h2>/g)).toHaveLength(1);
  });
});

describe('errores de Gemini', () => {
  it('extrae el mensaje legible del JSON de error', () => {
    const body = JSON.stringify({ error: { code: 429, message: 'You exceeded your current quota,\n please check your plan' } });
    expect(geminiErrorMessage(429, body)).toBe('Gemini respondió 429: You exceeded your current quota, please check your plan');
    expect(geminiErrorMessage(500, 'texto plano')).toBe('Gemini respondió 500: texto plano');
  });

  it('distingue la cuota agotada de un límite momentáneo', () => {
    expect(isQuotaExhausted(429, '{"error":{"message":"You exceeded your current quota, please check your plan and billing details."}}')).toBe(true);
    expect(isQuotaExhausted(429, '{"error":{"message":"Resource has been exhausted (e.g. check quota)."}}')).toBe(true);
    expect(isQuotaExhausted(429, '{"error":{"message":"Too many requests, slow down"}}')).toBe(false);
    expect(isQuotaExhausted(503, 'quota')).toBe(false);
  });
});
