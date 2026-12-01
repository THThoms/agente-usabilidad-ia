import { useEffect, useRef, useState } from 'react';
import type { Api } from './api';
import Recommendations from './Recommendations';
import ReportView, { Backlog, ExportActions } from './ReportView';
import { scoreClass, SECTIONS, type JourneyReport, type Report } from './types';
import { Alert, formatDate, Icon, ScoreRing, SectionScores, Warnings } from './ui';

interface Props {
  journey: JourneyReport;
  api: Api;
  onReevaluate: (flowOwner: { url: string; flow: JourneyReport['flow']; context?: JourneyReport['context'] }) => void;
}

/** Informe de un recorrido: mapa de páginas, mapa de calor por sección, síntesis y backlog; clic en una página para ver su detalle. */
export default function JourneyView({ journey, api, onReevaluate }: Props) {
  const [page, setPage] = useState<Report | null>(null);
  const [loading, setLoading] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const multi = journey.pages.length > 1;

  useEffect(() => {
    top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [page]);

  async function openPage(i: number) {
    setLoading(i);
    setError(null);
    try {
      setPage(await api.pageReport(journey.pages[i].reportId));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(null);
    }
  }

  if (page) {
    return (
      <div ref={top}>
        <ReportView report={page} api={api} onBack={() => setPage(null)} backLabel="Volver al recorrido" />
      </div>
    );
  }

  return (
    <div className="ua-stack" ref={top}>
      <section className="ua-card" aria-labelledby={`ua-journey-${journey.id}`}>
        <div className="ua-report-hero">
          <ScoreRing value={journey.scores.overall} caption={journey.scores.level} size={136} />
          <div>
            <div className="ua-eyebrow"><Icon name="route" size={14} /> Recorrido de {journey.pages.length} páginas</div>
            <h3 id={`ua-journey-${journey.id}`}>{journey.pages.map((p) => p.label).join(' → ')}</h3>
            <a className="ua-url" href={journey.url} target="_blank" rel="noreferrer">{journey.url}</a>
            <div className="ua-meta">
              <span>{formatDate(journey.createdAt)}</span>
              <span>Modelo: {journey.aiUsed ? journey.model : 'sin IA'}</span>
              {journey.consistency.runs > 1 && <span>{journey.consistency.runs} corridas · {journey.consistency.agreementPct ?? '—'} % de coincidencia</span>}
              <span><Icon name="code" size={13} /> {journey.flow.length} pasos</span>
            </div>
            <ExportActions id={journey.id} api={api}>
              <button type="button" className="ua-btn ua-btn-ghost" onClick={() => onReevaluate({ url: journey.url, flow: journey.flow, context: journey.context })}>
                <Icon name="refresh" size={16} /> Evaluar de nuevo
              </button>
            </ExportActions>
          </div>
        </div>
        <p className="ua-muted" style={{ margin: '14px 0 0' }}>Puntaje del recorrido = promedio de las páginas en cada sección, con los mismos pesos que una página.</p>
        <SectionScores scores={journey.scores} />
        <div style={{ marginTop: 14 }}>
          <Warnings items={journey.warnings} />
        </div>
      </section>

      <section className="ua-card" aria-labelledby="ua-journey-map-title">
        <h4 className="ua-card-title" id="ua-journey-map-title"><Icon name="route" /> Páginas del recorrido</h4>
        <p className="ua-muted" style={{ marginTop: -6 }}>Seleccione una página para ver su evaluación completa (Nielsen, Gestalt, ISO, accesibilidad y backlog).</p>
        {error && <Alert kind="error">{error}</Alert>}
        <ol className="ua-journey-map" style={{ listStyle: 'none', margin: 0 }}>
          {journey.pages.map((p, i) => {
            const weak = multi && i === journey.weakestPage;
            return (
              <li key={p.reportId} className="ua-journey-step">
                <button type="button" className={`ua-journey-node${weak ? ' weak' : ''}`} onClick={() => openPage(i)} disabled={loading !== null}>
                  <ScoreRing value={p.scores.overall} size={64} stroke={7} />
                  <span>
                    <span className="ua-step-num">PASO {i + 1}</span>
                    <strong>{p.label}</strong>
                    <span className="ua-muted" title={p.finalUrl}>{p.finalUrl.replace(/^https?:\/\//, '')}</span>
                    {weak && <span className="ua-badge ua-bad" style={{ marginTop: 6 }}><Icon name="alert" size={12} /> Paso más débil</span>}
                    {loading === i && <span className="ua-muted">Abriendo…</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>

        <div className="ua-table-wrap" style={{ marginTop: 14 }}>
          <table className="ua-table ua-heat">
            <caption className="ua-sr-only">Puntaje por sección en cada página del recorrido</caption>
            <thead>
              <tr>
                <th scope="col">Sección</th>
                {journey.pages.map((p, i) => <th key={p.reportId} scope="col" className="ua-center">P{i + 1} · {p.label}</th>)}
                <th scope="col" className="ua-center">Recorrido</th>
              </tr>
            </thead>
            <tbody>
              <tr className="ua-row-strong">
                <th scope="row">Global</th>
                {journey.pages.map((p) => <td key={p.reportId} className={`ua-heat-cell ua-${scoreClass(p.scores.overall)}`}>{p.scores.overall}</td>)}
                <td className={`ua-heat-cell ua-${scoreClass(journey.scores.overall)}`}>{journey.scores.overall}</td>
              </tr>
              {SECTIONS.map((s) => (
                <tr key={s.key}>
                  <th scope="row">{s.label}</th>
                  {journey.pages.map((p) => <td key={p.reportId} className={`ua-heat-cell ua-${scoreClass(p.scores[s.key])}`}>{p.scores[s.key] ?? 'N/A'}</td>)}
                  <td className={`ua-heat-cell ua-${scoreClass(journey.scores[s.key])}`}>{journey.scores[s.key] ?? 'N/A'}</td>
                </tr>
              ))}
              <tr>
                <th scope="row">LCP</th>
                {journey.pages.map((p) => <td key={p.reportId} className="ua-center">{p.performance.lcpMs === null ? '—' : `${(p.performance.lcpMs / 1000).toFixed(2)} s`}</td>)}
                <td />
              </tr>
              <tr>
                <th scope="row">Problemas</th>
                {journey.pages.map((p) => <td key={p.reportId} className="ua-center">{p.problems} + {p.wcagViolations} WCAG</td>)}
                <td />
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="ua-card">
        <h4 className="ua-card-title"><Icon name="file" /> Resumen ejecutivo del recorrido</h4>
        <p className="ua-summary-text">{journey.executiveSummary}</p>
      </section>

      <section className="ua-card">
        <h4 className="ua-card-title"><Icon name="check" /> Recomendaciones para mejorar el recorrido</h4>
        <Recommendations items={journey.recommendations} />
      </section>

      <section className="ua-card">
        <h4 className="ua-card-title"><Icon name="list" /> Backlog del recorrido</h4>
        <p className="ua-muted" style={{ marginTop: -6 }}>Historias de todas las páginas; los criterios de origen llevan la página (P1, P2…).</p>
        <Backlog items={journey.backlog} />
      </section>
    </div>
  );
}
