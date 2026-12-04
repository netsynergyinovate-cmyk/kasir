import { formatRupiah } from './format.js';
import { cleanPhoneNumber } from './whatsappTemplates.js';

// Pengingat WA ke admin untuk menagih pelanggan yang ISOLIR HARI INI dan belum ada transaksi masuk bulan ini.
// Modul murni: dipakai tombol manual di Pengaturan > Pengingat Admin dan skrip GitHub Actions tiap 3 jam
// (scripts/isolir-reminder/remind.js). Nomor WA & on/off otomatis per admin ada di admin_profiles.allowed_paths
// (wa_phone, isolir_reminder).

const MAX_PER_MESSAGE = 40;
const norm = (v) => String(v ?? '').trim().toLowerCase();

// Sama dengan tab "Isolir" di halaman Pelanggan (status Kasir bukan aktif), ditambah status isolir dari NOC.
// Pelanggan terminate (berhenti langganan) tidak ditagih.
export const isIsolir = (c) => norm(c.status) !== 'terminate' && (Boolean(c.noc_isolir) || norm(c.status) !== 'aktif');

// Tanggal kalender WIB (YYYY-MM-DD), supaya "hari ini" sama di HP dan di GitHub Actions (UTC).
const wibDate = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });

// Isolir HARI INI: tanggal jatuh tempo (customers.due_date, tanggal dalam bulan) = hari ini, ATAU mulai
// isolir hari ini (customers.isolir_since, dicatat skrip pengingat dari status NOC). isolir_since kosong
// pada pelanggan isolir = baru terdeteksi, belum sempat dicatat -> dianggap hari ini.
export function isIsolirToday(c, now = new Date()) {
  const today = wibDate(now);
  const [y, m, d] = today.split('-').map(Number);
  const due = Number(c.due_date);
  if (due > 0 && Math.min(due, new Date(y, m, 0).getDate()) === d) return true;
  if (!('isolir_since' in c)) return false; // kolom belum ada (migrasi belum jalan): hanya tanggal jatuh tempo
  return !c.isolir_since || wibDate(c.isolir_since) === today;
}

const custKey = (v) => String(v || '').split('@')[0].trim().toLowerCase();

// Patch per pelanggan: status isolir terbaru dari NOC (bila ada) + isolir_since dicatat saat pertama
// terlihat isolir dan dihapus saat aktif lagi. nocRows: GET /api/customers NOC, null bila gagal diambil.
export function isolirSincePatches(customers, nocRows, now = new Date()) {
  const nocIsolir = nocRows && new Map(nocRows.map((n) => [custKey(n.pppoeUsername), n.billingStatus === 'isolir']));
  return customers.flatMap((c) => {
    const patch = {};
    const fresh = nocIsolir?.get(custKey(c.custid || c.customer_id || c.pppoe_id));
    if (fresh !== undefined && fresh !== Boolean(c.noc_isolir)) patch.noc_isolir = fresh;
    const iso = isIsolir({ ...c, ...patch });
    if (iso && !c.isolir_since) patch.isolir_since = now.toISOString();
    if (!iso && c.isolir_since) patch.isolir_since = null;
    return Object.keys(patch).length ? [{ id: c.id, patch }] : [];
  });
}

const monthOf = (date) => {
  const d = new Date(date);
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${d.getMonth()}`;
};

// Pelanggan dianggap sudah ada transaksi masuk bila punya transaksi apa pun di bulan berjalan
// (dicocokkan lewat id / custid / nama, seperti kasir mencocokkan pelanggan).
function paidKeys(transactions, now) {
  const month = monthOf(now);
  const keys = new Set();
  for (const t of transactions) {
    if (monthOf(t.date || t.created_at) !== month) continue;
    for (const k of [t.customer_id, t.customerId, t.custid]) if (k) keys.add(`id:${norm(k)}`);
    const name = t.customer_name || t.customerName;
    if (name) keys.add(`name:${norm(name)}`);
  }
  return keys;
}

const hasPaid = (c, keys) => [c.id, c.custid, c.customer_id].some((k) => k && keys.has(`id:${norm(k)}`))
  || (c.name && keys.has(`name:${norm(c.name)}`));

export const adminWaPhone = (admin) => cleanPhoneNumber(admin?.allowed_paths?.wa_phone);

// Admin penerima (bukan superadmin, punya nomor WA; all = semua admin, untuk daftar di Pengaturan) + pelanggan isolir belum bayar miliknya.
// accessRows: admin_customer_access {admin_id, customer_id}; admin tanpa baris = melihat semua pelanggan.
// Pelanggan isolir hari ini yang belum ada transaksi bulan ini (sebelum pilihan superadmin).
export const dueIsolirCustomers = (customers, transactions, now = new Date()) => {
  const keys = paidKeys(transactions, now);
  return customers.filter((c) => isIsolir(c) && isIsolirToday(c, now) && !hasPaid(c, keys));
};

// includedIds: company_settings.isolir_reminder_customers, pelanggan yang DIPILIH superadmin untuk diingatkan
// (tetap hanya bila sedang isolir & belum bayar). null = kolom belum ada (migrasi belum jalan) -> semua ikut.
export function planAdminReminders({ admins = [], accessRows = [], customers = [], transactions = [], now = new Date(), onlyAuto = false, all = false, includedIds = null }) {
  const included = includedIds && new Set(includedIds.map(String));
  const due = dueIsolirCustomers(customers, transactions, now).filter((c) => !included || included.has(String(c.id)));
  const byAdmin = new Map();
  for (const row of accessRows) {
    if (!byAdmin.has(row.admin_id)) byAdmin.set(row.admin_id, new Set());
    byAdmin.get(row.admin_id).add(String(row.customer_id));
  }
  return admins
    .filter((a) => a.role !== 'superadmin' && (all || (adminWaPhone(a) && (!onlyAuto || a.allowed_paths?.isolir_reminder))))
    .map((admin) => {
      const allowed = byAdmin.get(admin.id);
      return { admin, customers: allowed ? due.filter((c) => allowed.has(String(c.id))) : due };
    });
}

const mapsLink = (c) => {
  const lat = Number(c.lat);
  const lng = Number(c.lng);
  return c.lat != null && c.lng != null && Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng)
    ? `https://maps.google.com/?q=${lat},${lng}`
    : null;
};

export function buildAdminIsolirMessage({ adminName, customers, companyName, senderName }) {
  const shown = customers.slice(0, MAX_PER_MESSAGE);
  const lines = [
    `Halo *${adminName || 'Admin'}* 👋`,
    `*PENGINGAT TAGIHAN ISOLIR*${companyName ? ` — ${companyName}` : ''}`,
    '',
    `Ada *${customers.length} pelanggan ISOLIR* hari ini di wilayah Anda yang belum ada pembayaran bulan ini. `
      + '*Wajib didatangi dan ditagih* karena layanannya sudah terisolir.',
  ];
  shown.forEach((c, i) => {
    const id = c.custid || c.customer_id || c.pppoe_id;
    const maps = mapsLink(c);
    lines.push('', `*${i + 1}. ${c.name || 'Pelanggan'}*${id ? ` (${id})` : ''}`);
    lines.push(`📍 ${c.address || 'Alamat belum diisi'}`);
    lines.push(`📦 ${c.package || '-'} · 💰 ${Number(c.price) > 0 ? formatRupiah(c.price) : '-'}`);
    const contact = [c.phone && `📞 ${c.phone}`, c.odp_name && `ODP ${c.odp_name}`].filter(Boolean).join(' · ');
    if (contact) lines.push(contact);
    lines.push(maps ? `🗺️ ${maps}` : '🗺️ Titik lokasi belum ada');
  });
  if (customers.length > shown.length) lines.push('', `…dan ${customers.length - shown.length} pelanggan lainnya (lihat aplikasi Kasir).`);
  lines.push('', 'Mohon segera ditindaklanjuti. Terima kasih 🙏', `— ${senderName || 'Superadmin'}`);
  return lines.join('\n');
}
