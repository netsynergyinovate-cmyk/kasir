// Dijalankan GitHub Actions (.github/workflows/isolir-reminder.yml) sekali sehari pukul 07.00 WIB,
// hanya tanggal 20-25: kirim WA ke tiap admin yang pengingat otomatisnya aktif (Pengaturan > Pengingat
// Admin), berisi SELURUH pelanggan isolir di wilayahnya yang belum ada transaksi masuk bulan ini.
// Admin tanpa pelanggan seperti itu tidak dikirimi.
// Env: VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Tanpa dependensi npm.
import process from 'node:process';
import { planAdminReminders, buildAdminIsolirMessage, adminWaPhone, isolirSincePatches } from '../../src/utils/isolirReminder.js';
import { sendWaMessage, isWaConfigured, nocBaseUrl } from '../../api/_lib/nocWhatsappClient.js';

const { VITE_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = process.env;
if (!url || !key) {
  console.error('VITE_SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY wajib di-set.');
  process.exit(1);
}

const rest = async (path, init = {}) => {
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...init.headers },
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
};

// PostgREST membatasi 1000 baris per permintaan.
const restAll = async (path) => {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const page = await rest(path, { headers: { Range: `${from}-${from + 999}` } });
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
};

// select=* : tetap jalan walau migrasi supabase_isolir_reminder.sql (isolir_reminder_customers) belum dijalankan.
const [settings] = await rest('company_settings?select=*&id=eq.1');
const config = { url: settings?.api_monitoring_url || '', apiKey: settings?.api_monitoring_key || '' };
if (settings?.whatsapp_enabled === false || !isWaConfigured(config)) {
  console.log('Integrasi WhatsApp mati / URL & API key NOC belum diatur. Tidak ada yang dikirim.');
  process.exit(0);
}

const now = new Date();
// Pengaman: di luar tanggal 20-25 WIB tidak ada pengingat terkirim, termasuk workflow_dispatch manual.
const wibDay = Number(now.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' }).split('-')[2]);
const wibHour = Number(now.toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', hour12: false }));
if (wibDay < 20 || wibDay > 25 || wibHour !== 7) {
  console.log(`Sekarang tanggal ${wibDay} pukul ${wibHour}.00 WIB; pengingat hanya tanggal 20-25 pukul 07.00 WIB. Tidak ada yang dikirim.`);
  process.exit(0);
}
const monthStart = new Date(now.getFullYear(), now.getMonth() - 1, 25).toISOString(); // longgar; disaring per bulan di modul
const [admins, accessRows, customers, transactions] = await Promise.all([
  rest('admin_profiles?select=id,full_name,role,allowed_paths'),
  restAll('admin_customer_access?select=admin_id,customer_id&order=admin_id'),
  restAll('customers?select=*&order=id'),
  restAll(`transactions?select=*&date=gte.${encodeURIComponent(monthStart)}&order=date`),
]);

// Status isolir terbaru langsung dari NOC (aplikasi Kasir bisa sedang tidak dibuka siapa pun), lalu catat
// tanggal mulai isolir (customers.isolir_since). Dilewati bila migrasi supabase_isolir_reminder.sql belum jalan.
if (customers.length && 'isolir_since' in customers[0]) {
  let nocRows = null;
  try {
    const r = await fetch(`${nocBaseUrl(config.url)}/api/customers`, { headers: { Authorization: `Bearer ${config.apiKey}` } });
    const body = await r.json().catch(() => null);
    if (r.ok && Array.isArray(body?.data)) nocRows = body.data;
    else console.warn(`Status NOC tidak terbaca (HTTP ${r.status}); pakai status isolir terakhir di Kasir.`);
  } catch (err) {
    console.warn('NOC tidak bisa dihubungi:', err.message);
  }
  const patches = isolirSincePatches(customers, nocRows, now);
  for (const { id, patch } of patches) {
    await rest(`customers?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
    Object.assign(customers.find((c) => c.id === id), patch);
  }
  console.log(`${patches.length} pelanggan diperbarui status/tanggal isolirnya.`);
}

const plan = planAdminReminders({ admins, accessRows, customers, transactions, now, onlyAuto: true, includedIds: null /* seluruh isolir sesuai perintah pengguna 20 Des 2026 */ })
  .filter((p) => p.customers.length > 0);
console.log(`${plan.length} admin akan diingatkan.`);

const logs = [];
for (const { admin, customers: list } of plan) {
  const phone = adminWaPhone(admin);
  const message = buildAdminIsolirMessage({
    adminName: admin.full_name,
    customers: list,
    companyName: settings?.name,
    senderName: settings?.admin_name || 'Superadmin',
  });
  let result;
  try {
    result = await sendWaMessage(config, { number: phone, message });
  } catch (err) {
    result = { ok: false, body: { error: err.message } };
  }
  console.log(`${admin.full_name}: ${list.length} pelanggan, ${result.ok ? 'terkirim' : 'GAGAL'}`);
  logs.push({
    phone_number: phone,
    message,
    kind: 'admin_reminder',
    status: result.ok ? 'success' : 'failed',
    response_detail: JSON.stringify(result.body ?? null).slice(0, 500),
    sender_name: 'Otomatis (tgl 20-25)',
  });
  await new Promise((resolve) => setTimeout(resolve, 500)); // jeda antar-pesan agar tidak dianggap spam
}

if (logs.length) await rest('whatsapp_logs', { method: 'POST', body: JSON.stringify(logs) }).catch((err) => console.warn('Log gagal:', err.message));
