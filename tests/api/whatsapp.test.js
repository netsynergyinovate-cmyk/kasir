import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../../api/_lib/verifySuperadmin.js', () => {
  const verifyStaff = vi.fn();
  // verifyPermission diuji sendiri (verifyPermission.test.js); di sini cukup ikut hasil verifyStaff.
  return { verifySuperadmin: vi.fn(), verifyStaff, verifyPermission: (req) => verifyStaff(req) };
});

vi.mock('../../api/_lib/supabaseAdmin.js', () => ({
  getServiceClient: vi.fn(),
}));

vi.mock('../../api/_lib/nocWhatsappClient.js', async (importOriginal) => ({
  ...(await importOriginal()),
  sendWaMessage: vi.fn(),
  loadWaConfig: vi.fn(),
  fetchWaInbox: vi.fn(),
  fetchWaInboxMedia: vi.fn(),
}));

vi.mock('../../api/_lib/paymentSync.js', () => ({
  syncPayment: vi.fn(),
}));

import { verifySuperadmin, verifyStaff } from '../../api/_lib/verifySuperadmin.js';
import { getServiceClient } from '../../api/_lib/supabaseAdmin.js';
import { sendWaMessage, loadWaConfig, fetchWaInbox, fetchWaInboxMedia } from '../../api/_lib/nocWhatsappClient.js';

import { syncPayment } from '../../api/_lib/paymentSync.js';
import handler from '../../api/whatsapp/index.js';

const makeRes = () => {
  const res = { statusCode: null, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
};

describe('WhatsApp Dispatcher API (/api/whatsapp)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadWaConfig.mockResolvedValue({ url: 'https://noc.test', apiKey: 'noc_saved', enabled: true });
  });

  it('handles GET health check / verification', async () => {
    const res = makeRes();
    await handler({ method: 'GET' }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.service).toBe('kasir-whatsapp-dispatcher');
  });

  it('rejects unsupported methods (PUT, DELETE, etc)', async () => {
    const res = makeRes();
    await handler({ method: 'DELETE' }, res);
    expect(res.statusCode).toBe(405);
  });

  describe('Action: ping', () => {
    it('requires superadmin authentication', async () => {
      verifySuperadmin.mockResolvedValue({ error: { status: 401, message: 'Unauthorized' } });
      const res = makeRes();
      await handler({ method: 'POST', body: { action: 'ping' } }, res);
      expect(res.statusCode).toBe(401);
    });

    it('requires Monitoring config and recipient phone', async () => {
      verifySuperadmin.mockResolvedValue({ adminClient: { from: () => ({ insert: vi.fn() }) } });
      loadWaConfig.mockResolvedValueOnce({ url: '', apiKey: '', enabled: true });
      const res1 = makeRes();
      await handler({ method: 'POST', body: { action: 'ping', to: '0812' } }, res1);
      expect(res1.statusCode).toBe(400);
      expect(sendWaMessage).not.toHaveBeenCalled();

      const res2 = makeRes();
      await handler({ method: 'POST', body: { action: 'ping', to: '' } }, res2);
      expect(res2.statusCode).toBe(400);
    });

    it('sends test message when valid', async () => {
      const mockInsert = vi.fn().mockResolvedValue({ error: null });
      verifySuperadmin.mockResolvedValue({
        adminClient: { from: () => ({ insert: mockInsert }) }
      });
      sendWaMessage.mockResolvedValue({ ok: true, status: 200, body: { success: true } });

      const res = makeRes();
      await handler({
        method: 'POST',
        body: {
          action: 'ping',
          url: 'https://noc.form',
          apiKey: 'noc_form',
          to: '08123456789',
          senderName: 'Super Admin'
        }
      }, res);

      expect(res.statusCode).toBe(200);
      expect(sendWaMessage).toHaveBeenCalledWith({ url: 'https://noc.form', apiKey: 'noc_form' }, {
        number: '628123456789',
        message: expect.stringContaining('Tes koneksi WhatsApp')
      });
      expect(mockInsert).toHaveBeenCalled();
    });
  });

  describe('Action: send-invoice', () => {

    it('requires staff authentication', async () => {
      verifyStaff.mockResolvedValue({ error: { status: 401, message: 'Unauthorized' } });
      const res = makeRes();
      await handler({ method: 'POST', body: { action: 'send-invoice' } }, res);
      expect(res.statusCode).toBe(401);
    });

    it('validates transaction data and phone', async () => {
      verifyStaff.mockResolvedValue({ adminClient: { from: () => ({ insert: vi.fn() }) } });
      const res = makeRes();
      await handler({
        method: 'POST',
        body: { action: 'send-invoice', transaction: null }
      }, res);
      expect(res.statusCode).toBe(400);
    });

    it('sends official invoice markdown message', async () => {
      const mockInsert = vi.fn().mockResolvedValue({ error: null });
      verifyStaff.mockResolvedValue({
        adminClient: { from: () => ({ insert: mockInsert }) },
        callerId: 'staff-1'
      });
      sendWaMessage.mockResolvedValue({ ok: true, status: 200, body: {} });

      const res = makeRes();
      await handler({
        method: 'POST',
        body: {
          action: 'send-invoice',
          transaction: {
            id: 'trx-1',
            invoiceNumber: 'INV/2026/001',
            customerName: 'Budi Santoso',
            customerPhone: '081234567890',
            packageName: 'NET HOME 20 Mbps',
            price: 200000,
            amountPaid: 200000,
            change: 0,
            paymentMethod: 'Cash',
            date: '2026-09-23T10:00:00Z',
            cashierName: 'Admin Kasir'
          },
          customer: { name: 'Budi Santoso', phone: '081234567890', pppoe_id: 'budi_pppoe' },
          companyInfo: {
            name: 'PT Net Synergy Inovate',
            phone: '0811223344',
            token: 'token-dari-klien-diabaikan'
          }
        }
      }, res);

      expect(res.statusCode).toBe(200);
      expect(sendWaMessage).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'noc_saved' }), {
        number: '6281234567890',
        receipt: {
          kind: 'cashier',
          cashier: 'Admin Kasir',
          company: { name: 'PT Net Synergy Inovate', phone: '0811223344' },
          code: 'INV/2026/001',
          custName: 'Budi Santoso',
          custId: 'budi_pppoe',
          packageName: 'NET HOME 20 Mbps',
          amount: 200000,
          paidAt: '2026-09-23T10:00:00.000Z',
          method: 'Cash'
        }
      });
      expect(mockInsert).toHaveBeenCalled();
    });
  });

  describe('Action: send-reminder', () => {
    it('sends due reminder with isolir warning', async () => {
      const mockInsert = vi.fn().mockResolvedValue({ error: null });
      verifyStaff.mockResolvedValue({
        adminClient: { from: () => ({ insert: mockInsert }) }
      });
      sendWaMessage.mockResolvedValue({ ok: true, status: 200, body: {} });

      const res = makeRes();
      await handler({
        method: 'POST',
        body: {
          action: 'send-reminder',
          customer: {
            name: 'Ani Lestari',
            phone: '081987654321',
            package: 'NET HOME 10 Mbps',
            price: 150000,
            due_date: '25'
          },
          daysLeft: 2,
          companyInfo: {
            name: 'PT Net Synergy Inovate',
            token: 'token-abc'
          }
        }
      }, res);

      expect(res.statusCode).toBe(200);
      expect(sendWaMessage).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'noc_saved' }), {
        number: '6281987654321',
        message: expect.stringMatching(/PEMUTUSAN KONEKSI \/ ISOLIR OTOMATIS/i)
      });
    });
  });

  describe('Action: send-reminders (batch)', () => {
    it('processes list of customers and reports total success and failed', async () => {
      const mockInsert = vi.fn().mockResolvedValue({ error: null });
      verifyStaff.mockResolvedValue({
        adminClient: { from: () => ({ insert: mockInsert }) }
      });
      sendWaMessage
        .mockResolvedValueOnce({ ok: true })
        .mockResolvedValueOnce({ ok: false, body: { error: 'Failed' } });

      const res = makeRes();
      await handler({
        method: 'POST',
        body: {
          action: 'send-reminders',
          customers: [
            { name: 'Cust 1', phone: '0811111111', due_date: 24 },
            { name: 'Cust 2', phone: '0822222222', due_date: 25 },
            { name: 'Cust 3', phone: '' } // skipped because no phone
          ],
          companyInfo: {}
        }
      }, res);

      expect(res.statusCode).toBe(200);
      expect(res.body.total).toBe(3);
      expect(res.body.success).toBe(1);
      expect(res.body.failed).toBe(2);
    });
  });

  describe('Simulasi pesan masuk (simulate-inbound, jalur sama dengan poll-inbox)', () => {
    beforeEach(() => {
      verifySuperadmin.mockResolvedValue({});
    });

    it('wajib superadmin dan tidak menyentuh database bila ditolak', async () => {
      verifySuperadmin.mockResolvedValue({ error: { status: 403, message: 'Forbidden' } });
      const res = makeRes();
      await handler({ method: 'POST', body: { action: 'simulate-inbound', from: '6281234567890', type: 'image', media_url: 'https://x/y.jpg' } }, res);
      expect(res.statusCode).toBe(403);
      expect(getServiceClient).not.toHaveBeenCalled();
    });

    it('tanpa action bukan lagi webhook publik', async () => {
      const res = makeRes();
      await handler({ method: 'POST', url: '/api/whatsapp/webhook', body: { from: '6281234567890', type: 'image', media_url: 'https://x/y.jpg' } }, res);
      expect(res.statusCode).toBe(400);
      expect(getServiceClient).not.toHaveBeenCalled();
    });

    it('pesan teks (termasuk klaim "sudah transfer") diabaikan tanpa log, transaksi, maupun balasan', async () => {
      const from = vi.fn();
      getServiceClient.mockReturnValue({ from });
      const res = makeRes();
      await handler({ method: 'POST', body: { action: 'simulate-inbound', from: '6281234567890', text: 'Halo admin, saya sudah transfer tagihan internet' } }, res);
      expect(res.body.status).toBe('ignored_not_proof');
      expect(from).not.toHaveBeenCalled();
      expect(sendWaMessage).not.toHaveBeenCalled();
    });

    it('foto dari nomor yang bukan pelanggan diabaikan tanpa log', async () => {
      const mockInsertLog = vi.fn();
      getServiceClient.mockReturnValue({
        from: (table) => (table === 'customers'
          ? { select: () => ({ ilike: () => Promise.resolve({ data: [] }), then: (r) => r({ data: [] }) }) }
          : { insert: mockInsertLog }),
      });
      const res = makeRes();
      await handler({ method: 'POST', body: { action: 'simulate-inbound', from: '6289999999999', type: 'image', media_url: 'https://x/y.jpg' } }, res);
      expect(res.body.status).toBe('ignored_unregistered');
      expect(mockInsertLog).not.toHaveBeenCalled();
      expect(sendWaMessage).not.toHaveBeenCalled();
    });

    it('pelanggan yang sudah LUNAS bulan ini tidak dibuatkan transaksi kedua; ditandai cek manual', async () => {
      const mockCustomer = { id: 'cust-101', name: 'Ahmad Fauzi', phone: '081234567890', price: 200000, status: 'aktif' };
      const mockInsertTrx = vi.fn();
      const mockInsertLog = vi.fn().mockResolvedValue({ error: null });
      getServiceClient.mockReturnValue({
        from: (table) => {
          if (table === 'company_settings') return { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { api_monitoring_url: 'https://noc.test', api_monitoring_key: 'token-bot', whatsapp_enabled: true } }) }) }) };
          if (table === 'customers') return { select: () => ({ ilike: () => Promise.resolve({ data: [mockCustomer] }) }) };
          if (table === 'transactions') return { select: () => ({ eq: () => ({ gte: () => ({ eq: () => Promise.resolve({ data: [{ id: 'trx-1', invoice_number: 'INV-1' }] }) }) }) }), insert: mockInsertTrx };
          return { insert: mockInsertLog };
        },
      });
      const res = makeRes();
      await handler({ method: 'POST', body: { action: 'simulate-inbound', from: '6281234567890', type: 'image', media_url: 'https://x/modem.jpg' } }, res);
      expect(res.body.status).toBe('already_paid_this_month');
      expect(mockInsertTrx).not.toHaveBeenCalled();
      expect(sendWaMessage).not.toHaveBeenCalled();
      expect(mockInsertLog).toHaveBeenCalledWith(expect.objectContaining({ kind: 'inbound_manual_review' }));
    });

    it('automatically processes payment when registered customer sends payment proof image', async () => {
      const mockCustomer = {
        id: 'cust-101',
        custid: 'CUST-101',
        name: 'Ahmad Fauzi',
        phone: '081234567890',
        package: 'NET HOME 20 Mbps',
        price: 200000,
        due_date: 25,
        status: 'isolir'
      };

      const mockInsertTrx = vi.fn().mockResolvedValue({ error: null });
      const mockUpdateCust = vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) });
      const mockInsertProof = vi.fn().mockResolvedValue({ error: null });
      const mockInsertLog = vi.fn().mockResolvedValue({ error: null });

      const mockAdminClient = {
        from: (table) => {
          if (table === 'company_settings') {
            return {
              select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { api_monitoring_url: 'https://noc.test', api_monitoring_key: 'token-bot', whatsapp_enabled: true } }) }) })
            };
          }
          if (table === 'whatsapp_logs') {
            return { insert: mockInsertLog };
          }
          if (table === 'customers') {
            return {
              select: () => ({
                ilike: () => Promise.resolve({ data: [mockCustomer], error: null })
              }),
              update: mockUpdateCust
            };
          }
          if (table === 'transactions') {
            return {
              select: () => ({
                eq: () => ({
                  gte: () => ({
                    eq: () => Promise.resolve({ data: [], error: null }) // belum bayar bulan ini
                  })
                })
              }),
              insert: mockInsertTrx
            };
          }
          if (table === 'runsnet_proofs') {
            return { insert: mockInsertProof };
          }
          return { select: vi.fn(), insert: vi.fn(), update: vi.fn() };
        }
      };

      getServiceClient.mockReturnValue(mockAdminClient);
      sendWaMessage.mockResolvedValue({ ok: true, status: 200, body: {} });

      const res = makeRes();
      await handler({
        method: 'POST',
        body: {
          action: 'simulate-inbound',
          from: '6281234567890',
          type: 'image',
          media_url: 'https://example.com/bukti-transfer.jpg',
          caption: 'Sudah bayar ya kak'
        }
      }, res);

      expect(res.statusCode).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.status).toBe('auto_payment_success');
      expect(res.body.customer).toBe('Ahmad Fauzi');

      // Memastikan transaksi tersimpan dengan metode Transfer WA dan kasir bot
      expect(mockInsertTrx).toHaveBeenCalledWith([expect.objectContaining({
        status: 'LUNAS',
        payment_method: 'Transfer WA',
        cashier_name: 'WhatsApp Bot (Auto)'
      })]);

      // Memastikan bukti foto tersimpan ke runsnet_proofs pada kolom `image`
      expect(mockInsertProof).toHaveBeenCalledWith(expect.objectContaining({
        image: 'https://example.com/bukti-transfer.jpg',
        uploaded_by_name: 'WhatsApp Pelanggan'
      }));

      // Memastikan status pelanggan diperbarui menjadi 'aktif'
      expect(mockUpdateCust).toHaveBeenCalledWith(expect.objectContaining({ status: 'aktif' }));

      // Memastikan sinkronisasi Runsnet dipicu
      expect(syncPayment).toHaveBeenCalled();

      // Memastikan balasan konfirmasi resmi terkirim via WhatsApp
      expect(sendWaMessage).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'token-bot' }), {
        number: '6281234567890',
        receipt: expect.objectContaining({ kind: 'transfer', custName: 'Ahmad Fauzi', amount: 200000, method: 'Transfer WA' })
      });
    });

    it('does NOT auto-pay when sender (@lid) only matches a customer by push_name; logs for manual review', async () => {
      const mockCustomer = {
        id: 'cust-202',
        custid: 'CUST-202',
        name: 'JEFRI NET SYNERGY',
        phone: '085169690961',
        package: 'NET HOME 20 Mbps',
        price: 250000,
        due_date: 20,
        status: 'isolir'
      };

      const mockInsertTrx = vi.fn().mockResolvedValue({ error: null });
      const mockUpdateCust = vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) });
      const mockInsertProof = vi.fn().mockResolvedValue({ error: null });
      const mockInsertLog = vi.fn().mockResolvedValue({ error: null });

      const mockAdminClient = {
        from: (table) => {
          if (table === 'company_settings') {
            return {
              select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { api_monitoring_url: 'https://noc.test', api_monitoring_key: 'token-bot', whatsapp_enabled: true } }) }) })
            };
          }
          if (table === 'whatsapp_logs') {
            return { insert: mockInsertLog };
          }
          if (table === 'customers') {
            return {
              select: () => Promise.resolve({ data: [mockCustomer], error: null }),
              update: mockUpdateCust
            };
          }
          if (table === 'transactions') {
            return {
              select: () => ({
                eq: () => ({
                  gte: () => ({
                    eq: () => Promise.resolve({ data: [], error: null })
                  })
                })
              }),
              insert: mockInsertTrx
            };
          }
          if (table === 'runsnet_proofs') {
            return { insert: mockInsertProof };
          }
          return { select: vi.fn(), insert: vi.fn(), update: vi.fn() };
        }
      };

      getServiceClient.mockReturnValue(mockAdminClient);
      sendWaMessage.mockResolvedValue({ ok: true, status: 200, body: {} });

      const res = makeRes();
      await handler({
        method: 'POST',
        body: {
          action: 'simulate-inbound',
          device: '9884_IQOO_Z10',
          from: '156191435051118@lid',
          push_name: 'Jefri Afriansyah Maulana',
          type: 'image',
          body: '',
          message_id: 'AC532A564D57AA75156A4F5CBCFD6B07',
          timestamp: 1790227104
        }
      }, res);

      expect(res.statusCode).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.status).toBe('manual_review_required');
      expect(res.body.customer).toBe('JEFRI NET SYNERGY');

      // Tidak ada transaksi, tidak ada perubahan status pelanggan, tidak ada balasan WA ke nomor tebakan
      expect(mockInsertTrx).not.toHaveBeenCalled();
      expect(mockUpdateCust).not.toHaveBeenCalled();
      expect(mockInsertProof).not.toHaveBeenCalled();
      expect(syncPayment).not.toHaveBeenCalled();
      expect(sendWaMessage).not.toHaveBeenCalled();

      // Admin melihat entri "perlu verifikasi manual" di log
      expect(mockInsertLog).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'inbound_manual_review',
        status: 'manual_review_required'
      }));
    });
  });


  describe('Action: poll-inbox (inbox Hermes di NOC)', () => {
    // Mock Supabase minimal: company_settings (kursor + klaim compare-and-set), customers, log.
    const makeAdmin = ({ cursor, claimOk = true, customers = [] }) => {
      const claims = [];
      const settings = { whatsapp_inbox_cursor: cursor, whatsapp_enabled: true, api_monitoring_url: 'https://noc.test', api_monitoring_key: 'noc_x' };
      const from = (table) => {
        if (table === 'company_settings') {
          return {
            select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: settings }) }) }),
            update: (vals) => {
              const filters = [];
              const chain = {
                eq: (k, v) => { filters.push([k, v]); return chain; },
                is: (k, v) => { filters.push([k, v]); return chain; },
                select: () => { claims.push({ vals, filters }); return Promise.resolve({ data: claimOk ? [{ id: 1 }] : [] }); },
              };
              return chain;
            },
          };
        }
        if (table === 'customers') {
          return { select: () => ({ ilike: () => Promise.resolve({ data: customers }), then: (r) => r({ data: customers }) }) };
        }
        return { insert: vi.fn().mockResolvedValue({ error: null }), update: () => ({ eq: () => Promise.resolve({}) }) };
      };
      return { client: { from }, claims };
    };

    it('pertama kali hanya memasang kursor ke pesan terbaru, tanpa memproses riwayat', async () => {
      const admin = makeAdmin({ cursor: null });
      verifyStaff.mockResolvedValue({ adminClient: admin.client });
      fetchWaInbox
        .mockResolvedValueOnce({ ok: true, data: [{ id: 1 }, { id: 2 }], next: 2 })
        .mockResolvedValueOnce({ ok: true, data: [], next: 2 });

      const res = makeRes();
      await handler({ method: 'POST', body: { action: 'poll-inbox' } }, res);

      expect(res.body).toMatchObject({ ok: true, processed: 0, cursor: 2, baseline: true });
      expect(admin.claims).toEqual([{ vals: { whatsapp_inbox_cursor: 2 }, filters: [['id', 1], ['whatsapp_inbox_cursor', null]] }]);
      expect(sendWaMessage).not.toHaveBeenCalled();
    });

    it('pesan teks dari inbox diabaikan tanpa balasan (bot Hermes yang menjawab)', async () => {
      const admin = makeAdmin({ cursor: 5 });
      verifyStaff.mockResolvedValue({ adminClient: admin.client });
      fetchWaInbox.mockResolvedValueOnce({ ok: true, data: [{ id: 6, phone: '6289999999999', name: 'Tamu', text: 'halo', hasMedia: false }], next: 6 });

      const res = makeRes();
      await handler({ method: 'POST', body: { action: 'poll-inbox' } }, res);

      expect(fetchWaInbox).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'noc_saved' }), 5, 10);
      expect(res.body).toMatchObject({ ok: true, processed: 1, cursor: 6, results: [{ id: 6, status: 'ignored_not_proof' }] });
      expect(admin.claims[0]).toEqual({ vals: { whatsapp_inbox_cursor: 6 }, filters: [['id', 1], ['whatsapp_inbox_cursor', 5]] });
      expect(sendWaMessage).not.toHaveBeenCalled();
      expect(fetchWaInboxMedia).not.toHaveBeenCalled();
    });

    it('berhenti bila pesan sudah diklaim proses lain', async () => {
      const admin = makeAdmin({ cursor: 5, claimOk: false });
      verifyStaff.mockResolvedValue({ adminClient: admin.client });
      fetchWaInbox.mockResolvedValueOnce({ ok: true, data: [{ id: 6, phone: '6281', text: 'x' }], next: 6 });

      const res = makeRes();
      await handler({ method: 'POST', body: { action: 'poll-inbox' } }, res);
      expect(res.body).toMatchObject({ ok: true, processed: 0, cursor: 5 });
    });

    it('tidak menarik apa pun bila WhatsApp belum dikonfigurasi', async () => {
      verifyStaff.mockResolvedValue({ adminClient: makeAdmin({ cursor: 5 }).client });
      loadWaConfig.mockResolvedValueOnce({ url: '', apiKey: '', enabled: true });
      const res = makeRes();
      await handler({ method: 'POST', body: { action: 'poll-inbox' } }, res);
      expect(res.body).toMatchObject({ processed: 0, skipped: 'not_configured' });
      expect(fetchWaInbox).not.toHaveBeenCalled();
    });
  });
});

describe('nocReceipt', () => {
  it('struk dirapikan ke aturan NOC: harga tagihan, pppoe tanpa @domain, kode aman, tanggal ISO', async () => {
    const { nocReceipt } = await import('../../api/whatsapp/index.js');
    expect(nocReceipt({ invoiceNumber: 'INV 01#2', customerName: 'Ani', price: 150000, amountPaid: 200000, date: '2026-12-03T04:42:00Z', paymentMethod: 'Cash' }, { pppoe_id: '0123@net.id' }))
      .toEqual({ kind: 'cashier', company: {}, code: 'INV-01-2', custName: 'Ani', custId: '0123', amount: 150000, paidAt: '2026-12-03T04:42:00.000Z', method: 'Cash' });
    expect(nocReceipt({ id: 'trx-1', customer_name: 'Ani', price: 1, date: 'bukan tanggal' }).paidAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(nocReceipt({ invoiceNumber: 'INV-2', customerName: 'Ani', price: 1 }, { custid: '17060001852', pppoe_id: null }).custId).toBe('17060001852');
    expect(nocReceipt({ customerName: 'Ani' })).toBeUndefined();
    expect(nocReceipt({ invoiceNumber: 'INV-1' }, {})).toBeUndefined();
  });
});
