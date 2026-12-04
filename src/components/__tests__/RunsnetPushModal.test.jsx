import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

// Supabase palsu: query berantai, hasil ditentukan dari method yang dipanggil.
const db = vi.hoisted(() => ({ logs: [], updates: [] }));
vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: () => {
      const q = { calls: {} };
      ['select', 'is', 'not', 'order', 'limit', 'update', 'in'].forEach((m) => { q[m] = (...a) => { q.calls[m] = a; return q; }; });
      q.then = (ok) => {
        if (q.calls.update) { db.updates.push({ ...q.calls.update[0], ids: q.calls.in[1] }); return ok({ error: null }); }
        return ok({ data: q.calls.is ? db.logs : [], error: null });
      };
      return q;
    },
  },
}));
const { default: RunsnetPushModal } = await import('../RunsnetPushModal');

afterEach(() => vi.unstubAllGlobals());
const json = (body) => ({ ok: true, status: 200, json: async () => body });

describe('RunsnetPushModal', () => {
  it('hanya push pelanggan di log editan, tandai terkirim, berhenti di error', async () => {
    const customers = Array.from({ length: 8 }, (_, i) => ({ id: `k${i}`, custid: `C${i}`, name: `Baru${i}`, phone: '08', lat: 1, lng: 2 }));
    // 7 pelanggan diedit (k0..k6, k0 dua kali), k7 tidak diedit, 1 log tanpa custid
    db.logs = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, customer_id: `k${i}`, custid: `C${i}`, customer_name: `P${i}`, changes: { name: { from: `P${i}`, to: `Baru${i}` } }, edited_by: 'Ani', created_at: `2026-12-04T0${i}:00:00Z` }))
      .concat({ id: 20, customer_id: 'k0', custid: 'C0', customer_name: 'P0', changes: { phone: { from: '', to: '08' } }, edited_by: 'Budi', created_at: '2026-12-04T09:00:00Z' })
      .concat({ id: 30, customer_id: 'x', custid: null, customer_name: 'Tanpa ID', changes: { name: { from: 'a', to: 'b' } }, created_at: '2026-12-04T09:00:00Z' });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ success: true, results: [{ custid: 'C0', status: 'updated', message: 'nama: "P0" → "Baru0"' }, { custid: 'C1', status: 'unchanged' }, { custid: 'C2', status: 'not_found', message: 'Tidak ada di Runsnet.' }] }))
      .mockResolvedValueOnce(json({ success: false, stopped: true, results: [{ custid: 'C5', status: 'error', message: 'isi pac_biaya berbeda' }] }));
    vi.stubGlobal('fetch', fetchMock);

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => { root.render(<RunsnetPushModal customers={customers} session={{ access_token: 't' }} onClose={() => {}} />); });

    expect(container.textContent).toContain('Push 7 Pelanggan ke Runsnet');
    expect(container.textContent).toContain('tanpa ID, dilewati');
    expect(container.textContent).toContain('Ani, Budi');
    await act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent.includes('Push 7')).click(); });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(first.customers.map((c) => c.custid)).toEqual(['C0', 'C1', 'C2', 'C3', 'C4']);
    expect(first.customers[0]).toMatchObject({ name: 'Baru0', phone: '08', lat: 1, lng: 2 });
    // updated & unchanged ditandai terkirim (semua log pelanggan itu), not_found/error tetap menunggu
    expect(db.updates.map((u) => u.ids)).toEqual([[1, 20], [2]]);
    expect(container.textContent).toContain('isi pac_biaya berbeda');
    expect(container.textContent).toContain('Dihentikan');
    act(() => root.unmount());
  });
});
