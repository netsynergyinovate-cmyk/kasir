import { describe, it, expect } from 'vitest';
import { isIsolir, planAdminReminders, buildAdminIsolirMessage } from '../isolirReminder';

const now = new Date('2026-12-04T09:00:00+07:00');
const cust = (id, extra = {}) => ({ id, name: `Pel ${id}`, status: 'isolir', price: 150000, ...extra });
const admin = (id, extra = {}) => ({ id, full_name: `Admin ${id}`, role: 'admin', allowed_paths: { wa_phone: '0812', isolir_reminder: true, ...extra } });

describe('isIsolir', () => {
  it('menganggap status Kasir bukan aktif atau isolir NOC sebagai isolir', () => {
    expect(isIsolir({ status: 'aktif' })).toBe(false);
    expect(isIsolir({ status: 'isolir' })).toBe(true);
    expect(isIsolir({ status: 'aktif', noc_isolir: true })).toBe(true);
  });
});

describe('planAdminReminders', () => {
  const customers = [cust('c1'), cust('c2'), cust('c3', { status: 'aktif' }), cust('c4')];
  const transactions = [
    { customer_id: 'c2', date: '2026-12-02T10:00:00+07:00' }, // sudah bayar bulan ini
    { customer_name: 'Pel c4', date: '2026-11-20T10:00:00+07:00' }, // bulan lalu: tetap ditagih
  ];

  it('membagi isolir belum bayar sesuai pelanggan admin; admin tanpa batasan dapat semua', () => {
    const plan = planAdminReminders({
      admins: [admin('a1'), admin('a2'), { id: 's', role: 'superadmin', allowed_paths: { wa_phone: '0813' } }],
      accessRows: [{ admin_id: 'a1', customer_id: 'c1' }, { admin_id: 'a1', customer_id: 'c2' }],
      customers, transactions, now,
    });
    expect(plan.map((p) => p.admin.id)).toEqual(['a1', 'a2']);
    expect(plan[0].customers.map((c) => c.id)).toEqual(['c1']);
    expect(plan[1].customers.map((c) => c.id)).toEqual(['c1', 'c4']);
  });

  it('hanya mengikutkan pelanggan yang dipilih superadmin (yang tidak isolir tetap tidak dikirim)', () => {
    const pick = (includedIds) => planAdminReminders({ admins: [admin('a1')], customers, transactions, now, includedIds })[0].customers.map((c) => c.id);
    expect(pick(['c4', 'c3'])).toEqual(['c4']);
    expect(pick([])).toEqual([]);
    expect(pick(null)).toEqual(['c1', 'c4']);
  });

  it('melewati admin tanpa nomor WA, dan mode otomatis hanya admin yang diaktifkan', () => {
    const admins = [admin('a1', { isolir_reminder: false }), admin('a2', { wa_phone: '' }), admin('a3')];
    expect(planAdminReminders({ admins, customers, transactions, now }).map((p) => p.admin.id)).toEqual(['a1', 'a3']);
    expect(planAdminReminders({ admins, customers, transactions, now, onlyAuto: true }).map((p) => p.admin.id)).toEqual(['a3']);
  });
});

describe('buildAdminIsolirMessage', () => {
  it('menyapa admin, menyebut wajib ditagih, dan menyertakan data + titik GPS', () => {
    const msg = buildAdminIsolirMessage({
      adminName: 'Wahyu',
      companyName: 'NET.SI',
      senderName: 'CS NET.SI',
      customers: [
        cust('c1', { custid: '1706', address: 'Jl. Mawar', package: 'HOME 15', phone: '0812', odp_name: 'ODP-1', lat: -0.95, lng: 100.36 }),
        cust('c2'),
      ],
    });
    expect(msg).toContain('Halo *Wahyu*');
    expect(msg).toContain('*2 pelanggan ISOLIR*');
    expect(msg).toContain('Wajib didatangi dan ditagih');
    expect(msg).toContain('*1. Pel c1* (1706)');
    expect(msg).toContain('Jl. Mawar');
    expect(msg).toContain('ODP ODP-1');
    expect(msg).toContain('https://maps.google.com/?q=-0.95,100.36');
    expect(msg).toContain('Titik lokasi belum ada');
    expect(msg).toContain('— CS NET.SI');
  });
});
