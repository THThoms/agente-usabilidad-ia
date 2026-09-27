import { BadRequestException } from '@nestjs/common';
import { promises as dns } from 'dns';
import * as net from 'net';
import * as http from 'http';

/**
 * Protección SSRF: el agente abre URLs que escribe cualquier usuario, así que no debe
 * poder usarse para ver la red interna (router, bases de datos, el propio backend…).
 *
 * - assertPublicUrl: valida la URL inicial y da un mensaje claro.
 * - GuardProxy: todo el tráfico del navegador pasa por un proxy local que resuelve el DNS,
 *   rechaza IPs privadas y se conecta a la IP ya validada. Así se cubren redirecciones,
 *   iframes, fetch, WebSockets y el DNS rebinding (el interceptor de Playwright no ve
 *   las redirecciones, por eso no basta con page.route).
 */

export function privateUrlsAllowed(): boolean {
  return process.env.USABILITY_ALLOW_PRIVATE_URLS === 'true';
}

/** Expande una IPv6 a sus 8 grupos de 16 bits. Devuelve null si no es válida. */
function expandIPv6(ip: string): number[] | null {
  let s = ip.toLowerCase().split('%')[0];
  // Parte IPv4 embebida al final (::ffff:1.2.3.4)
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    if (!net.isIPv4(v4[1])) return null;
    const [a, b, c, d] = v4[1].split('.').map(Number);
    s = s.slice(0, -v4[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

function isPrivateIPv4(ip: string): boolean {
  const [a, b, c] = ip.split('.').map(Number);
  return (
    a === 0 || // "esta red"
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local / metadatos de nube
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF / TEST-NET-1
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // pruebas de red
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast (224/4), reservado (240/4) y broadcast 255.255.255.255
  );
}

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return isPrivateIPv4(ip);
  const g = expandIPv6(ip);
  if (!g) return true; // lo que no se puede interpretar se trata como no seguro
  const zeroPrefix = (n: number) => g.slice(0, n).every((x) => x === 0);
  const embeddedV4 = () => `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;

  if (g.every((x) => x === 0)) return true; // ::
  if (zeroPrefix(7) && g[7] === 1) return true; // ::1
  if (zeroPrefix(5) && g[5] === 0xffff) return isPrivateIPv4(embeddedV4()); // ::ffff:a.b.c.d (IPv4 mapeada)
  if (zeroPrefix(6)) return isPrivateIPv4(embeddedV4()); // ::a.b.c.d (IPv4 compatible, obsoleta)
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPrivateIPv4(embeddedV4()); // NAT64
  const first = g[0];
  return (
    (first & 0xfe00) === 0xfc00 || // fc00::/7 únicas locales
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (first & 0xff00) === 0xff00 || // ff00::/8 multicast
    first === 0x2001 && g[1] === 0x0db8 // 2001:db8::/32 documentación
  );
}

const DNS_CACHE_MS = 60_000;
const dnsCache = new Map<string, { privateHost: boolean; resolved: boolean; addresses: string[]; at: number }>();

/** Resuelve el host y dice si alguna de sus IPs es privada (con caché de 1 minuto). */
export async function lookupHost(hostname: string): Promise<{ privateHost: boolean; resolved: boolean; addresses: string[] }> {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host)) return { privateHost: isPrivateAddress(host), resolved: true, addresses: [host] };
  if (host === 'localhost' || host.endsWith('.localhost')) return { privateHost: true, resolved: true, addresses: [] };

  const cached = dnsCache.get(host);
  if (cached && Date.now() - cached.at < DNS_CACHE_MS) return cached;
  const addresses = (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  const entry = { privateHost: addresses.some(isPrivateAddress), resolved: addresses.length > 0, addresses, at: Date.now() };
  dnsCache.set(host, entry);
  if (dnsCache.size > 500) dnsCache.delete(dnsCache.keys().next().value!);
  return entry;
}

/** Solo URLs http(s) públicas. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BadRequestException('La URL no es válida.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new BadRequestException('Solo se permiten URLs http o https.');
  }
  if (privateUrlsAllowed()) return url;

  const { privateHost, resolved } = await lookupHost(url.hostname);
  if (!resolved) throw new BadRequestException(`No se pudo resolver el dominio ${url.hostname}.`);
  if (privateHost) {
    throw new BadRequestException('La URL apunta a una red privada o local; solo se evalúan sitios públicos.');
  }
  return url;
}

/**
 * Proxy HTTP local (solo 127.0.0.1, puerto aleatorio) por el que pasa el navegador.
 * - HTTPS y WebSockets llegan como CONNECT host:puerto → se valida y se abre un túnel a la IP validada.
 * - HTTP plano llega con la URL absoluta → se valida y se reenvía a la IP validada.
 */
export class GuardProxy {
  readonly blocked: string[] = [];
  private server: http.Server | null = null;
  private port = 0;

  async start(): Promise<void> {
    const server = http.createServer((req, res) => this.onHttp(req, res));
    server.on('connect', (req, socket, head) => this.onConnect(req, socket as net.Socket, head));
    server.on('clientError', (_e, socket) => socket.destroy());
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    this.server = server;
    this.port = (server.address() as net.AddressInfo).port;
  }

  /** Opción `proxy` de Playwright. `<-loopback>` evita que Chromium se salte el proxy para localhost. */
  get playwrightProxy() {
    return { server: `http://127.0.0.1:${this.port}`, bypass: '<-loopback>' };
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    if (!s) return;
    s.closeAllConnections?.();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }

  private record(target: string) {
    if (this.blocked.length < 50) this.blocked.push(target.slice(0, 200));
  }

  /** Devuelve una IP pública validada para el host, o null si está prohibido. */
  private async resolveSafe(host: string): Promise<string | null> {
    const { privateHost, resolved, addresses } = await lookupHost(host);
    if (!resolved || privateHost || !addresses.length) return null;
    return addresses[0];
  }

  private async onConnect(req: http.IncomingMessage, client: net.Socket, head: Buffer) {
    client.on('error', () => undefined);
    const target = req.url ?? '';
    const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(target);
    const ip = m ? await this.resolveSafe(m[1]) : null;
    if (!m || !ip) {
      this.record(`https://${target}`);
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const upstream = net.connect(Number(m[2]), ip, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
  }

  private async onHttp(req: http.IncomingMessage, res: http.ServerResponse) {
    let url: URL;
    try {
      url = new URL(req.url ?? '');
    } catch {
      res.writeHead(400).end();
      return;
    }
    const ip = url.protocol === 'http:' ? await this.resolveSafe(url.hostname) : null;
    if (!ip) {
      this.record(url.href);
      res.writeHead(403).end();
      return;
    }
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: url.host };
    delete headers['proxy-connection'];
    const upstream = http.request(
      { host: ip, port: url.port || 80, method: req.method, path: url.pathname + url.search, headers, setHost: false },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on('error', () => res.headersSent ? res.destroy() : res.writeHead(502).end());
    req.pipe(upstream);
  }
}
