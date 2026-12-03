import { describe, it, expect } from 'vitest';
import { planNocSync, toNocCustomer, pppoeKey } from '../../api/_lib/nocSync.js';

const noc = (o) => ({ id: 'n1', name: 'Budi', pppoeUsername: 'Budi01@net', address: 'Jl NOC', latitude: '-6.2', longitude: '106.8', odpName: 'ODP-1', isOnline: true, billingStatus: 'lunas', ...o });
const kasir = (o) => ({ id: 'k1', name: 'Budi', custid: 'budi01', address: 'Jl Kasir', lat: null, lng: null, ...o });

describe('sinkron NOC', () => {
  it('mencocokkan custid Kasir dengan PPPoE NOC tanpa @domain dan memakai titik NOC', () => {
    expect(pppoeKey(' Budi01@net ')).toBe('budi01');
    const { updates, missing, matched } = planNocSync([kasir()], [noc(), noc({ id: 'n2', pppoeUsername: 'siti' })], 'T');
    expect(matched).toBe(1);
    expect(updates).toEqual([{ id: 'k1', name: 'Budi', lat: -6.2, lng: 106.8, address: 'Jl NOC', odp_name: 'ODP-1',
      noc_customer_id: 'n1', noc_online: true, noc_isolir: false, noc_synced_at: 'T' }]);
    expect(missing.map((m) => m.id)).toEqual(['n2']);
  });

  it('titik/alamat Kasir dipertahankan bila NOC kosong, tanpa patch bila tidak ada yang berubah', () => {
    const c = kasir({ lat: 1, lng: 2, odp_name: null, noc_customer_id: 'n1', noc_online: false, noc_isolir: true });
    const { updates } = planNocSync([c], [noc({ latitude: null, longitude: null, address: ' ', odpName: null, isOnline: false, billingStatus: 'isolir' })]);
    expect(updates).toEqual([]);
  });

  it('membentuk kiriman yang lolos validator NOC', () => {
    expect(toNocCustomer({ id: 'k1', name: ' Budi ', custid: 'budi01@net', price: '150000.6', lat: 95, lng: 106, status: 'aktif', phone: '' }))
      .toEqual({ kasirId: 'k1', name: 'Budi', phone: null, address: null, packageName: null, price: 150001,
        pppoeUsername: 'budi01', latitude: null, longitude: 106, kasirStatus: 'aktif' });
  });
});
