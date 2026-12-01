import type { EvaluationContext } from './context';
import type { EvaluationSummary, FlowStep, JobState, LoginCredentials, Report, StoredReport } from './types';

/** Cliente del backend del agente. */
export function createApi(apiBaseUrl: string) {
  const base = `${apiBaseUrl.replace(/\/$/, '')}/usability-agent/evaluations`;

  async function json<T>(res: Response): Promise<T> {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = Array.isArray(data.message) ? data.message.join(' ') : data.message;
      throw new Error(res.status === 429 ? 'Demasiadas evaluaciones seguidas. Espere un minuto e intente de nuevo.' : msg || `Error ${res.status}`);
    }
    return data as T;
  }

  return {
    /** Captura completa o, si se indica, la sección n (desde 1). */
    screenshotUrl: (id: string, device: 'desktop' | 'mobile', section?: number) =>
      `${base}/${id}/screenshot/${device}${section ? `/${section}` : ''}`,

    /** Las credenciales viajan solo en esta solicitud; el backend no las guarda. */
    start: (url: string, steps: FlowStep[], credentials?: LoginCredentials, context?: EvaluationContext) =>
      fetch(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, ...(steps.length ? { steps } : {}), ...(credentials ? { credentials } : {}), ...(context ? { context } : {}) }),
      }).then((r) => json<JobState>(r)),

    /** Imagen del rediseño; `version` evita que el navegador muestre una anterior guardada en caché. */
    redesignUrl: (id: string, version?: string) => `${base}/${id}/redesign${version ? `?v=${encodeURIComponent(version)}` : ''}`,

    /** Genera (o vuelve a generar) la imagen del rediseño. Tarda 1-3 minutos. */
    generateRedesign: (id: string) => fetch(`${base}/${id}/redesign`, { method: 'POST' }).then((r) => json<Report>(r)),

    /** Estado actual de una evaluación (sirve para retomarla después de recargar la página). */
    status: (id: string) => fetch(`${base}/${id}/status`).then((r) => json<JobState>(r)),

    /** Detiene una evaluación en cola o en curso. */
    cancel: (id: string) => fetch(`${base}/${id}/cancel`, { method: 'POST' }).then((r) => json<JobState>(r)),

    report: (id: string) => fetch(`${base}/${id}`).then((r) => json<StoredReport>(r)),

    /** Informe de una página (p. ej. una página de un recorrido). */
    pageReport: (id: string) => fetch(`${base}/${id}`).then((r) => json<Report>(r)),

    list: () => fetch(base).then((r) => json<EvaluationSummary[]>(r)),

    remove: async (id: string) => {
      const res = await fetch(`${base}/${id}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw new Error('No se pudo eliminar la evaluación.');
    },

    /**
     * Sigue el progreso por SSE. Si el navegador o un proxy corta la conexión,
     * cambia a consultar /status cada 2 s. Devuelve una función para dejar de escuchar.
     */
    watch(id: string, onState: (s: JobState) => void): () => void {
      let stopped = false;
      let timer: number | undefined;
      const finished = (s: JobState) => s.status === 'done' || s.status === 'error' || s.status === 'cancelled';

      const poll = async () => {
        if (stopped) return;
        try {
          const s = await fetch(`${base}/${id}/status`).then((r) => json<JobState>(r));
          onState(s);
          if (finished(s)) return;
        } catch {
          /* se reintenta */
        }
        timer = window.setTimeout(poll, 2000);
      };

      const es = new EventSource(`${base}/${id}/events`);
      es.onmessage = (e) => {
        const s = JSON.parse(e.data) as JobState;
        onState(s);
        if (finished(s)) es.close();
      };
      es.onerror = () => {
        es.close();
        if (!stopped) poll();
      };

      return () => {
        stopped = true;
        es.close();
        window.clearTimeout(timer);
      };
    },

    /** Descarga el Excel o el PDF con el nombre que envía el backend. */
    async download(id: string, kind: 'excel' | 'pdf') {
      const res = await fetch(`${base}/${id}/${kind}`);
      if (!res.ok) throw new Error(`No se pudo generar el ${kind === 'pdf' ? 'PDF' : 'Excel'}.`);
      const blob = await res.blob();
      const fallback = kind === 'pdf' ? 'Evaluacion_Usabilidad.pdf' : 'Evaluacion_Usabilidad.xlsx';
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? fallback;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      URL.revokeObjectURL(a.href);
    },
  };
}

export type Api = ReturnType<typeof createApi>;
