import { Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { ALL_CRITERIA, SEVERITY_LABELS } from '../domain/criteria';
import { CriterionEvaluation, EvaluationReport } from '../domain/report.types';

const COLORS = {
  primary: 'FF1F3864',
  primaryLight: 'FFD9E1F2',
  white: 'FFFFFFFF',
  border: 'FFBFBFBF',
  ok: 'FFC6EFCE',
  okText: 'FF006100',
  warn: 'FFFFEB9C',
  warnText: 'FF9C5700',
  bad: 'FFFFC7CE',
  badText: 'FF9C0006',
  na: 'FFEDEDED',
  naText: 'FF595959',
};

const RESULT_LIST = '"Cumple,Cumple parcialmente,No cumple,No verificable"';
const WEIGHTS = { nielsen: 0.35, gestalt: 0.2, iso: 0.1, accessibility: 0.25, courseMatrix: 0.1 };
const IMPACT_ES: Record<string, string> = { critical: 'Crítico', serious: 'Grave', moderate: 'Moderado', minor: 'Menor' };
const IMPACT_SEV: Record<string, number> = { critical: 4, serious: 3, moderate: 2, minor: 1 };

/**
 * Genera el Excel de evaluación de usabilidad ya lleno.
 * Los resultados son editables (listas desplegables) y los puntajes del resumen son fórmulas,
 * así el equipo puede revisar/corregir lo que dijo la IA y la nota se recalcula sola.
 */
@Injectable()
export class ExcelReportService {
  async build(report: EvaluationReport, desktopShot: Buffer, mobileShot: Buffer): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Agente IA de Usabilidad';
    wb.created = new Date(report.createdAt);

    const summary = wb.addWorksheet('Resumen', { views: [{ showGridLines: false }] });
    const nielsenRange = this.criteriaSheet(wb, 'Nielsen', 'EVALUACIÓN HEURÍSTICA — 10 HEURÍSTICAS DE JAKOB NIELSEN', report.nielsen);
    const gestaltRange = this.criteriaSheet(wb, 'Gestalt', 'EVALUACIÓN VISUAL — LEYES DE LA GESTALT', report.gestalt);
    const isoRange = this.criteriaSheet(wb, 'ISO 9241-210', 'ISO 9241-210:2019 — PRINCIPIOS DEL DISEÑO CENTRADO EN EL USUARIO', report.iso, true);
    this.accessibilitySheet(wb, report);
    const matrixRef = this.matrixSheet(wb, report);
    this.backlogSheet(wb, report);
    this.screenshotsSheet(wb, desktopShot, mobileShot);
    this.methodologySheet(wb);

    this.summarySheet(summary, report, { nielsenRange, gestaltRange, isoRange, matrixRef });

    // Impresión/PDF: horizontal, ajustado al ancho de la hoja A4
    wb.eachSheet((ws) => {
      Object.assign(ws.pageSetup, {
        paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
        margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
      });
    });

    const out = await wb.xlsx.writeBuffer();
    return Buffer.from(out as ArrayBuffer);
  }

  // ------------------------------------------------------------------ Resumen
  private summarySheet(
    ws: ExcelJS.Worksheet,
    r: EvaluationReport,
    refs: { nielsenRange: string; gestaltRange: string; isoRange: string; matrixRef: string },
  ) {
    ws.columns = [{ width: 3 }, { width: 34 }, { width: 12 }, { width: 14 }, { width: 16 }, { width: 14 }, { width: 14 }, { width: 30 }];
    title(ws, 'B2:H2', 'INFORME DE EVALUACIÓN DE USABILIDAD — AGENTE IA');
    ws.getRow(2).height = 30;

    const info: [string, string | number][] = [
      ['URL evaluada', r.finalUrl],
      ['Título de la página', r.pageTitle || '—'],
      ['Fecha de evaluación', new Date(r.createdAt).toLocaleString('es-EC', { timeZone: 'America/Guayaquil' })],
      ['Evaluador', r.aiUsed ? `Agente IA (${r.model}) — requiere revisión del equipo` : 'Análisis automático (sin IA)'],
      ['Tiempo de carga', `${(r.loadTimeMs / 1000).toFixed(2)} s`],
      ['Normas aplicadas', 'Heurísticas de Nielsen · Leyes de la Gestalt · ISO 9241-210 · WCAG 2.2 (axe-core)'],
    ];
    info.forEach(([k, v], i) => {
      const row = ws.getRow(4 + i);
      row.getCell(2).value = k;
      row.getCell(2).font = { bold: true };
      row.getCell(2).fill = fill(COLORS.primaryLight);
      ws.mergeCells(`C${4 + i}:H${4 + i}`);
      row.getCell(3).value = v;
      row.getCell(3).alignment = { wrapText: true, vertical: 'middle' };
      [2, 3].forEach((c) => (row.getCell(c).border = thinBorder()));
    });
    ws.getCell('C4').value = { text: r.finalUrl, hyperlink: r.finalUrl };
    ws.getCell('C4').font = { color: { argb: 'FF0563C1' }, underline: true };

    // Tabla de puntajes (fórmulas)
    const top = 11;
    header(ws.getRow(top), ['', 'Sección', 'Peso', 'Puntaje (0-100)', 'Nivel', 'Aporte', 'Peso usado']);
    const rows: [string, number, string | number, number | null][] = [
      ['Heurísticas de Nielsen', WEIGHTS.nielsen, `IFERROR(ROUND(AVERAGE(${refs.nielsenRange}),0),"N/A")`, r.scores.nielsen],
      ['Leyes de la Gestalt', WEIGHTS.gestalt, `IFERROR(ROUND(AVERAGE(${refs.gestaltRange}),0),"N/A")`, r.scores.gestalt],
      ['ISO 9241-210 (principios verificables)', WEIGHTS.iso, `IFERROR(ROUND(AVERAGE(${refs.isoRange}),0),"N/A")`, r.scores.iso],
      ['Accesibilidad WCAG (axe-core)', WEIGHTS.accessibility, r.scores.accessibility, r.scores.accessibility],
      ['Matriz de usability test', WEIGHTS.courseMatrix, refs.matrixRef, r.scores.courseMatrix],
    ];
    rows.forEach(([name, w, formula, cached], i) => {
      const n = top + 1 + i;
      const row = ws.getRow(n);
      row.getCell(2).value = name;
      row.getCell(3).value = w;
      row.getCell(3).numFmt = '0%';
      row.getCell(4).value = typeof formula === 'number' ? formula : { formula, result: cached ?? 'N/A' } as any;
      row.getCell(5).value = { formula: levelFormula(`D${n}`), result: cached === null ? 'N/A' : levelOf(cached) } as any;
      row.getCell(6).value = { formula: `IF(ISNUMBER(D${n}),D${n}*C${n},0)`, result: cached === null ? 0 : cached * w } as any;
      row.getCell(7).value = { formula: `IF(ISNUMBER(D${n}),C${n},0)`, result: cached === null ? 0 : w } as any;
      row.getCell(7).numFmt = '0%';
      row.getCell(6).numFmt = '0.0';
      for (let c = 2; c <= 7; c++) row.getCell(c).border = thinBorder();
      row.getCell(4).alignment = { horizontal: 'center' };
      row.getCell(5).alignment = { horizontal: 'center' };
    });
    const totalRow = top + 1 + rows.length;
    const tr = ws.getRow(totalRow);
    tr.getCell(2).value = 'PUNTAJE GLOBAL DE USABILIDAD';
    tr.getCell(4).value = { formula: `IFERROR(ROUND(SUM(F${top + 1}:F${totalRow - 1})/SUM(G${top + 1}:G${totalRow - 1}),0),0)`, result: r.scores.overall } as any;
    tr.getCell(5).value = { formula: levelFormula(`D${totalRow}`), result: r.scores.level } as any;
    [2, 3, 4, 5, 6, 7].forEach((c) => {
      tr.getCell(c).fill = fill(COLORS.primary);
      tr.getCell(c).font = { bold: true, color: { argb: COLORS.white }, size: 12 };
      tr.getCell(c).border = thinBorder();
    });
    tr.getCell(4).alignment = { horizontal: 'center' };
    tr.getCell(5).alignment = { horizontal: 'center' };
    tr.height = 22;
    this.levelColors(ws, `E${top + 1}:E${totalRow - 1}`);

    // Hallazgos por severidad
    let n = totalRow + 2;
    subtitle(ws, `B${n}:H${n}`, 'HALLAZGOS POR SEVERIDAD (escala de Nielsen)');
    n++;
    header(ws.getRow(n), ['', 'Severidad', 'Nielsen', 'Gestalt', 'ISO', 'WCAG', 'Total']);
    const all = [...r.nielsen, ...r.gestalt, ...r.iso].filter((c) => c.result === 'No cumple' || c.result === 'Cumple parcialmente');
    for (let s = 4; s >= 1; s--) {
      n++;
      const row = ws.getRow(n);
      const count = (arr: CriterionEvaluation[]) => arr.filter((c) => c.severity === s && all.includes(c)).length;
      const wc = r.accessibility.violations.filter((v) => (v.impact ? IMPACT_SEV[v.impact] : 1) === s).length;
      row.values = ['', SEVERITY_LABELS[s], count(r.nielsen), count(r.gestalt), count(r.iso), wc];
      row.getCell(7).value = { formula: `SUM(C${n}:F${n})`, result: count(r.nielsen) + count(r.gestalt) + count(r.iso) + wc } as any;
      for (let c = 2; c <= 7; c++) {
        row.getCell(c).border = thinBorder();
        if (c > 2) row.getCell(c).alignment = { horizontal: 'center' };
      }
      row.getCell(2).fill = fill(s >= 3 ? COLORS.bad : s === 2 ? COLORS.warn : COLORS.na);
    }

    // Resumen ejecutivo
    n += 2;
    subtitle(ws, `B${n}:H${n}`, 'RESUMEN EJECUTIVO');
    n++;
    ws.mergeCells(`B${n}:H${n}`);
    const es = ws.getCell(`B${n}`);
    es.value = r.executiveSummary;
    es.alignment = { wrapText: true, vertical: 'top' };
    es.border = thinBorder();
    ws.getRow(n).height = Math.max(60, Math.ceil(r.executiveSummary.length / 110) * 16);

    if (r.warnings.length) {
      n += 2;
      subtitle(ws, `B${n}:H${n}`, 'ADVERTENCIAS');
      for (const w of r.warnings) {
        n++;
        ws.mergeCells(`B${n}:H${n}`);
        ws.getCell(`B${n}`).value = `• ${w}`;
        ws.getCell(`B${n}`).alignment = { wrapText: true };
        ws.getCell(`B${n}`).font = { color: { argb: COLORS.warnText } };
        ws.getRow(n).height = 30;
      }
    }

    n += 2;
    ws.mergeCells(`B${n}:H${n}`);
    ws.getCell(`B${n}`).value =
      'Nota: evaluación por inspección automatizada con IA. Complementa, no reemplaza, las pruebas con usuarios reales. ' +
      'Los resultados pueden editarse en cada hoja (listas desplegables) y los puntajes se recalculan automáticamente.';
    ws.getCell(`B${n}`).font = { italic: true, size: 9, color: { argb: COLORS.naText } };
    ws.getCell(`B${n}`).alignment = { wrapText: true };
    ws.getRow(n).height = 28;
  }

  // ------------------------------------------------------------ Criterios
  /** Devuelve el rango de la columna de puntos, p. ej. "Nielsen!I5:I14", para el resumen. */
  private criteriaSheet(wb: ExcelJS.Workbook, name: string, heading: string, items: CriterionEvaluation[], iso = false): string {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 4, showGridLines: false }] });
    const cols = [
      { h: 'Cód.', w: 9 }, { h: 'Criterio', w: 28 }, { h: 'Descripción', w: 36 }, { h: 'Resultado', w: 18 },
      { h: 'Severidad (0-4)', w: 11 }, { h: 'Evidencia observada', w: 50 }, { h: 'Ubicación / elemento', w: 26 },
      { h: 'Recomendación', w: 44 }, { h: 'Puntos', w: 9 }, { h: 'Fuente', w: 11 },
    ];
    if (iso) cols.push({ h: 'Referencia', w: 18 }, { h: 'Evidencia requerida (proceso)', w: 44 });
    ws.columns = cols.map((c) => ({ width: c.w }));
    const lastCol = String.fromCharCode(64 + cols.length);
    title(ws, `A1:${lastCol}1`, heading);
    ws.mergeCells(`A2:${lastCol}2`);
    ws.getCell('A2').value = 'Resultado: Cumple (100) · Cumple parcialmente (50) · No cumple (0) · No verificable (no cuenta). Severidad: 0 no es problema · 1 cosmético · 2 menor · 3 mayor · 4 catastrófico.';
    ws.getCell('A2').font = { italic: true, size: 9 };
    header(ws.getRow(4), cols.map((c) => c.h));

    const descriptions = new Map(ALL_CRITERIA.map((c) => [c.id, c]));
    const first = 5;
    items.forEach((c, i) => {
      const n = first + i;
      const row = ws.getRow(n);
      const meta = descriptions.get(c.id);
      const values: any[] = [
        c.id, c.name, meta?.description ?? '', c.result, c.severity, c.evidence, c.location, c.recommendation,
        { formula: pointsFormula(`D${n}`), result: pointsOf(c.result) },
        c.source,
      ];
      if (iso) values.push(meta?.reference ?? '', c.requiredEvidence ?? '');
      row.values = values;
      row.alignment = { wrapText: true, vertical: 'top' };
      row.getCell(4).alignment = { horizontal: 'center', vertical: 'top', wrapText: true };
      row.getCell(5).alignment = { horizontal: 'center', vertical: 'top' };
      row.getCell(9).alignment = { horizontal: 'center', vertical: 'top' };
      row.getCell(1).font = { bold: true };
      for (let k = 1; k <= cols.length; k++) row.getCell(k).border = thinBorder();
      ws.getCell(`D${n}`).dataValidation = { type: 'list', allowBlank: false, formulae: [RESULT_LIST] };
      ws.getCell(`E${n}`).dataValidation = {
        type: 'whole', operator: 'between', formulae: [0, 4], showErrorMessage: true, error: 'Severidad entre 0 y 4',
      };
      const longest = Math.max(c.evidence.length, c.recommendation.length, (c.requiredEvidence ?? '').length);
      row.height = Math.min(160, Math.max(45, Math.ceil(longest / 55) * 15));
    });
    const last = first + items.length - 1;
    this.resultColors(ws, `D${first}:D${last}`);
    this.severityColors(ws, `E${first}:E${last}`);
    return `'${name}'!I${first}:I${last}`;
  }

  // -------------------------------------------------------- Accesibilidad
  private accessibilitySheet(wb: ExcelJS.Workbook, r: EvaluationReport) {
    const ws = wb.addWorksheet('Accesibilidad WCAG', { views: [{ state: 'frozen', ySplit: 6, showGridLines: false }] });
    const cols = [
      { h: 'Regla axe', w: 22 }, { h: 'Impacto', w: 11 }, { h: 'Severidad (0-4)', w: 11 }, { h: 'Criterios WCAG', w: 20 },
      { h: 'Problema', w: 44 }, { h: 'Cómo cumplir', w: 40 }, { h: 'Nº elementos', w: 11 }, { h: 'Selectores de ejemplo', w: 40 },
      { h: 'HTML de ejemplo', w: 44 }, { h: 'Guía', w: 14 },
    ];
    ws.columns = cols.map((c) => ({ width: c.w }));
    title(ws, 'A1:J1', 'ACCESIBILIDAD — WCAG 2.2 A/AA (análisis automático con axe-core)');
    const a = r.accessibility;
    ws.getCell('A3').value = 'Puntaje de accesibilidad';
    ws.getCell('B3').value = a.score;
    ws.mergeCells('C3:F3');
    ws.getCell('C3').value = `Reglas aprobadas: ${a.passesCount}  ·  Reglas incumplidas: ${a.violations.length}  ·  Pendientes de revisión manual: ${a.incompleteCount}`;
    ws.getCell('A3').font = { bold: true };
    ws.getCell('B3').font = { bold: true, size: 14, color: { argb: COLORS.primary } };
    ws.getCell('B3').alignment = { horizontal: 'center' };
    ws.mergeCells('A4:J4');
    ws.getCell('A4').value = 'Las pruebas automáticas detectan aprox. 30-40 % de los problemas de accesibilidad; complementar con revisión manual (teclado, lector de pantalla).';
    ws.getCell('A4').font = { italic: true, size: 9 };
    header(ws.getRow(6), cols.map((c) => c.h));

    const sorted = [...a.violations].sort((x, y) => (IMPACT_SEV[y.impact ?? ''] ?? 0) - (IMPACT_SEV[x.impact ?? ''] ?? 0));
    sorted.forEach((v, i) => {
      const n = 7 + i;
      const row = ws.getRow(n);
      row.values = [
        v.ruleId, IMPACT_ES[v.impact ?? ''] ?? '—', v.impact ? IMPACT_SEV[v.impact] : 1, v.wcag.join(', '),
        v.description, v.help, v.nodesCount, v.exampleSelectors.join('\n'), v.exampleHtml,
        { text: 'Ver guía', hyperlink: v.helpUrl },
      ];
      row.alignment = { wrapText: true, vertical: 'top' };
      row.getCell(10).font = { color: { argb: 'FF0563C1' }, underline: true };
      for (let k = 1; k <= cols.length; k++) row.getCell(k).border = thinBorder();
      row.height = Math.min(120, Math.max(40, Math.ceil(Math.max(v.description.length, v.exampleHtml.length) / 45) * 15));
    });
    if (!sorted.length) {
      ws.mergeCells('A7:J7');
      ws.getCell('A7').value = 'No se detectaron incumplimientos automáticos.';
    } else {
      this.severityColors(ws, `C7:C${6 + sorted.length}`);
    }
  }

  // ------------------------------------------------------ Matriz del curso
  private matrixSheet(wb: ExcelJS.Workbook, r: EvaluationReport): string {
    const ws = wb.addWorksheet('Matriz Usabilidad', { views: [{ showGridLines: false }] });
    ws.columns = [{ width: 8 }, { width: 28 }, { width: 14 }, { width: 14 }, { width: 80 }];
    title(ws, 'A1:E1', 'MATRIZ DE USABILITY TEST — ESTIMACIÓN EXPERTA POR INSPECCIÓN');
    ws.mergeCells('A2:E2');
    ws.getCell('A2').value = 'Escala 1 (muy deficiente) a 5 (excelente). Validar con prueba de tareas con usuarios reales.';
    ws.getCell('A2').font = { italic: true, size: 9 };
    header(ws.getRow(4), ['Cód.', 'Dimensión', 'Puntaje (1-5)', '% equivalente', 'Justificación']);
    r.courseMatrix.forEach((m, i) => {
      const n = 5 + i;
      const row = ws.getRow(n);
      row.values = [
        m.id, m.name, m.score || null,
        { formula: `IF(ISNUMBER(C${n}),ROUND((C${n}-1)/4*100,0),"")`, result: m.score ? Math.round(((m.score - 1) / 4) * 100) : '' },
        m.justification,
      ];
      row.alignment = { wrapText: true, vertical: 'top' };
      row.getCell(3).alignment = { horizontal: 'center', vertical: 'top' };
      row.getCell(4).alignment = { horizontal: 'center', vertical: 'top' };
      ws.getCell(`C${n}`).dataValidation = { type: 'whole', operator: 'between', formulae: [1, 5], allowBlank: true };
      for (let k = 1; k <= 5; k++) row.getCell(k).border = thinBorder();
      row.height = Math.max(35, Math.ceil(m.justification.length / 90) * 15);
    });
    const last = 4 + r.courseMatrix.length;
    const tot = last + 1;
    const row = ws.getRow(tot);
    row.getCell(2).value = 'PROMEDIO';
    row.getCell(3).value = { formula: `IFERROR(ROUND(AVERAGE(C5:C${last}),2),"")`, result: '' } as any;
    row.getCell(4).value = { formula: `IFERROR(ROUND(AVERAGE(D5:D${last}),0),"N/A")`, result: r.scores.courseMatrix ?? 'N/A' } as any;
    [2, 3, 4].forEach((c) => {
      row.getCell(c).font = { bold: true, color: { argb: COLORS.white } };
      row.getCell(c).fill = fill(COLORS.primary);
      row.getCell(c).alignment = { horizontal: 'center' };
    });
    ws.addConditionalFormatting({
      ref: `C5:C${last}`,
      rules: [{ type: 'colorScale', priority: 1, cfvo: [{ type: 'num', value: 1 }, { type: 'num', value: 3 }, { type: 'num', value: 5 }], color: [{ argb: 'FFF8696B' }, { argb: 'FFFFEB84' }, { argb: 'FF63BE7B' }] } as any],
    });
    return `'Matriz Usabilidad'!D${tot}`;
  }

  // ---------------------------------------------------------------- Backlog
  private backlogSheet(wb: ExcelJS.Workbook, r: EvaluationReport) {
    const ws = wb.addWorksheet('Backlog HU', { views: [{ state: 'frozen', ySplit: 3, showGridLines: false }] });
    const cols = [
      { h: 'Código', w: 11 }, { h: 'Hallazgo', w: 40 }, { h: 'Historia de usuario', w: 50 }, { h: 'Criterios de aceptación', w: 55 },
      { h: 'Prioridad', w: 10 }, { h: 'Severidad', w: 10 }, { h: 'Criterios de origen', w: 20 }, { h: 'Estado', w: 13 }, { h: 'Sprint', w: 10 },
    ];
    ws.columns = cols.map((c) => ({ width: c.w }));
    title(ws, 'A1:I1', 'PRODUCT BACKLOG SUGERIDO — HALLAZGO → HISTORIA DE USUARIO');
    header(ws.getRow(3), cols.map((c) => c.h));
    r.backlog.forEach((b, i) => {
      const n = 4 + i;
      const row = ws.getRow(n);
      row.values = [
        b.code, b.finding, b.story, b.acceptanceCriteria.map((c) => `• ${c}`).join('\n'),
        b.priority, b.severity, b.sourceCriteria.join(', '), 'Pendiente', '',
      ];
      row.alignment = { wrapText: true, vertical: 'top' };
      [1, 5, 6, 8, 9].forEach((c) => (row.getCell(c).alignment = { horizontal: 'center', vertical: 'top', wrapText: true }));
      row.getCell(1).font = { bold: true };
      ws.getCell(`E${n}`).dataValidation = { type: 'list', formulae: ['"Alta,Media,Baja"'] };
      ws.getCell(`H${n}`).dataValidation = { type: 'list', formulae: ['"Pendiente,En progreso,En revisión,Terminado"'] };
      for (let k = 1; k <= cols.length; k++) row.getCell(k).border = thinBorder();
      const lines = b.acceptanceCriteria.reduce((acc, c) => acc + Math.ceil(c.length / 55), 0);
      row.height = Math.min(200, Math.max(45, lines * 15, Math.ceil(b.story.length / 50) * 15));
    });
    if (r.backlog.length) {
      const last = 3 + r.backlog.length;
      ws.addConditionalFormatting({
        ref: `E4:E${last}`,
        rules: [
          { type: 'expression', priority: 1, formulae: ['$E4="Alta"'], style: cf(COLORS.bad, COLORS.badText) },
          { type: 'expression', priority: 2, formulae: ['$E4="Media"'], style: cf(COLORS.warn, COLORS.warnText) },
          { type: 'expression', priority: 3, formulae: ['$E4="Baja"'], style: cf(COLORS.ok, COLORS.okText) },
        ],
      });
    }
  }

  // --------------------------------------------------------------- Capturas
  private screenshotsSheet(wb: ExcelJS.Workbook, desktop: Buffer, mobile: Buffer) {
    const ws = wb.addWorksheet('Capturas', { views: [{ showGridLines: false }] });
    ws.getCell('B2').value = 'Escritorio (1366 px)';
    ws.getCell('M2').value = 'Móvil (390 px)';
    ws.getCell('B2').font = ws.getCell('M2').font = { bold: true, color: { argb: COLORS.primary } };
    const size = (buf: Buffer) => jpegSize(buf) ?? { width: 1366, height: 768 };
    const d = size(desktop);
    const m = size(mobile);
    const dW = 620;
    const mW = 260;
    ws.addImage(wb.addImage({ buffer: desktop as any, extension: 'jpeg' }), {
      tl: { col: 1, row: 3 }, ext: { width: dW, height: Math.round((d.height * dW) / d.width) },
    });
    ws.addImage(wb.addImage({ buffer: mobile as any, extension: 'jpeg' }), {
      tl: { col: 12, row: 3 }, ext: { width: mW, height: Math.round((m.height * mW) / m.width) },
    });
  }

  // ------------------------------------------------------------ Metodología
  private methodologySheet(wb: ExcelJS.Workbook) {
    const ws = wb.addWorksheet('Metodología', { views: [{ showGridLines: false }] });
    ws.columns = [{ width: 3 }, { width: 120 }];
    title(ws, 'B2:B2', 'METODOLOGÍA DEL AGENTE');
    const lines = [
      '1. Captura: un navegador real (Playwright/Chromium) abre la URL en escritorio (1366 px) y móvil (390 px), toma capturas y extrae la estructura del DOM (encabezados, navegación, formularios, etiquetas, imágenes, tipografías y colores).',
      '2. Accesibilidad: se ejecuta axe-core con las reglas WCAG 2.0/2.1/2.2 niveles A y AA más buenas prácticas. Puntaje = reglas aprobadas / (aprobadas + incumplidas ponderadas por impacto: crítico 4, grave 3, moderado 2, menor 1).',
      '3. Evaluación heurística: un modelo de IA multimodal (Gemini) recibe las capturas, el resumen del DOM y los resultados de axe, y evalúa las 10 heurísticas de Nielsen, los principios observables de ISO 9241-210 y la matriz de usability test del curso.',
      '4. Evaluación visual: en una segunda consulta independiente, la IA analiza las capturas con las leyes de la Gestalt (proximidad, similitud, región común, continuidad, cierre, figura-fondo, simetría y pregnancia).',
      '5. Validación: el backend descarta respuestas fuera de formato, completa criterios faltantes como "No verificable" y calcula todos los puntajes con fórmulas fijas (la IA no decide la nota).',
      '6. Síntesis: una tercera consulta agrupa los hallazgos y redacta el resumen ejecutivo y las historias de usuario del backlog (hallazgo → HU → sprint).',
      '',
      'Puntaje por sección = promedio de puntos (Cumple 100, Cumple parcialmente 50, No cumple 0; No verificable no cuenta).',
      'Puntaje global = promedio ponderado: Nielsen 35 %, Accesibilidad 25 %, Gestalt 20 %, ISO 9241-210 10 %, Matriz 10 %. Nivel: ≥85 Excelente, ≥70 Bueno, ≥50 Regular, <50 Deficiente.',
      'ISO 9241-210 §5.3, §5.4, §5.5 y §5.7 son principios de proceso: no pueden verificarse mirando la página, por eso se marcan "No verificable" y se indica la evidencia que el equipo debe adjuntar.',
      '',
      'Limitaciones: evaluación por inspección de una sola página pública; no reemplaza pruebas con usuarios reales. La IA puede equivocarse: revise la evidencia de cada criterio y corrija el resultado en la lista desplegable si es necesario.',
    ];
    lines.forEach((t, i) => {
      const c = ws.getCell(`B${4 + i}`);
      c.value = t;
      c.alignment = { wrapText: true, vertical: 'top' };
      ws.getRow(4 + i).height = t ? Math.max(18, Math.ceil(t.length / 115) * 16) : 8;
    });
  }

  // ---------------------------------------------------------------- estilos
  private resultColors(ws: ExcelJS.Worksheet, ref: string) {
    const cell = ref.split(':')[0];
    const col = cell.replace(/\d+/g, '');
    const row = cell.replace(/\D+/g, '');
    const f = (v: string) => [`$${col}${row}="${v}"`];
    ws.addConditionalFormatting({
      ref,
      rules: [
        { type: 'expression', priority: 1, formulae: f('Cumple'), style: cf(COLORS.ok, COLORS.okText) },
        { type: 'expression', priority: 2, formulae: f('Cumple parcialmente'), style: cf(COLORS.warn, COLORS.warnText) },
        { type: 'expression', priority: 3, formulae: f('No cumple'), style: cf(COLORS.bad, COLORS.badText) },
        { type: 'expression', priority: 4, formulae: f('No verificable'), style: cf(COLORS.na, COLORS.naText) },
      ],
    });
  }

  private severityColors(ws: ExcelJS.Worksheet, ref: string) {
    const cell = ref.split(':')[0];
    const col = cell.replace(/\d+/g, '');
    const row = cell.replace(/\D+/g, '');
    ws.addConditionalFormatting({
      ref,
      rules: [
        { type: 'expression', priority: 5, formulae: [`$${col}${row}>=3`], style: cf(COLORS.bad, COLORS.badText) },
        { type: 'expression', priority: 6, formulae: [`$${col}${row}=2`], style: cf(COLORS.warn, COLORS.warnText) },
      ],
    });
  }

  private levelColors(ws: ExcelJS.Worksheet, ref: string) {
    const cell = ref.split(':')[0];
    const col = cell.replace(/\d+/g, '');
    const row = cell.replace(/\D+/g, '');
    const f = (v: string) => [`$${col}${row}="${v}"`];
    ws.addConditionalFormatting({
      ref,
      rules: [
        { type: 'expression', priority: 7, formulae: f('Excelente'), style: cf(COLORS.ok, COLORS.okText) },
        { type: 'expression', priority: 8, formulae: f('Bueno'), style: cf(COLORS.ok, COLORS.okText) },
        { type: 'expression', priority: 9, formulae: f('Regular'), style: cf(COLORS.warn, COLORS.warnText) },
        { type: 'expression', priority: 10, formulae: f('Deficiente'), style: cf(COLORS.bad, COLORS.badText) },
      ],
    });
  }
}

// ----------------------------------------------------------------- helpers

function fill(argb: string): ExcelJS.Fill {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}

function cf(bg: string, fg: string): Partial<ExcelJS.Style> {
  return { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: bg } } as any, font: { color: { argb: fg }, bold: true } };
}

function thinBorder(): Partial<ExcelJS.Borders> {
  const s = { style: 'thin' as const, color: { argb: COLORS.border } };
  return { top: s, left: s, bottom: s, right: s };
}

function title(ws: ExcelJS.Worksheet, range: string, text: string) {
  if (range.split(':')[0] !== range.split(':')[1]) ws.mergeCells(range);
  const c = ws.getCell(range.split(':')[0]);
  c.value = text;
  c.font = { bold: true, size: 14, color: { argb: COLORS.white } };
  c.fill = fill(COLORS.primary);
  c.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(c.row as unknown as number).height = 26;
}

function subtitle(ws: ExcelJS.Worksheet, range: string, text: string) {
  ws.mergeCells(range);
  const c = ws.getCell(range.split(':')[0]);
  c.value = text;
  c.font = { bold: true, color: { argb: COLORS.primary } };
  c.border = { bottom: { style: 'medium', color: { argb: COLORS.primary } } };
}

function header(row: ExcelJS.Row, labels: string[]) {
  labels.forEach((l, i) => {
    if (!l) return;
    const c = row.getCell(i + 1);
    c.value = l;
    c.font = { bold: true, color: { argb: COLORS.white } };
    c.fill = fill(COLORS.primary);
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    c.border = thinBorder();
  });
  row.height = 30;
}

function pointsFormula(cell: string) {
  return `IF(${cell}="Cumple",100,IF(${cell}="Cumple parcialmente",50,IF(${cell}="No cumple",0,"")))`;
}

function pointsOf(result: string): number | string {
  return result === 'Cumple' ? 100 : result === 'Cumple parcialmente' ? 50 : result === 'No cumple' ? 0 : '';
}

function levelFormula(cell: string) {
  return `IF(ISNUMBER(${cell}),IF(${cell}>=85,"Excelente",IF(${cell}>=70,"Bueno",IF(${cell}>=50,"Regular","Deficiente"))),"N/A")`;
}

function levelOf(v: number) {
  return v >= 85 ? 'Excelente' : v >= 70 ? 'Bueno' : v >= 50 ? 'Regular' : 'Deficiente';
}

/** Lee ancho/alto de un JPEG (marcador SOF) para escalar la imagen sin deformarla. */
function jpegSize(buf: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}
