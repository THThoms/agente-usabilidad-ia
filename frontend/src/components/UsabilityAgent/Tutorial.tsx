import { useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from './ui';

const STEPS: { icon: IconName; title: string; text: string }[] = [
  {
    icon: 'logo',
    title: 'Bienvenido',
    text: 'Esta herramienta revisa la usabilidad de una página web: heurísticas de Nielsen, leyes de la Gestalt, ISO 9241-210, accesibilidad (WCAG) y velocidad. Al final entrega un informe con recomendaciones y una imagen de cómo se vería con las mejoras.',
  },
  {
    icon: 'globe',
    title: '1. Pegue la dirección',
    text: 'Escriba o pegue la URL de la página que quiere evaluar, por ejemplo https://www.mitienda.com.',
  },
  {
    icon: 'list',
    title: '2. Diga para quién es',
    text: 'Elija el tipo de página (tienda, juegos, empresarial…), el usuario objetivo y su tarea principal. La evaluación se ajusta a ese usuario y agrega criterios propios de ese tipo de página.',
  },
  {
    icon: 'lock',
    title: '3. ¿Tiene inicio de sesión?',
    text: 'Si la página pide usuario y contraseña, marque «La página requiere iniciar sesión». Se usan una sola vez y no se guardan. Se evalúa el login, la página principal y hasta 8 paneles del menú. Use una cuenta de prueba.',
  },
  {
    icon: 'gauge',
    title: '4. Espere el resultado',
    text: 'Verá el avance y el tiempo restante aproximado. Puede detener la evaluación cuando quiera, y si recarga la página el proceso continúa.',
  },
  {
    icon: 'file',
    title: '5. Revise y descargue',
    text: 'Revise el resumen, las recomendaciones con su imagen «antes / después» y cada criterio con su evidencia. Descargue el Excel o el PDF, y compare evaluaciones desde el Historial.',
  },
];

const SEEN_KEY = 'ua-tutorial-visto';

export function tutorialSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

/** Mini tutorial de ingreso: aparece la primera vez y se puede volver a abrir desde la barra superior. */
export default function Tutorial({ onClose }: { onClose: () => void }) {
  const [i, setI] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);
  const step = STEPS[i];
  const last = i === STEPS.length - 1;

  const close = () => {
    try {
      localStorage.setItem(SEEN_KEY, '1');
    } catch {
      /* sin almacenamiento: se volverá a mostrar la próxima vez */
    }
    onClose();
  };

  useEffect(() => {
    dialog.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight') setI((v) => Math.min(v + 1, STEPS.length - 1));
      if (e.key === 'ArrowLeft') setI((v) => Math.max(v - 1, 0));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="ua-modal-backdrop" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="ua-modal" role="dialog" aria-modal="true" aria-labelledby="ua-tut-title" tabIndex={-1} ref={dialog}>
        <button type="button" className="ua-modal-close" onClick={close} aria-label="Cerrar tutorial"><Icon name="x" size={18} /></button>
        <div className="ua-tut-icon" aria-hidden="true"><Icon name={step.icon} size={28} /></div>
        <h2 id="ua-tut-title">{step.title}</h2>
        <p>{step.text}</p>
        <div className="ua-tut-dots" aria-label={`Paso ${i + 1} de ${STEPS.length}`}>
          {STEPS.map((s, k) => (
            <button key={s.title} type="button" className={k === i ? 'active' : ''} onClick={() => setI(k)} aria-label={`Ir al paso ${k + 1}`} aria-current={k === i ? 'step' : undefined} />
          ))}
        </div>
        <div className="ua-tut-actions">
          <button type="button" className="ua-btn ua-btn-ghost ua-btn-small" onClick={close}>Saltar</button>
          <div>
            {i > 0 && <button type="button" className="ua-btn ua-btn-ghost ua-btn-small" onClick={() => setI(i - 1)}>Anterior</button>}
            <button type="button" className="ua-btn ua-btn-primary ua-btn-small" onClick={() => (last ? close() : setI(i + 1))}>
              {last ? 'Empezar' : 'Siguiente'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
