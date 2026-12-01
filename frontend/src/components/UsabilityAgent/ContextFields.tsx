import { AUDIENCE_OPTIONS, DEVICE_OPTIONS, PAGE_TYPES, type EvaluationContext } from './context';

interface Props {
  value: EvaluationContext;
  onChange: (c: EvaluationContext) => void;
  disabled?: boolean;
}

/**
 * "¿Para quién es la página?": tipo de página, usuario objetivo, dispositivo y tarea principal.
 * La IA evalúa pensando en ese usuario y agrega criterios propios del tipo de página.
 */
export default function ContextFields({ value, onChange, disabled }: Props) {
  const set = (patch: Partial<EvaluationContext>) => onChange({ ...value, ...patch });
  return (
    <fieldset className="ua-context" disabled={disabled}>
      <legend className="ua-field-label">¿Qué tipo de página es?</legend>
      <div className="ua-types" role="radiogroup" aria-label="Tipo de página">
        {PAGE_TYPES.map((t) => (
          <label key={t.id} className={`ua-type${value.pageType === t.id ? ' selected' : ''}`}>
            <input type="radio" name="ua-page-type" value={t.id} checked={value.pageType === t.id} onChange={() => set({ pageType: t.id })} />
            <span className="ua-type-name">{t.label}</span>
            <span className="ua-type-hint">{t.hint}</span>
          </label>
        ))}
      </div>
      <div className="ua-context-grid">
        <label>
          Usuario objetivo
          <select className="ua-input" value={value.audience} onChange={(e) => set({ audience: e.target.value as EvaluationContext['audience'] })}>
            {AUDIENCE_OPTIONS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
        </label>
        <label>
          Dispositivo principal
          <select className="ua-input" value={value.device} onChange={(e) => set({ device: e.target.value as EvaluationContext['device'] })}>
            {DEVICE_OPTIONS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
        </label>
        <label className="ua-context-wide">
          <span>Tarea principal del usuario <span className="ua-muted">(opcional)</span></span>
          <input
            className="ua-input"
            type="text"
            maxLength={200}
            placeholder="Ej.: comprar un producto, registrar una orden de trabajo, empezar una partida"
            value={value.primaryTask ?? ''}
            onChange={(e) => set({ primaryTask: e.target.value })}
          />
        </label>
      </div>
    </fieldset>
  );
}
