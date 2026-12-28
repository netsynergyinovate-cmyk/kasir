#!/usr/bin/env node
// Checker WO pelanggan baru — jalan di VPS selalu-on/NOC (bukan Vercel), membaca PPPoE aktif
// MikroTik lewat WireGuard internal, mencocokkan username PPPoE asli RunsNet secara persis,
// lalu mencatat ke Kasir server-side (action wo-pppoe-active, anti-dobel di sisi Kasir).
//
// PENTING: endpoint WO RunsNet belum terpetakan (inspect read-only: action wo-inspect).
// Checker ini TIDAK mengklaim WO RunsNet selesai; ia hanya membuktikan PPPoE aktif di MikroTik
// dan mencatat jamnya. Penyelesaian WO RunsNet otomatis baru dinyalakan sesudah jalur resmi
// WO terbukti dari inspect dan diverifikasi.
//
// Env wajib (tanpa secret di kode):
//   MIKROTIK_URL       mis. http://172.31.250.2 (WireGuard internal, jangan Tailscale/publik)
//   MIKROTIK_USERNAME  user REST MikroTik read-only
//   MIKROTIK_PASSWORD  password user itu
//   KASIR_API_URL      mis. https://kasirnetsi.vercel.app/api/whatsapp
//   KASIR_MUSE_SECRET  secret API Kasir (x-muse-secret)
// Opsional: POLL_SECONDS (default 30), ONCE=1 untuk sekali jalan.

const env = process.env;
const required = ['MIKROTIK_URL', 'MIKROTIK_USERNAME', 'MIKROTIK_PASSWORD', 'KASIR_API_URL', 'KASIR_MUSE_SECRET'];
const missing = required.filter((k) => !env[k]);
if (missing.length) {
  console.error(`Env belum lengkap: ${missing.join(', ')}`);
  process.exit(2);
}

const kasir = async (body) => {
  const res = await fetch(env.KASIR_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-muse-secret': env.KASIR_MUSE_SECRET },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.ok === false) throw new Error(`Kasir ${body.action}: HTTP ${res.status} ${json.error || ''}`.trim());
  return json;
};

const activePppoeUsernames = async () => {
  const auth = Buffer.from(`${env.MIKROTIK_USERNAME}:${env.MIKROTIK_PASSWORD}`).toString('base64');
  const res = await fetch(`${env.MIKROTIK_URL.replace(/\/$/, '')}/rest/ppp/active`, {
    headers: { Authorization: `Basic ${auth}` },
  });
  if (!res.ok) throw new Error(`MikroTik /rest/ppp/active: HTTP ${res.status}`);
  const rows = await res.json();
  return new Set((Array.isArray(rows) ? rows : []).map((r) => String(r.name || '').trim()).filter(Boolean));
};

async function once() {
  const { pending } = await kasir({ action: 'wo-pending' });
  if (!pending?.length) {
    console.log('Tidak ada WO pelanggan baru yang menunggu.');
    return;
  }
  const active = await activePppoeUsernames();
  for (const row of pending) {
    if (row.pppoe_mikrotik_status === 'aktif') continue;
    if (!active.has(row.pppoe_username)) {
      console.log(`Menunggu PPPoE aktif: ${row.customer_name} (${row.pppoe_username})`);
      continue;
    }
    const result = await kasir({ action: 'wo-pppoe-active', pppoeUsername: row.pppoe_username, activeAt: new Date().toISOString() });
    console.log(`PPPoE aktif tercatat: ${row.customer_name} (${row.pppoe_username})`, result.alreadyActive ? '(sudah tercatat)' : '');
  }
}

if (env.ONCE === '1') {
  await once();
} else {
  const seconds = Math.max(10, Number(env.POLL_SECONDS) || 30);
  console.log(`Checker WO jalan tiap ${seconds} detik. Ctrl+C untuk berhenti.`);
  for (;;) {
    try { await once(); } catch (err) { console.error(err.message); }
    await new Promise((r) => setTimeout(r, seconds * 1000));
  }
}
