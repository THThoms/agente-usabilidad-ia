# Agente IA de evaluación de usabilidad

Módulo para el **Usability Test Dashboard** (NestJS + React). Recibe la URL de una página, opcionalmente ejecuta un flujo (iniciar sesión, buscar, abrir el carrito…) y evalúa la página resultante, o **cada página de un recorrido completo** (hasta 5), con:

- **10 heurísticas de Jakob Nielsen** (con severidad 0-4)
- **Leyes de la Gestalt** (proximidad, similitud, región común, continuidad, cierre, figura-fondo, simetría, pregnancia)
- **ISO 9241-210:2019** (principios del diseño centrado en el usuario)
- **WCAG 2.2 A/AA**: análisis automático con axe-core **y prueba de navegación con teclado** (foco visible, trampas de foco, enlace para saltar al contenido)
- **Core Web Vitals** (LCP, CLS, FCP, TTFB)
- **Matriz de usability test del curso** (claridad, facilidad de aprendizaje, eficiencia, eficacia, prevención de errores, satisfacción)

y genera el **Excel ya lleno** y un **informe PDF**, con puntajes, evidencias, **recomendaciones priorizadas**, una **imagen de la página con las mejoras aplicadas** (antes / después) y un **backlog de historias de usuario** (hallazgo → HU → sprint). Las evaluaciones quedan guardadas en un **historial** y se pueden **comparar** (antes / después de un sprint).

**Contexto de la evaluación:** antes de evaluar se elige el **tipo de página** (tienda, juegos, empresarial, educativa, noticias, entretenimiento, institucional, trámites, banca, salud o general), el **usuario objetivo** (niños, jóvenes, adultos mayores, profesionales, personas con discapacidad…), el dispositivo principal y la tarea principal. La IA ajusta la severidad y las recomendaciones a ese usuario y evalúa **4-5 criterios propios del tipo de página**, que se informan aparte y no cambian la nota global (así las evaluaciones siguen siendo comparables). La primera vez que se abre la aplicación aparece un **tutorial breve** (se puede volver a ver con «Ayuda»).

**Páginas con inicio de sesión:** se ingresan usuario y contraseña (de un solo uso: no se guardan en la base, el informe ni los registros). El agente evalúa la **pantalla de login**, inicia sesión, evalúa la **página principal** y recorre **hasta 8 paneles del menú** de la aplicación, sin pulsar nunca «Cerrar sesión», «Eliminar» ni enlaces externos.

## Inicio rápido

Requisitos: **Node.js 22.13 o superior** (se usa el módulo `node:sqlite`) y una API key de Gemini.

```bash
npm run setup      # instala backend, frontend y Chromium
npm run dev        # backend en http://localhost:3100 y frontend en http://localhost:5180
npm test           # 126 tests unitarios del backend
npm run ia-local   # (opcional) prepara el modelo local de respaldo en LM Studio
```

Antes de `npm run dev`, copiar `backend/.env.example` a `backend/.env` y poner `GEMINI_API_KEY` (o tenerla como variable de entorno del sistema). Se usan los puertos 3100 y 5180 para no chocar con otros proyectos; si el 5180 está ocupado, Vite falla en lugar de cambiar de puerto (`strictPort`).

## Cómo funciona

```
POST /evaluations ─► 202 + id  (la evaluación sigue en segundo plano; cola con límite de concurrencia)
   │                     └─► GET /evaluations/:id/events  (SSE: progreso real en %)
   ▼
Playwright (Chromium) — todo el tráfico pasa por un proxy que bloquea IPs privadas
   ├─ flujo previo opcional (click, fill, press, wait, goto)
   ├─ Core Web Vitals (Performance API)
   ├─ axe-core: incumplimientos WCAG (en español)
   ├─ prueba de teclado: recorre la página con Tab
   └─ capturas de escritorio y móvil (página completa) + trozos legibles para la IA
   ▼
Gemini (esquema JSON fijo, temperatura 0, semilla fija), en paralelo:
   1) Nielsen + ISO 9241-210 + matriz del curso
   2) Gestalt (análisis visual)
   (×2 si USABILITY_CONSISTENCY_RUNS=2: los criterios en que la IA no coincide consigo misma se marcan "IA (no concluyente)")
   ▼
Backend valida la respuesta y calcula los puntajes (la IA NO pone la nota)
   ▼
Gemini (3.ª consulta): resumen ejecutivo + historias de usuario
   ▼
SQLite (historial)  ──►  Excel (exceljs) · PDF (Chromium)
```

Se usa **Gemini** porque es multimodal: ve las capturas de pantalla, indispensable para evaluar Gestalt.

## Estructura

```
package.json                         ← npm run setup / dev / test (concurrently)
backend/src/usability-agent/
├── usability-agent.module.ts        ← importar en AppModule
├── usability-agent.controller.ts    ← endpoints REST + SSE
├── dto/evaluate-url.dto.ts          ← URL + pasos del flujo (validados)
├── domain/
│   ├── criteria.ts                  ← catálogo de criterios y PESOS del puntaje (única fuente)
│   ├── prompts.ts                   ← prompts del agente
│   ├── schemas.ts                   ← esquemas JSON de respuesta para Gemini
│   ├── scoring.ts                   ← puntajes, normalización y consistencia (funciones puras)
│   └── report.types.ts
└── services/
    ├── url-guard.ts                 ← protección SSRF (validación + proxy)
    ├── page-crawler.service.ts      ← Playwright: flujo, capturas, axe, teclado, Web Vitals, PDF
    ├── gemini.service.ts            ← cliente REST de Gemini (esquema, reintentos)
    ├── usability-agent.service.ts   ← orquestador: cola, trabajos, progreso
    ├── evaluation-store.service.ts  ← SQLite + capturas en disco
    ├── excel-report.service.ts      ← genera el .xlsx
    └── pdf-report.service.ts        ← genera el .pdf
frontend/src/components/UsabilityAgent/
├── UsabilityAgentPanel.tsx          ← panel principal (evaluar / historial)
├── ReportView.tsx · JourneyView.tsx · HistoryView.tsx · CompareView.tsx
├── ui.tsx                           ← iconos, medidor circular, barras de puntaje
├── api.ts · flow.ts · types.ts
└── UsabilityAgentPanel.css
ejemplo/Evaluacion_Usabilidad_EJEMPLO.xlsx
```

## Integración en otro proyecto

### Backend (NestJS)

1. Copiar `backend/src/usability-agent` dentro de `src/`.
2. Instalar dependencias:

   ```bash
   npm i playwright axe-core exceljs class-validator class-transformer @nestjs/throttler
   npx playwright install chromium
   ```

   En Linux/Docker: `npx playwright install --with-deps chromium`.

3. Importar `UsabilityAgentModule` en `app.module.ts` y llamar a `app.enableShutdownHooks()` en `main.ts` (cierra Chromium y la base al detener el servidor).
4. Configurar las variables de entorno (ver abajo) y habilitar CORS para el frontend.

### Frontend (React)

1. Copiar `frontend/src/components/UsabilityAgent` a `src/components/`.
2. Usarlo en una página:

   ```tsx
   import UsabilityAgentPanel from './components/UsabilityAgent/UsabilityAgentPanel';

   <UsabilityAgentPanel apiBaseUrl={import.meta.env.VITE_API_URL} />
   ```

No depende de ninguna librería de UI: solo React y su propio CSS con prefijo `ua-`.

## Endpoints

| Método | Ruta (`/usability-agent/...`) | Descripción |
|---|---|---|
| POST | `evaluations` | Body `{ "url": "https://...", "steps"?: [...] }`. Responde **202** con el id y el estado; la evaluación sigue en segundo plano. Máx. `USABILITY_RATE_LIMIT` por minuto por IP (429 si se excede) y 503 si la cola está llena. |
| GET | `evaluations/:id/events` | **SSE** con el progreso real (`status`, `progress` 0-100, `step`, `queuePosition`, `error`). |
| GET | `evaluations/:id/status` | El mismo estado, para consultar sin SSE. |
| GET | `evaluations` | Historial (resumen de cada evaluación guardada). |
| GET | `evaluations/:id` | Informe JSON completo: de una página (`kind: "page"`) o de un recorrido (`kind: "journey"`, con `pages[].reportId` para pedir el detalle de cada página). |
| DELETE | `evaluations/:id` | Elimina la evaluación y sus capturas (en un recorrido, también sus páginas). |
| GET | `evaluations/:id/excel` | Descarga el Excel (de la página o del recorrido completo). |
| GET | `evaluations/:id/pdf` | Descarga el informe PDF (de la página o del recorrido completo). |
| GET | `evaluations/:id/screenshot/desktop` o `/mobile` | Capturas usadas (de una página). |

### Flujo y recorridos

Una acción por línea en el panel (o como JSON en `steps`). El `|` separa el selector del valor. **`evaluar`** marca cada página que se evalúa; sin ninguna línea `evaluar`, se evalúa solo la página a la que se llega al final:

```
evaluar Inicio
fill #email | usuario@prueba.com
fill #password | clave-de-prueba
click text=Iniciar sesión
wait #panel
evaluar Panel
goto /carrito
evaluar Carrito
```

El flujo se ejecuta **una sola vez** en el mismo navegador (se conserva la sesión) y en cada `evaluar` se hace la captura completa: rendimiento, DOM, axe-core, prueba de teclado y capturas de escritorio y móvil. Después cada página se analiza con la IA por separado y al final una consulta más redacta la síntesis del recorrido. El puntaje del recorrido es el promedio de las páginas en cada sección (con los mismos pesos) y se señala la **página más débil**.

Costo aproximado: unas 3 consultas a Gemini por página (5 con `USABILITY_CONSISTENCY_RUNS=2`) más 1 de síntesis, y 1–2 minutos por página. Máximo **5 páginas** y 20 pasos.

| Acción | JSON | Uso |
|---|---|---|
| `evaluar etiqueta` | `{ "action": "evaluate", "value": "Carrito" }` | Evalúa la página actual (la etiqueta es opcional) |
| `click selector` | `{ "action": "click", "selector": "..." }` | Clic en un elemento |
| `fill selector \| valor` | `{ "action": "fill", "selector": "...", "value": "..." }` | Escribir en un campo |
| `press Enter` / `press selector \| Tecla` | `{ "action": "press", "value": "Enter" }` | Presionar una tecla |
| `wait 2000` / `wait selector` | `{ "action": "wait", "value": "2000" }` | Esperar (máx. 10 s) o a que aparezca un elemento |
| `goto /ruta` | `{ "action": "goto", "value": "/ruta" }` | Navegar (se valida como URL pública) |

Selectores de Playwright: CSS (`#email`), texto (`text=Entrar`) o rol (`role=button[name=Buscar]`). **Los valores de `fill` no se guardan** (quedan como `••••`), pero use solo credenciales de prueba. La sesión iniciada en escritorio se reutiliza en la captura móvil.

## El Excel y el PDF

| Hoja del Excel | Contenido |
|---|---|
| Resumen | Datos de la evaluación (flujo, consistencia de la IA, Core Web Vitals), puntaje por sección y global, hallazgos por severidad, resumen ejecutivo |
| Nielsen / Gestalt / ISO 9241-210 | Resultado, severidad, evidencia, ubicación, recomendación y fuente (`IA`, `IA (no concluyente)`, `Regla`, `Sin evaluar`) |
| Accesibilidad WCAG | Reglas incumplidas de axe-core y resultado de la prueba de teclado |
| Matriz Usabilidad | 6 dimensiones del curso, puntaje 1-5 y justificación |
| Backlog HU | Historias de usuario con criterios de aceptación, prioridad, estado y sprint |
| Capturas / Metodología | Capturas analizadas; escalas, fórmulas y limitaciones |

**Es editable:** Resultado y Severidad tienen listas desplegables y los puntajes del Resumen son fórmulas. El **PDF** contiene lo mismo en formato de informe, listo para adjuntar.

**En un recorrido** el Excel empieza con la hoja **Recorrido** (puntaje de cada página por sección, promedio, página más débil y resumen ejecutivo) y **Backlog recorrido**, seguidas de las hojas de cada página con prefijo `P1`, `P2`… Los puntajes de la hoja Recorrido son fórmulas que apuntan al Resumen de cada página: si el equipo corrige un criterio, se recalculan la página y el recorrido. El PDF tiene la visión general y luego el detalle de cada página.

**Puntaje global** = Nielsen 35 % + Accesibilidad 25 % + Gestalt 20 % + ISO 10 % + Matriz 10 %. Los pesos están **solo** en `SCORE_WEIGHTS` (`domain/criteria.ts`); el backend, el Excel y el PDF los leen de ahí.
Cumple = 100, Cumple parcialmente = 50, No cumple = 0, No verificable no cuenta. Accesibilidad = 80 % axe-core + 20 % teclado.
Niveles: ≥85 Excelente, ≥70 Bueno, ≥50 Regular, <50 Deficiente. Los Core Web Vitals se informan pero no entran en el puntaje.

## Variables de entorno (`backend/.env`)

| Variable | Por defecto | Uso |
|---|---|---|
| `GEMINI_API_KEY` | — | Obligatoria para la parte de IA. Sin ella solo corren axe-core y la prueba de teclado. |
| `GEMINI_MODEL` | `gemini-3.5-flash` | Modelo de Gemini con visión. |
| `GEMINI_TEMPERATURE` / `GEMINI_SEED` | `0` / `42` | Respuestas lo más estables posible. |
| `GEMINI_TIMEOUT_MS` | `120000` | Tiempo máximo por consulta. |
| `USABILITY_CONSISTENCY_RUNS` | `1` (el `.env.example` trae `2`) | Corridas de la IA. Con 2 se detectan los criterios dudosos; usa el doble de cuota. |
| `USABILITY_RATE_LIMIT` | `5` | Evaluaciones por minuto por IP. |
| `USABILITY_MAX_CONCURRENT` / `USABILITY_MAX_QUEUE` | `2` / `10` | Evaluaciones simultáneas / en espera. |
| `USABILITY_NAV_TIMEOUT_MS` | `45000` | Tiempo máximo para cargar la página. |
| `USABILITY_ALLOW_PRIVATE_URLS` | `false` | `true` permite `localhost`/IPs privadas (para evaluar su propio sistema en desarrollo). Desactiva la protección SSRF. |
| `DATA_DIR` | `./data` | Carpeta de la base SQLite y las capturas. |
| `PORT` / `FRONTEND_ORIGIN` | `3100` / `http://localhost:5180` | Puerto del backend y origen permitido por CORS. |
| `PLAYWRIGHT_CHROMIUM_PATH` | — | Ruta a un Chromium propio (opcional). |
| `GEMINI_API_KEYS` | — | Varias claves separadas por coma; si una agota la cuota se usa la siguiente. |
| `NVIDIA_API_KEY` / `NVIDIA_MODEL` | — / `nvidia/nemotron-3.5-super-vl-120b-a12b` | Segundo proveedor de IA (NVIDIA NIM). Orden: Gemini → NVIDIA → modelo local. |
| `NVIDIA_REDESIGN_MODEL` / `REDESIGN_AUTO` | igual que `NVIDIA_MODEL` / `true` | Modelo que dibuja la imagen del rediseño y si se genera al terminar cada evaluación. |
| `USABILITY_LOGIN_WAIT_MS` | `30000` | Tiempo máximo de espera tras enviar el login (servidores que "duermen", como Heroku). |
| `USABILITY_MAX_PANELS` | `8` | Paneles del menú que se evalúan después de iniciar sesión. |

## Imagen del rediseño

Al terminar el análisis, un modelo con visión de NVIDIA mira la primera pantalla real y **escribe esa misma pantalla en HTML aplicando las recomendaciones**; Chromium la dibuja (sin JavaScript ni red) y se guarda la captura. Cada cambio lleva la etiqueta verde **«Mejora N»**, que corresponde a la recomendación N. No se usa un generador de imágenes porque deforma los textos. Es una maqueta aproximada: aparece en la pestaña Recomendaciones (Antes / Después), en el PDF y en la hoja «Rediseño» del Excel. Tarda entre 20 s y 1 min por página.

## IA de respaldo local (LM Studio)

El agente usa **Gemini** mientras tenga cuota. Si Gemini se queda sin cuota, responde con error 429/5xx, no hay red o no hay API key, **cada consulta pasa sola al modelo local** servido por LM Studio. El informe indica qué modelo respondió y avisa cuando se usó el local.

Preparación (una vez por sesión, con LM Studio instalado y el modelo descargado):

```bash
npm run ia-local
```

Enciende el servidor de LM Studio (puerto 1234) y carga automáticamente un modelo **con visión** (por defecto `qwen3.5-9b-vision`) con **32 768 tokens de contexto** y una consulta a la vez. Configuración medida en una RTX 5060 de 8 GB (los primeros valores se midieron con 12k de contexto):

| Ajuste | Por qué |
|---|---|
| Contexto de 12k | Con 16k el modelo no cabe en la VRAM y baja de ~34 a ~9 tokens/s |
| `reasoning_effort: "none"` | Sin él, Qwen3.5 "piensa" cientos de tokens antes de responder (~10 veces más lento) |
| 1 captura de escritorio + 1 móvil | Con todas las capturas la consulta no cabe en 12k |
| 1 corrida de consistencia | Con 2 se duplica el tiempo |
| Una consulta a la vez | La GPU es una sola |

Resultado medido: una página completa (evaluación + síntesis) en **~2,5 minutos**, frente a ~1 minuto con Gemini. La calidad es menor que la de Gemini, sobre todo en Gestalt, porque ve menos capturas. Variables: `LOCAL_LLM_ENABLED`, `LOCAL_LLM_URL`, `LOCAL_LLM_MODEL`, `LOCAL_LLM_TIMEOUT_MS`, `LOCAL_LLM_MAX_IMAGES_PER_DEVICE` y `LOCAL_LLM_CONSISTENCY_RUNS` (ver `backend/.env.example`).

## Seguridad

- **SSRF:** el agente abre URLs que escribe cualquiera, así que no debe servir para ver la red interna. Además de validar la URL inicial, **todo el tráfico del navegador pasa por un proxy local** que resuelve el DNS, rechaza IPs privadas (IPv4, IPv6, IPv4 mapeada en IPv6, NAT64, metadatos de nube 169.254.169.254…) y se conecta a la IP ya validada. Así se bloquean también las **redirecciones** (el interceptor de Playwright no las ve), los recursos embebidos y el DNS rebinding.
- **Abuso:** límite de peticiones por IP, límite de concurrencia y cola con tamaño máximo.
- **PDF:** el HTML del informe escapa todo el texto que viene de la página o de la IA y se imprime sin JavaScript ni red.
- **Cuota de Gemini:** si la API responde que la cuota se agotó, no se reintenta y se deja de llamar a Gemini durante 10 minutos (en un recorrido no se gastan llamadas en las páginas siguientes); la evaluación sigue con el análisis automático y lo informa en una sola advertencia.

## Limitaciones (para mencionarlas en la sustentación)

- En un recorrido se evalúan las páginas marcadas con `evaluar`, no las interacciones entre ellas (tiempos de tarea, errores del usuario). La captura móvil vuelve a abrir la URL de cada página con la misma sesión, así que una página a la que solo se llega enviando un formulario (POST) puede verse distinta en móvil.
- Los Core Web Vitals son de la última carga completa de la página; en aplicaciones de una sola página (SPA) que cambian de vista sin recargar, reflejan la carga inicial.
- Es una **inspección experta automatizada**: complementa, no reemplaza, las pruebas con usuarios reales. La matriz del curso es una estimación.
- axe-core y la prueba de teclado detectan una parte de los problemas de accesibilidad; falta revisión manual (lector de pantalla, orden lógico del foco).
- La IA puede equivocarse y no es 100 % determinista aun con temperatura 0: por eso cada criterio lleva evidencia, existe el modo de dos corridas y el Excel es editable.
