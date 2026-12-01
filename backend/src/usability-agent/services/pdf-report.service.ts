import { Injectable } from '@nestjs/common';
import { SCORE_SECTION_LABELS, SCORE_WEIGHTS, weightsDescription } from '../domain/criteria';
import { CriterionEvaluation, EvaluationReport, ImprovementRecommendation, JourneyReport, VitalRating } from '../domain/report.types';
import { isQuickWin } from '../domain/scoring';
import { contextSummary, PAGE_PROFILES } from '../domain/page-context';
import type { StoredEvaluation } from './evaluation-store.service';
import { PageCrawlerService } from './page-crawler.service';

const IMPACT_ES: Record<string, string> = { critical: 'Crítico', serious: 'Grave', moderate: 'Moderado', minor: 'Menor' };

/**
 * Genera el informe en PDF: arma un HTML propio (todo el texto escapado, imágenes embebidas)
 * y lo imprime con el Chromium de Playwright, sin JavaScript ni red.
 */
@Injectable()
export class PdfReportService {
  constructor(private readonly crawler: PageCrawlerService) {}

  build(page: StoredEvaluation): Promise<Buffer> {
    return this.crawler.renderPdf(
      renderHtml(page.report, page.desktopScreenshot, page.mobileScreenshot, { desktop: page.desktopSections, mobile: page.mobileSections, redesign: page.redesign }),
    );
  }

  buildJourney(journey: JourneyReport, pages: StoredEvaluation[]): Promise<Buffer> {
    return this.crawler.renderPdf(renderJourneyHtml(journey, pages));
  }
}

function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function cls(score: number | null) {
  return score === null ? 'na' : score >= 70 ? 'ok' : score >= 50 ? 'warn' : 'bad';
}

function resultCls(r: string) {
  return r === 'Cumple' ? 'ok' : r === 'Cumple parcialmente' ? 'warn' : r === 'No cumple' ? 'bad' : 'na';
}

function vitalCls(r: VitalRating) {
  return r === 'Bueno' ? 'ok' : r === 'Mejorable' ? 'warn' : r === 'Deficiente' ? 'bad' : 'na';
}

/** Plan de mejora priorizado. */
function recommendationsHtml(recs: ImprovementRecommendation[] | undefined, heading = 'Recomendaciones para mejorar la página'): string {
  if (!recs?.length) return '';
  const lvl = (v: string, invert = false) => (v === 'Alto' ? (invert ? 'ok' : 'bad') : v === 'Medio' ? 'warn' : invert ? 'bad' : 'ok');
  return `
  <h2>${esc(heading)}</h2>
  <p class="muted">Ordenadas por impacto y esfuerzo: conviene empezar por las marcadas como "Mejora rápida".</p>
  ${recs.map((r, i) => `
  <div class="story">
    <b>${i + 1}. ${esc(r.title)}</b>
    ${isQuickWin(r) ? '<span class="badge ok">Mejora rápida</span>' : ''}
    <span class="badge ${lvl(r.impact)}">Impacto ${esc(r.impact.toLowerCase())}</span>
    <span class="badge na">Esfuerzo ${esc(r.effort.toLowerCase())}</span>
    <span class="muted">· ${esc(r.area)}</span>
    <div class="muted">${esc(r.problem)}</div>
    <ul>${r.actions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>
  </div>`).join('')}`;
}

function criteriaTable(title: string, items: CriterionEvaluation[]) {
  return `
  <h2>${esc(title)}</h2>
  <table>
    <thead><tr><th style="width:7%">Cód.</th><th style="width:18%">Criterio</th><th style="width:13%">Resultado</th><th style="width:5%">Sev.</th><th>Evidencia</th><th style="width:26%">Recomendación</th></tr></thead>
    <tbody>
      ${items.map((c) => `
      <tr>
        <td><b>${esc(c.id)}</b></td>
        <td>${esc(c.name)}</td>
        <td><span class="badge ${resultCls(c.result)}">${esc(c.result)}</span>${c.consistent === false ? '<div class="muted">IA no concluyente</div>' : ''}</td>
        <td class="c">${esc(c.severity)}</td>
        <td>${esc(c.evidence)}${c.location && c.location !== '—' ? `<div class="muted">Ubicación: ${esc(c.location)}</div>` : ''}</td>
        <td>${esc(c.recommendation)}${c.requiredEvidence ? `<div class="muted">Evidencia requerida: ${esc(c.requiredEvidence)}</div>` : ''}</td>
      </tr>`).join('')}
    </tbody>
  </table>`;
}

/** Documento HTML completo del informe de una página. */
/** Capturas por pantalla (una imagen por sección); vacías en informes anteriores. */
interface Sections {
  desktop?: Buffer[];
  mobile?: Buffer[];
  /** Imagen de la página con las mejoras aplicadas (si se generó). */
  redesign?: Buffer | null;
}

/** Antes / después: primera pantalla real y la propuesta generada por IA. */
function redesignHtml(r: EvaluationReport, sections: Sections): string {
  if (!sections.redesign?.length || !r.redesign) return '';
  const src = (b: Buffer) => `data:image/jpeg;base64,${b.toString('base64')}`;
  const before = sections.desktop?.[0];
  return `
  <h2 class="page-break">Propuesta de rediseño</h2>
  <p class="muted">Maqueta aproximada generada por IA (${esc(r.redesign.model)}) aplicando las recomendaciones anteriores a la primera pantalla.
  Cada etiqueta verde "Mejora N" corresponde a la recomendación N. Es una referencia visual, no un diseño final.</p>
  ${before ? `<figure class="shot-desktop"><img src="${src(before)}"><figcaption>Antes · página actual</figcaption></figure>` : ''}
  <figure class="shot-desktop"><img src="${src(sections.redesign)}"><figcaption>Después · propuesta con las mejoras</figcaption></figure>`;
}

export function renderHtml(r: EvaluationReport, desktopShot: Buffer, mobileShot: Buffer, sections: Sections = {}): string {
  return htmlDocument('Informe de usabilidad', pageBody(r, desktopShot, mobileShot, undefined, true, sections));
}

/** Capturas separadas: cada sección de escritorio a lo ancho y las pantallas móviles en fila. */
function screenshotsHtml(desktopShot: Buffer, mobileShot: Buffer, sections: Sections): string {
  const src = (b: Buffer) => `data:image/jpeg;base64,${b.toString('base64')}`;
  const d = sections.desktop?.length ? sections.desktop : desktopShot.length ? [desktopShot] : [];
  const m = sections.mobile?.length ? sections.mobile : mobileShot.length ? [mobileShot] : [];
  return `
  <h3 class="shot-title">Escritorio · 1366 px de ancho</h3>
  ${d.map((b, i) => `<figure class="shot-desktop"><img src="${src(b)}"><figcaption>${d.length > 1 ? `Sección ${i + 1} de ${d.length}` : 'Página completa'}</figcaption></figure>`).join('')}
  <h3 class="shot-title">Móvil · 390 px de ancho</h3>
  <div class="shot-mobile-row">
    ${m.map((b, i) => `<figure class="shot-mobile"><img src="${src(b)}"><figcaption>${m.length > 1 ? `Pantalla ${i + 1} de ${m.length}` : 'Página completa'}</figcaption></figure>`).join('')}
  </div>`;
}

function htmlDocument(titleText: string, body: string): string {
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>${esc(titleText)}</title><style>${STYLES}</style></head>
<body>${body}</body></html>`;
}

/**
 * Contenido del informe de una página. En un recorrido se usa una vez por página, con su propio título
 * y sin repetir la metodología.
 */
function pageBody(
  r: EvaluationReport,
  desktopShot: Buffer,
  mobileShot: Buffer,
  heading = 'Informe de evaluación de usabilidad — Agente IA',
  withMethodology = true,
  shotSections: Sections = {},
): string {
  const s = r.scores;
  const p = r.performance;
  const k = r.accessibility.keyboard;
  const img = (b: Buffer) => (b.length ? `data:image/jpeg;base64,${b.toString('base64')}` : '');
  const sections = (Object.keys(SCORE_WEIGHTS) as (keyof typeof SCORE_WEIGHTS)[]).map((key) => ({
    label: SCORE_SECTION_LABELS[key], weight: SCORE_WEIGHTS[key], value: s[key],
  }));

  return `
  <h1>${esc(heading)}</h1>
  <table class="info">
    <tr><td>URL evaluada</td><td>${esc(r.finalUrl)}</td></tr>
    <tr><td>Título de la página</td><td>${esc(r.pageTitle || '—')}</td></tr>
    ${r.context ? `<tr><td>Contexto</td><td>${esc(contextSummary(r.context))}</td></tr>` : ''}
    <tr><td>Fecha</td><td>${esc(new Date(r.createdAt).toLocaleString('es-EC', { timeZone: 'America/Guayaquil' }))}</td></tr>
    <tr><td>Evaluador</td><td>${esc(r.aiUsed ? `Agente IA (${r.model})${r.consistency.runs > 1 ? ` · ${r.consistency.runs} corridas, coincidencia ${r.consistency.agreementPct ?? '—'} %` : ''} — requiere revisión del equipo` : 'Análisis automático (sin IA)')}</td></tr>
    ${r.flow.length ? `<tr><td>Flujo previo</td><td>${r.flow.map((f, i) => `${i + 1}. ${esc(f.action)} ${esc(f.selector ?? '')} ${esc(f.value ?? '')}`).join('<br>')}</td></tr>` : ''}
    <tr><td>Normas aplicadas</td><td>Heurísticas de Nielsen · Leyes de la Gestalt · ISO 9241-210 · WCAG 2.2 (axe-core + prueba de teclado) · Core Web Vitals</td></tr>
  </table>

  <div class="scores">
    <div class="score big ${cls(s.overall)}"><b>${s.overall}</b>Global · ${esc(s.level)}</div>
    ${sections.map((x) => `<div class="score ${cls(x.value)}"><b>${x.value ?? 'N/A'}</b>${esc(x.label)} (${Math.round(x.weight * 100)} %)</div>`).join('')}
  </div>

  <h2>Resumen ejecutivo</h2>
  <p>${esc(r.executiveSummary)}</p>
  ${r.warnings.map((w) => `<div class="alert">${esc(w)}</div>`).join('')}
  ${recommendationsHtml(r.recommendations)}
  ${redesignHtml(r, shotSections)}

  <h2>Rendimiento (Core Web Vitals)</h2>
  <table>
    <thead><tr><th>Métrica</th><th>Valor</th><th>Valoración</th><th>Umbral “bueno”</th></tr></thead>
    <tbody>
      <tr><td>LCP — pintado del contenido principal</td><td>${p.lcpMs ?? '—'} ms</td><td><span class="badge ${vitalCls(p.ratings.lcp)}">${p.ratings.lcp}</span></td><td>≤ 2500 ms</td></tr>
      <tr><td>CLS — estabilidad visual</td><td>${p.cls ?? '—'}</td><td><span class="badge ${vitalCls(p.ratings.cls)}">${p.ratings.cls}</span></td><td>≤ 0,1</td></tr>
      <tr><td>FCP — primer contenido visible</td><td>${p.fcpMs ?? '—'} ms</td><td><span class="badge ${vitalCls(p.ratings.fcp)}">${p.ratings.fcp}</span></td><td>≤ 1800 ms</td></tr>
      <tr><td>TTFB — respuesta del servidor</td><td>${p.ttfbMs ?? '—'} ms</td><td><span class="badge ${vitalCls(p.ratings.ttfb)}">${p.ratings.ttfb}</span></td><td>≤ 800 ms</td></tr>
      <tr><td>Solicitudes / datos transferidos</td><td colspan="3">${p.requests} solicitudes · ${p.transferKb} KB</td></tr>
    </tbody>
  </table>

  <h2>Matriz de usability test (1-5)</h2>
  <table>
    <thead><tr><th style="width:24%">Dimensión</th><th style="width:8%">Puntaje</th><th>Justificación</th></tr></thead>
    <tbody>${r.courseMatrix.map((m) => `<tr><td>${esc(m.name)}</td><td class="c"><b>${m.score || '—'}</b></td><td>${esc(m.justification)}</td></tr>`).join('')}</tbody>
  </table>

  ${criteriaTable('Heurísticas de Nielsen', r.nielsen)}
  ${criteriaTable('Leyes de la Gestalt', r.gestalt)}
  ${criteriaTable('ISO 9241-210', r.iso)}
  ${r.context && r.contextChecks?.length
    ? `${criteriaTable(`Criterios del tipo de página: ${PAGE_PROFILES[r.context.pageType].label}`, r.contextChecks)}
  <p class="muted">Puntaje de estos criterios: ${r.contextScore ?? 'N/A'}/100. Se informan aparte y no cambian la nota global, para que evaluaciones con distinto contexto sigan siendo comparables.</p>`
    : ''}

  <h2>Accesibilidad (WCAG 2.2)</h2>
  <p>Puntaje ${r.accessibility.score}/100 (axe-core ${r.accessibility.axeScore}${k ? ` · teclado ${k.score}` : ''}) · ${r.accessibility.passesCount} reglas aprobadas · ${r.accessibility.violations.length} incumplidas.</p>
  ${k ? `
  <table class="info">
    <tr><td>Paradas de Tab</td><td>${k.tabStops} de ${k.focusableCount} elementos enfocables${k.completedCycle ? ' (recorrido completo)' : ''}</td></tr>
    <tr><td>Sin foco visible (2.4.7)</td><td>${k.withoutVisibleFocus}${k.examplesWithoutFocus.length ? ` — ${esc(k.examplesWithoutFocus.join('; '))}` : ''}</td></tr>
    <tr><td>Trampa de foco (2.1.2)</td><td>${k.trapDetected ? `Sí: ${esc(k.trapElement)}` : 'No'}</td></tr>
    <tr><td>Saltar al contenido (2.4.1)</td><td>${k.firstIsSkipLink ? 'Sí' : 'No'}</td></tr>
  </table>` : ''}
  ${r.accessibility.violations.length ? `
  <table>
    <thead><tr><th style="width:18%">Regla</th><th style="width:10%">Impacto</th><th style="width:16%">WCAG</th><th>Problema</th><th style="width:8%">Elem.</th></tr></thead>
    <tbody>${r.accessibility.violations.map((v) => `
      <tr><td>${esc(v.ruleId)}</td><td><span class="badge ${v.impact === 'critical' || v.impact === 'serious' ? 'bad' : 'warn'}">${esc(IMPACT_ES[v.impact ?? ''] ?? '—')}</span></td>
      <td>${esc(v.wcag.join(', '))}</td><td>${esc(v.help)}</td><td class="c">${v.nodesCount}</td></tr>`).join('')}
    </tbody>
  </table>` : '<p>No se detectaron incumplimientos automáticos.</p>'}

  <h2>Product Backlog sugerido</h2>
  ${r.backlog.map((b) => `
  <div class="story">
    <b>${esc(b.code)}</b> <span class="badge ${b.priority === 'Alta' ? 'bad' : b.priority === 'Media' ? 'warn' : 'ok'}">${esc(b.priority)}</span>
    <div class="muted">${esc(b.finding)}</div>
    <div>${esc(b.story)}</div>
    <ul>${b.acceptanceCriteria.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
  </div>`).join('')}

  <h2 class="page-break">Capturas analizadas</h2>
  ${screenshotsHtml(desktopShot, mobileShot, shotSections)}

  ${withMethodology ? methodologyHtml() : ''}
`;
}

function methodologyHtml(): string {
  return `
  <h2>Metodología</h2>
  <p>Puntaje por sección = promedio de puntos (Cumple 100, Cumple parcialmente 50, No cumple 0; No verificable no cuenta).
  Puntaje global = promedio ponderado: ${esc(weightsDescription())}. Accesibilidad = 80 % axe-core + 20 % prueba de teclado.
  Nivel: ≥85 Excelente, ≥70 Bueno, ≥50 Regular, &lt;50 Deficiente.</p>
  <p class="muted">Evaluación por inspección automatizada con IA: complementa, no reemplaza, las pruebas con usuarios reales. La IA puede equivocarse; revise la evidencia de cada criterio.</p>
`;
}

const STYLES = `
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Arial, sans-serif; color: #1c2430; font-size: 10.5px; line-height: 1.4; margin: 0; }
  h1 { font-size: 20px; color: #fff; background: #1f3864; padding: 12px 14px; margin: 0 0 10px; border-radius: 6px; }
  h2 { font-size: 13.5px; color: #1f3864; border-bottom: 2px solid #1f3864; padding-bottom: 3px; margin: 18px 0 8px; break-after: avoid; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 6px; }
  th, td { border: 1px solid #c9d1dd; padding: 4px 5px; vertical-align: top; text-align: left; }
  thead th { background: #1f3864; color: #fff; font-weight: 600; }
  tr { break-inside: avoid; }
  .info td:first-child { width: 22%; background: #d9e1f2; font-weight: 600; }
  .scores { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0; }
  .score { flex: 1 1 0; min-width: 70px; border-radius: 6px; padding: 8px 4px; text-align: center; }
  .score b { display: block; font-size: 20px; }
  .score.big { flex: 1.6 1 0; }
  .ok { background: #c6efce; color: #0b5e1c; } .warn { background: #ffeb9c; color: #7a4a00; }
  .bad { background: #ffc7ce; color: #8e0010; } .na { background: #ededed; color: #4a4a4a; }
  .badge { display: inline-block; padding: 1px 6px; border-radius: 8px; font-weight: 600; white-space: nowrap; }
  .muted { color: #5b6573; font-size: 9.5px; margin-top: 2px; }
  .c { text-align: center; }
  .alert { background: #ffeb9c; color: #7a4a00; padding: 5px 8px; border-radius: 4px; margin: 4px 0; }
  .shot-title { font-size: 11.5px; color: #1f3864; margin: 12px 0 6px; }
  figure { margin: 0 0 10px; break-inside: avoid; }
  figure img { display: block; width: 100%; border: 1px solid #c9d1dd; border-radius: 4px; }
  figcaption { font-size: 9px; color: #5b6573; margin-top: 3px; font-weight: 600; }
  .shot-mobile-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: flex-start; }
  .shot-mobile { width: 23.5%; }
  .story { border: 1px solid #c9d1dd; border-radius: 6px; padding: 6px 8px; margin-bottom: 6px; break-inside: avoid; }
  .story ul { margin: 4px 0 0 16px; padding: 0; }
  .page-break { break-before: page; }
  .journey-bars { margin: 8px 0 4px; }
  .journey-bar { display: flex; align-items: center; gap: 8px; margin: 4px 0; }
  .journey-bar .lbl { width: 30%; font-weight: 600; }
  .journey-bar .track { flex: 1; background: #edf1f7; border-radius: 4px; height: 16px; overflow: hidden; }
  .journey-bar .fill { height: 100%; border-radius: 4px; }
  .journey-bar .val { width: 44px; text-align: right; font-weight: 700; }
  .fill.ok { background: #5bb974; } .fill.warn { background: #f2c14e; } .fill.bad { background: #e5737f; } .fill.na { background: #c4c4c4; }
  .weak { color: #8e0010; font-weight: 700; }
`;

/** Informe PDF de un recorrido: visión general y luego cada página con su detalle. */
export function renderJourneyHtml(
  j: JourneyReport,
  pages: { report: EvaluationReport; desktopScreenshot: Buffer; mobileScreenshot: Buffer; desktopSections?: Buffer[]; mobileSections?: Buffer[]; redesign?: Buffer | null }[],
): string {
  const s = j.scores;
  const sections = (Object.keys(SCORE_WEIGHTS) as (keyof typeof SCORE_WEIGHTS)[]).map((key) => ({
    key, label: SCORE_SECTION_LABELS[key], weight: SCORE_WEIGHTS[key], value: s[key],
  }));
  const overview = `
  <h1>Informe de recorrido de usuario — Agente IA</h1>
  <table class="info">
    <tr><td>URL inicial</td><td>${esc(j.url)}</td></tr>
    <tr><td>Fecha</td><td>${esc(new Date(j.createdAt).toLocaleString('es-EC', { timeZone: 'America/Guayaquil' }))}</td></tr>
    <tr><td>Evaluador</td><td>${esc(j.aiUsed ? `Agente IA (${j.model})${j.consistency.runs > 1 ? ` · ${j.consistency.runs} corridas, coincidencia promedio ${j.consistency.agreementPct ?? '—'} %` : ''} — requiere revisión del equipo` : 'Análisis automático (sin IA)')}</td></tr>
    <tr><td>Flujo</td><td>${j.flow.map((f, i) => `${i + 1}. ${f.action === 'evaluate' ? `<b>★ evaluar ${esc(f.value ?? '')}</b>` : `${esc(f.action)} ${esc(f.selector ?? '')} ${esc(f.value ?? '')}`}`).join('<br>')}</td></tr>
  </table>

  <div class="scores">
    <div class="score big ${cls(s.overall)}"><b>${s.overall}</b>Recorrido · ${esc(s.level)}</div>
    ${sections.map((x) => `<div class="score ${cls(x.value)}"><b>${x.value ?? 'N/A'}</b>${esc(x.label)} (${Math.round(x.weight * 100)} %)</div>`).join('')}
  </div>

  <h2>Puntaje global por página</h2>
  <div class="journey-bars">
    ${j.pages.map((p, i) => `
    <div class="journey-bar">
      <span class="lbl">P${i + 1} · ${esc(p.label)}${i === j.weakestPage && j.pages.length > 1 ? ' <span class="weak">(más débil)</span>' : ''}</span>
      <span class="track"><span class="fill ${cls(p.scores.overall)}" style="display:block;width:${p.scores.overall}%"></span></span>
      <span class="val">${p.scores.overall}</span>
    </div>`).join('')}
  </div>

  <table>
    <thead><tr><th>Paso</th><th>Página</th>${sections.map((x) => `<th class="c">${esc(x.label)}</th>`).join('')}<th class="c">Global</th><th class="c">LCP</th><th class="c">Problemas</th></tr></thead>
    <tbody>
      ${j.pages.map((p, i) => `
      <tr>
        <td><b>P${i + 1}</b></td>
        <td>${esc(p.label)}<div class="muted">${esc(p.finalUrl)}</div></td>
        ${sections.map((x) => `<td class="c">${p.scores[x.key] ?? 'N/A'}</td>`).join('')}
        <td class="c"><span class="badge ${cls(p.scores.overall)}">${p.scores.overall}</span></td>
        <td class="c">${p.performance.lcpMs ?? '—'} ms</td>
        <td class="c">${p.problems} + ${p.wcagViolations} WCAG</td>
      </tr>`).join('')}
    </tbody>
  </table>

  <h2>Resumen ejecutivo del recorrido</h2>
  <p>${esc(j.executiveSummary)}</p>
  ${j.warnings.map((w) => `<div class="alert">${esc(w)}</div>`).join('')}

  ${recommendationsHtml(j.recommendations, 'Recomendaciones para mejorar el recorrido')}

  <h2>Backlog del recorrido</h2>
  ${j.backlog.map((b) => `
  <div class="story">
    <b>${esc(b.code)}</b> <span class="badge ${b.priority === 'Alta' ? 'bad' : b.priority === 'Media' ? 'warn' : 'ok'}">${esc(b.priority)}</span>
    <div class="muted">${esc(b.finding)}</div>
    <div>${esc(b.story)}</div>
    <ul>${b.acceptanceCriteria.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
  </div>`).join('')}`;

  const detail = pages
    .map((p, i) => `<div class="page-break"></div>${pageBody(p.report, p.desktopScreenshot, p.mobileScreenshot, `Página ${i + 1} de ${pages.length} · ${p.report.journey?.label ?? p.report.pageTitle}`, false, { desktop: p.desktopSections, mobile: p.mobileSections, redesign: p.redesign })}`)
    .join('');
  return htmlDocument('Informe de recorrido', overview + detail + '<div class="page-break"></div>' + methodologyHtml());
}
