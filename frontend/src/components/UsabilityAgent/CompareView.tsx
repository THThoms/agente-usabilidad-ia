import { isJourney, resultClass, SECTIONS, type Report, type Result, type StoredReport } from './types';
import { Alert, formatDate, Icon } from './ui';

const POINTS: Record<Result, number | null> = { 'Cumple': 100, 'Cumple parcialmente': 50, 'No cumple': 0, 'No verificable': null };

function Delta({ a, b, invert = false, unit = '' }: { a: number | null | undefined; b: number | null | undefined; invert?: boolean; unit?: string }) {
  if (a === null || b === null || a === undefined || b === undefined) return <span className="ua-muted">—</span>;
  const d = Math.round((b - a) * 1000) / 1000;
  if (d === 0) return <span className="ua-delta ua-muted">=</span>;
  const better = invert ? d < 0 : d > 0;
  return (
    <span className={`ua-delta ${better ? 'ua-delta-up' : 'ua-delta-down'}`}>
      {d > 0 ? '▲ +' : '▼ '}{d}{unit} <span className="ua-sr-only">{better ? '(mejora)' : '(empeora)'}</span>
    </span>
  );
}

const title = (r: StoredReport) => (isJourney(r) ? `Recorrido: ${r.pages.map((p) => p.label).join(' → ')}` : r.pageTitle || r.finalUrl);
const where = (r: StoredReport) => (isJourney(r) ? r.url : r.finalUrl);

/** Compara dos evaluaciones: la más antigua es "antes" y la más reciente "después". */
export default function CompareView({ first, second, onBack }: { first: StoredReport; second: StoredReport; onBack: () => void }) {
  const [a, b] = new Date(first.createdAt) <= new Date(second.createdAt) ? [first, second] : [second, first];
  const bothPages = !isJourney(a) && !isJourney(b);
  const bothJourneys = isJourney(a) && isJourney(b);

  return (
    <div className="ua-stack">
      <button type="button" className="ua-btn ua-btn-ghost ua-btn-small ua-back" onClick={onBack}>
        <Icon name="back" size={16} /> Volver al historial
      </button>

      <section className="ua-card">
        <div className="ua-eyebrow"><Icon name="compare" size={14} /> Comparación</div>
        <h3 style={{ margin: '0 0 12px', fontSize: '1.3rem' }}>Antes y después</h3>
        <div className="ua-compare-cols">
          <div><span className="ua-muted">Antes · {formatDate(a.createdAt, true)}</span><h5>{title(a)}</h5><span className="ua-muted ua-break">{where(a)}</span></div>
          <div><span className="ua-muted">Después · {formatDate(b.createdAt, true)}</span><h5>{title(b)}</h5><span className="ua-muted ua-break">{where(b)}</span></div>
        </div>
        {where(a) !== where(b) && <Alert kind="warn">Las evaluaciones son de páginas distintas; la comparación es solo orientativa.</Alert>}
        {!bothPages && !bothJourneys && <Alert kind="warn">Se compara una página con un recorrido: solo se comparan los puntajes generales.</Alert>}

        <h4 className="ua-section-title">Puntajes</h4>
        <div className="ua-table-wrap">
          <table className="ua-table">
            <thead><tr><th scope="col">Sección</th><th scope="col" className="ua-center">Antes</th><th scope="col" className="ua-center">Después</th><th scope="col" className="ua-center">Cambio</th></tr></thead>
            <tbody>
              <tr className="ua-row-strong">
                <th scope="row">Global</th><td className="ua-center">{a.scores.overall} ({a.scores.level})</td><td className="ua-center">{b.scores.overall} ({b.scores.level})</td>
                <td className="ua-center"><Delta a={a.scores.overall} b={b.scores.overall} /></td>
              </tr>
              {SECTIONS.map((s) => (
                <tr key={s.key}>
                  <th scope="row">{s.label}</th><td className="ua-center">{a.scores[s.key] ?? 'N/A'}</td><td className="ua-center">{b.scores[s.key] ?? 'N/A'}</td>
                  <td className="ua-center"><Delta a={a.scores[s.key]} b={b.scores[s.key]} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {bothJourneys && <JourneyPages a={a} b={b} />}
        {bothPages && <PageDetails a={a} b={b} />}
      </section>
    </div>
  );
}

function JourneyPages({ a, b }: { a: Extract<StoredReport, { kind: 'journey' }>; b: Extract<StoredReport, { kind: 'journey' }> }) {
  const n = Math.max(a.pages.length, b.pages.length);
  return (
    <>
      <h4 className="ua-section-title">Puntaje global por página</h4>
      <div className="ua-table-wrap">
        <table className="ua-table">
          <thead><tr><th scope="col">Paso</th><th scope="col" className="ua-center">Antes</th><th scope="col" className="ua-center">Después</th><th scope="col" className="ua-center">Cambio</th></tr></thead>
          <tbody>
            {Array.from({ length: n }, (_, i) => {
              const pa = a.pages[i];
              const pb = b.pages[i];
              return (
                <tr key={i}>
                  <th scope="row">P{i + 1} · {pb?.label ?? pa?.label}</th>
                  <td className="ua-center">{pa?.scores.overall ?? '—'}</td>
                  <td className="ua-center">{pb?.scores.overall ?? '—'}</td>
                  <td className="ua-center"><Delta a={pa?.scores.overall} b={pb?.scores.overall} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="ua-muted">Para ver qué criterios cambiaron en una página, compare esa página por separado abriéndola desde cada recorrido.</p>
    </>
  );
}

function PageDetails({ a, b }: { a: Report; b: Report }) {
  const criteriaA = new Map([...a.nielsen, ...a.gestalt, ...a.iso].map((c) => [c.id, c]));
  const changes = [...b.nielsen, ...b.gestalt, ...b.iso]
    .map((cb) => ({ cb, ca: criteriaA.get(cb.id) }))
    .filter(({ ca, cb }) => ca && ca.result !== cb.result);
  const rulesA = new Set(a.accessibility.violations.map((v) => v.ruleId));
  const rulesB = new Set(b.accessibility.violations.map((v) => v.ruleId));
  const fixed = a.accessibility.violations.filter((v) => !rulesB.has(v.ruleId));
  const added = b.accessibility.violations.filter((v) => !rulesA.has(v.ruleId));
  const vitals = [
    { label: 'LCP (ms)', a: a.performance.lcpMs, b: b.performance.lcpMs, unit: ' ms' },
    { label: 'CLS', a: a.performance.cls, b: b.performance.cls, unit: '' },
    { label: 'FCP (ms)', a: a.performance.fcpMs, b: b.performance.fcpMs, unit: ' ms' },
    { label: 'TTFB (ms)', a: a.performance.ttfbMs, b: b.performance.ttfbMs, unit: ' ms' },
    { label: 'Teclado', a: a.accessibility.keyboard?.score ?? null, b: b.accessibility.keyboard?.score ?? null, unit: '', higherIsBetter: true },
  ];

  return (
    <>
      <h4 className="ua-section-title">Criterios que cambiaron de resultado ({changes.length})</h4>
      {changes.length === 0 ? (
        <p className="ua-muted">Ningún criterio de Nielsen, Gestalt o ISO cambió de resultado.</p>
      ) : (
        <div className="ua-table-wrap">
          <table className="ua-table">
            <thead><tr><th scope="col">Cód.</th><th scope="col">Criterio</th><th scope="col">Antes</th><th scope="col">Después</th><th scope="col">Evidencia actual</th></tr></thead>
            <tbody>
              {changes.map(({ ca, cb }) => {
                const pa = POINTS[ca!.result];
                const pb = POINTS[cb.result];
                return (
                  <tr key={cb.id}>
                    <th scope="row">{cb.id}</th>
                    <td>{cb.name}</td>
                    <td><span className={`ua-badge ua-${resultClass(ca!.result)}`}>{ca!.result}</span></td>
                    <td>
                      <span className={`ua-badge ua-${resultClass(cb.result)}`}>{cb.result}</span>{' '}
                      {pa !== null && pb !== null && <span className={pb > pa ? 'ua-delta-up' : 'ua-delta-down'}>{pb > pa ? '▲' : '▼'}</span>}
                    </td>
                    <td>{cb.evidence}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <h4 className="ua-section-title">Accesibilidad WCAG</h4>
      <div className="ua-compare-cols">
        <div>
          <h5 className="ua-delta-up">Corregidas ({fixed.length})</h5>
          {fixed.length ? <ul>{fixed.map((v) => <li key={v.ruleId}><code>{v.ruleId}</code> — {v.help}</li>)}</ul> : <p className="ua-muted">Ninguna.</p>}
        </div>
        <div>
          <h5 className="ua-delta-down">Nuevas ({added.length})</h5>
          {added.length ? <ul>{added.map((v) => <li key={v.ruleId}><code>{v.ruleId}</code> — {v.help}</li>)}</ul> : <p className="ua-muted">Ninguna.</p>}
        </div>
      </div>

      <h4 className="ua-section-title">Rendimiento y teclado</h4>
      <div className="ua-table-wrap">
        <table className="ua-table">
          <thead><tr><th scope="col">Métrica</th><th scope="col" className="ua-center">Antes</th><th scope="col" className="ua-center">Después</th><th scope="col" className="ua-center">Cambio</th></tr></thead>
          <tbody>
            {vitals.map((v) => (
              <tr key={v.label}>
                <th scope="row">{v.label}</th><td className="ua-center">{v.a ?? '—'}</td><td className="ua-center">{v.b ?? '—'}</td>
                <td className="ua-center"><Delta a={v.a} b={v.b} invert={!v.higherIsBetter} unit={v.unit} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
