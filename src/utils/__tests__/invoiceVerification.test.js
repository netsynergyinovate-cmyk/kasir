import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildVerificationUrl, isValidVerificationToken, toPublicVerification } from '../invoiceVerification';

const TOKEN = '3f2a9c1be47d4e0a8b6c5d7e9f102345';

describe('invoiceVerification', () => {
  it('hanya menerima token 32 karakter hex huruf kecil', () => {
    expect(isValidVerificationToken(TOKEN)).toBe(true);
    expect(isValidVerificationToken(TOKEN.toUpperCase())).toBe(false);
    expect(isValidVerificationToken('INV-012/SDN01/NSI/XI/2026')).toBe(false);
    expect(isValidVerificationToken(TOKEN.slice(1))).toBe(false);
    expect(isValidVerificationToken(undefined)).toBe(false);
  });

  it('membangun URL verifikasi dari origin aplikasi', () => {
    expect(buildVerificationUrl(TOKEN, 'https://kasir.example.com/')).toBe(`https://kasir.example.com/verifikasi/${TOKEN}`);
    expect(buildVerificationUrl(undefined, 'https://kasir.example.com')).toBeNull();
  });

  it('respons publik hanya berisi data yang tercetak di dokumen', () => {
    const out = toPublicVerification(
      { id: 7, client_id: 3, verification_token: TOKEN, kind: 'invoice', invoice_number: 'INV-001/A/NSI/I/2026', issued_date: '2026-01-01', due_date: '2026-01-31', amount: '300000.00', status: 'paid', method: 'TRANSFER', created_at: '2026-01-01T00:00:00Z' },
      { institution_name: 'SDN 01', client_code: 'A' },
      { name: 'PT NET SYNERGY INOVATE', logo_url: null, invoice_cs_name: 'Rina' },
    );
    expect(out).toMatchObject({ invoiceNumber: 'INV-001/A/NSI/I/2026', amount: 300000, status: 'paid', institutionName: 'SDN 01', signerName: 'Rina' });
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(out).not.toHaveProperty('id');
  });
});

describe('api/instansi/verify', () => {
  const maybeSingle = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    maybeSingle.mockReset();
    vi.doMock('../../../api/_lib/supabaseAdmin.js', () => ({
      getServiceClient: () => ({
        from: (table) => ({
          select: () => ({
            eq: () => ({
              maybeSingle: () => (table === 'company_settings'
                ? Promise.resolve({ data: { name: 'PT NET SYNERGY INOVATE', invoice_cs_name: 'Rina' }, error: null })
                : maybeSingle()),
            }),
          }),
        }),
      }),
    }));
  });

  const call = async (query, method = 'GET') => {
    const { default: handler } = await import('../../../api/instansi/verify.js');
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
    await handler({ method, query, url: '/api/instansi/verify' }, res);
    return res;
  };

  it('menolak token yang formatnya salah tanpa menyentuh database', async () => {
    const res = await call({ token: 'INV-001' });
    expect(res.code).toBe(404);
    expect(maybeSingle).not.toHaveBeenCalled();
  });

  it('404 kalau token tidak terdaftar', async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });
    const res = await call({ token: TOKEN });
    expect(res.code).toBe(404);
    expect(res.body.valid).toBe(false);
  });

  it('mengembalikan data dokumen kalau token cocok', async () => {
    maybeSingle.mockResolvedValue({ data: { kind: 'faktur', invoice_number: 'FKT-001', issued_date: '2026-01-01', amount: 150000, status: 'paid', created_at: '2026-01-01T00:00:00Z', client: { institution_name: 'SDN 01', client_code: 'A' } }, error: null });
    const res = await call({ token: TOKEN });
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ valid: true, document: { kind: 'faktur', invoiceNumber: 'FKT-001', institutionName: 'SDN 01', signerName: 'Rina' } });
    expect(res.headers['Cache-Control']).toBe('no-store');
  });

  it('hanya menerima GET', async () => {
    expect((await call({ token: TOKEN }, 'POST')).code).toBe(405);
  });
});
