import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { EvaluateUrlDto } from '../dto/evaluate-url.dto';
import { AUDIENCES, contextBlock, contextCriteria, contextSummary, DEVICES, PAGE_PROFILES, PageType } from './page-context';
import { heuristicSchema } from './schemas';
import { synthesisPrompt } from './prompts';
import { sectionScore } from './scoring';

describe('Perfiles de tipo de página', () => {
  const types = Object.keys(PAGE_PROFILES) as PageType[];

  it.each(types)('%s tiene entre 4 y 5 criterios con ids T1, T2… sin repetir', (type) => {
    const checks = contextCriteria({ pageType: type, audience: 'general', device: 'ambos' });
    expect(checks.length).toBeGreaterThanOrEqual(4);
    expect(checks.length).toBeLessThanOrEqual(5);
    expect(checks.map((c) => c.id)).toEqual(checks.map((_, i) => `T${i + 1}`));
    checks.forEach((c) => {
      expect(c.framework).toBe('CONTEXTO');
      expect(c.verifiableFromUI).toBe(true);
      expect(c.name && c.description && c.lookFor).toBeTruthy();
    });
  });
});

describe('contextBlock', () => {
  it('incluye el tipo de página, el usuario, el dispositivo y la tarea', () => {
    const text = contextBlock({ pageType: 'tienda', audience: 'adultos-mayores', device: 'movil', primaryTask: 'comprar zapatos' });
    expect(text).toContain(PAGE_PROFILES.tienda.label);
    expect(text).toContain(AUDIENCES['adultos-mayores'].label);
    expect(text).toContain(DEVICES.movil);
    expect(text).toContain('comprar zapatos');
  });

  it('sin contexto no agrega nada', () => {
    expect(contextBlock(undefined)).toBe('');
  });

  it('la síntesis pide redactar para ese usuario', () => {
    const prompt = synthesisPrompt({
      url: 'https://x.test', title: 'X', problems: [], accessibility: [], keyboard: [], performance: {}, scores: {},
      context: { pageType: 'juegos', audience: 'ninos', device: 'ambos' },
    });
    expect(prompt).toContain('Juegos');
    expect(prompt).toContain('Niños');
  });

  it('resumen corto para el informe', () => {
    expect(contextSummary({ pageType: 'empresarial', audience: 'profesionales', device: 'escritorio' })).toContain('Uso empresarial');
  });
});

describe('Esquema y puntaje de los criterios del tipo de página', () => {
  it('heuristicSchema agrega contextChecks solo si hay criterios', () => {
    const checks = contextCriteria({ pageType: 'tienda', audience: 'general', device: 'ambos' });
    const s: any = heuristicSchema([], [], false, checks);
    expect(s.required).toEqual(['contextChecks']);
    expect(s.properties.contextChecks.items.properties.id.enum).toEqual(['T1', 'T2', 'T3', 'T4', 'T5']);
    expect((heuristicSchema([], [], false) as any).properties.contextChecks).toBeUndefined();
  });

  it('se puntúa igual que las demás secciones', () => {
    const base = { framework: 'CONTEXTO' as const, name: 'x', severity: 0, evidence: '', location: '', recommendation: '', source: 'IA' as const };
    expect(sectionScore([{ ...base, id: 'T1', result: 'Cumple' }, { ...base, id: 'T2', result: 'No cumple' }])).toBe(50);
  });
});

describe('Validación del contexto en la petición', () => {
  const check = (context: unknown) =>
    validateSync(plainToInstance(EvaluateUrlDto, { url: 'https://ejemplo.com', context }), { whitelist: true, forbidNonWhitelisted: true });

  it('acepta un contexto válido', () => {
    expect(check({ pageType: 'tienda', audience: 'jovenes', device: 'movil', primaryTask: 'comprar' })).toHaveLength(0);
  });

  it('rechaza un tipo de página desconocido', () => {
    expect(check({ pageType: 'casino', audience: 'general', device: 'ambos' }).length).toBeGreaterThan(0);
  });

  it('el contexto es opcional', () => {
    expect(check(undefined)).toHaveLength(0);
  });
});
