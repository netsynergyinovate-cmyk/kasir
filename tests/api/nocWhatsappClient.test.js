import { describe, it, expect, vi, afterEach } from 'vitest';
import { sendWaMessage, nocBaseUrl, fetchWaInbox } from '../../api/_lib/nocWhatsappClient.js';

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

  it('antre ke /api/v1/wa/messages NOC dengan Bearer key', async () => {
    const fetchFn = mockFetch(202, { data: { id: 'uuid-1', status: 'pending' } });
    const result = await sendWaMessage(cfg, { number: '6281', message: 'hi' });
    expect(result.ok).toBe(true);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://noc.example.id/api/v1/wa/messages');
    expect(init.headers.Authorization).toBe('Bearer noc_abc');
    expect(JSON.parse(init.body)).toEqual({ to: '6281', text: 'hi' });
  });

  it('ikut kirim struk untuk gambar bukti lunas NOC bila diberi', async () => {
    const fetchFn = mockFetch(202, { data: { id: 'uuid-1', image: 'uuid-1' } });
    const receipt = { code: 'INV-1', custName: 'Ani', amount: 1, paidAt: '2026-12-03T00:00:00.000Z' };
    await sendWaMessage(cfg, { number: '6281', message: 'hi', receipt });
    expect(JSON.parse(fetchFn.mock.calls[0][1].body)).toEqual({ to: '6281', text: 'hi', receipt });
    await sendWaMessage(cfg, { number: '6281', receipt });
    expect(JSON.parse(fetchFn.mock.calls[1][1].body)).toEqual({ to: '6281', receipt }, 'teks disusun NOC');
  });

  it.each([
    [200, { data: { id: 'x' } }],
    [202, { error: 'tanpa id' }],
    [403, { error: 'FORBIDDEN' }],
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

  it('membaca inbox dengan kursor after dan meneruskan next', async () => {
    const fetchFn = mockFetch(200, { data: [{ id: 7, phone: '6281', text: 'hai' }], next: 7 });
    const page = await fetchWaInbox(cfg, 5, 10);
    expect(fetchFn.mock.calls[0][0]).toBe('https://noc.example.id/api/v1/wa/inbox?after=5&limit=10');
    expect(page).toMatchObject({ ok: true, next: 7, data: [{ id: 7 }] });

    mockFetch(401, { error: 'INVALID_API_KEY' });
    const bad = await fetchWaInbox(cfg, 5);
    expect(bad).toMatchObject({ ok: false, data: [], next: 5 });
  });
});
