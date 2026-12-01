import { BadRequestException, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Browser, BrowserContext, chromium, Page } from 'playwright';
import { accessibilityScore, buildPerformance, combinedAccessibilityScore, keyboardScore } from '../domain/scoring';
import {
  AccessibilityResult, AxeViolationSummary, DomSummary, FlowStep, KeyboardResult, PageSnapshot, PerformanceMetrics,
} from '../domain/report.types';
import { assertPublicUrl, GuardProxy, lookupHost, privateUrlsAllowed } from './url-guard';

const DESKTOP_VIEWPORT = { width: 1366, height: 768 };
const MOBILE_VIEWPORT = { width: 390, height: 844 };
const MAX_SCREENSHOT_HEIGHT = 5000;
const MAX_MOBILE_HEIGHT = 3000;
/** Secciones para mostrar al usuario: una pantalla de escritorio (900 px) o de móvil (844 px) cada una, a 2x. */
const DESKTOP_SECTION_HEIGHT = 900;
const MAX_DESKTOP_SECTIONS = 6;
const MAX_MOBILE_SECTIONS = 4;
const SECTION_QUALITY = 82;
/** Alto de cada trozo que se envía a la IA: una imagen de 1366×5000 se reduce tanto que el texto se vuelve ilegible. */
const DESKTOP_TILE_HEIGHT = 1400;
const MAX_DESKTOP_TILES = 4;
const MAX_MOBILE_TILES = 3;
const MAX_TAB_STOPS = 60;
const NAV_TIMEOUT_MS = Number(process.env.USABILITY_NAV_TIMEOUT_MS ?? 45000);
const STEP_TIMEOUT_MS = 10000;

export type ProgressFn = (progress: number, step: string) => void;

/** Credenciales de un solo uso: se usan para iniciar sesión y no se guardan en ningún lado. */
export interface LoginCredentials {
  loginUrl?: string;
  username: string;
  password: string;
}

/** Una página evaluada del recorrido. */
export interface Checkpoint {
  label: string;
  /** Índice del paso `evaluate` en el flujo. */
  stepIndex: number;
  snapshot: PageSnapshot;
  accessibility: AccessibilityResult;
  /** La página evaluada muestra un formulario de acceso y no se dieron credenciales. */
  loginWall?: boolean;
}

interface Session {
  page: Page;
  desktop: BrowserContext;
  proxy: GuardProxy | null;
  proxyOpt: { proxy?: { server: string; bypass: string } };
  consoleErrors: string[];
  requestedUrl: string;
  lastResponse: Awaited<ReturnType<Page['goto']>>;
  stepStart: number;
}

/**
 * Abre la página con un navegador real (Playwright), ejecuta los pasos del flujo (opcional),
 * toma capturas de escritorio y móvil, extrae un resumen del DOM, mide Core Web Vitals,
 * ejecuta axe-core (WCAG 2.x) y una prueba de navegación con teclado.
 */
@Injectable()
export class PageCrawlerService implements OnModuleDestroy {
  private readonly logger = new Logger(PageCrawlerService.name);
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;

  async onModuleDestroy() {
    await this.browser?.close().catch(() => undefined);
  }

  private async getBrowser(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    // Evita lanzar dos navegadores si llegan dos evaluaciones a la vez
    this.launching ??= chromium
      .launch({
        headless: true,
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      })
      .finally(() => (this.launching = null));
    this.browser = await this.launching;
    return this.browser;
  }

  /**
   * Abre la URL, ejecuta el flujo y toma una captura completa en cada paso `evaluate`.
   * Si el flujo no tiene pasos `evaluate`, se evalúa la página a la que se llega al final (una sola página).
   * `range` es el tramo de la barra de progreso que le corresponde a la captura.
   */
  async captureCheckpoints(
    rawUrl: string,
    steps: FlowStep[] = [],
    onProgress: ProgressFn = () => undefined,
    range: [number, number] = [10, 50],
    credentials?: LoginCredentials,
    /** Con sesión iniciada: evaluar también los paneles del menú de la aplicación. */
    explorePanels = true,
  ): Promise<Checkpoint[]> {
    const url = await assertPublicUrl(rawUrl);
    const loginUrl = credentials?.loginUrl ? await assertPublicUrl(credentials.loginUrl) : null;
    const hasCheckpoints = steps.some((s) => s.action === 'evaluate');
    const plan: FlowStep[] = hasCheckpoints ? steps : [...steps, { action: 'evaluate' }];
    // Con inicio de sesión, la pantalla de login es la primera página del recorrido
    let total = plan.filter((s) => s.action === 'evaluate').length + (credentials ? 1 : 0);
    const at = (frac: number) => Math.round(range[0] + (range[1] - range[0]) * Math.min(1, frac));

    const browser = await this.getBrowser();
    const proxy = privateUrlsAllowed() ? null : new GuardProxy();
    await proxy?.start();
    const proxyOpt = proxy ? { proxy: proxy.playwrightProxy } : {};
    const contexts: BrowserContext[] = [];

    try {
      onProgress(at(0), 'Abriendo la página en escritorio…');
      // bypassCSP: sitios con Content-Security-Policy estricta bloquean el script de axe-core y los estilos de la prueba de teclado
      // deviceScaleFactor 2: las secciones que ve el usuario salen al doble de resolución; el diseño de la página no cambia
      // y las imágenes para la IA se toman a 1x (scale: 'css'), así que no gastan más tokens.
      const desktop = await browser.newContext({ viewport: DESKTOP_VIEWPORT, deviceScaleFactor: 2, locale: 'es-EC', bypassCSP: true, ...proxyOpt });
      contexts.push(desktop);
      const page = await desktop.newPage();
      const consoleErrors: string[] = [];
      page.on('console', (m) => m.type() === 'error' && consoleErrors.length < 15 && consoleErrors.push(m.text().slice(0, 200)));
      // Los errores de consola se cuentan por página del recorrido
      page.on('framenavigated', (f) => f === page.mainFrame() && (consoleErrors.length = 0));

      const session: Session = {
        page, desktop, proxy, proxyOpt, consoleErrors, requestedUrl: url.toString(), lastResponse: null, stepStart: Date.now(),
      };
      const open = async (target: URL) => {
        session.lastResponse = await page.goto(target.toString(), { waitUntil: 'load', timeout: NAV_TIMEOUT_MS }).catch((e) => {
          throw new BadRequestException(navigationError(e, proxy));
        });
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
        await assertFinalUrlIsPublic(page);
        await assertNotBotChallenge(page);
        await dismissCookieBanners(page);
      };
      await open(loginUrl ?? url);
      const checkpoints: Checkpoint[] = [];
      if (credentials) {
        // 1) Se evalúa la pantalla de inicio de sesión tal como la ve el usuario (antes de escribir nada)
        if (await page.locator(PASSWORD_INPUT).or(page.locator(USERNAME_INPUT)).count().catch(() => 0)) {
          const cp = await this.snapshot(session, browser, contexts, (frac, text) => onProgress(at(frac / total), `Página 1 de ${total} (inicio de sesión): ${text}`));
          checkpoints.push({ label: 'Inicio de sesión', stepIndex: -1, ...cp });
          // Se vuelve a cargar para iniciar sesión desde un formulario limpio (la prueba de teclado movió el foco)
          await open(loginUrl ?? url);
        }
        // 2) Se inicia sesión y se continúa con la página completa
        onProgress(at(checkpoints.length / total + 0.01), 'Iniciando sesión con el usuario indicado…');
        await logIn(page, credentials);
        await assertFinalUrlIsPublic(page);
        await assertNotBotChallenge(page);
        // Con una página de login aparte se vuelve a la URL a evaluar, ya con la sesión iniciada
        if (loginUrl) await open(url);
        else await dismissCookieBanners(page);
        session.stepStart = Date.now();
      }

      for (const [i, step] of plan.entries()) {
        if (step.action !== 'evaluate') {
          const done = checkpoints.length;
          onProgress(at(done / total + 0.02), total > 1
            ? `Página ${done + 1} de ${total}: ejecutando el paso ${i + 1} (${step.action})…`
            : `Ejecutando el flujo: paso ${i + 1} de ${plan.length - 1} (${step.action})…`);
          session.stepStart = Date.now();
          const res = await runStep(page, step, i, proxy);
          if (res) session.lastResponse = res;
          await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => undefined);
          await assertFinalUrlIsPublic(page);
          await assertNotBotChallenge(page);
          await dismissCookieBanners(page);
          continue;
        }
        const n = checkpoints.length;
        const prefix = total > 1 ? `Página ${n + 1} de ${total}: ` : '';
        const label =
          step.value?.trim() ||
          (credentials && n === 1 && !hasCheckpoints ? 'Página principal (con sesión)' : total > 1 ? `Página ${n + 1}` : (await page.title()) || page.url());
        const cp = await this.snapshot(session, browser, contexts, (frac, text) => onProgress(at((n + frac) / total), prefix + text));
        const loginWall = !credentials && (await page.locator(PASSWORD_INPUT).count().catch(() => 0)) > 0;
        checkpoints.push({ label: label.slice(0, 80), stepIndex: i, ...cp, loginWall });
      }

      // 3) Paneles del menú de la aplicación (solo con sesión iniciada y sin flujo propio)
      if (credentials && explorePanels && !hasCheckpoints && MAX_PANELS > 0) {
        const panels = await discoverPanels(page, MAX_PANELS);
        this.logger.log(`Paneles encontrados en el menú: ${panels.map((x) => x.label).join(', ') || 'ninguno'}`);
        total = checkpoints.length + panels.length;
        for (const panel of panels) {
          const n = checkpoints.length;
          onProgress(at(n / total), `Página ${n + 1} de ${total}: abriendo el panel «${panel.label}»…`);
          const ok = await openPanel(page, panel, (u) => open(u));
          if (!ok) {
            this.logger.warn(`No se pudo abrir el panel «${panel.label}»; se omite.`);
            continue;
          }
          await assertFinalUrlIsPublic(page);
          await assertNotBotChallenge(page);
          await dismissCookieBanners(page);
          if (await page.locator(PASSWORD_INPUT).count().catch(() => 0)) {
            this.logger.warn('Al abrir un panel la aplicación volvió a pedir inicio de sesión; se detiene la exploración.');
            break;
          }
          session.stepStart = Date.now();
          const cp = await this.snapshot(session, browser, contexts, (frac, text) => onProgress(at((n + frac) / total), `Página ${n + 1} de ${total} (${panel.label}): ${text}`));
          checkpoints.push({ label: `Panel: ${panel.label}`.slice(0, 80), stepIndex: -1, ...cp });
        }
      }
      return checkpoints;
    } finally {
      for (const c of contexts) await c.close().catch(() => undefined);
      await proxy?.stop();
    }
  }

  /** Captura completa de la página actual del recorrido (escritorio + móvil). */
  private async snapshot(
    s: Session,
    browser: Browser,
    contexts: BrowserContext[],
    progress: (frac: number, text: string) => void,
  ): Promise<{ snapshot: PageSnapshot; accessibility: AccessibilityResult }> {
    const { page } = s;
    progress(0.1, 'midiendo rendimiento y estructura…');
    const { metrics: performance, loadMs } = await measurePerformance(page);
    const dom = await extractDom(page);
    progress(0.3, 'analizando accesibilidad WCAG con axe-core…');
    const axe = await runAxe(page);
    const { full: desktopScreenshot, tiles: desktopTiles, sections: desktopSections } = await desktopScreenshots(page);
    progress(0.5, 'probando la navegación con teclado…');
    const keyboard = await runKeyboardTest(page).catch((e) => {
      this.logger.warn(`Prueba de teclado falló: ${e.message}`);
      return null;
    });
    const accessibility: AccessibilityResult = { ...axe, keyboard, score: combinedAccessibilityScore(axe.axeScore, keyboard) };

    // Móvil: reutiliza cookies y localStorage del escritorio (si el flujo inició sesión, el móvil también la tiene)
    progress(0.7, 'abriendo la página en móvil…');
    const mobileCtx = await browser.newContext({
      viewport: MOBILE_VIEWPORT, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'es-EC', bypassCSP: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      storageState: await s.desktop.storageState(),
      ...s.proxyOpt,
    });
    contexts.push(mobileCtx);
    try {
      const mobile = await mobileCtx.newPage();
      await mobile.goto(page.url(), { waitUntil: 'load', timeout: NAV_TIMEOUT_MS }).catch((e) => {
        throw new BadRequestException(navigationError(e, s.proxy));
      });
      await mobile.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => undefined);
      await dismissCookieBanners(mobile);
      const mobileMetrics = await mobile.evaluate(() => {
        const targets = Array.from(document.querySelectorAll('a, button, input, select, textarea, [role="button"]'));
        const small = targets.filter((el) => {
          const r = (el as HTMLElement).getBoundingClientRect();
          const style = getComputedStyle(el as HTMLElement);
          if (r.width === 0 || r.height === 0 || style.visibility === 'hidden') return false;
          return r.width < 24 || r.height < 24; // WCAG 2.2 SC 2.5.8 (mínimo 24x24 px)
        }).length;
        return {
          horizontalScroll: document.documentElement.scrollWidth > window.innerWidth + 2,
          smallTargets: small,
        };
      });
      dom.horizontalScrollOnMobile = mobileMetrics.horizontalScroll;
      dom.smallTapTargetsOnMobile = mobileMetrics.smallTargets;
      const { full: mobileScreenshot, tiles: mobileTiles, sections: mobileSections } = await mobileScreenshots(mobile);
      progress(1, 'captura lista.');

      return {
        accessibility,
        snapshot: {
          requestedUrl: s.requestedUrl,
          finalUrl: page.url(),
          title: await page.title(),
          loadTimeMs: loadMs ?? Date.now() - s.stepStart,
          httpStatus: s.lastResponse?.status() ?? null,
          desktopScreenshot,
          mobileScreenshot,
          desktopTiles,
          mobileTiles,
          desktopSections,
          mobileSections,
          dom,
          consoleErrors: [...s.consoleErrors],
          performance,
          blockedRequests: s.proxy ? [...s.proxy.blocked] : [],
        },
      };
    } finally {
      await mobileCtx.close().catch(() => undefined);
      contexts.splice(contexts.indexOf(mobileCtx), 1);
    }
  }

  /** Convierte HTML propio (el informe) en PDF, sin JavaScript ni acceso a la red. */
  async renderPdf(html: string): Promise<Buffer> {
    const browser = await this.getBrowser();
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    try {
      await ctx.route('**/*', (route) => route.abort('blockedbyclient'));
      const page = await ctx.newPage();
      await page.setContent(html, { waitUntil: 'load' });
      return await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '14mm', bottom: '16mm', left: '12mm', right: '12mm' },
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate:
          '<div style="font-size:8px;width:100%;text-align:center;color:#666">Informe de usabilidad · página <span class="pageNumber"></span> de <span class="totalPages"></span></div>',
      });
    } finally {
      await ctx.close().catch(() => undefined);
    }
  }

  /**
   * Dibuja HTML generado por la IA (la maqueta del rediseño) y devuelve la captura de la primera pantalla.
   * Sin JavaScript y sin red: el HTML no puede ejecutar código ni cargar nada de afuera.
   */
  async renderHtmlScreenshot(html: string, width = 1366, height = 900): Promise<Buffer> {
    const browser = await this.getBrowser();
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, javaScriptEnabled: false });
    try {
      await ctx.route('**/*', (route) => route.abort('blockedbyclient'));
      const page = await ctx.newPage();
      await page.setContent(html, { waitUntil: 'load', timeout: 20_000 });
      return await page.screenshot({ type: 'jpeg', quality: 85 });
    } finally {
      await ctx.close().catch(() => undefined);
    }
  }
}

// ----------------------------------------------------------------------------

function navigationError(e: any, proxy: GuardProxy | null): string {
  const msg = String(e?.message ?? e).split('\n')[0];
  if (proxy?.blocked.length && /ERR_TUNNEL_CONNECTION_FAILED|ERR_BLOCKED/.test(msg)) {
    return 'La página redirige a una dirección privada o local; se bloqueó por seguridad.';
  }
  return `No se pudo abrir la página: ${msg}`;
}

/** Una redirección HTTP a una IP privada ya la bloquea el proxy; esto cubre el caso sin proxy o con 403 del proxy. */
/** Pantallas de verificación anti-bots (Cloudflare, etc.) que se muestran en lugar del sitio. */
const CHALLENGE_TITLE = /^(just a moment|un momento|attention required|verifying you are human|checking your browser|verificando)/i;
const CHALLENGE_SELECTOR = '#challenge-form, #cf-challenge-running, #challenge-running, [name="cf-turnstile-response"], iframe[src*="challenges.cloudflare.com"]';

async function isBotChallenge(page: Page): Promise<boolean> {
  const title = await page.title().catch(() => '');
  if (CHALLENGE_TITLE.test(title.trim())) return true;
  return (await page.locator(CHALLENGE_SELECTOR).count().catch(() => 0)) > 0;
}

/**
 * Si el sitio muestra una verificación anti-bots, se espera unos segundos por si se resuelve sola
 * (como una carga normal). Si sigue ahí, se detiene la evaluación: el agente no intenta saltarse
 * esas protecciones y evaluar esa pantalla daría un informe engañoso.
 */
export async function assertNotBotChallenge(page: Page) {
  if (!(await isBotChallenge(page))) return;
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(1000);
    if (!(await isBotChallenge(page))) {
      await page.waitForLoadState('load', { timeout: STEP_TIMEOUT_MS }).catch(() => undefined);
      return;
    }
  }
  throw new BadRequestException(
    'El sitio muestra una verificación anti-bots (por ejemplo, "Just a moment…" de Cloudflare) en lugar de su contenido, ' +
      'así que no se puede evaluar automáticamente: el informe sería de esa pantalla y no del sitio. ' +
      'Pruebe con otra página del mismo tipo o, si el sitio es suyo, permita el acceso del agente o evalúe una copia en desarrollo.',
  );
}

async function assertFinalUrlIsPublic(page: Page) {
  if (privateUrlsAllowed()) return;
  const host = new URL(page.url()).hostname;
  if ((await lookupHost(host)).privateHost) {
    throw new BadRequestException('La página redirige a una dirección privada o local; se bloqueó por seguridad.');
  }
}

const PASSWORD_INPUT = 'input[type="password"]:visible';
const USERNAME_INPUT = [
  'input[autocomplete="username"]', 'input[type="email"]', 'input[name*="user" i]', 'input[name*="email" i]', 'input[name*="login" i]',
  'input[name*="correo" i]', 'input[name*="usuario" i]', 'input[id*="user" i]', 'input[id*="email" i]', 'input[id*="login" i]',
  'input[type="text"]', 'input:not([type])',
].map((sel) => `${sel}:visible`).join(', ');

/**
 * Inicia sesión en la página actual: busca el campo de contraseña y el de usuario/correo, los llena y envía
 * el formulario. Admite el login en dos pasos (primero el usuario y luego la contraseña).
 * Los mensajes de error nunca incluyen las credenciales.
 */
async function logIn(page: Page, c: LoginCredentials) {
  const fail = (msg: string) => new BadRequestException(msg);
  // Peticiones que el sitio hace al enviar (solo método, ruta y estado; nunca el contenido)
  const calls: { method: string; path: string; status: number | null }[] = [];
  const onResponse = (r: { request(): { method(): string; resourceType(): string }; url(): string; status(): number }) => {
    const req = r.request();
    if (req.method() !== 'GET' && ['xhr', 'fetch', 'document'].includes(req.resourceType())) {
      calls.push({ method: req.method(), path: safePath(r.url()), status: r.status() });
    }
  };
  const onFailed = (req: { method(): string; url(): string }) => {
    if (req.method() !== 'GET') calls.push({ method: req.method(), path: safePath(req.url()), status: null });
  };
  const describeCalls = () => calls.map((x) => `${x.method} ${x.path} → ${x.status ?? 'sin respuesta'}`).join(', ') || 'ninguna';
  page.on('response', onResponse);
  page.on('requestfailed', onFailed);
  try {
    let password = page.locator(PASSWORD_INPUT).first();
    const user = page.locator(USERNAME_INPUT).first();
    if (!(await password.count())) {
      // Login en dos pasos: usuario → "Siguiente" → contraseña
      if (!(await user.count())) {
        throw fail('No se encontró un formulario de inicio de sesión en la página. Indique la URL de la página de login en "URL de inicio de sesión".');
      }
      await typeInto(user, c.username, 'usuario');
      await submitFrom(page, user);
      password = page.locator(PASSWORD_INPUT).first();
      await password.waitFor({ state: 'visible', timeout: LOGIN_WAIT_MS }).catch(() => {
        throw fail('Después de ingresar el usuario no apareció el campo de contraseña. Revise el usuario o la URL de inicio de sesión.');
      });
    } else if (await user.count()) {
      await typeInto(user, c.username, 'usuario');
    }
    await typeInto(password, c.password, 'contraseña');
    const startUrl = page.url();
    await submitFrom(page, password);

    // Se espera el resultado hasta LOGIN_WAIT_MS: los servidores que "duermen" (Heroku, Render…) tardan en responder
    const deadline = Date.now() + LOGIN_WAIT_MS;
    while (Date.now() < deadline) {
      if (!(await page.locator(PASSWORD_INPUT).count().catch(() => 0))) break; // el formulario desapareció: sesión iniciada
      const siteError = await loginErrorText(page, c);
      if (siteError) throw fail(`No se pudo iniciar sesión. El sitio respondió: «${siteError}». Revise el usuario y la contraseña.`);
      await page.waitForTimeout(500);
    }
    if (await page.locator(PASSWORD_INPUT).count().catch(() => 0)) {
      const last = calls[calls.length - 1];
      const server = last
        ? last.status === null
          ? ` La petición ${last.method} ${last.path} no obtuvo respuesta.`
          : ` El servidor respondió ${last.status} a ${last.method} ${last.path}${last.status === 401 || last.status === 403 ? ' (credenciales rechazadas)' : ''}.`
        : ' El formulario no envió ninguna petición al servidor.';
      throw fail(`No se pudo iniciar sesión: después de ${Math.round(LOGIN_WAIT_MS / 1000)} s el sitio sigue mostrando el formulario de acceso.${server}`);
    }
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
    loginLogger.log(`Sesión iniciada en ${new URL(page.url()).origin} (peticiones: ${describeCalls()})`);
  } catch (e) {
    if (e instanceof BadRequestException) {
      loginLogger.warn(`${e.message} [peticiones: ${describeCalls()}]`);
      throw e;
    }
    // El error de Playwright podría incluir lo que se escribió: se reemplaza por un mensaje genérico
    throw fail('No se pudo completar el inicio de sesión en la página (el formulario no respondió como se esperaba).');
  } finally {
    page.off('response', onResponse);
    page.off('requestfailed', onFailed);
  }
}

const LOGIN_WAIT_MS = Number(process.env.USABILITY_LOGIN_WAIT_MS ?? 30000);
const loginLogger = new Logger('Login');

/** Ruta de una URL sin la consulta (podría llevar datos). */
function safePath(url: string): string {
  try {
    return new URL(url).pathname.slice(0, 80);
  } catch {
    return '?';
  }
}

/**
 * Escribe en el campo y comprueba que quedó escrito. Algunas aplicaciones (React, Angular, máscaras de entrada)
 * no registran un `fill` directo: en ese caso se escribe tecla por tecla, como una persona.
 */
async function typeInto(field: ReturnType<Page['locator']>, value: string, label: string) {
  await field.click({ timeout: STEP_TIMEOUT_MS }).catch(() => undefined);
  await field.fill(value, { timeout: STEP_TIMEOUT_MS });
  if ((await field.inputValue().catch(() => '')) === value) return;
  await field.fill('', { timeout: STEP_TIMEOUT_MS });
  await field.pressSequentially(value, { delay: 30, timeout: STEP_TIMEOUT_MS });
  if ((await field.inputValue().catch(() => '')) !== value) {
    throw new BadRequestException(`No se pudo escribir el ${label} en el formulario de la página.`);
  }
}

/** Envía el formulario del campo: Enter y, si la página no cambia, el botón de envío. */
async function submitFrom(page: Page, field: ReturnType<Page['locator']>) {
  // Si Enter ya envió el formulario (navegación o una petición POST), no se vuelve a enviar:
  // un segundo intento fallido podría bloquear la cuenta en sitios reales.
  let sent = false;
  const onNav = (f: ReturnType<Page['mainFrame']>) => f === page.mainFrame() && (sent = true);
  const onReq = (r: { method(): string }) => r.method() !== 'GET' && (sent = true);
  page.on('framenavigated', onNav);
  page.on('request', onReq);
  try {
    await field.press('Enter', { timeout: STEP_TIMEOUT_MS });
    await page.waitForLoadState('load', { timeout: STEP_TIMEOUT_MS }).catch(() => undefined);
    await page.waitForTimeout(800);
  } finally {
    page.off('framenavigated', onNav);
    page.off('request', onReq);
  }
  if (sent || !(await field.isVisible().catch(() => false))) return;
  const button = page
    .locator('button[type="submit"]:visible, input[type="submit"]:visible, form button:not([type="button"]):visible')
    .first();
  if (await button.count()) {
    await button.click({ timeout: STEP_TIMEOUT_MS }).catch(() => undefined);
    await page.waitForLoadState('load', { timeout: STEP_TIMEOUT_MS }).catch(() => undefined);
    await page.waitForTimeout(800);
  }
}

/**
 * Texto de error de inicio de sesión visible en la página (alertas, avisos tipo "toast", mensajes bajo el formulario).
 * Se quita cualquier aparición del usuario o la contraseña antes de mostrarlo.
 */
async function loginErrorText(page: Page, c: LoginCredentials): Promise<string | null> {
  const sel = [
    '[role="alert"]', '[aria-live="assertive"]', '[role="status"]', '.error', '.alert-danger', '.alert-error', '.invalid-feedback',
    '.text-danger', '.text-red-500', '.text-red-600', '.Toastify__toast', '[data-sonner-toast]', '.toast', '.MuiAlert-message', '.ant-message',
  ].map((x) => `${x}:visible`).join(', ');
  const texts = await page.locator(sel).allInnerTexts().catch(() => [] as string[]);
  const hit = texts
    .map((t) => t.trim())
    .find((t) => t && t.length < 300 && /incorrect|inválid|invalid|wrong|error|no coincide|failed|credencial|no existe|not found|denegad|bloquead|intente/i.test(t));
  if (!hit) return null;
  let clean = hit.replace(/\s+/g, ' ').slice(0, 160);
  for (const secret of [c.password, c.username]) if (secret) clean = clean.split(secret).join('***');
  return clean;
}

/** Máximo de paneles del menú que se evalúan después de iniciar sesión. */
const MAX_PANELS = Math.max(0, Number(process.env.USABILITY_MAX_PANELS ?? 8));
/** Enlaces que nunca se abren al explorar: cerrar sesión, borrar, descargas… */
const UNSAFE_LINK = /logout|log-out|log out|signout|sign-out|sign out|salir|cerrar sesi|desconect|eliminar|borrar|delete|remove|exportar|descargar|download/i;

interface PanelLink {
  /** Valor tal cual del atributo href (para encontrar el enlace y hacer clic). */
  raw: string;
  href: string;
  label: string;
}

/**
 * Enlaces del menú de la aplicación (navegación, barra lateral, encabezado) del mismo sitio,
 * sin repetir, sin la página actual ni el login y sin acciones peligrosas.
 */
async function discoverPanels(page: Page, max: number): Promise<PanelLink[]> {
  const found = await page.evaluate(() => {
    const visible = (el: Element) => (el as HTMLElement).offsetWidth > 0 || (el as HTMLElement).offsetHeight > 0 || el.getClientRects().length > 0;
    const pick = (sel: string) =>
      [...document.querySelectorAll<HTMLAnchorElement>(sel)]
        .filter((a) => visible(a) && !a.hasAttribute('download') && a.target !== '_blank')
        .map((a) => ({
          raw: a.getAttribute('href') || '',
          href: a.href,
          label: (a.innerText || a.getAttribute('aria-label') || a.title || '').trim().replace(/\s+/g, ' ').slice(0, 40),
        }));
    const menu = pick(
      'nav a[href], aside a[href], header a[href], [role="navigation"] a[href], [role="menu"] a[href], [class*="sidebar" i] a[href], [class*="menu" i] a[href], [class*="nav" i] a[href]',
    );
    return menu.length >= 2 ? menu : pick('a[href]');
  });
  const here = new URL(page.url());
  const seen = new Set<string>([here.pathname + here.search]);
  const out: PanelLink[] = [];
  for (const l of found) {
    let u: URL;
    try {
      u = new URL(l.href);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol) || u.origin !== here.origin) continue;
    if (!l.raw || l.raw.startsWith('#') || /^(javascript|mailto|tel):/i.test(l.raw)) continue;
    if (/\.(pdf|zip|xlsx?|docx?|csv|png|jpe?g|gif|svg)$/i.test(u.pathname)) continue;
    if (UNSAFE_LINK.test(l.label) || UNSAFE_LINK.test(u.pathname)) continue;
    if (/login|signin|sign-in|registro|register|signup|ingresar/i.test(u.pathname)) continue;
    const key = u.pathname + u.search;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ raw: l.raw, href: u.toString(), label: l.label || u.pathname });
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Abre un panel con un clic en su enlace (en aplicaciones de una sola página así no se pierde la sesión);
 * si el enlace no está a la vista, navega a su dirección.
 */
async function openPanel(page: Page, panel: PanelLink, goto: (u: URL) => Promise<void>): Promise<boolean> {
  try {
    const link = page.locator(`a[href="${panel.raw.replace(/"/g, '\\"')}"]:visible`).first();
    if (await link.count()) {
      await link.click({ timeout: STEP_TIMEOUT_MS });
      await page.waitForLoadState('load', { timeout: STEP_TIMEOUT_MS }).catch(() => undefined);
      await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
      if (new URL(page.url()).pathname === new URL(panel.href).pathname) return true;
    }
    await goto(new URL(panel.href));
    return true;
  } catch {
    return false;
  }
}

/** Ejecuta un paso del flujo. Devuelve la respuesta si hubo una navegación con goto. */
async function runStep(page: Page, s: FlowStep, i: number, proxy: GuardProxy | null) {
  const label = `Paso ${i + 1} (${s.action}${s.selector ? ` ${s.selector}` : ''})`;
  let response: Awaited<ReturnType<Page['goto']>> = null;
  try {
    switch (s.action) {
      case 'goto': {
        const target = await assertPublicUrl(new URL(s.value ?? '', page.url()).toString());
        response = await page.goto(target.toString(), { waitUntil: 'load', timeout: NAV_TIMEOUT_MS });
        break;
      }
      case 'click':
        await page.locator(s.selector!).first().click({ timeout: STEP_TIMEOUT_MS });
        break;
      case 'fill':
        await page.locator(s.selector!).first().fill(s.value ?? '', { timeout: STEP_TIMEOUT_MS });
        break;
      case 'press':
        if (s.selector) await page.locator(s.selector).first().press(s.value || 'Enter', { timeout: STEP_TIMEOUT_MS });
        else await page.keyboard.press(s.value || 'Enter');
        break;
      case 'wait':
        if (s.selector) await page.locator(s.selector).first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS });
        else await page.waitForTimeout(Math.min(Math.max(Number(s.value) || 1000, 0), STEP_TIMEOUT_MS));
        break;
    }
    await page.waitForLoadState('load', { timeout: STEP_TIMEOUT_MS }).catch(() => undefined);
  } catch (e: any) {
    if (e instanceof BadRequestException) throw e;
    throw new BadRequestException(`${label} falló: ${navigationError(e, proxy).replace('No se pudo abrir la página: ', '')}`);
  }
  return response;
}

/** Core Web Vitals de la última carga de página (Performance API del navegador). */
async function measurePerformance(page: Page): Promise<{ metrics: PerformanceMetrics; loadMs: number | null }> {
  const raw = await page
    .evaluate(
      () =>
        new Promise<{ lcp: number | null; cls: number | null; fcp: number | null; ttfb: number | null; dcl: number | null; load: number | null; requests: number; transferKb: number }>((resolve) => {
          let lcp: number | null = null;
          let cls = 0;
          try {
            new PerformanceObserver((list) => {
              for (const e of list.getEntries() as any[]) lcp = e.renderTime || e.loadTime || e.startTime;
            }).observe({ type: 'largest-contentful-paint', buffered: true });
            new PerformanceObserver((list) => {
              for (const e of list.getEntries() as any[]) if (!e.hadRecentInput) cls += e.value;
            }).observe({ type: 'layout-shift', buffered: true });
          } catch {
            /* navegador sin soporte */
          }
          setTimeout(() => {
            const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
            const fcp = performance.getEntriesByName('first-contentful-paint')[0];
            const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
            const bytes = resources.reduce((a, r) => a + (r.transferSize || 0), nav?.transferSize || 0);
            resolve({
              lcp,
              cls: Math.round(cls * 1000) / 1000,
              fcp: fcp ? fcp.startTime : null,
              ttfb: nav ? nav.responseStart : null,
              dcl: nav ? nav.domContentLoadedEventEnd : null,
              load: nav && nav.loadEventEnd > 0 ? nav.loadEventEnd : null,
              requests: resources.length + 1,
              transferKb: Math.round(bytes / 1024),
            });
          }, 500);
        }),
    )
    .catch(() => ({ lcp: null, cls: null, fcp: null, ttfb: null, dcl: null, load: null, requests: 0, transferKb: 0 }));
  const r = (v: number | null) => (v === null ? null : Math.round(v));
  const metrics = buildPerformance({
    lcpMs: r(raw.lcp),
    cls: raw.cls,
    fcpMs: r(raw.fcp),
    ttfbMs: r(raw.ttfb),
    domContentLoadedMs: r(raw.dcl),
    requests: raw.requests,
    transferKb: raw.transferKb,
  });
  return { metrics, loadMs: r(raw.load) };
}

/**
 * Recorre la página con Tab (como un usuario de teclado) y comprueba:
 * foco visible en cada elemento (WCAG 2.4.7), trampas de foco (2.1.2) y enlace para saltar al contenido (2.4.1).
 */
async function runKeyboardTest(page: Page): Promise<KeyboardResult> {
  // Sin transiciones: si no, el estilo de foco se lee a mitad de la animación
  const noMotion = await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' });
  try {
    return await tabThrough(page);
  } finally {
    // El recorrido sigue usando esta página: se deja como estaba
    await noMotion.evaluate((el) => (el as HTMLElement).remove()).catch(() => undefined);
    await page
      .evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur?.();
        window.scrollTo(0, 0);
      })
      .catch(() => undefined);
  }
}

async function tabThrough(page: Page): Promise<KeyboardResult> {
  const focusableCount = await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    window.scrollTo(0, 0);
    const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"], summary, iframe';
    return Array.from(document.querySelectorAll(sel)).filter((el) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      const s = getComputedStyle(el as HTMLElement);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    }).length;
  });

  const seen: number[] = [];
  const examples: string[] = [];
  let without = 0;
  let trapDetected = false;
  let trapElement: string | null = null;
  let firstIsSkipLink = false;
  let completedCycle = false;
  let lastId = -1;
  let repeats = 0;

  for (let i = 0; i < MAX_TAB_STOPS; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body || el === document.documentElement) return null;
      const w = window as any;
      w.__uaIds ??= new WeakMap();
      w.__uaNext ??= 1;
      if (!w.__uaIds.has(el)) w.__uaIds.set(el, w.__uaNext++);
      const text = (el.getAttribute('aria-label') || el.textContent || (el as HTMLInputElement).placeholder || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      const label = `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${text ? ` "${text}"` : ''}`;
      const snap = (s: CSSStyleDeclaration) =>
        [
          s.outlineStyle === 'none' || parseFloat(s.outlineWidth) === 0 ? 'none' : `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`,
          s.boxShadow, s.backgroundColor, s.borderColor, s.color, s.textDecorationLine,
        ].join('|');
      const focused = snap(getComputedStyle(el));
      el.blur();
      const unfocused = snap(getComputedStyle(el));
      el.focus({ preventScroll: true });
      const href = el.getAttribute('href') ?? '';
      return {
        id: w.__uaIds.get(el) as number,
        label,
        iframe: el.tagName === 'IFRAME',
        inModal: !!el.closest('[aria-modal="true"], dialog[open]'),
        visibleFocus: focused !== unfocused,
        skip: el.tagName === 'A' && href.startsWith('#') && /saltar|skip|ir al contenido|contenido principal|main content/i.test(text),
      };
    });

    if (!info) {
      if (seen.length) {
        completedCycle = true;
        break;
      }
      continue;
    }
    if (seen.length && info.id === seen[0]) {
      completedCycle = true;
      break;
    }
    if (i === 0 || !seen.length) firstIsSkipLink = info.skip;
    // Un iframe de otro origen retiene el foco mientras se recorre por dentro; no es trampa.
    if (!info.iframe && !info.inModal) {
      if (info.id === lastId) repeats++;
      else repeats = 0;
      const loopedBack = info.id !== lastId && seen.includes(info.id);
      if (repeats >= 2 || loopedBack) {
        trapDetected = true;
        trapElement = info.label;
        break;
      }
    }
    lastId = info.id;
    if (!seen.includes(info.id)) {
      seen.push(info.id);
      if (!info.visibleFocus && !info.iframe) {
        without++;
        if (examples.length < 5) examples.push(info.label);
      }
    }
  }

  const result = {
    tabStops: seen.length,
    focusableCount,
    withoutVisibleFocus: without,
    examplesWithoutFocus: examples,
    trapDetected,
    trapElement,
    firstIsSkipLink,
    completedCycle,
  };
  return { ...result, score: keyboardScore(result) };
}

async function dismissCookieBanners(page: Page) {
  const labels = /^(aceptar|aceptar todo|aceptar todas|acepto|entendido|accept|accept all|agree|ok|got it)$/i;
  try {
    const btn = page.getByRole('button', { name: labels }).first();
    if (await btn.isVisible({ timeout: 800 })) {
      await btn.click({ timeout: 1500 });
      await page.waitForTimeout(400);
    }
  } catch {
    /* no hay banner */
  }
}



/**
 * Escritorio:
 * - full: página completa a 1x (respaldo e informes anteriores).
 * - tiles: trozos de 1400 px a 1x para la IA.
 * - sections: una pantalla (900 px) por imagen a 2x, para que el usuario vea cada parte con detalle.
 */
async function desktopScreenshots(page: Page): Promise<{ full: Buffer; tiles: Buffer[]; sections: Buffer[] }> {
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const total = Math.min(Math.max(height, DESKTOP_VIEWPORT.height), MAX_SCREENSHOT_HEIGHT);
  const shot = (y: number, h: number, scale: 'css' | 'device', quality: number) =>
    page.screenshot({ type: 'jpeg', quality, fullPage: true, scale, clip: { x: 0, y, width: DESKTOP_VIEWPORT.width, height: h } });
  const full = await shot(0, total, 'css', 70);
  const tiles: Buffer[] = [];
  for (let y = 0; y < total && tiles.length < MAX_DESKTOP_TILES; y += DESKTOP_TILE_HEIGHT) {
    tiles.push(await shot(y, Math.min(DESKTOP_TILE_HEIGHT, total - y), 'css', 70));
  }
  const sections: Buffer[] = [];
  for (let y = 0; y < total && sections.length < MAX_DESKTOP_SECTIONS; y += DESKTOP_SECTION_HEIGHT) {
    const h = Math.min(DESKTOP_SECTION_HEIGHT, total - y);
    if (h < 120 && sections.length) break; // un resto de pocos píxeles no aporta
    sections.push(await shot(y, h, 'device', SECTION_QUALITY));
  }
  return { full, tiles, sections };
}

/** Móvil (ya a 2x): página completa, una pantalla por sección para el usuario y las primeras pantallas para la IA. */
async function mobileScreenshots(page: Page): Promise<{ full: Buffer; tiles: Buffer[]; sections: Buffer[] }> {
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const total = Math.min(Math.max(height, MOBILE_VIEWPORT.height), MAX_MOBILE_HEIGHT);
  const shot = (y: number, h: number, quality: number) =>
    page.screenshot({ type: 'jpeg', quality, fullPage: true, clip: { x: 0, y, width: MOBILE_VIEWPORT.width, height: h } });
  const full = await shot(0, total, 70);
  const sections: Buffer[] = [];
  for (let y = 0; y < total && sections.length < Math.max(MAX_MOBILE_SECTIONS, MAX_MOBILE_TILES); y += MOBILE_VIEWPORT.height) {
    const h = Math.min(MOBILE_VIEWPORT.height, total - y);
    if (h < 120 && sections.length) break;
    sections.push(await shot(y, h, SECTION_QUALITY));
  }
  return { full, tiles: sections.slice(0, MAX_MOBILE_TILES), sections: sections.slice(0, MAX_MOBILE_SECTIONS) };
}

async function runAxe(page: Page): Promise<Omit<AccessibilityResult, 'keyboard' | 'score'>> {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const locale = require('axe-core/locales/es.json');
  const raw = await page.evaluate(async (esLocale) => {
    // @ts-ignore axe se inyecta en la página
    window.axe.configure({ locale: esLocale }); // mensajes en español
    // @ts-ignore
    const r = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
      resultTypes: ['violations'],
    });
    return {
      passes: r.passes.length,
      incomplete: r.incomplete.length,
      violations: r.violations.map((v: any) => ({
        ruleId: v.id,
        impact: v.impact,
        tags: v.tags,
        description: v.description,
        help: v.help,
        helpUrl: v.helpUrl,
        nodes: v.nodes.map((n: any) => ({ target: n.target.join(' '), html: n.html })),
      })),
    };
  }, locale);

  const violations: AxeViolationSummary[] = raw.violations.map((v: any) => ({
    ruleId: v.ruleId,
    impact: v.impact,
    wcag: formatWcagTags(v.tags),
    description: v.description,
    help: v.help,
    helpUrl: v.helpUrl,
    nodesCount: v.nodes.length,
    exampleSelectors: v.nodes.slice(0, 3).map((n: any) => n.target),
    exampleHtml: (v.nodes[0]?.html ?? '').slice(0, 250),
  }));

  return {
    violations,
    passesCount: raw.passes,
    incompleteCount: raw.incomplete,
    axeScore: accessibilityScore(raw.passes, violations),
  };
}

/** wcag143 -> "WCAG 1.4.3"; wcag2aa -> "Nivel AA" */
function formatWcagTags(tags: string[]): string[] {
  const out = new Set<string>();
  for (const t of tags) {
    const sc = /^wcag(\d)(\d)(\d+)$/.exec(t);
    if (sc) out.add(`WCAG ${sc[1]}.${sc[2]}.${sc[3]}`);
    const lvl = /^wcag2\d?(a{1,3})$/.exec(t);
    if (lvl) out.add(`Nivel ${lvl[1].toUpperCase()}`);
    if (t === 'best-practice') out.add('Buena práctica');
  }
  return [...out];
}

async function extractDom(page: Page): Promise<DomSummary> {
  return page.evaluate(() => {
    const visible = (el: Element) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      const s = getComputedStyle(el as HTMLElement);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const txt = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const clip = (s: string, n = 80) => (s.length > n ? s.slice(0, n) + '…' : s);

    const labelFor = (field: Element): string | null => {
      const id = field.getAttribute('id');
      if (id) {
        const l = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (l && txt(l)) return clip(txt(l));
      }
      const parent = field.closest('label');
      if (parent && txt(parent)) return clip(txt(parent));
      const aria = field.getAttribute('aria-label');
      if (aria) return clip(aria);
      const labelledBy = field.getAttribute('aria-labelledby');
      if (labelledBy) {
        const t = labelledBy.split(' ').map((i) => txt(document.getElementById(i))).join(' ').trim();
        if (t) return clip(t);
      }
      return null;
    };

    const fontSizes: Record<string, number> = {};
    const fontFamilies = new Set<string>();
    const textColors: Record<string, number> = {};
    const bgColors: Record<string, number> = {};
    const all = Array.from(document.body?.querySelectorAll('*') ?? []).slice(0, 4000);
    for (const el of all) {
      const s = getComputedStyle(el);
      if (s.backgroundColor && s.backgroundColor !== 'rgba(0, 0, 0, 0)') {
        bgColors[s.backgroundColor] = (bgColors[s.backgroundColor] ?? 0) + 1;
      }
      const hasOwnText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim().length > 1);
      if (!hasOwnText || !visible(el)) continue;
      const size = `${Math.round(parseFloat(s.fontSize))}px`;
      fontSizes[size] = (fontSizes[size] ?? 0) + 1;
      fontFamilies.add(s.fontFamily.split(',')[0].replace(/["']/g, '').trim());
      textColors[s.color] = (textColors[s.color] ?? 0) + 1;
    }
    const top = (m: Record<string, number>, n: number) =>
      Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);

    const buttons = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]')).filter(visible);
    const links = Array.from(document.querySelectorAll('a[href]')).filter(visible);
    const navLinks = Array.from(document.querySelectorAll('nav a, header a, [role="navigation"] a')).filter(visible)
      .map((a) => clip(txt(a) || a.getAttribute('aria-label') || '(sin texto)', 40)).slice(0, 30);

    const forms = Array.from(document.querySelectorAll('form')).slice(0, 5).map((f) => ({
      fields: Array.from(f.querySelectorAll('input:not([type="hidden"]), select, textarea')).slice(0, 20).map((el) => ({
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute('type') ?? el.tagName.toLowerCase(),
        label: labelFor(el),
        placeholder: el.getAttribute('placeholder'),
        required: el.hasAttribute('required') || el.getAttribute('aria-required') === 'true',
      })),
      submitText: clip(txt(f.querySelector('button[type="submit"], input[type="submit"], button')) || '', 40) || null,
    }));

    const images = Array.from(document.images);
    const mainText = txt(document.querySelector('main') ?? document.body);

    return {
      lang: document.documentElement.getAttribute('lang'),
      metaDescription: document.querySelector('meta[name="description"]')?.getAttribute('content') ?? null,
      hasViewportMeta: !!document.querySelector('meta[name="viewport"]'),
      headings: Array.from(document.querySelectorAll('h1, h2, h3, h4')).filter(visible).slice(0, 40)
        .map((h) => ({ level: Number(h.tagName[1]), text: clip(txt(h)) })),
      landmarks: {
        header: document.querySelectorAll('header, [role="banner"]').length,
        nav: document.querySelectorAll('nav, [role="navigation"]').length,
        main: document.querySelectorAll('main, [role="main"]').length,
        footer: document.querySelectorAll('footer, [role="contentinfo"]').length,
        aside: document.querySelectorAll('aside, [role="complementary"]').length,
      },
      navLinks,
      linksCount: links.length,
      emptyLinks: links.filter((a) => !txt(a) && !a.getAttribute('aria-label') && !a.querySelector('img[alt]:not([alt=""])')).length,
      buttons: buttons.map((b) => clip(txt(b) || (b as HTMLInputElement).value || b.getAttribute('aria-label') || '(sin texto)', 40)).slice(0, 30),
      iconOnlyButtons: buttons.filter((b) => !txt(b) && !(b as HTMLInputElement).value).length,
      forms,
      images: {
        total: images.length,
        withoutAlt: images.filter((i) => !i.hasAttribute('alt')).length,
      },
      hasSearch: !!document.querySelector('input[type="search"], [role="search"], input[name*="search" i], input[name="q"]'),
      hasBreadcrumb: !!document.querySelector('[aria-label*="breadcrumb" i], .breadcrumb, nav ol'),
      hasSkipLink: Array.from(document.querySelectorAll('a[href^="#"]')).slice(0, 5).some((a) => /saltar|skip/i.test(txt(a))),
      fontSizesPx: Object.fromEntries(Object.entries(fontSizes).sort((a, b) => b[1] - a[1]).slice(0, 8)),
      fontFamilies: [...fontFamilies].slice(0, 6),
      textColors: top(textColors, 6),
      backgroundColors: top(bgColors, 6),
      horizontalScrollOnMobile: false,
      smallTapTargetsOnMobile: 0,
      visibleTextSample: clip(mainText, 2500),
    };
  });
}
