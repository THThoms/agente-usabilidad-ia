import type { ReactNode } from 'react';
import { scoreClass, SECTIONS, type Scores } from './types';

/* ---------- Iconos (SVG en línea, heredan el color del texto) ---------- */

const PATHS = {
  logo: 'M11 4a7 7 0 1 0 4.2 12.6l4.1 4.1 1.4-1.4-4.1-4.1A7 7 0 0 0 11 4Zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10Zm-.8 2.2-.9 2.1-2.1.9 2.1.9.9 2.1.9-2.1 2.1-.9-2.1-.9-.9-2.1Z',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm6.9 8h-3a14 14 0 0 0-1.2-5.3A7 7 0 0 1 18.9 11ZM12 5.1c.9 1.2 1.7 3.3 1.9 5.9h-3.8c.2-2.6 1-4.7 1.9-5.9ZM9.3 5.7A14 14 0 0 0 8.1 11h-3a7 7 0 0 1 4.2-5.3ZM5.1 13h3a14 14 0 0 0 1.2 5.3A7 7 0 0 1 5.1 13Zm6.9 5.9c-.9-1.2-1.7-3.3-1.9-5.9h3.8c-.2 2.6-1 4.7-1.9 5.9Zm2.7-.6a14 14 0 0 0 1.2-5.3h3a7 7 0 0 1-4.2 5.3Z',
  play: 'M8 5.5v13a1 1 0 0 0 1.5.9l10.4-6.5a1 1 0 0 0 0-1.8L9.5 4.6A1 1 0 0 0 8 5.5Z',
  download: 'M12 3a1 1 0 0 1 1 1v8.6l2.3-2.3 1.4 1.4-4.7 4.7-4.7-4.7 1.4-1.4 2.3 2.3V4a1 1 0 0 1 1-1ZM5 18h14v2H5v-2Z',
  file: 'M7 3h7l5 5v12a1 1 0 0 1-1 1H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm6 1.5V9h4.5L13 4.5ZM8 13h8v1.6H8V13Zm0 3.2h8v1.6H8v-1.6Z',
  refresh: 'M12 5a7 7 0 0 1 6.3 4H15v2h6V5h-2v2.3A9 9 0 1 0 21 12h-2a7 7 0 1 1-7-7Z',
  history: 'M12 3a9 9 0 1 1-8.5 12h2.1A7 7 0 1 0 6.3 7.8L8.5 10H3V4.5l1.9 1.9A9 9 0 0 1 12 3Zm-1 4h2v4.6l3.2 1.9-1 1.7L11 12.8V7Z',
  route: 'M6 3a3 3 0 0 1 1 5.8V13a3 3 0 0 0 3 3h4.2a3 3 0 1 1 0 2H10a5 5 0 0 1-5-5V8.8A3 3 0 0 1 6 3Zm0 2a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm11 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2ZM16 3l5 3.5L16 10V7.5h-4v-2h4V3Z',
  check: 'M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6L20.1 8.4 18.7 7 9.5 16.2Z',
  alert: 'M12 3 1.8 20.5h20.4L12 3Zm-1 6h2v5.5h-2V9Zm0 7.5h2v2h-2v-2Z',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-1 5h2v2h-2V8Zm0 4h2v5h-2v-5Z',
  x: 'M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4 17.6 5 12 10.6 6.4 5Z',
  compare: 'M10 3h2v18h-2v-2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5V3Zm0 4H5v10h5V7Zm4-2h5a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-5v-2h5V7h-5V5Z',
  trash: 'M9 3h6l1 1h4v2H4V4h4l1-1Zm-3 5h12l-1 12a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L6 8Zm4 2v9h1.6v-9H10Zm2.4 0v9H14v-9h-1.6Z',
  back: 'M10.8 5.4 4.2 12l6.6 6.6 1.4-1.4L8 13h12v-2H8l4.2-4.2-1.4-1.4Z',
  chevron: 'M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6 1.4-1.4Z',
  code: 'm8.6 6.6-5.4 5.4 5.4 5.4L10 16l-4-4 4-4-1.4-1.4Zm6.8 0L14 8l4 4-4 4 1.4 1.4 5.4-5.4-5.4-5.4Z',
  sparkles: 'M10 2.5 11.6 7l4.4 1.6-4.4 1.6L10 14.7 8.4 10.2 4 8.6 8.4 7 10 2.5Zm7 9 .9 2.6 2.6.9-2.6.9L17 18.5l-.9-2.6-2.6-.9 2.6-.9.9-2.6ZM6 15l.7 1.8 1.8.7-1.8.7L6 20l-.7-1.8-1.8-.7 1.8-.7L6 15Z',
  gauge: 'M12 4a9 9 0 0 0-9 9 8.9 8.9 0 0 0 1.7 5.3l1.6-1.2A7 7 0 1 1 19 13a6.9 6.9 0 0 1-1.3 4.1l1.6 1.2A9 9 0 0 0 12 4Zm4.2 4.4-4.9 3.7a1.5 1.5 0 1 0 1.9 1.9l3-5.6Z',
  keyboard: 'M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Zm1 2v8h16V8H4Zm2 1.5h2v2H6v-2Zm3 0h2v2H9v-2Zm3 0h2v2h-2v-2Zm3 0h3v2h-3v-2ZM7 13h10v1.6H7V13Z',
  monitor: 'M3 4h18a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-7v2h3v2H7v-2h3v-2H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm1 2v9h16V6H4Z',
  phone: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm0 2v14h8V4H8Zm3 15h2v1.5h-2V19Z',
  image: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm1 2v9.6l3.5-3.5 3 3 4.5-4.5 3 3V6H5Zm4 1.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z',
  lock: 'M12 2a5 5 0 0 1 5 5v3h1a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V11a1 1 0 0 1 1-1h1V7a5 5 0 0 1 5-5Zm0 2a3 3 0 0 0-3 3v3h6V7a3 3 0 0 0-3-3Zm-5 8v8h10v-8H7Zm4 2h2v4h-2v-4Z',
  list: 'M4 5h2v2H4V5Zm4 0h12v2H8V5ZM4 11h2v2H4v-2Zm4 0h12v2H8v-2Zm-4 6h2v2H4v-2Zm4 0h12v2H8v-2Z',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}

/* ---------- Medidor circular ---------- */

export function ScoreRing({ value, size = 128, stroke = 11, caption }: { value: number | null; size?: number; stroke?: number; caption?: ReactNode }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = value === null ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div
      className={`ua-ring ua-${scoreClass(value)}`}
      style={{ width: size, height: size, fontSize: size / 8 }}
      role="img"
      aria-label={value === null ? 'Sin puntaje' : `Puntaje ${value} de 100`}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle className="ua-ring-track" cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} />
        <circle
          className="ua-ring-value"
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct / 100)}
        />
      </svg>
      <div className="ua-ring-label" aria-hidden="true">
        <b>{value ?? '—'}</b>
        {caption && <span>{caption}</span>}
      </div>
    </div>
  );
}

/* ---------- Puntaje por sección con barra ---------- */

const WEIGHTS: Record<string, number> = { nielsen: 35, gestalt: 20, iso: 10, accessibility: 25, courseMatrix: 10 };

export function SectionScores({ scores }: { scores: Scores }) {
  return (
    <div className="ua-sections">
      {SECTIONS.map((s) => {
        const v = scores[s.key];
        return (
          <div key={s.key} className="ua-section">
            <div className="ua-section-head">
              <span>{s.label} <small>· {WEIGHTS[s.key]} %</small></span>
              <b className={`ua-${scoreClass(v)}`}>{v ?? 'N/A'}</b>
            </div>
            <div className={`ua-meter ua-${scoreClass(v)}`} aria-hidden="true">
              <div style={{ width: `${v ?? 0}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function Alert({ kind, children }: { kind: 'warn' | 'error'; children: ReactNode }) {
  return (
    <div className={`ua-alert ua-alert-${kind}`} role={kind === 'error' ? 'alert' : undefined}>
      <Icon name={kind === 'error' ? 'x' : 'alert'} size={16} />
      <div>{children}</div>
    </div>
  );
}

/** Avisos: si son muchos se agrupan en un desplegable para no tapar el informe. */
export function Warnings({ items }: { items: string[] }) {
  if (!items.length) return null;
  if (items.length <= 2) return <>{items.map((w) => <Alert key={w} kind="warn">{w}</Alert>)}</>;
  return (
    <details className="ua-warnings">
      <summary>{items.length} advertencias de la evaluación</summary>
      {items.map((w) => <Alert key={w} kind="warn">{w}</Alert>)}
    </details>
  );
}

export function formatDate(iso: string, short = false) {
  return new Date(iso).toLocaleString('es-EC', short ? { dateStyle: 'short', timeStyle: 'short' } : { dateStyle: 'long', timeStyle: 'short' });
}

/** 95 → "1 min 35 s". */
export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return m ? `${m} min${s % 60 ? ` ${s % 60} s` : ''}` : `${s} s`;
}
