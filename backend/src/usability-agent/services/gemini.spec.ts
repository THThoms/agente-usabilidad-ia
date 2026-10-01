import { GeminiQuotaError, GeminiService } from './gemini.service';

describe('GeminiService con varias API keys', () => {
  const env = { ...process.env };
  const quota = JSON.stringify({ error: { code: 429, message: 'You exceeded your current quota, please check your plan and billing details.' } });
  const ok = JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] });
  let usedKeys: string[];

  beforeEach(() => {
    usedKeys = [];
    process.env.GEMINI_API_KEY = 'clave-1';
    process.env.GEMINI_API_KEYS = ' clave-2 , clave-1 ,';
  });
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  const mockFetch = (exhausted: string[]) =>
    jest.spyOn(global, 'fetch').mockImplementation(async (_url, init: any) => {
      const key = init.headers['x-goog-api-key'];
      usedKeys.push(key);
      return new Response(exhausted.includes(key) ? quota : ok, { status: exhausted.includes(key) ? 429 : 200 });
    });

  it('junta las keys sin repetir y en orden', () => {
    expect(new GeminiService().apiKeys).toEqual(['clave-1', 'clave-2']);
  });

  it('si la primera key agota la cuota, usa la segunda en la misma consulta', async () => {
    mockFetch(['clave-1']);
    const g = new GeminiService();
    await expect(g.generateJson('s', 'u')).resolves.toEqual({ ok: true });
    expect(usedKeys).toEqual(['clave-1', 'clave-2']);
    // la siguiente consulta va directo a la segunda key
    await g.generateJson('s', 'u');
    expect(usedKeys).toEqual(['clave-1', 'clave-2', 'clave-2']);
    expect(g.quotaExhausted).toBe(false);
  });

  it('cuando todas las keys agotan la cuota, avisa y deja de llamar', async () => {
    mockFetch(['clave-1', 'clave-2']);
    const g = new GeminiService();
    await expect(g.generateJson('s', 'u')).rejects.toBeInstanceOf(GeminiQuotaError);
    expect(g.quotaExhausted).toBe(true);
    await expect(g.generateJson('s', 'u')).rejects.toBeInstanceOf(GeminiQuotaError);
    expect(usedKeys).toEqual(['clave-1', 'clave-2']); // no hubo más llamadas
  });
});
