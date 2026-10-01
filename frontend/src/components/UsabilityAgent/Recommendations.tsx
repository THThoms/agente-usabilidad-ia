import type { ImprovementRecommendation } from './types';

/** Mejora rápida: impacto alto o medio con poco esfuerzo (misma regla que el backend). */
export function isQuickWin(r: Pick<ImprovementRecommendation, 'impact' | 'effort'>) {
  return r.effort === 'Bajo' && r.impact !== 'Bajo';
}

const impactClass = (v: string) => (v === 'Alto' ? 'bad' : v === 'Medio' ? 'warn' : 'ok');

/** Plan de mejora: cada recomendación con el problema, los pasos, el impacto y el esfuerzo. */
export default function Recommendations({ items, limit }: { items?: ImprovementRecommendation[]; limit?: number }) {
  if (!items?.length) {
    return <p className="ua-muted">No hay recomendaciones para esta evaluación.</p>;
  }
  const list = limit ? items.slice(0, limit) : items;
  return (
    <ol className="ua-recs">
      {list.map((r, i) => (
        <li key={`${r.title}-${i}`} className={isQuickWin(r) ? 'quick' : undefined}>
          <div className="ua-rec-head">
            <span className="ua-rec-num">{i + 1}</span>
            <strong>{r.title}</strong>
          </div>
          <div className="ua-rec-tags">
            {isQuickWin(r) && <span className="ua-badge ua-ok">Mejora rápida</span>}
            <span className={`ua-badge ua-${impactClass(r.impact)}`}>Impacto {r.impact.toLowerCase()}</span>
            <span className="ua-badge ua-na">Esfuerzo {r.effort.toLowerCase()}</span>
            <span className="ua-muted">{r.area}</span>
          </div>
          {r.problem && <p className="ua-rec-problem">{r.problem}</p>}
          <ul className="ua-rec-actions">
            {r.actions.map((a) => <li key={a}>{a}</li>)}
          </ul>
        </li>
      ))}
    </ol>
  );
}
