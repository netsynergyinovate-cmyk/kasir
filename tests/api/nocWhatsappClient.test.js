import { describe, it, expect, vi, afterEach } from 'vitest';
import { sendWaMessage, nocBaseUrl } from '../../api/_lib/nocWhatsappClient.js';

const cfg = { url: 'https://noc.example.id/v1/payments', apiKey: 'noc_abc' };

const mockFetch = (status, body) => {
  const fn = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  });
  vi.stubGlobal('fetch', fn);
  return fn;
};

describe('nocWhatsappClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('memakai origin URL Monitoring saja', () => {
    expect(nocBaseUrl('https://noc.example.id/v1/payments')).toBe('https://noc.example.id');
    expect(nocBaseUrl('bukan url')).toBe('');
    expect(nocBaseUrl('')).toBe('');
  });

  it('kirim ke /api/whatsapp/send NOC dengan Bearer key', async () => {
    const fetchFn = mockFetch(200, { ok: true, data: { logId: 'x' } });
    const result = await sendWaMessage(cfg, { number: '6281', message: 'hi' });
    expect(result.ok).toBe(true);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://noc.example.id/api/whatsapp/send');
    expect(init.headers.Authorization).toBe('Bearer noc_abc');
    expect(JSON.parse(init.body)).toEqual({ target: '6281', message: 'hi', alertKind: 'kasir' });
  });

  it.each([
    [200, { ok: false, data: { error: 'Gateway membalas HTTP 500.' } }],
    [503, { error: 'gateway_not_configured' }],
    [401, { error: 'INVALID_API_KEY' }],
    [200, 'Bad gateway'],
  ])('HTTP %i dengan body %j dianggap gagal', async (status, body) => {
    mockFetch(status, body);
    const result = await sendWaMessage(cfg, { number: '6281', message: 'hi' });
    expect(result.ok).toBe(false);
  });

  it('tidak memanggil jaringan bila URL/key kosong', async () => {
    const fetchFn = mockFetch(200, { ok: true });
    const result = await sendWaMessage({ url: '', apiKey: 'noc_abc' }, { number: '6281', message: 'hi' });
    expect(result.ok).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
