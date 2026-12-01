import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { contextBlock } from '../domain/page-context';
import { EvaluationReport, ImprovementRecommendation } from '../domain/report.types';
import { EvaluationStoreService } from './evaluation-store.service';
import { NvidiaService } from './nvidia.service';
import { PageCrawlerService } from './page-crawler.service';

/** Cuántas recomendaciones se aplican en la imagen (las primeras, que son las de mayor prioridad). */
const MAX_APPLIED = 6;

/**
 * "Así se vería con las mejoras": un modelo de NVIDIA con visión mira la primera pantalla de la página
 * y escribe esa misma pantalla en HTML con las recomendaciones aplicadas; el navegador la dibuja y se guarda
 * la captura. Así la imagen conserva los textos reales (un generador de imágenes los deformaría) y cada
 * cambio queda marcado como "Mejora N", igual que el número de la recomendación.
 */
@Injectable()
export class RedesignService {
  private readonly logger = new Logger(RedesignService.name);

  constructor(
    private readonly nvidia: NvidiaService,
    private readonly crawler: PageCrawlerService,
    private readonly store: EvaluationStoreService,
  ) {}

  get available(): boolean {
    return this.nvidia.usable;
  }

  async generate(report: EvaluationReport): Promise<EvaluationReport> {
    if (!this.nvidia.isConfigured) throw new BadRequestException('Para generar la imagen del rediseño se necesita NVIDIA_API_KEY en backend/.env.');
    if (!this.nvidia.usable) throw new BadRequestException('NVIDIA no tiene créditos disponibles en este momento; inténtelo más tarde.');
    const recs = (report.recommendations ?? []).slice(0, MAX_APPLIED);
    if (!recs.length) throw new BadRequestException('Esta evaluación no tiene recomendaciones para aplicar. Vuelva a evaluar la página.');
    const shot = await this.store.screenshot(report.id, 'desktop', report.screenshots?.desktop ? 1 : undefined);
    if (!shot) throw new NotFoundException('No se encontró la captura de escritorio de esta evaluación.');

    const started = Date.now();
    const raw = await this.nvidia.completeText(redesignPrompt(report, recs), [
      { mimeType: 'image/jpeg', data: shot, caption: 'Primera pantalla de la página original (escritorio, 1366 px de ancho):' },
    ]);
    const html = extractHtml(raw);
    if (!html) throw new Error('La IA no devolvió una página HTML para el rediseño.');
    const image = await this.crawler.renderHtmlScreenshot(html);
    const updated: EvaluationReport = { ...report, redesign: { model: this.nvidia.redesignModel, createdAt: new Date().toISOString() } };
    await this.store.saveRedesign(updated, image);
    this.logger.log(`Rediseño de ${report.finalUrl} generado en ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return updated;
  }
}

export function redesignPrompt(report: Pick<EvaluationReport, 'pageTitle' | 'finalUrl' | 'context'>, recs: ImprovementRecommendation[]): string {
  const list = recs.map((r, i) => `${i + 1}. ${r.title} (${r.area}): ${r.actions.join(' ')}`).join('\n');
  return `Eres un diseñador de interfaces senior. La imagen es la primera pantalla (1366 px de ancho) de la página real "${report.pageTitle}" (${report.finalUrl}).
Tu tarea: reproducir ESA pantalla en HTML y CSS lo más fiel posible (misma distribución, alineación, tamaños, colores, tipografía y textos) y aplicar SOLO estas mejoras de usabilidad:
${list}
${report.context ? `\n${contextBlock(report.context)}\nLas mejoras deben verse pensadas para ese usuario (por ejemplo, textos y botones más grandes para adultos mayores).\n` : ''}
Reglas:
1. Primero copia fielmente el diseño original (contenedores, tarjetas, fondos, márgenes); no cambies la distribución de lo que no pide ninguna mejora.
2. Aplica las mejoras que se puedan ver en la pantalla (estructura, contraste, tamaños, foco, etiquetas, jerarquía, textos de ayuda…). Ignora las que no se ven (por ejemplo rendimiento). Los botones e íconos deben mostrar su texto o ícono real mejorado (p. ej. "Ver", "Eliminar"), nunca la palabra "Mejora".
3. Marca cada mejora aplicada UNA SOLA VEZ en toda la pantalla, aunque afecte a varios elementos: una etiqueta pequeña "Mejora N" (N = número de la lista; fondo #16a34a, texto blanco, 11 px, esquinas redondeadas) con position:absolute pegada a la esquina superior derecha del primer elemento cambiado, sin tapar su contenido, y un contorno verde de 2 px solo en ese elemento. No repitas un mismo número ni marques secciones enteras. Todo cambio visible respecto al original debe llevar su etiqueta: si cambiaste algo, marca a qué mejora corresponde (normalmente habrá entre 3 y 6 etiquetas).
4. Sin JavaScript, sin imágenes ni fuentes externas (fuente del sistema). Dibuja logos e íconos con CSS, SVG en línea o texto.
5. Ancho fijo de 1366 px y alto de unos 900 px.
Responde SOLO con el documento HTML completo, empezando por <!doctype html>.`;
}

/** Saca el documento HTML de la respuesta (quita bloques ``` y texto antes del documento). */
export function extractHtml(raw: string): string | null {
  let html = raw.replace(/^\s*```(?:html)?\s*/i, '').replace(/```\s*$/, '');
  const start = html.search(/<!doctype html|<html[\s>]/i);
  if (start > 0) html = html.slice(start);
  const end = html.search(/<\/html>/i);
  if (end >= 0) html = html.slice(0, end + '</html>'.length);
  return /<(html|body|div|main|header)[\s>]/i.test(html) ? html : null;
}
