import { describe, it, expect, vi } from 'vitest';
import {
  verifyNocPaymentSecret,
  normalizeNocInvoices,
  processNocVerifiedPayment,
} from '../../api/_lib/nocPaymentTrigger.js';

function createFakeSupabase({ customers = [], transactions = [] } = {}) {
  const state = {
    customers: customers.map((c) => ({ ...c })),
    transactions: transactions.map((t) => ({ ...t })),
    customerUpdates: [],
    logs: [],
  };

  function makeTable(table) {
    const filters = [];
    let limitCount = null;
    const runSelect = () => {
      const source = table === 'customers' ? state.customers : table === 'transactions' ? state.transactions : [];
      let rows = source.filter((row) =>
        filters.every(([op, col, val]) => {
          const v = row[col];
          if (op === 'eq') return String(v ?? '') === String(val ?? '');
          if (op === 'ilike') {
            const pattern = String(val ?? '').toLowerCase();
            const target = String(v ?? '').toLowerCase();
            if (pattern.endsWith('%')) return target.startsWith(pattern.slice(0, -1));
            return target === pattern;
          }
          return true;
        }),
      );
      if (limitCount !== null) rows = rows.slice(0, limitCount);
      return rows;
    };

    const builder = {
      select() { return builder; },
      eq(col, val) { filters.push(['eq', col, val]); return builder; },
      ilike(col, val) { filters.push(['ilike', col, val]); return builder; },
      limit(n) { limitCount = n; return builder; },
      async maybeSingle() {
        const rows = runSelect();
        return { data: rows[0] || null, error: null };
      },
      then(resolve, reject) {
        return Promise.resolve({ data: runSelect(), error: null }).then(resolve, reject);
      },
      async insert(rows) {
        const arr = Array.isArray(rows) ? rows : [rows];
        if (table === 'transactions') state.transactions.push(...arr);
        if (table === 'whatsapp_logs') state.logs.push(...arr);
        return { data: arr, error: null };
      },
      update(patch) {
        return {
          async eq(col, val) {
            if (table === 'customers') {
              state.customerUpdates.push({ col, val, patch });
              for (const c of state.customers) {
                if (String(c[col]) === String(val)) Object.assign(c, patch);
              }
            }
            return { data: null, error: null };
          },
        };
      },
    };
    return builder;
  }

  return {
    state,
    client: {
      from: (table) => makeTable(table),
    },
  };
}

describe('verifyNocPaymentSecret', () => {
  it('menerima x-noc-secret yang cocok dan menolak yang salah atau kosong', () => {
    const env = { NOC_PAYMENT_SECRET: 'rahasia-123' };
    expect(verifyNocPaymentSecret({ headers: { 'x-noc-secret': 'rahasia-123' } }, env)).toBe(true);
    expect(verifyNocPaymentSecret({ headers: { authorization: 'Bearer rahasia-123' } }, env)).toBe(true);
    expect(verifyNocPaymentSecret({ headers: { 'x-noc-secret': 'salah' } }, env)).toBe(false);
    expect(verifyNocPaymentSecret({ headers: {} }, env)).toBe(false);
    expect(verifyNocPaymentSecret({ headers: { 'x-noc-secret': 'rahasia-123' } }, {})).toBe(false);
  });
});

describe('normalizeNocInvoices', () => {
  it('membagi total secara pas ketika hanya invoiceCodes yang dikirim', () => {
    expect(normalizeNocInvoices({ invoiceCodes: ['INV1', 'INV2'], amount: 400000 })).toEqual([
      { code: 'INV1', amount: 200000 },
      { code: 'INV2', amount: 200000 },
    ]);
  });

  it('memakai nominal per invoice ketika invoices dikirim eksplisit', () => {
    expect(normalizeNocInvoices({ invoices: [{ code: 'INV1', amount: 150000 }, { code: 'INV2', amount: 200000 }] })).toEqual([
      { code: 'INV1', amount: 150000 },
      { code: 'INV2', amount: 200000 },
    ]);
  });
});

describe('processNocVerifiedPayment', () => {
  it('membuat transaksi LUNAS, memicu syncPayment RunsNet, dan mengaktifkan pelanggan', async () => {
    const fake = createFakeSupabase({
      customers: [{ id: 'cust-1', name: 'SUPRIYONO', custid: '17060001721', package: 'NET.SI 15M', price: 200000, status: 'isolir', noc_isolir: true }],
    });
    const syncPayment = vi.fn().mockResolvedValue({ status: 'success', runsnet_ref: 'INVRT202612001721', message: 'PAID di Runsnet' });

    const res = await processNocVerifiedPayment(
      fake.client,
      {
        claimId: 'claim-1',
        customerCode: '17060001721',
        customerName: 'SUPRIYONO',
        phone: '6285268034072',
        invoices: [{ code: 'INVRT202612001721', amount: 200000 }],
        bank: 'BRImo',
        bankRef: 'REF123456',
        paidAt: '2026-12-07T04:52:00.000Z',
      },
      { syncPayment },
    );

    expect(res.status).toBe(200);
    expect(res.payload.ok).toBe(true);
    expect(res.payload.allPaid).toBe(true);
    expect(fake.state.transactions).toHaveLength(1);
    expect(fake.state.transactions[0]).toMatchObject({
      id: 'INV-NOC-INVRT202612001721',
      invoice_number: 'INVRT202612001721',
      price: 200000,
      status: 'LUNAS',
      payment_method: 'Transfer BRImo',
    });
    expect(syncPayment).toHaveBeenCalledTimes(1);
    expect(fake.state.customers[0].status).toBe('aktif');
    expect(fake.state.customers[0].noc_isolir).toBe(false);
  });

  it('idempoten: panggilan ulang tidak menggandakan transaksi', async () => {
    const fake = createFakeSupabase({
      customers: [{ id: 'cust-1', name: 'MAS PENDI', custid: '17060001561', package: '20M', price: 250000, status: 'aktif' }],
      transactions: [{ id: 'INV-NOC-INVRT202612001258', invoice_number: 'INVRT202612001258', status: 'LUNAS', price: 250000 }],
    });
    const syncPayment = vi.fn().mockResolvedValue({ skipped: 'already_synced', status: 'success' });

    const res = await processNocVerifiedPayment(
      fake.client,
      {
        claimId: 'claim-2',
        customerCode: '17060001561',
        customerName: 'MAS PENDI',
        invoiceCodes: ['INVRT202612001258'],
        amount: 250000,
      },
      { syncPayment },
    );

    expect(res.payload.allPaid).toBe(true);
    expect(fake.state.transactions).toHaveLength(1);
    expect(res.payload.results[0].created).toBe(false);
  });

  it('melaporkan allPaid=false bila syncPayment RunsNet gagal', async () => {
    const fake = createFakeSupabase({
      customers: [{ id: 'cust-1', name: 'SUPRIYONO', custid: '17060001721', package: '15M', price: 200000, status: 'isolir', noc_isolir: true }],
    });
    const syncPayment = vi.fn().mockResolvedValue({ status: 'failed', runsnet_ref: null, message: 'Sesi login Runsnet gagal' });

    const res = await processNocVerifiedPayment(
      fake.client,
      {
        claimId: 'claim-3',
        customerCode: '17060001721',
        customerName: 'SUPRIYONO',
        invoices: [{ code: 'INVRT202612001721', amount: 200000 }],
      },
      { syncPayment },
    );

    expect(res.status).toBe(200);
    expect(res.payload.allPaid).toBe(false);
    expect(res.payload.results[0].runsnetStatus).toBe('failed');
    expect(fake.state.customers[0].noc_isolir).toBe(true);
  });
});
