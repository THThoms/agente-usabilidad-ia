import type { FlowAction, FlowStep } from './types';

/**
 * Formato del flujo, una acción por línea (el "|" separa el selector del valor):
 *   evaluar Portada        ← evalúa la página actual (recorrido); la etiqueta es opcional
 *   click text=Iniciar sesión
 *   fill #email | usuario@correo.com
 *   press Enter            ó   press #buscar | Enter
 *   wait 2000              ó   wait #resultado
 *   goto /carrito
 * Las líneas vacías y las que empiezan con "# " o "// " (comentarios) se ignoran.
 * Sin ninguna línea "evaluar" se evalúa solo la página a la que se llega al final.
 */

export const MAX_JOURNEY_PAGES = 5;
/** Consultas a Gemini por página evaluada (2 evaluaciones + 1 síntesis). */
const CALLS_PER_PAGE = 3;

export const FLOW_EXAMPLES: { id: string; title: string; description: string; url: string; flow: string }[] = [
  {
    id: 'single',
    title: 'Una página',
    description: 'Busca en Wikipedia y evalúa el artículo',
    url: 'https://www.wikipedia.org',
    flow: 'fill #searchInput | Usabilidad\npress Enter\nwait #firstHeading',
  },
  {
    id: 'journey',
    title: 'Recorrido de 2 páginas',
    description: 'Evalúa la portada y el artículo al que se llega',
    url: 'https://www.wikipedia.org',
    flow: 'evaluar Portada\nfill #searchInput | Usabilidad\npress Enter\nwait #firstHeading\nevaluar Artículo',
  },
];

const ACTIONS: Record<string, FlowAction> = {
  goto: 'goto', click: 'click', fill: 'fill', press: 'press', wait: 'wait', evaluar: 'evaluate', evaluate: 'evaluate',
};

export function parseFlow(text: string): { steps: FlowStep[]; errors: string[]; pages: number } {
  const steps: FlowStep[] = [];
  const errors: string[] = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('// ') || line.startsWith('# ')) return;
    const head = line.split(/\s+/)[0];
    const action = ACTIONS[head.toLowerCase()];
    const arg = line.slice(head.length).trim();
    const n = i + 1;
    if (!action) {
      errors.push(`Línea ${n}: acción "${head}" desconocida (use evaluar, click, fill, press, wait o goto).`);
      return;
    }
    const [left, ...right] = arg.split('|');
    const selector = left.trim();
    const value = right.length ? right.join('|').trim() : undefined;
    switch (action) {
      case 'evaluate':
        steps.push(arg ? { action, value: arg.slice(0, 80) } : { action });
        break;
      case 'goto':
        if (!arg) errors.push(`Línea ${n}: goto necesita una URL.`);
        else steps.push({ action, value: arg });
        break;
      case 'click':
        if (!arg) errors.push(`Línea ${n}: click necesita un selector.`);
        else steps.push({ action, selector: arg });
        break;
      case 'fill':
        if (!selector || value === undefined) errors.push(`Línea ${n}: use "fill selector | valor".`);
        else steps.push({ action, selector, value });
        break;
      case 'press':
        if (value !== undefined) steps.push({ action, selector, value: value || 'Enter' });
        else steps.push({ action, value: arg || 'Enter' });
        break;
      case 'wait':
        if (/^\d+$/.test(arg)) steps.push({ action, value: arg });
        else if (arg) steps.push({ action, selector: arg });
        else steps.push({ action, value: '1000' });
        break;
    }
  });
  const pages = steps.filter((s) => s.action === 'evaluate').length;
  if (steps.length > 20) errors.push('El flujo admite como máximo 20 pasos.');
  if (pages > MAX_JOURNEY_PAGES) errors.push(`Un recorrido puede evaluar como máximo ${MAX_JOURNEY_PAGES} páginas (hay ${pages} líneas "evaluar").`);
  return { steps, errors, pages };
}

/** Estimación para mostrar antes de evaluar. */
export function estimate(pages: number, consistencyRuns = 2) {
  const n = Math.max(1, pages);
  const calls = n * (CALLS_PER_PAGE + (consistencyRuns - 1) * 2) + (pages > 1 ? 1 : 0);
  const minutes = n === 1 ? '0,5–2' : `${Math.round(n * 1.1)}–${Math.round(n * 1.8)}`;
  return { pages: n, calls, minutes };
}

/** Convierte los pasos guardados en texto (para "Evaluar de nuevo"). Los valores de fill vienen enmascarados. */
export function flowToText(steps: FlowStep[]): string {
  return steps
    .map((s) => {
      switch (s.action) {
        case 'evaluate':
          return s.value ? `evaluar ${s.value}` : 'evaluar';
        case 'fill':
          return `fill ${s.selector} | ${s.value === '••••' ? '' : s.value ?? ''}`;
        case 'press':
          return s.selector ? `press ${s.selector} | ${s.value}` : `press ${s.value}`;
        case 'wait':
          return `wait ${s.selector ?? s.value}`;
        case 'click':
          return `click ${s.selector}`;
        default:
          return `goto ${s.value}`;
      }
    })
    .join('\n');
}
