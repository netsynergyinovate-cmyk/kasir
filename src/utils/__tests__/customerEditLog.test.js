import { describe, it, expect } from 'vitest';
import { buildEditChanges, groupPendingLogs } from '../customerEditLog';

describe('customerEditLog', () => {
  it('hanya mencatat nama, no HP & titik yang berubah', () => {
    const before = { name: 'Budi', phone: '0812', lat: -0.95, lng: 100.36, package: 'A' };
    expect(buildEditChanges(before, { ...before, package: 'B', lat: '-0.95', lng: '100.36' })).toBeNull();
    expect(buildEditChanges(before, { name: 'Budi S', phone: '0812', lat: -0.9, lng: 100.3 })).toEqual({
      name: { from: 'Budi', to: 'Budi S' },
      titik: { from: '-0.950000, 100.360000', to: '-0.900000, 100.300000' },
    });
    expect(buildEditChanges({ name: 'A' }, { lat: null, lng: null })).toBeNull(); // tanpa titik -> tanpa titik
  });

  it('menggabungkan log per pelanggan dari perubahan pertama ke terakhir', () => {
    const groups = groupPendingLogs([
      { id: 2, customer_id: 'k1', custid: 'C1', customer_name: 'Budi S', changes: { name: { from: 'Budi', to: 'Budi S' } }, edited_by: 'Ani', created_at: '2026-12-04T02:00:00Z' },
      { id: 1, customer_id: 'k1', custid: 'C1', customer_name: 'Budi', changes: { name: { from: 'Bud', to: 'Budi' }, phone: { from: '', to: '0812' } }, edited_by: 'Ani', created_at: '2026-12-04T01:00:00Z' },
      { id: 3, customer_id: 'k2', custid: null, customer_name: 'Siti', changes: { titik: { from: '', to: '1, 2' } }, edited_by: 'Bob', created_at: '2026-12-04T03:00:00Z' },
    ]);
    expect(groups).toEqual([
      { customer_id: 'k1', custid: 'C1', name: 'Budi S', changes: { name: { from: 'Bud', to: 'Budi S' }, phone: { from: '', to: '0812' } }, editors: ['Ani'], last: '2026-12-04T02:00:00Z', ids: [1, 2] },
      { customer_id: 'k2', custid: null, name: 'Siti', changes: { titik: { from: '', to: '1, 2' } }, editors: ['Bob'], last: '2026-12-04T03:00:00Z', ids: [3] },
    ]);
  });
});
