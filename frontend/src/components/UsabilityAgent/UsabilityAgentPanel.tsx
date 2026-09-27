import { FormEvent, useEffect, useRef, useState } from 'react';
import './UsabilityAgentPanel.css';

/* ---------- Tipos (espejo de backend/src/usability-agent/domain/report.types.ts) ---------- */
type Result = 'Cumple' | 'Cumple parcialmente' | 'No cumple' | 'No verificable';

interface CriterionEvaluation {
  id: string;
  name: string;
  result: Result;
  severity: number;
  evidence: string;
  location: string;
  recommendation: string;
  requiredEvidence?: string;
  source: string;
}

interface Violation {
  ruleId: string;
  impact: 'minor' | 'moderate' | 'serious' | 'critical' | null;
  wcag: string[];
  help: string;
  nodesCount: number;
  helpUrl: string;
}

interface Report {
  id: string;
  createdAt: string;
  finalUrl: string;
  pageTitle: string;
  loadTimeMs: number;
  model: string;
  aiUsed: boolean;
  warnings: string[];
  executiveSummary: string;
  nielsen: CriterionEvaluation[];
  gestalt: CriterionEvaluation[];
  iso: CriterionEvaluation[];
  accessibility: { score: number; passesCount: number; violations: Violation[] };
  courseMatrix: { id: string; name: string; score: number; justification: string }[];
  backlog: { code: string; finding: string; story: string; acceptanceCriteria: string[]; priority: string; severity: number }[];
  scores: {
    nielsen: number | null; gestalt: number | null; iso: number | null;
    accessibility: number; courseMatrix: number | null; overall: number; level: string;
  };
}

type Tab = 'resumen' | 'nielsen' | 'gestalt' | 'iso' | 'wcag' | 'backlog';

const TABS: { id: Tab; label: string }[] = [
  { id: 'resumen', label: 'Resumen' },
  { id: 'nielsen', label: 'Nielsen' },
  { id: 'gestalt', label: 'Gestalt' },
  { id: 'iso', label: 'ISO 9241-210' },
  { id: 'wcag', label: 'Accesibilidad' },
  { id: 'backlog', label: 'Backlog HU' },
];

const STEPS = [
  'Abriendo la página en escritorio y móvil…',
  'Analizando accesibilidad WCAG con axe-core…',
  'La IA evalúa heurísticas de Nielsen e ISO 9241-210…',
  'La IA analiza la composición visual (Gestalt)…',
  'Redactando resumen e historias de usuario…',
];

const IMPACT_ES: Record<string, string> = { critical: 'Crítico', serious: 'Grave', moderate: 'Moderado', minor: 'Menor' };

interface Props {
  /** URL base del backend NestJS, p. ej. import.meta.env.VITE_API_URL */
  apiBaseUrl: string;
}

export default function UsabilityAgentPanel({ apiBaseUrl }: Props) {
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [tab, setTab] = useState<Tab>('resumen');
  const [downloading, setDownloading] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const base = apiBaseUrl.replace(/\/$/, '');

  useEffect(() => () => window.clearInterval(timer.current), []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setReport(null);
    setLoading(true);
    setStep(0);
    timer.current = window.setInterval(() => setStep((s) => Math.min(s + 1, STEPS.length - 1)), 9000);
    try {
      const res = await fetch(`${base}/usability-agent/evaluations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = Array.isArray(data.message) ? data.message.join(' ') : data.message;
        throw new Error(msg || `Error ${res.status}`);
      }
      setReport(data as Report);
      setTab('resumen');
    } catch (err: any) {
      setError(err.message || 'No se pudo completar la evaluación.');
    } finally {
      window.clearInterval(timer.current);
      setLoading(false);
    }
  }

  async function downloadExcel() {
    if (!report) return;
    setDownloading(true);
    try {
      const res = await fetch(`${base}/usability-agent/evaluations/${report.id}/excel`);
      if (!res.ok) throw new Error('No se pudo generar el Excel.');
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'Evaluacion_Usabilidad.xlsx';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setDownloading(false);
    }
  }

  return (
    <section className="ua-panel" aria-labelledby="ua-title">
      <header className="ua-header">
        <h2 id="ua-title">Agente IA de evaluación de usabilidad</h2>
        <p>Evalúa una página pública con las heurísticas de Nielsen, las leyes de la Gestalt, ISO 9241-210 y WCAG, y genera el Excel con los resultados.</p>
      </header>

      <form className="ua-form" onSubmit={onSubmit} noValidate>
        <label htmlFor="ua-url">URL de la página a evaluar</label>
        <div className="ua-form-row">
          <input
            id="ua-url"
            type="url"
            inputMode="url"
            placeholder="https://www.ejemplo.com"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            required
            aria-describedby="ua-url-help"
            disabled={loading}
          />
          <button type="submit" className="ua-btn ua-btn-primary" disabled={loading || !url.trim()}>
            {loading ? 'Evaluando…' : 'Evaluar'}
          </button>
        </div>
        <small id="ua-url-help">Debe empezar con http:// o https://. La evaluación tarda entre 30 segundos y 2 minutos.</small>
      </form>

      <div aria-live="polite" className="ua-live">
        {loading && (
          <div className="ua-progress">
            <span className="ua-spinner" aria-hidden="true" />
            <span>{STEPS[step]}</span>
          </div>
        )}
        {error && <div className="ua-alert ua-alert-error" role="alert">{error}</div>}
      </div>

      {report && (
        <div className="ua-result">
          <div className="ua-result-head">
            <div>
              <h3>{report.pageTitle || report.finalUrl}</h3>
              <a href={report.finalUrl} target="_blank" rel="noreferrer">{report.finalUrl}</a>
              <p className="ua-meta">
                {new Date(report.createdAt).toLocaleString('es-EC')} · {report.aiUsed ? `IA: ${report.model}` : 'Sin IA'} · Carga {(report.loadTimeMs / 1000).toFixed(1)} s
              </p>
            </div>
            <button type="button" className="ua-btn ua-btn-primary" onClick={downloadExcel} disabled={downloading}>
              {downloading ? 'Generando…' : 'Descargar Excel'}
            </button>
          </div>

          {report.warnings.map((w) => (
            <div key={w} className="ua-alert ua-alert-warn">{w}</div>
          ))}

          <div className="ua-tabs" role="tablist" aria-label="Secciones del informe">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                id={`ua-tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`ua-tabpanel-${t.id}`}
                className={tab === t.id ? 'active' : ''}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div role="tabpanel" id={`ua-tabpanel-${tab}`} aria-labelledby={`ua-tab-${tab}`} className="ua-tabpanel">
            {tab === 'resumen' && <Summary report={report} base={base} />}
            {tab === 'nielsen' && <CriteriaTable items={report.nielsen} />}
            {tab === 'gestalt' && <CriteriaTable items={report.gestalt} />}
            {tab === 'iso' && <CriteriaTable items={report.iso} showRequired />}
            {tab === 'wcag' && <Accessibility report={report} />}
            {tab === 'backlog' && <Backlog report={report} />}
          </div>
        </div>
      )}
    </section>
  );
}

/* ---------- Subcomponentes ---------- */

function ScoreCard({ label, value }: { label: string; value: number | null }) {
  const cls = value === null ? 'na' : value >= 70 ? 'ok' : value >= 50 ? 'warn' : 'bad';
  return (
    <div className={`ua-score ua-${cls}`}>
      <span className="ua-score-value">{value ?? 'N/A'}</span>
      <span className="ua-score-label">{label}</span>
    </div>
  );
}

function Summary({ report, base }: { report: Report; base: string }) {
  const s = report.scores;
  return (
    <div className="ua-summary">
      <div className="ua-scores">
        <div className={`ua-score ua-overall ua-${s.overall >= 70 ? 'ok' : s.overall >= 50 ? 'warn' : 'bad'}`}>
          <span className="ua-score-value">{s.overall}</span>
          <span className="ua-score-label">Global · {s.level}</span>
        </div>
        <ScoreCard label="Nielsen" value={s.nielsen} />
        <ScoreCard label="Gestalt" value={s.gestalt} />
        <ScoreCard label="ISO 9241-210" value={s.iso} />
        <ScoreCard label="Accesibilidad" value={s.accessibility} />
        <ScoreCard label="Matriz" value={s.courseMatrix} />
      </div>

      <h4>Resumen ejecutivo</h4>
      <p>{report.executiveSummary}</p>

      <h4>Matriz de usability test (1-5)</h4>
      <ul className="ua-matrix">
        {report.courseMatrix.map((m) => (
          <li key={m.id}>
            <strong>{m.name}: {m.score || '—'}</strong>
            <span>{m.justification}</span>
          </li>
        ))}
      </ul>

      <h4>Capturas analizadas</h4>
      <div className="ua-shots">
        <figure>
          <img src={`${base}/usability-agent/evaluations/${report.id}/screenshot/desktop`} alt={`Captura de escritorio de ${report.finalUrl}`} />
          <figcaption>Escritorio</figcaption>
        </figure>
        <figure>
          <img src={`${base}/usability-agent/evaluations/${report.id}/screenshot/mobile`} alt={`Captura móvil de ${report.finalUrl}`} />
          <figcaption>Móvil</figcaption>
        </figure>
      </div>
    </div>
  );
}

function resultClass(r: Result) {
  return r === 'Cumple' ? 'ok' : r === 'Cumple parcialmente' ? 'warn' : r === 'No cumple' ? 'bad' : 'na';
}

function CriteriaTable({ items, showRequired = false }: { items: CriterionEvaluation[]; showRequired?: boolean }) {
  return (
    <div className="ua-table-wrap">
      <table className="ua-table">
        <thead>
          <tr>
            <th scope="col">Cód.</th>
            <th scope="col">Criterio</th>
            <th scope="col">Resultado</th>
            <th scope="col">Sev.</th>
            <th scope="col">Evidencia</th>
            <th scope="col">Recomendación</th>
          </tr>
        </thead>
        <tbody>
          {items.map((c) => (
            <tr key={c.id}>
              <th scope="row">{c.id}</th>
              <td>{c.name}</td>
              <td><span className={`ua-badge ua-${resultClass(c.result)}`}>{c.result}</span></td>
              <td className={`ua-sev ua-sev-${c.severity}`}>{c.severity}</td>
              <td>
                {c.evidence}
                {c.location && c.location !== '—' && <div className="ua-muted">Ubicación: {c.location}</div>}
              </td>
              <td>
                {c.recommendation}
                {showRequired && c.requiredEvidence && <div className="ua-muted">Evidencia requerida: {c.requiredEvidence}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Accessibility({ report }: { report: Report }) {
  const a = report.accessibility;
  return (
    <>
      <p>
        Puntaje {a.score}/100 · {a.passesCount} reglas aprobadas · {a.violations.length} reglas incumplidas.
      </p>
      {a.violations.length === 0 ? (
        <p>No se detectaron incumplimientos automáticos.</p>
      ) : (
        <div className="ua-table-wrap">
          <table className="ua-table">
            <thead>
              <tr>
                <th scope="col">Regla</th>
                <th scope="col">Impacto</th>
                <th scope="col">WCAG</th>
                <th scope="col">Problema</th>
                <th scope="col">Elementos</th>
              </tr>
            </thead>
            <tbody>
              {a.violations.map((v) => (
                <tr key={v.ruleId}>
                  <th scope="row"><a href={v.helpUrl} target="_blank" rel="noreferrer">{v.ruleId}</a></th>
                  <td><span className={`ua-badge ua-${v.impact === 'critical' || v.impact === 'serious' ? 'bad' : 'warn'}`}>{IMPACT_ES[v.impact ?? ''] ?? '—'}</span></td>
                  <td>{v.wcag.join(', ')}</td>
                  <td>{v.help}</td>
                  <td>{v.nodesCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Backlog({ report }: { report: Report }) {
  return (
    <ol className="ua-backlog">
      {report.backlog.map((b) => (
        <li key={b.code}>
          <div className="ua-backlog-head">
            <strong>{b.code}</strong>
            <span className={`ua-badge ua-${b.priority === 'Alta' ? 'bad' : b.priority === 'Media' ? 'warn' : 'ok'}`}>{b.priority}</span>
          </div>
          <p className="ua-muted">{b.finding}</p>
          <p>{b.story}</p>
          <ul>
            {b.acceptanceCriteria.map((c) => <li key={c}>{c}</li>)}
          </ul>
        </li>
      ))}
    </ol>
  );
}
