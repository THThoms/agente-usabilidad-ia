import { useEffect, useState } from 'react';
import type { Api } from './api';
import type { Report } from './types';
import { Alert, formatDuration, Icon } from './ui';

/**
 * "Así se vería con las mejoras": la primera pantalla real junto a una maqueta generada por IA
 * que aplica las recomendaciones (cada cambio lleva la etiqueta "Mejora N").
 */
export default function Redesign({ report, api }: { report: Report; api: Api }) {
  const [meta, setMeta] = useState(report.redesign);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'despues' | 'antes'>('despues');
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!busy) return;
    setElapsed(0);
    const t = window.setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => window.clearInterval(t);
  }, [busy]);

  if (!report.recommendations?.length) return null;
  const before = api.screenshotUrl(report.id, 'desktop', report.screenshots?.desktop ? 1 : undefined);

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const updated = await api.generateRedesign(report.id);
      setMeta(updated.redesign);
      setView('despues');
    } catch (e: any) {
      setError(e.message || 'No se pudo generar la imagen.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="ua-redesign" aria-labelledby={`ua-redesign-${report.id}`}>
      <div className="ua-redesign-head">
        <div>
          <h4 id={`ua-redesign-${report.id}`}>Así se vería con las mejoras</h4>
          <p className="ua-muted">
            {meta
              ? <>Maqueta aproximada hecha por IA sobre la primera pantalla. La etiqueta verde <b>Mejora N</b> corresponde a la recomendación N.</>
              : 'Genere una imagen de la primera pantalla con las recomendaciones aplicadas.'}
          </p>
        </div>
        <button type="button" className="ua-btn ua-btn-ghost ua-btn-small" onClick={generate} disabled={busy}>
          <Icon name="refresh" size={15} /> {busy ? 'Generando…' : meta ? 'Generar otra versión' : 'Generar imagen'}
        </button>
      </div>
      {busy && (
        <div className="ua-redesign-busy" role="status">
          <div className="ua-progress-bar ua-indeterminate" aria-hidden="true"><div /></div>
          <span className="ua-muted">
            Dibujando la propuesta… {elapsed < 40 ? <>tiempo restante aprox.: <b>{formatDuration(40 - elapsed)}</b></> : 'terminando, unos segundos más'}
          </span>
        </div>
      )}
      {error && <Alert kind="error">{error}</Alert>}
      {meta && (
        <>
          <div className="ua-seg" role="group" aria-label="Comparar antes y después">
            <button type="button" aria-pressed={view === 'antes'} onClick={() => setView('antes')}>Antes</button>
            <button type="button" aria-pressed={view === 'despues'} onClick={() => setView('despues')}>Después</button>
          </div>
          <figure className="ua-redesign-fig">
            {view === 'despues'
              ? <img src={api.redesignUrl(report.id, meta.createdAt)} alt="Propuesta de la página con las mejoras recomendadas aplicadas" loading="lazy" />
              : <img src={before} alt="Primera pantalla actual de la página" loading="lazy" />}
            <figcaption className="ua-muted">
              {view === 'despues' ? `Propuesta generada con ${meta.model}. Es una referencia visual, no un diseño final.` : 'Página actual (escritorio, 1366 px).'}
            </figcaption>
          </figure>
        </>
      )}
    </section>
  );
}
