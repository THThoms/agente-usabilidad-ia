/** Opciones del contexto de la evaluación (mismos ids que el backend: domain/page-context.ts). */
export type PageType =
  | 'general' | 'tienda' | 'juegos' | 'empresarial' | 'educativa' | 'noticias' | 'entretenimiento'
  | 'institucional' | 'tramites' | 'finanzas' | 'salud';
export type Audience = 'general' | 'ninos' | 'jovenes' | 'adultos' | 'adultos-mayores' | 'profesionales' | 'discapacidad';
export type DevicePriority = 'ambos' | 'escritorio' | 'movil';

export interface EvaluationContext {
  pageType: PageType;
  audience: Audience;
  device: DevicePriority;
  primaryTask?: string;
  notes?: string;
}

export const PAGE_TYPES: { id: PageType; label: string; hint: string }[] = [
  { id: 'general', label: 'General', hint: 'Cualquier sitio' },
  { id: 'tienda', label: 'Tienda en línea', hint: 'Catálogo, carrito, pagos' },
  { id: 'juegos', label: 'Juegos', hint: 'Jugar, controles, retroalimentación' },
  { id: 'empresarial', label: 'Empresarial', hint: 'Sistemas internos, paneles, tablas' },
  { id: 'educativa', label: 'Educativa', hint: 'Cursos, contenidos, progreso' },
  { id: 'noticias', label: 'Noticias / blog', hint: 'Artículos y lectura' },
  { id: 'entretenimiento', label: 'Entretenimiento', hint: 'Videos, música, streaming' },
  { id: 'institucional', label: 'Institucional', hint: 'Empresa, servicios, contacto' },
  { id: 'tramites', label: 'Gobierno / trámites', hint: 'Requisitos y solicitudes' },
  { id: 'finanzas', label: 'Banca / finanzas', hint: 'Montos, seguridad, operaciones' },
  { id: 'salud', label: 'Salud', hint: 'Citas e información médica' },
];

export const AUDIENCE_OPTIONS: { id: Audience; label: string }[] = [
  { id: 'general', label: 'Público general' },
  { id: 'ninos', label: 'Niños' },
  { id: 'jovenes', label: 'Adolescentes y jóvenes' },
  { id: 'adultos', label: 'Adultos' },
  { id: 'adultos-mayores', label: 'Adultos mayores' },
  { id: 'profesionales', label: 'Profesionales / empleados' },
  { id: 'discapacidad', label: 'Personas con discapacidad' },
];

export const DEVICE_OPTIONS: { id: DevicePriority; label: string }[] = [
  { id: 'ambos', label: 'Escritorio y móvil' },
  { id: 'escritorio', label: 'Principalmente escritorio' },
  { id: 'movil', label: 'Principalmente móvil' },
];

export const DEFAULT_CONTEXT: EvaluationContext = { pageType: 'general', audience: 'general', device: 'ambos' };

export function contextLabel(c: EvaluationContext): string {
  const t = PAGE_TYPES.find((x) => x.id === c.pageType)?.label ?? c.pageType;
  const a = AUDIENCE_OPTIONS.find((x) => x.id === c.audience)?.label ?? c.audience;
  return `${t} · ${a}`;
}

export function pageTypeLabel(id: PageType): string {
  return PAGE_TYPES.find((x) => x.id === id)?.label ?? id;
}
