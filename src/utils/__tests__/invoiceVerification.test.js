import { describe, it, expect, vi } from 'vitest';
import { buildVerificationUrl, isValidVerificationToken, toPublicVerification, fetchVerification } from '../invoiceVerification';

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

describe('fetchVerification (RPC verify_instansi_invoice)', () => {
  const clientReturning = (result) => ({ rpc: vi.fn().mockResolvedValue(result) });

  it('menolak token yang formatnya salah tanpa memanggil database', async () => {
    const client = clientReturning({ data: null, error: null });
    expect(await fetchVerification(client, 'INV-001')).toEqual({ status: 'invalid' });
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('invalid kalau token tidak terdaftar', async () => {
    const client = clientReturning({ data: null, error: null });
    expect(await fetchVerification(client, TOKEN)).toEqual({ status: 'invalid' });
    expect(client.rpc).toHaveBeenCalledWith('verify_instansi_invoice', { p_token: TOKEN });
  });

  it('mengembalikan data dokumen kalau token cocok', async () => {
    const client = clientReturning({
      data: {
        invoice: { kind: 'faktur', invoice_number: 'FKT-001', issued_date: '2026-01-01', amount: 150000, status: 'paid', created_at: '2026-01-01T00:00:00Z' },
        client: { institution_name: 'SDN 01', client_code: 'A' },
        settings: { name: 'PT NET SYNERGY INOVATE', invoice_cs_name: 'Rina' },
      },
      error: null,
    });
    expect(await fetchVerification(client, TOKEN)).toMatchObject({
      status: 'valid',
      doc: { kind: 'faktur', invoiceNumber: 'FKT-001', institutionName: 'SDN 01', signerName: 'Rina', amount: 150000 },
    });
  });

  it('error dari database tidak dianggap dokumen palsu', async () => {
    const client = clientReturning({ data: null, error: { message: 'boom' } });
    expect((await fetchVerification(client, TOKEN)).status).toBe('error');
  });
});
