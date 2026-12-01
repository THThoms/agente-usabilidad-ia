import { useState } from 'react';
import type { Api } from './api';
import {
  IMPACT_ES, resultClass, vitalClass, type CriterionEvaluation, type PerformanceMetrics, type Report,
} from './types';
import { contextLabel, pageTypeLabel } from './context';
import Recommendations from './Recommendations';
import Redesign from './Redesign';
import ScreenshotGallery from './ScreenshotGallery';
import { Alert, formatDate, Icon, ScoreRing, SectionScores, Warnings, type IconName } from './ui';

type Tab = 'resumen' | 'mejoras' | 'tipo' | 'nielsen' | 'gestalt' | 'iso' | 'wcag' | 'backlog' | 'capturas';

interface Props {
  report: Report;
  api: Api;
  onReevaluate?: (r: Report) => void;
  /** Cuando la página es parte de un recorrido: vuelve a la vista del recorrido. */
  onBack?: () => void;
  backLabel?: string;
}

export default function ReportView({ report, api, onReevaluate, onBack, backLabel = 'Volver' }: Props) {
  const [tab, setTab] = useState<Tab>('resumen');
  const problems = (items: CriterionEvaluation[]) => items.filter((c) => c.result === 'No cumple' || c.result === 'Cumple parcialmente').length;
  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: 'resumen', label: 'Resumen' },
    { id: 'mejoras', label: 'Recomendaciones', count: report.recommendations?.length },
    ...(report.context && report.contextChecks?.length
      ? [{ id: 'tipo' as Tab, label: pageTypeLabel(report.context.pageType), count: problems(report.contextChecks) }]
      : []),
    { id: 'nielsen', label: 'Nielsen', count: problems(report.nielsen) },
    { id: 'gestalt', label: 'Gestalt', count: problems(report.gestalt) },
    { id: 'iso', label: 'ISO 9241-210', count: problems(report.iso) },
    { id: 'wcag', label: 'Accesibilidad', count: report.accessibility.violations.length },
    { id: 'backlog', label: 'Backlog HU', count: report.backlog.length },
    { id: 'capturas', label: 'Capturas', count: report.screenshots ? report.screenshots.desktop + report.screenshots.mobile : undefined },
  ];
  const doubtful = [...report.nielsen, ...report.gestalt, ...report.iso].filter((c) => c.consistent === false).length;

  return (
    <div className="ua-stack">
      {onBack && (
        <button type="button" className="ua-btn ua-btn-ghost ua-btn-small ua-back" onClick={onBack}>
          <Icon name="back" size={16} /> {backLabel}
        </button>
      )}

      <section className="ua-card" aria-labelledby={`ua-report-${report.id}`}>
        <div className="ua-report-hero">
          <ScoreRing value={report.scores.overall} caption={report.scores.level} size={136} />
          <div>
            {report.journey && (
              <div className="ua-eyebrow"><Icon name="route" size={14} /> Página {report.journey.index + 1} del recorrido · {report.journey.label}</div>
            )}
            <h3 id={`ua-report-${report.id}`}>{report.pageTitle || report.finalUrl}</h3>
            <a className="ua-url" href={report.finalUrl} target="_blank" rel="noreferrer">{report.finalUrl}</a>
            <div className="ua-meta">
              <span>{formatDate(report.createdAt)}</span>
              <span>Modelo: {report.aiUsed ? report.model : 'sin IA'}</span>
              {report.consistency.runs > 1 && <span>{report.consistency.runs} corridas · {report.consistency.agreementPct ?? '—'} % de coincidencia</span>}
              <span>Carga {(report.loadTimeMs / 1000).toFixed(1)} s</span>
              {report.login && <span><Icon name="lock" size={13} /> Con sesión iniciada</span>}
              {report.context && <span title="Tipo de página y usuario objetivo"><Icon name="info" size={13} /> {contextLabel(report.context)}</span>}
              {report.flow.length > 0 && !report.journey && <span><Icon name="code" size={13} /> Flujo de {report.flow.length} pasos</span>}
            </div>
            <ExportActions id={report.id} api={api}>
              {onReevaluate && (
                <button type="button" className="ua-btn ua-btn-ghost" onClick={() => onReevaluate(report)}>
                  <Icon name="refresh" size={16} /> Evaluar de nuevo
                </button>
              )}
            </ExportActions>
          </div>
        </div>

        <SectionScores scores={report.scores} />
        <div style={{ marginTop: 14 }}>
          {doubtful > 0 && (
            <Alert kind="warn">
              {doubtful} criterio(s) marcados como <strong>IA no concluyente</strong>: las corridas de la IA no coincidieron. Revíselos en sus pestañas.
            </Alert>
          )}
          <Warnings items={report.warnings.filter((w) => !w.startsWith('La IA coincidió'))} />
        </div>

        <div className="ua-tabs" role="tablist" aria-label="Secciones del informe">
          {tabs.map((t) => (
            <button
              key={t.id}
              role="tab"
              id={`ua-tab-${report.id}-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls={`ua-tabpanel-${report.id}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
              {t.count !== undefined && <span className="ua-count" aria-label={`${t.count} hallazgos`}>{t.count}</span>}
            </button>
          ))}
        </div>

        <div role="tabpanel" id={`ua-tabpanel-${report.id}`} aria-labelledby={`ua-tab-${report.id}-${tab}`} className="ua-tabpanel">
          {tab === 'resumen' && <Summary report={report} api={api} onSeeAll={() => setTab('mejoras')} />}
          {tab === 'mejoras' && (
            <>
              <p className="ua-muted" style={{ marginTop: 0 }}>Ordenadas por impacto y esfuerzo: empiece por las marcadas como «Mejora rápida».</p>
              <Redesign report={report} api={api} />
              <Recommendations items={report.recommendations} />
            </>
          )}
          {tab === 'tipo' && report.context && report.contextChecks && (
            <>
              <p className="ua-muted" style={{ marginTop: 0 }}>
                Criterios propios de una página de tipo <strong>{pageTypeLabel(report.context.pageType)}</strong>
                {report.context.primaryTask ? <> para la tarea «{report.context.primaryTask}»</> : null}.
                Puntaje: <strong>{report.contextScore ?? 'N/A'}/100</strong>. No cambia la nota global, para que se puedan comparar evaluaciones con distinto contexto.
              </p>
              <CriteriaTable items={report.contextChecks} />
            </>
          )}
          {tab === 'nielsen' && <CriteriaTable items={report.nielsen} />}
          {tab === 'gestalt' && <CriteriaTable items={report.gestalt} />}
          {tab === 'iso' && <CriteriaTable items={report.iso} showRequired />}
          {tab === 'wcag' && <Accessibility report={report} />}
          {tab === 'backlog' && <Backlog items={report.backlog} />}
          {tab === 'capturas' && <ScreenshotGallery report={report} api={api} />}
        </div>
      </section>
    </div>
  );
}

/* ---------- Descargas ---------- */

export function ExportActions({ id, api, children }: { id: string; api: Api; children?: React.ReactNode }) {
  const [busy, setBusy] = useState<'excel' | 'pdf' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function download(kind: 'excel' | 'pdf') {
    setBusy(kind);
    setError(null);
    try {
      await api.download(id, kind);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <div className="ua-actions">
        <button type="button" className="ua-btn ua-btn-primary" onClick={() => download('excel')} disabled={!!busy}>
          <Icon name="download" size={16} /> {busy === 'excel' ? 'Generando…' : 'Excel'}
        </button>
        <button type="button" className="ua-btn ua-btn-secondary" onClick={() => download('pdf')} disabled={!!busy}>
          <Icon name="file" size={16} /> {busy === 'pdf' ? 'Generando…' : 'PDF'}
        </button>
        {children}
      </div>
      {error && <Alert kind="error">{error}</Alert>}
    </>
  );
}

/* ---------- Pestañas ---------- */

export function Vitals({ p }: { p: PerformanceMetrics }) {
  const vitals = [
    { label: 'LCP', value: p.lcpMs === null ? '—' : `${(p.lcpMs / 1000).toFixed(2)} s`, rating: p.ratings.lcp, hint: 'Contenido principal · bueno ≤ 2,5 s' },
    { label: 'CLS', value: p.cls ?? '—', rating: p.ratings.cls, hint: 'Estabilidad visual · bueno ≤ 0,1' },
    { label: 'FCP', value: p.fcpMs === null ? '—' : `${(p.fcpMs / 1000).toFixed(2)} s`, rating: p.ratings.fcp, hint: 'Primer contenido · bueno ≤ 1,8 s' },
    { label: 'TTFB', value: p.ttfbMs === null ? '—' : `${p.ttfbMs} ms`, rating: p.ratings.ttfb, hint: 'Respuesta del servidor · bueno ≤ 800 ms' },
  ];
  return (
    <div className="ua-vitals">
      {vitals.map((v) => (
        <div key={v.label} className={`ua-vital ua-${vitalClass(v.rating)}`}>
          <span className="ua-vital-label">{v.label}</span>
          <span className="ua-vital-value">{v.value}</span>
          <span className={`ua-badge ua-${vitalClass(v.rating)}`}>{v.rating}</span>
          <span className="ua-vital-hint">{v.hint}</span>
        </div>
      ))}
    </div>
  );
}

function Summary({ report, api, onSeeAll }: { report: Report; api: Api; onSeeAll: () => void }) {
  const p = report.performance;
  return (
    <div>
      <h4 className="ua-section-title" style={{ marginTop: 0 }}><Icon name="file" /> Resumen ejecutivo</h4>
      <p className="ua-summary-text">{report.executiveSummary}</p>

      {!!report.recommendations?.length && (
        <>
          <h4 className="ua-section-title"><Icon name="check" /> Principales recomendaciones</h4>
          <Recommendations items={report.recommendations} limit={3} />
          {report.recommendations.length > 3 && (
            <button type="button" className="ua-link" style={{ marginTop: 10 }} onClick={onSeeAll}>
              Ver las {report.recommendations.length} recomendaciones
            </button>
          )}
        </>
      )}

      <h4 className="ua-section-title"><Icon name="gauge" /> Rendimiento (Core Web Vitals)</h4>
      <Vitals p={p} />
      <p className="ua-muted">{p.requests} solicitudes · {p.transferKb} KB transferidos.</p>

      <h4 className="ua-section-title"><Icon name="list" /> Matriz de usability test</h4>
      <ul className="ua-matrix">
        {report.courseMatrix.map((m) => (
          <li key={m.id}>
            <div className="ua-matrix-head">
              <span>{m.name}</span>
              <span className="ua-pips" role="img" aria-label={`${m.score || 0} de 5`}>
                {[1, 2, 3, 4, 5].map((i) => <i key={i} className={i <= m.score ? 'on' : ''} />)}
              </span>
            </div>
            <p>{m.justification}</p>
          </li>
        ))}
      </ul>

      <h4 className="ua-section-title"><Icon name="image" /> Capturas analizadas</h4>
      <p className="ua-muted" style={{ marginTop: 0 }}>
        {report.screenshots
          ? `${report.screenshots.desktop} secciones de escritorio y ${report.screenshots.mobile} pantallas de móvil, en alta resolución: véalas en la pestaña Capturas.`
          : 'Vea la captura completa en la pestaña Capturas.'}
      </p>
      <div className="ua-shot-strip">
        <img src={api.screenshotUrl(report.id, 'desktop', report.screenshots ? 1 : undefined)} alt={`Primera pantalla de escritorio de ${report.finalUrl}`} loading="lazy" />
        <img src={api.screenshotUrl(report.id, 'mobile', report.screenshots ? 1 : undefined)} alt={`Primera pantalla de móvil de ${report.finalUrl}`} loading="lazy" />
      </div>
    </div>
  );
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
            <th scope="col" className="ua-center">Sev.</th>
            <th scope="col">Evidencia</th>
            <th scope="col">Recomendación</th>
          </tr>
        </thead>
        <tbody>
          {items.map((c) => (
            <tr key={c.id} className={c.consistent === false ? 'ua-row-doubt' : undefined}>
              <th scope="row">{c.id}</th>
              <td>{c.name}</td>
              <td>
                <span className={`ua-badge ua-${resultClass(c.result)}`}>{c.result}</span>
                {c.consistent === false && <div className="ua-doubt">IA no concluyente</div>}
              </td>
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

function Check({ state, icon, children }: { state: 'ok' | 'warn' | 'bad' | 'info'; icon: IconName; children: React.ReactNode }) {
  return <li className={state}><Icon name={icon} size={18} /><div>{children}</div></li>;
}

function Accessibility({ report }: { report: Report }) {
  const a = report.accessibility;
  const k = a.keyboard;
  return (
    <>
      <p style={{ marginTop: 0 }}>
        Puntaje <strong>{a.score}/100</strong> (axe-core {a.axeScore}{k ? ` · teclado ${k.score}` : ''}) · {a.passesCount} reglas aprobadas · {a.violations.length} reglas incumplidas.
      </p>

      <h4 className="ua-section-title"><Icon name="keyboard" /> Navegación con teclado</h4>
      {k ? (
        <ul className="ua-checks">
          <Check state={k.withoutVisibleFocus ? 'bad' : 'ok'} icon={k.withoutVisibleFocus ? 'x' : 'check'}>
            <strong>Foco visible (WCAG 2.4.7):</strong>{' '}
            {k.withoutVisibleFocus
              ? `${k.withoutVisibleFocus} de ${k.tabStops} elementos sin indicador de foco (ej.: ${k.examplesWithoutFocus.join('; ')}).`
              : `los ${k.tabStops} elementos recorridos muestran el foco.`}
          </Check>
          <Check state={k.trapDetected ? 'bad' : 'ok'} icon={k.trapDetected ? 'x' : 'check'}>
            <strong>Trampas de foco (WCAG 2.1.2):</strong> {k.trapDetected ? `el foco queda atrapado en ${k.trapElement}.` : 'no se detectaron.'}
          </Check>
          <Check state={k.firstIsSkipLink ? 'ok' : 'warn'} icon={k.firstIsSkipLink ? 'check' : 'alert'}>
            <strong>Saltar al contenido (WCAG 2.4.1):</strong> {k.firstIsSkipLink ? 'el primer Tab lleva al enlace para saltar al contenido.' : 'no hay enlace para saltar al contenido.'}
          </Check>
          <Check state="info" icon="info">
            <strong>Recorrido:</strong> {k.tabStops} paradas de Tab de {k.focusableCount} elementos enfocables
            {k.completedCycle ? ' (se recorrió toda la página).' : ' (se probó hasta el límite de 60).'}
          </Check>
        </ul>
      ) : (
        <p className="ua-muted">No se pudo ejecutar la prueba de teclado.</p>
      )}

      <h4 className="ua-section-title"><Icon name="list" /> Reglas WCAG incumplidas (axe-core)</h4>
      {a.violations.length === 0 ? (
        <p className="ua-muted">No se detectaron incumplimientos automáticos.</p>
      ) : (
        <div className="ua-table-wrap">
          <table className="ua-table">
            <thead>
              <tr>
                <th scope="col">Regla</th>
                <th scope="col">Impacto</th>
                <th scope="col">WCAG</th>
                <th scope="col">Problema</th>
                <th scope="col" className="ua-center">Elementos</th>
              </tr>
            </thead>
            <tbody>
              {a.violations.map((v) => (
                <tr key={v.ruleId}>
                  <th scope="row"><a href={v.helpUrl} target="_blank" rel="noreferrer">{v.ruleId}</a></th>
                  <td><span className={`ua-badge ua-${v.impact === 'critical' || v.impact === 'serious' ? 'bad' : 'warn'}`}>{IMPACT_ES[v.impact ?? ''] ?? '—'}</span></td>
                  <td>{v.wcag.join(', ')}</td>
                  <td>{v.help}</td>
                  <td className="ua-center">{v.nodesCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function Backlog({ items }: { items: Report['backlog'] }) {
  if (!items.length) return <p className="ua-muted">No hay historias de usuario sugeridas.</p>;
  return (
    <ol className="ua-backlog">
      {items.map((b) => (
        <li key={b.code} className={b.priority.toLowerCase()}>
          <div className="ua-backlog-head">
            <code>{b.code}</code>
            <span className={`ua-badge ua-${b.priority === 'Alta' ? 'bad' : b.priority === 'Media' ? 'warn' : 'ok'}`}>Prioridad {b.priority.toLowerCase()}</span>
            <span className="ua-muted">Severidad {b.severity}</span>
          </div>
          <p className="ua-muted">{b.finding}</p>
          <p className="ua-story">{b.story}</p>
          <ul>
            {b.acceptanceCriteria.map((c) => <li key={c}>{c}</li>)}
          </ul>
        </li>
      ))}
    </ol>
  );
}
