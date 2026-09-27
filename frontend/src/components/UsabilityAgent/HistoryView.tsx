import { useEffect, useState } from 'react';
import type { Api } from './api';
import { scoreClass, type EvaluationSummary } from './types';
import { Alert, formatDate, Icon } from './ui';

interface Props {
  api: Api;
  /** Cambia cuando termina una evaluación, para recargar la lista. */
  refreshKey: number;
  onOpen: (id: string) => void;
  onCompare: (a: string, b: string) => void;
}

export default function HistoryView({ api, refreshKey, onOpen, onCompare }: Props) {
  const [items, setItems] = useState<EvaluationSummary[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.list().then(setItems).catch((e) => setError(e.message));
  }, [api, refreshKey]);

  function toggle(id: string) {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s.slice(-1), id]));
  }

  async function remove(item: EvaluationSummary) {
    const what = item.kind === 'journey' ? `el recorrido de ${item.pagesCount} páginas` : `la evaluación de ${item.pageTitle || item.finalUrl}`;
    if (!window.confirm(`¿Eliminar ${what}? No se puede deshacer.`)) return;
    try {
      await api.remove(item.id);
      setItems((list) => list?.filter((x) => x.id !== item.id) ?? null);
      setSelected((s) => s.filter((x) => x !== item.id));
    } catch (e: any) {
      setError(e.message);
    }
  }

  return (
    <section className="ua-card" aria-labelledby="ua-history-title">
      <div className="ua-history-bar">
        <div>
          <h3 className="ua-card-title" id="ua-history-title" style={{ marginBottom: 2 }}><Icon name="history" /> Historial</h3>
          <p className="ua-muted">Seleccione dos evaluaciones para compararlas, por ejemplo antes y después de un sprint.</p>
        </div>
        <button type="button" className="ua-btn ua-btn-primary" disabled={selected.length !== 2} onClick={() => onCompare(selected[0], selected[1])}>
          <Icon name="compare" size={16} /> Comparar ({selected.length}/2)
        </button>
      </div>

      {error && <Alert kind="error">{error}</Alert>}
      {!items && !error && <p className="ua-muted">Cargando historial…</p>}
      {items && items.length === 0 && (
        <div className="ua-empty">
          <Icon name="history" size={40} />
          <p>Todavía no hay evaluaciones guardadas.</p>
        </div>
      )}
      {items && items.length > 0 && (
        <div className="ua-table-wrap">
          <table className="ua-table ua-history-table">
            <thead>
              <tr>
                <th scope="col"><span className="ua-sr-only">Seleccionar</span></th>
                <th scope="col">Evaluación</th>
                <th scope="col">Fecha</th>
                <th scope="col" className="ua-center">Global</th>
                <th scope="col" className="ua-center">Nielsen</th>
                <th scope="col" className="ua-center">Accesib.</th>
                <th scope="col"><span className="ua-sr-only">Acciones</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((it) => (
                <tr key={it.id} className={selected.includes(it.id) ? 'ua-row-selected' : undefined}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selected.includes(it.id)}
                      onChange={() => toggle(it.id)}
                      aria-label={`Seleccionar ${it.pageTitle || it.finalUrl} para comparar`}
                    />
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      {it.kind === 'journey'
                        ? <span className="ua-badge ua-accent"><Icon name="route" size={12} /> Recorrido · {it.pagesCount} págs.</span>
                        : null}
                      <strong>{it.kind === 'journey' ? it.pageTitle.replace(/^Recorrido: /, '') : it.pageTitle || '—'}</strong>
                    </div>
                    <div className="ua-muted ua-break">{it.kind === 'journey' ? it.url : it.finalUrl}</div>
                  </td>
                  <td className="ua-nowrap ua-muted">{formatDate(it.createdAt, true)}</td>
                  <td className="ua-center"><span className={`ua-badge ua-${scoreClass(it.scores.overall)}`}>{it.scores.overall} · {it.scores.level}</span></td>
                  <td className="ua-center">{it.scores.nielsen ?? 'N/A'}</td>
                  <td className="ua-center">{it.scores.accessibility}</td>
                  <td className="ua-nowrap">
                    <button type="button" className="ua-btn ua-btn-ghost ua-btn-small" onClick={() => onOpen(it.id)}>Abrir</button>{' '}
                    <button type="button" className="ua-btn ua-btn-ghost ua-btn-small ua-btn-danger" onClick={() => remove(it)} aria-label={`Eliminar ${it.pageTitle || it.finalUrl}`}>
                      <Icon name="trash" size={15} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
