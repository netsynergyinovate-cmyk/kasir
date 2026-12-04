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

  it('nomor WA NOC hanya mengisi nomor Kasir yang kosong', () => {
    const [fill] = planNocSync([kasir({ phone: '' })], [noc({ phones: ['6281200002288', '6281300000000'] })], 'T').updates;
    expect(fill.phone).toBe('6281200002288');
    const keep = planNocSync([kasir({ phone: '0812999' })], [noc({ phones: ['6281200002288'] })], 'T').updates;
    expect(keep[0]).not.toHaveProperty('phone');
    const none = planNocSync([kasir({ phone: null, lat: -6.2, lng: 106.8, address: 'Jl NOC', odp_name: 'ODP-1', noc_customer_id: 'n1', noc_online: true, noc_isolir: false })], [noc({ phones: [] })]);
    expect(none.updates).toEqual([]);
  });

  it('titik/alamat/ODP yang baru diedit di Kasir tidak ditimpa NOC dan dikirim dengan overwrite', () => {
    const edited = kasir({ lat: 1, lng: 2, address: 'Jl Baru', odp_name: null, noc_customer_id: 'n1', noc_online: true, noc_isolir: false, noc_synced_at: null });
    expect(planNocSync([edited], [noc()], 'T').updates).toEqual([{ id: 'k1', name: 'Budi', lat: 1, lng: 2, address: 'Jl Baru',
      odp_name: 'ODP-1', noc_customer_id: 'n1', noc_online: true, noc_isolir: false, noc_synced_at: null }]);
    expect(toNocCustomer(edited).overwrite).toBe(true);
    const synced = { ...edited, noc_synced_at: 'kemarin' };
    expect(planNocSync([synced], [noc()], 'T').updates[0]).toMatchObject({ lat: -6.2, lng: 106.8, address: 'Jl NOC', noc_synced_at: 'T' });
    expect(toNocCustomer(synced)).not.toHaveProperty('overwrite');
  });

  it('membentuk kiriman yang lolos validator NOC', () => {
    expect(toNocCustomer({ id: 'k1', name: ' Budi ', custid: 'budi01@net', price: '150000.6', lat: 95, lng: 106, status: 'aktif', phone: '' }))
      .toEqual({ kasirId: 'k1', name: 'Budi', phone: null, address: null, packageName: null, price: 150001,
        pppoeUsername: 'budi01', latitude: null, longitude: 106, kasirStatus: 'aktif' });
  });
});
