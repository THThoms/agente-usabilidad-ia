# Agente IA de evaluación de usabilidad

Módulo para el **Usability Test Dashboard** (NestJS + React). Recibe la URL de una página pública, la evalúa con:

- **10 heurísticas de Jakob Nielsen** (con severidad 0-4)
- **Leyes de la Gestalt** (proximidad, similitud, región común, continuidad, cierre, figura-fondo, simetría, pregnancia)
- **ISO 9241-210:2019** (principios del diseño centrado en el usuario)
- **WCAG 2.2 A/AA** (análisis automático con axe-core)
- **Matriz de usability test del curso** (claridad, facilidad de aprendizaje, eficiencia, eficacia, prevención de errores, satisfacción)

y genera el **Excel ya lleno** con puntajes, evidencias, recomendaciones y un **backlog de historias de usuario** (hallazgo → HU → sprint).

## Cómo funciona

```
URL ─► Playwright (Chromium): capturas escritorio + móvil, resumen del DOM
     ─► axe-core: incumplimientos WCAG (en español)
     ─► Gemini (2 consultas en paralelo, con las capturas):
          1) Nielsen + ISO 9241-210 + matriz del curso
          2) Gestalt (análisis visual)
     ─► Backend valida la respuesta y calcula los puntajes (la IA NO pone la nota)
     ─► Gemini (3.ª consulta): resumen ejecutivo + historias de usuario
     ─► Excel (exceljs)
```

Se usa **Gemini** porque es multimodal: ve las capturas de pantalla, que es indispensable para evaluar Gestalt. DeepSeek solo recibe texto y tendría que deducir el diseño leyendo HTML.

## Estructura

```
backend/src/usability-agent/
├── usability-agent.module.ts        ← importar en AppModule
├── usability-agent.controller.ts    ← endpoints REST
├── dto/evaluate-url.dto.ts
├── domain/
│   ├── criteria.ts                  ← catálogo de criterios (editable)
│   ├── prompts.ts                   ← prompts del agente
│   └── report.types.ts
└── services/
    ├── page-crawler.service.ts      ← Playwright + axe-core
    ├── gemini.service.ts            ← cliente REST de Gemini (JSON estricto, reintentos)
    ├── usability-agent.service.ts   ← orquestador + puntajes
    └── excel-report.service.ts      ← genera el .xlsx
backend/.env.example
frontend/src/components/UsabilityAgent/
├── UsabilityAgentPanel.tsx
└── UsabilityAgentPanel.css
ejemplo/Evaluacion_Usabilidad_EJEMPLO.xlsx   ← ejemplo del formato (respuestas de IA simuladas)
```

## Instalación en el backend (NestJS)

1. Copiar la carpeta `backend/src/usability-agent` dentro de `src/` del backend.
2. Instalar dependencias:

   ```bash
   npm i playwright axe-core exceljs class-validator class-transformer
   npx playwright install chromium
   ```

   En Linux/Docker instalar además las librerías del sistema: `npx playwright install --with-deps chromium`.

3. Importar el módulo en `app.module.ts`:

   ```ts
   import { UsabilityAgentModule } from './usability-agent/usability-agent.module';

   @Module({ imports: [/* ...lo que ya tienen... */, UsabilityAgentModule] })
   export class AppModule {}
   ```

4. Variables de entorno (ver `.env.example`). Mínimo:

   ```
   GEMINI_API_KEY=tu_api_key
   ```

   La API key se obtiene gratis en https://aistudio.google.com/apikey. Si el proyecto ya usa `@nestjs/config` o `dotenv`, basta con agregarla al `.env`.

5. Verificar que CORS esté habilitado en `main.ts` (`app.enableCors()`), como ya lo tienen para el frontend.

### Endpoints

| Método | Ruta | Descripción |
|---|---|---|
| POST | `/usability-agent/evaluations` | Body `{ "url": "https://..." }`. Ejecuta la evaluación y devuelve el informe JSON (30 s – 2 min). |
| GET | `/usability-agent/evaluations` | Lista las evaluaciones en memoria. |
| GET | `/usability-agent/evaluations/:id` | Informe JSON. |
| GET | `/usability-agent/evaluations/:id/excel` | Descarga el Excel. |
| GET | `/usability-agent/evaluations/:id/screenshot/desktop` o `/mobile` | Capturas usadas. |

Las evaluaciones se guardan **en memoria** (últimas 50). Si quieren persistirlas en su base de datos, guarden el objeto `EvaluationReport` que devuelve `UsabilityAgentService.evaluate()`.

## Instalación en el frontend (React)

1. Copiar `frontend/src/components/UsabilityAgent` a `src/components/`.
2. Usarlo en una página/ruta:

   ```tsx
   import UsabilityAgentPanel from './components/UsabilityAgent/UsabilityAgentPanel';

   <UsabilityAgentPanel apiBaseUrl={import.meta.env.VITE_API_URL} />
   ```

   (Con Create React App: `process.env.REACT_APP_API_URL`.)

No depende de ninguna librería de UI: solo React y su propio CSS con prefijo `ua-` para no chocar con sus estilos.

## El Excel generado

| Hoja | Contenido |
|---|---|
| Resumen | Datos de la evaluación, puntaje por sección y global, hallazgos por severidad, resumen ejecutivo |
| Nielsen | H1–H10: resultado, severidad, evidencia, ubicación, recomendación |
| Gestalt | G1–G8 con el mismo formato |
| ISO 9241-210 | §5.2–§5.7; los principios de proceso (§5.3, 5.4, 5.5, 5.7) quedan "No verificable" con la evidencia que el equipo debe adjuntar |
| Accesibilidad WCAG | Reglas incumplidas de axe-core, criterio WCAG, elementos afectados, guía |
| Matriz Usabilidad | 6 dimensiones del curso, puntaje 1-5 y justificación |
| Backlog HU | Historias de usuario con criterios de aceptación, prioridad, estado y sprint |
| Capturas | Capturas de escritorio y móvil analizadas |
| Metodología | Escalas, fórmulas y limitaciones |

**Es editable:** Resultado y Severidad tienen listas desplegables y los puntajes del Resumen son fórmulas. Si el equipo no está de acuerdo con la IA en algún criterio, lo cambia y la nota se recalcula sola.

**Puntaje global** = Nielsen 35 % + Accesibilidad 25 % + Gestalt 20 % + ISO 10 % + Matriz 10 %.
Cumple = 100, Cumple parcialmente = 50, No cumple = 0, No verificable no cuenta.
Niveles: ≥85 Excelente, ≥70 Bueno, ≥50 Regular, <50 Deficiente. Los pesos se cambian en `usability-agent.service.ts` y `excel-report.service.ts` (constante `WEIGHTS`).

## Variables de entorno

| Variable | Por defecto | Uso |
|---|---|---|
| `GEMINI_API_KEY` | — | Obligatoria para la parte de IA. Sin ella solo corre axe-core. |
| `GEMINI_MODEL` | `gemini-3.5-flash` | Modelo de Gemini con visión. |
| `GEMINI_TIMEOUT_MS` | `120000` | Tiempo máximo por consulta. |
| `USABILITY_NAV_TIMEOUT_MS` | `45000` | Tiempo máximo para cargar la página. |
| `USABILITY_ALLOW_PRIVATE_URLS` | `false` | `true` permite `localhost`/IPs privadas (útil para evaluar su propio sistema en desarrollo). |
| `PLAYWRIGHT_CHROMIUM_PATH` | — | Ruta a un Chromium propio (opcional). |

## Limitaciones (para mencionarlas en la sustentación)

- Evalúa una sola página pública por ejecución; no inicia sesión ni recorre flujos.
- Es una **inspección experta automatizada**: complementa, no reemplaza, las pruebas con usuarios reales. La matriz del curso es una estimación.
- axe-core detecta aproximadamente 30-40 % de los problemas de accesibilidad; el resto requiere revisión manual (teclado, lector de pantalla).
- La IA puede equivocarse. Por eso cada criterio lleva evidencia concreta y el Excel es editable.
