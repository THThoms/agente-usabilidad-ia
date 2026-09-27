import * as http from 'http';
import { assertPublicUrl, GuardProxy, isPrivateAddress } from './url-guard';

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1',
    '0.0.0.0', '198.18.0.1', '192.0.2.10', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:c0a8:101', '64:ff9b::a00:1', '::7f00:1',
  ])('%s es privada', (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each(['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])(
    '%s es pública',
    (ip) => expect(isPrivateAddress(ip)).toBe(false),
  );

  it('trata como no segura una dirección que no se puede interpretar', () => {
    expect(isPrivateAddress('zzzz::1::2')).toBe(true);
  });
});

describe('assertPublicUrl', () => {
  const original = process.env.USABILITY_ALLOW_PRIVATE_URLS;
  afterEach(() => (process.env.USABILITY_ALLOW_PRIVATE_URLS = original));

  it.each(['http://localhost:3100', 'http://127.0.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://api.localhost/'])(
    'rechaza %s',
    async (url) => {
      await expect(assertPublicUrl(url)).rejects.toThrow(/privada o local/);
    },
  );

  it('rechaza protocolos que no son http(s)', async () => {
    await expect(assertPublicUrl('file:///etc/passwd')).rejects.toThrow(/http o https/);
    await expect(assertPublicUrl('ftp://8.8.8.8/')).rejects.toThrow(/http o https/);
  });

  it('acepta una IP pública', async () => {
    await expect(assertPublicUrl('https://8.8.8.8/')).resolves.toBeInstanceOf(URL);
  });

  it('permite localhost solo si USABILITY_ALLOW_PRIVATE_URLS=true', async () => {
    process.env.USABILITY_ALLOW_PRIVATE_URLS = 'true';
    await expect(assertPublicUrl('http://localhost:3100')).resolves.toBeInstanceOf(URL);
  });
});

describe('GuardProxy', () => {
  it('bloquea solicitudes HTTP y túneles CONNECT hacia direcciones privadas', async () => {
    const proxy = new GuardProxy();
    await proxy.start();
    const port = Number(new URL(proxy.playwrightProxy.server).port);
    try {
      const status = await new Promise<number>((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: 'http://127.0.0.1:9/secreto' }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }).on('error', reject);
      });
      expect(status).toBe(403);

      const connectStatus = await new Promise<number>((resolve, reject) => {
        http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: '169.254.169.254:443' })
          .on('connect', (res, socket) => {
            socket.destroy();
            resolve(res.statusCode ?? 0);
          })
          .on('error', reject)
          .end();
      });
      expect(connectStatus).toBe(403);
      expect(proxy.blocked).toEqual(['http://127.0.0.1:9/secreto', 'https://169.254.169.254:443']);
    } finally {
      await proxy.stop();
    }
  });
});
