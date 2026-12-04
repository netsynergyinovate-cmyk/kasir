import { describe, it, expect, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({ order: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }),
    }),
  },
}));

import DashboardSuperadmin from '../DashboardSuperadmin';
import Dashboard from '../Dashboard';

const now = new Date();
const thisMonth = (day) => new Date(now.getFullYear(), now.getMonth(), day, 10, 0, 0).toISOString();

const transactions = [
  { id: 't1', date: thisMonth(1), price: 150000, status: 'LUNAS', type: 'retail', customerName: 'Ani', cashier_name: 'Budi', payment_method: 'CASH' },
  { id: 't2', date: thisMonth(1), price: 250000, status: 'LUNAS', type: 'retail', customerName: 'Citra', cashier_name: 'Siti', payment_method: 'CASH' },
];
const customers = [
  { id: 'c1', name: 'Ani', status: 'aktif', package: 'Basic' },
  { id: 'c2', name: 'Budi', status: 'aktif', package: 'Basic' },
];
const packages = [{ id: 'p1', name: 'Basic', price: 150000 }];

// renderToString menyisipkan <!-- --> di antara node teks; buang agar assertion teks mudah dibaca.
const renderWithRouter = (element) => renderToString(<MemoryRouter>{element}</MemoryRouter>).replace(/<!-- -->/g, '');

describe('DashboardSuperadmin', () => {
  const html = renderWithRouter(
    <DashboardSuperadmin
      session={{ profile: { full_name: 'Super Administrator', role: 'superadmin' } }}
      transactions={transactions}
      customers={customers}
      packages={packages}
      companyInfo={{ adminName: 'CS PT NET.SI', adminFee: 10000 }}
    />
  );

  it('greets the superadmin by name', () => {
    expect(html).toMatch(/Selamat (pagi|siang|sore|malam),/);
    expect(html).toContain('Super Administrator');
    expect(html).toContain('WIB');
  });

  it('shows the superadmin-only sections', () => {
    expect(html).toContain('Performa Kasir');
    expect(html).toContain('Aktivitas Login Terbaru');
    expect(html).toContain('Detail Lengkap');
  });

  it('offers a daily revenue card with today, yesterday and date toggles', () => {
    expect(html).toContain('Pendapatan Harian');
    expect(html).toContain('Hari Ini');
    expect(html).toContain('Kemarin');
    expect(html).toContain('Pilih Tanggal');

    // Also verify payment breakdown renders with today's transactions without runtime error
    const todayHtml = renderWithRouter(
      <DashboardSuperadmin
        session={{ profile: { full_name: 'Super Administrator', role: 'superadmin' } }}
        transactions={[{ id: 't3', date: now.toISOString(), price: 50000, status: 'LUNAS', type: 'retail', cashier_name: 'Budi', payment_method: 'QRIS' }]}
        customers={customers}
        packages={packages}
        companyInfo={{ adminName: 'CS PT NET.SI', adminFee: 10000 }}
      />
    );
    expect(todayHtml).toContain('Uang masuk per metode');
    expect(todayHtml).toContain('QRIS');
  });

  it('offers the daily cash ledger and no separate 7-day slider', () => {
    expect(html).toContain('Buku kas harian');
    expect(html).not.toContain('Pembukuan 7 Hari');
  });

  it('ranks cashiers by revenue', () => {
    expect(html.indexOf('Siti')).toBeLessThan(html.indexOf('Budi'));
  });

  it('embeds the full dashboard without repeating its own greeting header', () => {
    expect(html).not.toContain('Halo, <span');
    expect(html).toContain('Pendapatan');
  });

  it('renders executive financial overview and quick actions', () => {
    expect(html).toContain('Finansial Eksekutif');
    expect(html).toContain('Omset Kotor');
    expect(html).toContain('ARPU');
    expect(html).toContain('Hak Komisi');
    expect(html).toContain('Laba Bersih');
    expect(html).toContain('Kolektibilitas');
    expect(html).toContain('Proyeksi Kas');
    expect(html).toContain('Aksi Cepat');
    expect(html).toContain('Kasir Baru');
    expect(html).toContain('Pelanggan');
    expect(html).toContain('Kelola Komisi');
    expect(html).toContain('Rute &amp; Live');
    expect(html).toContain('WA Tagihan');
    expect(html).toContain('Pengaturan');
  });

  it('makes every executive metric card a button that opens an info popup', () => {
    for (const label of ['Omset Kotor', 'ARPU', 'Hak Komisi', 'Laba Bersih', 'Kolektibilitas', 'Proyeksi Kas', 'Piutang Kasbon', 'Rata-rata Kurang']) {
      expect(html).toContain(`title="Info ${label}"`);
    }
  });

  it('shows collection status, target and the 7-day chart', () => {
    expect(html).toContain('Status Pembayaran Bulan Ini');
    expect(html).toContain('Penagihan');
    expect(html).toContain('Target Sisa');
    expect(html).toContain('Omset 7 Hari Terakhir');
    // 2 pelanggan aktif, keduanya belum bayar (transaksi tanpa jenis retail) => tautan ke daftar belum bayar
    expect(html).toContain('/customers?tab=belum_bayar');
    expect(html).toContain('/customers?tab=sudah_bayar');
  });

  it('renders cashier commission details and direct transfer button', () => {
    expect(html).toContain('Transfer Komisi');
  });
});

describe('Dashboard (admin)', () => {
  it('shows a time-based greeting with the store admin name', () => {
    const html = renderWithRouter(
      <Dashboard transactions={transactions} customers={customers} packages={packages} companyInfo={{ adminName: 'CS PT NET.SI' }} />
    );
    expect(html).toMatch(/Selamat (pagi|siang|sore|malam)/);
    expect(html).toContain('CS PT NET.SI');
    expect(html).not.toContain('Performa Kasir');
  });
});
