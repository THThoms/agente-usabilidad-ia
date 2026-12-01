import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { existsSync, mkdirSync, promises as fs } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import * as path from 'path';
import { EvaluationReport, JourneyReport, ReportScores, StoredReport } from '../domain/report.types';

export type Device = 'desktop' | 'mobile';

export interface StoredEvaluation {
  report: EvaluationReport;
  desktopScreenshot: Buffer;
  mobileScreenshot: Buffer;
  /** Una pantalla por imagen, en alta resolución (vacío en informes anteriores). */
  desktopSections?: Buffer[];
  mobileSections?: Buffer[];
  /** Imagen del rediseño generada por IA (si existe). */
  redesign?: Buffer | null;
}

export interface EvaluationSummary {
  id: string;
  kind: 'page' | 'journey';
  createdAt: string;
  url: string;
  finalUrl: string;
  pageTitle: string;
  scores: ReportScores;
  /** Solo en recorridos. */
  pagesCount?: number;
}

/**
 * Guarda las evaluaciones en SQLite (módulo node:sqlite de Node ≥ 22, sin dependencias nativas)
 * y las capturas como archivos JPG. Sobrevive a reinicios del servidor.
 *
 * Un recorrido se guarda como una fila `journey` y una fila `page` por cada página evaluada
 * (con `journey_id`); el historial solo muestra las filas sin `journey_id`.
 *
 * DATA_DIR (por defecto ./data): carpeta de la base y las capturas.
 */
@Injectable()
export class EvaluationStoreService implements OnModuleDestroy {
  private readonly logger = new Logger(EvaluationStoreService.name);
  private readonly dir = path.resolve(process.env.DATA_DIR || 'data');
  private readonly shotsDir = path.join(this.dir, 'screenshots');
  private readonly db: DatabaseSync;

  constructor() {
    mkdirSync(this.shotsDir, { recursive: true });
    this.db = new DatabaseSync(path.join(this.dir, 'evaluaciones.db'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS evaluations (
        id          TEXT PRIMARY KEY,
        created_at  TEXT NOT NULL,
        url         TEXT NOT NULL,
        final_url   TEXT NOT NULL,
        page_title  TEXT NOT NULL,
        scores      TEXT NOT NULL,
        report      TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_evaluations_created ON evaluations (created_at DESC);
    `);
    this.migrate();
    this.logger.log(`Base de datos: ${path.join(this.dir, 'evaluaciones.db')}`);
  }

  /** Agrega las columnas de recorridos a bases creadas con la versión anterior. */
  private migrate() {
    const cols = (this.db.prepare('PRAGMA table_info(evaluations)').all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes('kind')) this.db.exec("ALTER TABLE evaluations ADD COLUMN kind TEXT NOT NULL DEFAULT 'page'");
    if (!cols.includes('journey_id')) this.db.exec('ALTER TABLE evaluations ADD COLUMN journey_id TEXT');
    if (!cols.includes('page_index')) this.db.exec('ALTER TABLE evaluations ADD COLUMN page_index INTEGER');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_evaluations_journey ON evaluations (journey_id, page_index)');
  }

  onModuleDestroy() {
    this.db.close();
  }

  private shotPath(id: string, device: Device) {
    return path.join(this.shotsDir, `${id}-${device}.jpg`);
  }

  /** Sección n (desde 1) de la captura de un dispositivo. */
  private sectionPath(id: string, device: Device, n: number) {
    return path.join(this.shotsDir, `${id}-${device}-${n}.jpg`);
  }

  /** Guarda el informe de una página (suelta o parte de un recorrido) y sus capturas. */
  async save(entry: StoredEvaluation): Promise<void> {
    const r = entry.report;
    await fs.writeFile(this.shotPath(r.id, 'desktop'), entry.desktopScreenshot);
    await fs.writeFile(this.shotPath(r.id, 'mobile'), entry.mobileScreenshot);
    await Promise.all([
      ...(entry.desktopSections ?? []).map((b, i) => fs.writeFile(this.sectionPath(r.id, 'desktop', i + 1), b)),
      ...(entry.mobileSections ?? []).map((b, i) => fs.writeFile(this.sectionPath(r.id, 'mobile', i + 1), b)),
    ]);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO evaluations (id, created_at, url, final_url, page_title, scores, report, kind, journey_id, page_index)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'page', ?, ?)`,
      )
      .run(
        r.id, r.createdAt, r.url, r.finalUrl, r.pageTitle, JSON.stringify(r.scores), JSON.stringify(r),
        r.journey?.id ?? null, r.journey?.index ?? null,
      );
  }

  saveJourney(j: JourneyReport): void {
    const last = j.pages[j.pages.length - 1];
    this.db
      .prepare(
        `INSERT OR REPLACE INTO evaluations (id, created_at, url, final_url, page_title, scores, report, kind, journey_id, page_index)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'journey', NULL, NULL)`,
      )
      .run(j.id, j.createdAt, j.url, last?.finalUrl ?? j.url, `Recorrido: ${j.pages.map((p) => p.label).join(' → ')}`, JSON.stringify(j.scores), JSON.stringify(j));
  }

  getReport(id: string): StoredReport | null {
    const row = this.db.prepare('SELECT report FROM evaluations WHERE id = ?').get(id) as { report: string } | undefined;
    return row ? (JSON.parse(row.report) as StoredReport) : null;
  }

  /** Informe de una página con sus capturas (null si no existe o si es un recorrido). */
  async get(id: string): Promise<StoredEvaluation | null> {
    const report = this.getReport(id);
    if (!report || report.kind === 'journey') return null;
    const read = (d: Device) => fs.readFile(this.shotPath(id, d)).catch(() => Buffer.alloc(0));
    const sections = async (d: Device) => {
      const count = report.screenshots?.[d] ?? 0;
      const files = await Promise.all(Array.from({ length: count }, (_, i) => fs.readFile(this.sectionPath(id, d, i + 1)).catch(() => null)));
      return files.filter((b) => !!b) as Buffer[];
    };
    const [desktopScreenshot, mobileScreenshot, desktopSections, mobileSections, redesign] = await Promise.all([
      read('desktop'), read('mobile'), sections('desktop'), sections('mobile'), report.redesign ? this.redesign(id) : null,
    ]);
    return { report, desktopScreenshot, mobileScreenshot, desktopSections, mobileSections, redesign };
  }

  /** Páginas de un recorrido, en orden, con sus capturas. */
  async journeyPages(journeyId: string): Promise<StoredEvaluation[]> {
    const rows = this.db
      .prepare('SELECT id FROM evaluations WHERE journey_id = ? ORDER BY page_index')
      .all(journeyId) as { id: string }[];
    const pages = await Promise.all(rows.map((r) => this.get(r.id)));
    return pages.filter((p): p is StoredEvaluation => !!p);
  }

  private redesignPath(id: string) {
    return path.join(this.shotsDir, `${id}-redesign.jpg`);
  }

  /** Guarda la imagen del rediseño y actualiza el informe con sus datos. */
  async saveRedesign(report: EvaluationReport, image: Buffer): Promise<void> {
    await fs.writeFile(this.redesignPath(report.id), image);
    this.db.prepare('UPDATE evaluations SET report = ? WHERE id = ?').run(JSON.stringify(report), report.id);
  }

  async redesign(id: string): Promise<Buffer | null> {
    const p = this.redesignPath(id);
    return existsSync(p) ? fs.readFile(p) : null;
  }

  /** Captura completa, o la sección n (desde 1) si se indica. */
  async screenshot(id: string, device: Device, section?: number): Promise<Buffer | null> {
    const p = section ? this.sectionPath(id, device, section) : this.shotPath(id, device);
    return existsSync(p) ? fs.readFile(p) : null;
  }

  list(limit = 100): EvaluationSummary[] {
    const rows = this.db
      .prepare(
        `SELECT e.id, e.kind, e.created_at, e.url, e.final_url, e.page_title, e.scores,
                (SELECT COUNT(*) FROM evaluations c WHERE c.journey_id = e.id) AS pages
         FROM evaluations e WHERE e.journey_id IS NULL ORDER BY e.created_at DESC LIMIT ?`,
      )
      .all(limit) as {
        id: string; kind: 'page' | 'journey'; created_at: string; url: string; final_url: string; page_title: string; scores: string; pages: number;
      }[];
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      createdAt: r.created_at,
      url: r.url,
      finalUrl: r.final_url,
      pageTitle: r.page_title,
      scores: JSON.parse(r.scores),
      ...(r.kind === 'journey' ? { pagesCount: Number(r.pages) } : {}),
    }));
  }

  /** Elimina una evaluación; si es un recorrido, también sus páginas y capturas. */
  async delete(id: string): Promise<boolean> {
    const children = (this.db.prepare('SELECT id FROM evaluations WHERE journey_id = ?').all(id) as { id: string }[]).map((r) => r.id);
    const res = this.db.prepare('DELETE FROM evaluations WHERE id = ? OR journey_id = ?').run(id, id);
    const ids = [id, ...children];
    const files = (await fs.readdir(this.shotsDir).catch(() => [] as string[])).filter((name) => ids.some((x) => name.startsWith(`${x}-`)));
    await Promise.all(files.map((name) => fs.rm(path.join(this.shotsDir, name), { force: true })));
    return Number(res.changes) > 0;
  }
}
