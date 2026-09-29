import { useEffect, useRef, useState } from 'react';
import type { Api } from './api';
import type { Report } from './types';
import { Icon } from './ui';

type Device = 'desktop' | 'mobile';

interface Shot {
  src: string;
  label: string;
  alt: string;
}

/**
 * Capturas separadas por pantalla: escritorio (secciones de 900 px a 2x) y móvil (una pantalla por imagen).
 * Clic en una captura para verla a tamaño completo; ← → para pasar de una a otra y Esc para cerrar.
 * Los informes anteriores (sin secciones) muestran la captura completa sin recortar.
 */
export default function ScreenshotGallery({ report, api }: { report: Report; api: Api }) {
  const [device, setDevice] = useState<Device>('desktop');
  const [open, setOpen] = useState<number | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const build = (d: Device): Shot[] => {
    const count = report.screenshots?.[d] ?? 0;
    const name = d === 'desktop' ? 'escritorio' : 'móvil';
    if (!count) return [{ src: api.screenshotUrl(report.id, d), label: 'Página completa', alt: `Captura completa de ${name} de ${report.finalUrl}` }];
    const unit = d === 'desktop' ? 'Sección' : 'Pantalla';
    return Array.from({ length: count }, (_, i) => ({
      src: api.screenshotUrl(report.id, d, i + 1),
      label: `${unit} ${i + 1} de ${count}`,
      alt: `Captura de ${name}, ${unit.toLowerCase()} ${i + 1} de ${count}, de ${report.finalUrl}`,
    }));
  };
  const shots = { desktop: build('desktop'), mobile: build('mobile') };
  const list = shots[device];
  const legacy = !report.screenshots;

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open !== null && !d.open) d.showModal();
    if (open === null && d.open) d.close();
  }, [open]);

  function onKey(e: React.KeyboardEvent) {
    if (open === null) return;
    if (e.key === 'ArrowRight') setOpen((i) => Math.min(list.length - 1, (i ?? 0) + 1));
    if (e.key === 'ArrowLeft') setOpen((i) => Math.max(0, (i ?? 0) - 1));
  }

  return (
    <div>
      <div className="ua-gallery-bar">
        <div className="ua-segmented" role="group" aria-label="Dispositivo">
          {(['desktop', 'mobile'] as const).map((d) => (
            <button key={d} type="button" aria-pressed={device === d} onClick={() => setDevice(d)}>
              <Icon name={d === 'desktop' ? 'monitor' : 'phone'} size={15} />
              {d === 'desktop' ? 'Escritorio' : 'Móvil'}
              <span className="ua-count">{shots[d].length}</span>
            </button>
          ))}
        </div>
        <p className="ua-muted">
          {device === 'desktop' ? '1366 px de ancho' : '390 px de ancho (iPhone)'} · clic en una captura para verla a tamaño completo
        </p>
      </div>

      {legacy && (
        <p className="ua-muted">Esta evaluación se hizo antes de guardar las capturas por secciones: se muestra la página completa.</p>
      )}

      <div className={device === 'desktop' ? 'ua-gallery-desktop' : 'ua-gallery-mobile'}>
        {list.map((s, i) => (
          <figure key={s.src} className="ua-shot">
            <figcaption>{s.label}</figcaption>
            <button type="button" className="ua-shot-button" onClick={() => setOpen(i)} aria-label={`Ampliar: ${s.alt}`}>
              <img src={s.src} alt={s.alt} loading="lazy" />
            </button>
          </figure>
        ))}
      </div>

      <dialog ref={dialog} className="ua-lightbox" onClose={() => setOpen(null)} onKeyDown={onKey} aria-label="Captura a tamaño completo">
        {open !== null && list[open] && (
          <>
            <div className="ua-lightbox-bar">
              <strong>{device === 'desktop' ? 'Escritorio' : 'Móvil'} · {list[open].label}</strong>
              <span className="ua-muted">← → para cambiar · Esc para cerrar</span>
              <button type="button" className="ua-btn ua-btn-ghost ua-btn-small" onClick={() => setOpen(Math.max(0, open - 1))} disabled={open === 0} aria-label="Anterior">
                <Icon name="back" size={16} />
              </button>
              <button
                type="button"
                className="ua-btn ua-btn-ghost ua-btn-small ua-flip"
                onClick={() => setOpen(Math.min(list.length - 1, open + 1))}
                disabled={open === list.length - 1}
                aria-label="Siguiente"
              >
                <Icon name="back" size={16} />
              </button>
              <a className="ua-btn ua-btn-ghost ua-btn-small" href={list[open].src} target="_blank" rel="noreferrer">Abrir original</a>
              <button type="button" className="ua-btn ua-btn-primary ua-btn-small" onClick={() => setOpen(null)} autoFocus>
                <Icon name="x" size={16} /> Cerrar
              </button>
            </div>
            <div className={`ua-lightbox-body ${device}`}>
              <img src={list[open].src} alt={list[open].alt} />
            </div>
          </>
        )}
      </dialog>
    </div>
  );
}
