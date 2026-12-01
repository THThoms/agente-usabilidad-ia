import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { createApi } from './api';
import CompareView from './CompareView';
import { DEFAULT_CONTEXT, type EvaluationContext } from './context';
import ContextFields from './ContextFields';
import Tutorial, { tutorialSeen } from './Tutorial';
import { FLOW_EXAMPLES, flowToText, MAX_JOURNEY_PAGES, parseFlow } from './flow';
import HistoryView from './HistoryView';
import JourneyView from './JourneyView';
import ReportView from './ReportView';
import { isJourney, type FlowStep, type JobState, type LoginCredentials, type StoredReport } from './types';
import { Alert, formatDuration, Icon } from './ui';
import './UsabilityAgentPanel.css';

interface Props {
  /** URL base del backend NestJS, p. ej. import.meta.env.VITE_API_URL */
  apiBaseUrl: string;
}

type View = 'evaluar' | 'historial';

/** Fases que se muestran en el indicador de progreso según el porcentaje que envía el backend. */
function phases(job: JobState) {
  const list = job.kind === 'journey'
    ? [{ label: 'Recorrer y capturar', until: 36 }, { label: `Analizar ${job.pagesTotal} páginas`, until: 92 }, { label: 'Síntesis del recorrido', until: 100 }]
    : [
        { label: 'Capturar la página', until: 46 }, { label: 'Evaluación con IA', until: 76 },
        { label: 'Recomendaciones', until: 89 }, { label: 'Imagen con mejoras', until: 100 },
      ];
  return list.map((p, i) => {
    const from = i ? list[i - 1].until : 0;
    return { ...p, state: job.progress >= p.until ? 'done' : job.progress >= from ? 'active' : 'todo' };
  });
}

/**
 * Tiempo restante estimado (segundos). Al inicio se usa una duración típica (≈ 2,5 min por página);
 * a medida que avanza pesa más la velocidad real medida (tiempo transcurrido / porcentaje).
 */
export function estimateRemaining(job: Pick<JobState, 'kind' | 'pagesTotal' | 'progress'>, elapsedSec: number): number {
  const typical = job.kind === 'journey' ? 60 + 130 * job.pagesTotal : 150;
  const byTypical = Math.max(typical - elapsedSec, 20);
  const p = job.progress;
  if (p < 8 || elapsedSec < 10) return byTypical;
  const byRate = (elapsedSec * (100 - p)) / p;
  const w = Math.min(1, p / 60);
  return Math.max(5, Math.round(w * byRate + (1 - w) * byTypical));
}

/** Cronómetro de la evaluación en curso: transcurrido y restante estimado (sin saltos bruscos hacia arriba). */
function useEta(job: JobState | null) {
  const [now, setNow] = useState(() => Date.now());
  const shown = useRef<number | null>(null);
  const active = job?.status === 'running';
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [active]);
  if (!job || job.status !== 'running') {
    shown.current = null;
    return null;
  }
  // Se mide desde que el servidor empezó la evaluación: recargar la página no reinicia la cuenta
  const started = job.startedAt ? Date.parse(job.startedAt) : now;
  const elapsed = Math.max(0, (now - started) / 1000);
  let remaining = estimateRemaining(job, elapsed);
  // Evita que el número suba y baje: solo sube si la diferencia es grande
  if (shown.current !== null && remaining > shown.current && remaining < shown.current + 20) remaining = shown.current;
  shown.current = remaining;
  return { remaining };
}

/** Evaluación en curso guardada en el navegador para retomarla si se recarga la página. */
const JOB_KEY = 'ua-evaluacion-en-curso';
const saveJobId = (id: string | null) => {
  try {
    if (id) localStorage.setItem(JOB_KEY, id);
    else localStorage.removeItem(JOB_KEY);
  } catch {
    /* almacenamiento no disponible: solo se pierde la reconexión automática */
  }
};
const loadJobId = () => {
  try {
    return localStorage.getItem(JOB_KEY);
  } catch {
    return null;
  }
};

export default function UsabilityAgentPanel({ apiBaseUrl }: Props) {
  const api = useMemo(() => createApi(apiBaseUrl), [apiBaseUrl]);
  const [view, setView] = useState<View>('evaluar');

  // ---- Nueva evaluación
  const [url, setUrl] = useState('');
  const [flowOpen, setFlowOpen] = useState(false);
  const [flowText, setFlowText] = useState('');
  const [ctx, setCtx] = useState<EvaluationContext>(DEFAULT_CONTEXT);
  const [showTutorial, setShowTutorial] = useState(() => !tutorialSeen());
  // Inicio de sesión: solo en memoria del navegador hasta enviar; la contraseña se borra al enviar
  const [needsLogin, setNeedsLogin] = useState(false);
  const [loginUrl, setLoginUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [job, setJob] = useState<JobState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [result, setResult] = useState<StoredReport | null>(null);
  const stopWatching = useRef<() => void>(() => undefined);
  const urlInput = useRef<HTMLInputElement>(null);

  // ---- Historial
  const [refreshKey, setRefreshKey] = useState(0);
  const [opened, setOpened] = useState<StoredReport | null>(null);
  const [compare, setCompare] = useState<[StoredReport, StoredReport] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const flow = useMemo(() => parseFlow(flowText), [flowText]);
  const running = job?.status === 'queued' || job?.status === 'running';
  const loginIncomplete = needsLogin && (!username.trim() || !password);
  const eta = useEta(job);

  useEffect(() => () => stopWatching.current(), []);

  /** Sigue el progreso de una evaluación hasta que termina, falla o se detiene. */
  function follow(id: string) {
    saveJobId(id);
    stopWatching.current();
    stopWatching.current = api.watch(id, async (s) => {
      setJob(s);
      if (s.status === 'error') {
        saveJobId(null);
        setError(s.error || 'No se pudo completar la evaluación.');
      }
      if (s.status === 'cancelled') {
        saveJobId(null);
        setNotice('La evaluación se detuvo. No se guardó nada de lo avanzado.');
      }
      if (s.status === 'done') {
        saveJobId(null);
        try {
          setResult(await api.report(s.id));
          setRefreshKey((k) => k + 1);
        } catch (err: any) {
          setError(err.message);
        }
      }
    });
  }

  // Al recargar la página se retoma la evaluación que estaba en curso (sigue corriendo en el servidor)
  useEffect(() => {
    const id = loadJobId();
    if (!id) return;
    api.status(id)
      .then((s) => {
        setJob(s);
        setView('evaluar');
        if (s.status === 'queued' || s.status === 'running' || s.status === 'done') follow(id);
        else saveJobId(null);
      })
      .catch(() => saveJobId(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function stop() {
    if (!job || !window.confirm('¿Detener la evaluación? Se perderá lo avanzado.')) return;
    setStopping(true);
    try {
      setJob(await api.cancel(job.id));
    } catch (err: any) {
      setError(err.message);
    } finally {
      setStopping(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (flow.errors.length || loginIncomplete) return;
    setError(null);
    setNotice(null);
    setResult(null);
    const credentials: LoginCredentials | undefined = needsLogin
      ? { username: username.trim(), password, ...(loginUrl.trim() ? { loginUrl: loginUrl.trim() } : {}) }
      : undefined;
    setPassword(''); // no se deja la contraseña en pantalla ni en memoria del formulario
    try {
      const task = ctx.primaryTask?.trim();
      const context: EvaluationContext = { pageType: ctx.pageType, audience: ctx.audience, device: ctx.device, ...(task ? { primaryTask: task } : {}) };
      const started = await api.start(url.trim(), flow.steps, credentials, context);
      setJob(started);
      follow(started.id);
    } catch (err: any) {
      setError(err.message || 'No se pudo iniciar la evaluación.');
    }
  }

  function prefill(targetUrl: string, steps: FlowStep[], login?: { loginUrl?: string }, context?: EvaluationContext) {
    setUrl(targetUrl);
    setCtx(context ?? DEFAULT_CONTEXT);
    // Si se evaluó con sesión iniciada, se vuelve a pedir el usuario y la contraseña (no se guardaron)
    setNeedsLogin(!!login);
    setLoginUrl(login?.loginUrl ?? '');
    setUsername('');
    setPassword('');
    setFlowText(flowToText(steps));
    setFlowOpen(steps.length > 0);
    setView('evaluar');
    setOpened(null);
    setCompare(null);
    setTimeout(() => urlInput.current?.focus(), 0);
  }

  function applyExample(id: string) {
    const ex = FLOW_EXAMPLES.find((x) => x.id === id)!;
    setUrl(ex.url);
    setFlowText(ex.flow);
    setFlowOpen(true);
  }

  async function openFromHistory(id: string) {
    setHistoryError(null);
    try {
      setOpened(await api.report(id));
      setCompare(null);
    } catch (e: any) {
      setHistoryError(e.message);
    }
  }

  async function compareFromHistory(a: string, b: string) {
    setHistoryError(null);
    try {
      const [ra, rb] = await Promise.all([api.report(a), api.report(b)]);
      setCompare([ra, rb]);
      setOpened(null);
    } catch (e: any) {
      setHistoryError(e.message);
    }
  }

  const renderResult = (r: StoredReport) =>
    isJourney(r)
      ? <JourneyView key={r.id} journey={r} api={api} onReevaluate={(j) => prefill(j.url, j.flow, undefined, j.context)} />
      : <ReportView key={r.id} report={r} api={api} onReevaluate={(p) => prefill(p.url, p.flow, p.login, p.context)} />;

  const goTo = (v: View) => {
    setView(v);
    setOpened(null);
    setCompare(null);
  };

  return (
    <section className="ua-panel" aria-labelledby="ua-title">
      {showTutorial && <Tutorial onClose={() => setShowTutorial(false)} />}
      <header className="ua-side">
        <div className="ua-brand">
          <span className="ua-mark" aria-hidden="true">UX</span>
          <div>
            <h1 id="ua-title">Evaluación de usabilidad</h1>
            <p>Inspección automatizada</p>
          </div>
        </div>
        <nav className="ua-nav" aria-label="Secciones">
          <button type="button" aria-current={view === 'evaluar' ? 'page' : undefined} onClick={() => goTo('evaluar')}>
            <Icon name="play" size={16} /> Nueva evaluación
          </button>
          <button type="button" onClick={() => setShowTutorial(true)} title="Ver el tutorial de uso">
            <Icon name="info" size={16} /> Ayuda
          </button>
          <button type="button" aria-current={view === 'historial' ? 'page' : undefined} onClick={() => goTo('historial')}>
            <Icon name="history" size={16} /> Historial
          </button>
        </nav>
      </header>

      <main className="ua-main">
        {view === 'evaluar' && (
          <div className={`ua-eval${result || running ? ' has-result' : ''}`}>
            <div className="ua-eval-form">
              <form className="ua-card" onSubmit={onSubmit} noValidate>
                <label htmlFor="ua-url" className="ua-field-label">¿Qué página quiere evaluar?</label>
                <div className="ua-url-row">
                  <input
                    ref={urlInput}
                    id="ua-url"
                    className="ua-input"
                    type="url"
                    inputMode="url"
                    placeholder="https://www.ejemplo.com"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    required
                    aria-describedby="ua-url-help"
                    disabled={running}
                  />
                  <button type="submit" className="ua-btn ua-btn-primary" disabled={running || !url.trim() || flow.errors.length > 0 || loginIncomplete}>
                    {running ? 'Evaluando…' : 'Evaluar'}
                  </button>
                </div>
                <p id="ua-url-help" className="ua-help">
                  {flow.pages > 0
                    ? `Se evaluarán ${flow.pages} páginas del recorrido.`
                    : <>Pegue la dirección de una página pública. <button type="button" className="ua-link" onClick={() => applyExample('single')} disabled={running}>Probar con un ejemplo</button></>}
                </p>

                <ContextFields value={ctx} onChange={setCtx} disabled={running} />

                <label className="ua-check">
                  <input type="checkbox" checked={needsLogin} onChange={(e) => setNeedsLogin(e.target.checked)} disabled={running} />
                  <Icon name="lock" size={15} /> La página requiere iniciar sesión
                </label>
                {needsLogin && (
                  <fieldset className="ua-login" disabled={running}>
                    <legend className="ua-sr-only">Datos para iniciar sesión</legend>
                    <div className="ua-login-grid">
                      <label>
                        Usuario o correo
                        <input className="ua-input" type="text" name="ua-login-user" autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} required />
                      </label>
                      <label>
                        Contraseña
                        <input className="ua-input" type="password" name="ua-login-pass" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
                      </label>
                      <label className="ua-login-wide">
                        URL de inicio de sesión <span className="ua-muted">(opcional, si el login está en otra página)</span>
                        <input className="ua-input" type="url" inputMode="url" placeholder="https://www.ejemplo.com/login" value={loginUrl} onChange={(e) => setLoginUrl(e.target.value)} />
                      </label>
                    </div>
                    <p className="ua-help">
                      Se evaluará la pantalla de inicio de sesión, la página principal con la sesión iniciada y hasta 8 paneles de su menú (nunca se pulsa «Cerrar sesión» ni «Eliminar»). Puede tardar 15-25 minutos.
                      El usuario y la contraseña se usan una sola vez para entrar a la página y no se guardan en ningún lado. Las capturas de la sesión sí se envían a la IA:
                      use una cuenta de prueba.
                    </p>
                  </fieldset>
                )}

                <details className="ua-flow" open={flowOpen} onToggle={(e) => setFlowOpen((e.target as HTMLDetailsElement).open)}>
                  <summary>
                    Opciones avanzadas
                    {flow.steps.length > 0 && <span className="ua-badge ua-primary">{flow.steps.length} pasos</span>}
                    <span className="ua-chev"><Icon name="chevron" size={16} /></span>
                  </summary>
                  <div className="ua-flow-body">
                    <label htmlFor="ua-flow" className="ua-flow-label">Pasos antes de evaluar (uno por línea)</label>
                    <textarea
                      id="ua-flow"
                      className="ua-code"
                      value={flowText}
                      onChange={(e) => setFlowText(e.target.value)}
                      placeholder={'click text=Iniciar sesión\nfill #email | correo@prueba.com\npress Enter'}
                      spellCheck={false}
                      disabled={running}
                      aria-describedby="ua-flow-status ua-flow-help"
                      aria-invalid={flow.errors.length > 0}
                    />
                    <div id="ua-flow-status" aria-live="polite">
                      {flow.errors.length > 0 && <ul className="ua-flow-errors">{flow.errors.map((er) => <li key={er}>{er}</li>)}</ul>}
                    </div>
                    <p id="ua-flow-help" className="ua-muted">
                      Acciones: <code>click</code> <code>fill</code> <code>press</code> <code>wait</code> <code>goto</code>. Escriba <code>evaluar</code> en
                      cada página que quiera revisar (hasta {MAX_JOURNEY_PAGES}).{' '}
                      <button type="button" className="ua-link" onClick={() => applyExample('journey')} disabled={running}>Ver un ejemplo</button>
                    </p>
                  </div>
                </details>
              </form>
            </div>

            <div className="ua-eval-result" aria-live="polite">
              {running && job && (
                <section className="ua-card ua-progress-card" aria-label="Progreso de la evaluación">
                  <div className="ua-progress-head">
                    <span className="ua-spinner" aria-hidden="true" />
                    <div>
                      <strong>{job.kind === 'journey' ? `Evaluando recorrido de ${job.pagesTotal} páginas` : 'Evaluando la página'}</strong>
                      <p className="ua-progress-step">{job.step}</p>
                    </div>
                    <span className="ua-progress-pct">{job.progress} %</span>
                  </div>
                  <div className="ua-progress-bar" role="progressbar" aria-label="Progreso" aria-valuemin={0} aria-valuemax={100} aria-valuenow={job.progress}>
                    <div style={{ width: `${job.progress}%` }} />
                  </div>
                  <div className="ua-eta">
                    <span>
                      {eta
                        ? job.progress >= 97 ? 'Terminando…' : <>Tiempo restante aprox.: <b>{formatDuration(eta.remaining)}</b></>
                        : job.queuePosition ? `Esperando turno (posición ${job.queuePosition})…` : 'Preparando…'}
                    </span>
                    <button type="button" className="ua-btn ua-btn-ghost ua-btn-small" onClick={stop} disabled={stopping || job.step.startsWith('Deteniendo')}>
                      <Icon name="x" size={14} /> {stopping || job.step.startsWith('Deteniendo') ? 'Deteniendo…' : 'Detener'}
                    </button>
                  </div>
                  <ol className="ua-stepper">
                    {phases(job).map((p, i) => (
                      <li key={p.label} className={p.state}>
                        <span className="ua-step-dot">{p.state === 'done' ? <Icon name="check" size={13} /> : i + 1}</span>
                        {p.label}
                      </li>
                    ))}
                  </ol>
                </section>
              )}
              {error && <Alert kind="error">{error}</Alert>}
              {notice && !running && <Alert kind="warn">{notice}</Alert>}
              {result && !running && renderResult(result)}
            </div>
          </div>
        )}

        {view === 'historial' && (
          <div className="ua-stack">
            {historyError && <Alert kind="error">{historyError}</Alert>}
            {compare ? (
              <CompareView first={compare[0]} second={compare[1]} onBack={() => setCompare(null)} />
            ) : opened ? (
              <>
                <button type="button" className="ua-btn ua-btn-ghost ua-btn-small ua-back" onClick={() => setOpened(null)}>
                  <Icon name="back" size={16} /> Volver al historial
                </button>
                {renderResult(opened)}
              </>
            ) : (
              <HistoryView api={api} refreshKey={refreshKey} onOpen={openFromHistory} onCompare={compareFromHistory} />
            )}
          </div>
        )}
      </main>
    </section>
  );
}
