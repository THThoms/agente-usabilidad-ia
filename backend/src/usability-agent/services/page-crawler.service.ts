import { BadRequestException, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { promises as dns } from 'dns';
import * as net from 'net';
import { Browser, chromium, Page } from 'playwright';
import { AccessibilityResult, AxeViolationSummary, DomSummary, PageSnapshot } from '../domain/report.types';

const DESKTOP_VIEWPORT = { width: 1366, height: 768 };
const MOBILE_VIEWPORT = { width: 390, height: 844 };
const MAX_SCREENSHOT_HEIGHT = 5000;
const NAV_TIMEOUT_MS = Number(process.env.USABILITY_NAV_TIMEOUT_MS ?? 45000);

/**
 * Abre la página con un navegador real (Playwright), toma capturas de escritorio y móvil,
 * extrae un resumen del DOM y ejecuta axe-core (WCAG 2.x).
 */
@Injectable()
export class PageCrawlerService implements OnModuleDestroy {
  private readonly logger = new Logger(PageCrawlerService.name);
  private browser: Browser | null = null;

  async onModuleDestroy() {
    await this.browser?.close().catch(() => undefined);
  }

  private async getBrowser(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    this.browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    return this.browser;
  }

  /** Solo URLs http(s) públicas: evita que el agente se use para escanear la red interna. */
  async assertPublicUrl(raw: string): Promise<URL> {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new BadRequestException('La URL no es válida.');
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new BadRequestException('Solo se permiten URLs http o https.');
    }
    if (process.env.USABILITY_ALLOW_PRIVATE_URLS === 'true') return url;

    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = net.isIP(host)
      ? [host]
      : (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    if (addresses.length === 0) throw new BadRequestException(`No se pudo resolver el dominio ${host}.`);
    if (addresses.some(isPrivateAddress)) {
      throw new BadRequestException('La URL apunta a una red privada o local; solo se evalúan sitios públicos.');
    }
    return url;
  }

  async capture(rawUrl: string): Promise<{ snapshot: PageSnapshot; accessibility: AccessibilityResult }> {
    const url = await this.assertPublicUrl(rawUrl);
    const browser = await this.getBrowser();

    // ---------- Escritorio ----------
    const desktop = await browser.newContext({ viewport: DESKTOP_VIEWPORT, locale: 'es-EC' });
    const page = await desktop.newPage();
    const consoleErrors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && consoleErrors.length < 15 && consoleErrors.push(m.text().slice(0, 200)));

    try {
      const started = Date.now();
      const response = await page.goto(url.toString(), { waitUntil: 'load', timeout: NAV_TIMEOUT_MS }).catch((e) => {
        throw new BadRequestException(`No se pudo abrir la página: ${e.message.split('\n')[0]}`);
      });
      const loadTimeMs = Date.now() - started;
      await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
      await dismissCookieBanners(page);

      const dom = await extractDom(page);
      const accessibility = await runAxe(page);
      const desktopScreenshot = await fullPageScreenshot(page);

      // ---------- Móvil ----------
      const mobileCtx = await browser.newContext({
        viewport: MOBILE_VIEWPORT, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'es-EC',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      });
      try {
        const mobile = await mobileCtx.newPage();
        await mobile.goto(page.url(), { waitUntil: 'load', timeout: NAV_TIMEOUT_MS });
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
        const mobileScreenshot = await mobile.screenshot({ type: 'jpeg', quality: 70 });

        return {
          accessibility,
          snapshot: {
            requestedUrl: url.toString(),
            finalUrl: page.url(),
            title: await page.title(),
            loadTimeMs,
            httpStatus: response?.status() ?? null,
            desktopScreenshot,
            mobileScreenshot,
            dom,
            consoleErrors,
          },
        };
      } finally {
        await mobileCtx.close().catch(() => undefined);
      }
    } finally {
      await desktop.close().catch(() => undefined);
    }
  }
}

// ----------------------------------------------------------------------------

function isPrivateAddress(ip: string): boolean {
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
  }
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 10 || a === 127 || a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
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

async function fullPageScreenshot(page: Page): Promise<Buffer> {
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const clipHeight = Math.min(Math.max(height, DESKTOP_VIEWPORT.height), MAX_SCREENSHOT_HEIGHT);
  return page.screenshot({
    type: 'jpeg',
    quality: 70,
    fullPage: true,
    clip: { x: 0, y: 0, width: DESKTOP_VIEWPORT.width, height: clipHeight },
  });
}

async function runAxe(page: Page): Promise<AccessibilityResult> {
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
    score: accessibilityScore(raw.passes, violations),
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

/**
 * Puntaje de accesibilidad (0-100): reglas aprobadas frente a reglas incumplidas
 * ponderadas por impacto (crítico 4, grave 3, moderado 2, menor 1).
 */
export function accessibilityScore(passes: number, violations: AxeViolationSummary[]): number {
  const weight = { critical: 4, serious: 3, moderate: 2, minor: 1 } as const;
  const penalty = violations.reduce((acc, v) => acc + (v.impact ? weight[v.impact] : 1), 0);
  if (passes + penalty === 0) return 100;
  return Math.round((100 * passes) / (passes + penalty));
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
