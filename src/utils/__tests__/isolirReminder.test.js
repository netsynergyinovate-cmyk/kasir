import { describe, it, expect } from 'vitest';
import { isIsolir, isIsolirToday, isolirSincePatches, planAdminReminders, buildAdminIsolirMessage } from '../isolirReminder';

const now = new Date('2026-12-04T09:00:00+07:00');
// isolir_since null = baru terdeteksi isolir -> dihitung isolir hari ini.
const cust = (id, extra = {}) => ({ id, name: `Pel ${id}`, status: 'isolir', price: 150000, isolir_since: null, ...extra });
const admin = (id, extra = {}) => ({ id, full_name: `Admin ${id}`, role: 'admin', allowed_paths: { wa_phone: '0812', isolir_reminder: true, ...extra } });

describe('isIsolir', () => {
  it('menganggap status Kasir bukan aktif atau isolir NOC sebagai isolir', () => {
    expect(isIsolir({ status: 'aktif' })).toBe(false);
    expect(isIsolir({ status: 'isolir' })).toBe(true);
    expect(isIsolir({ status: 'aktif', noc_isolir: true })).toBe(true);
    expect(isIsolir({ status: 'terminate', noc_isolir: true })).toBe(false);
  });
});

describe('isIsolirToday', () => {
  it('hanya jatuh tempo hari ini atau mulai isolir hari ini (WIB)', () => {
    expect(isIsolirToday({ due_date: 4, isolir_since: '2026-11-01T00:00:00Z' }, now)).toBe(true);
    expect(isIsolirToday({ due_date: 3, isolir_since: '2026-12-03T10:00:00+07:00' }, now)).toBe(false);
    expect(isIsolirToday({ isolir_since: '2026-12-04T00:30:00+07:00' }, now)).toBe(true);
    expect(isIsolirToday({ isolir_since: null }, now)).toBe(true);
    expect(isIsolirToday({ due_date: 20 }, now)).toBe(false); // kolom isolir_since belum ada
    expect(isIsolirToday({ due_date: 31 }, new Date('2026-11-30T09:00:00+07:00'))).toBe(true); // akhir bulan
  });
});

describe('isolirSincePatches', () => {
  it('mencatat mulai isolir dari NOC dan menghapusnya saat aktif lagi', () => {
    const rows = [
      { id: 'a', custid: '100', status: 'aktif', noc_isolir: false, isolir_since: null },
      { id: 'b', custid: '200', status: 'aktif', noc_isolir: true, isolir_since: '2026-12-01T00:00:00Z' },
      { id: 'c', custid: '300', status: 'aktif', noc_isolir: true, isolir_since: '2026-12-01T00:00:00Z' },
    ];
    const noc = [{ pppoeUsername: '100@net', billingStatus: 'isolir' }, { pppoeUsername: '200', billingStatus: 'active' }, { pppoeUsername: '300', billingStatus: 'isolir' }];
    expect(isolirSincePatches(rows, noc, now)).toEqual([
      { id: 'a', patch: { noc_isolir: true, isolir_since: now.toISOString() } },
      { id: 'b', patch: { noc_isolir: false, isolir_since: null } },
    ]);
  });
});

describe('planAdminReminders', () => {
  const customers = [cust('c1'), cust('c2'), cust('c3', { status: 'aktif' }), cust('c4')];
  const transactions = [
    { customer_id: 'c2', date: '2026-12-02T10:00:00+07:00' }, // sudah bayar bulan ini
    { customer_name: 'Pel c4', date: '2026-11-20T10:00:00+07:00' }, // bulan lalu: tetap ditagih
  ];

  it('tidak mengikutkan pelanggan yang isolirnya sejak hari sebelumnya', () => {
    const old = [cust('c1', { isolir_since: '2026-12-03T08:00:00+07:00' }), cust('c4')];
    expect(planAdminReminders({ admins: [admin('a1')], customers: old, transactions, now })[0].customers.map((c) => c.id)).toEqual(['c4']);
  });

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
