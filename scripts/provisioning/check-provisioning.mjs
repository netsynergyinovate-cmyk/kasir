#!/usr/bin/env node
// Checker otomatisasi permanen pelanggan baru — jalan di VPS selalu-on/NOC
// (bukan Vercel). Tiap siklus: ambil provisioning-pending dari Kasir, buktikan
// tiap sistem dengan pemetaan PERSIS, lalu lapor satu batch provisioning-update
// per pelanggan. Anti-dobel + anti-turun ditegakkan sisi Kasir.
//
// Sistem yang dibuktikan di sini:
//   runsnet        custid + PPPoE asli terbaca dari RunsNet
//   pppoe_mikrotik username persis ada di MikroTik /rest/ppp/active (WireGuard)
//   genieacs       tepat 1 device dengan parameter PPPoE username persis ->
//                  PUT tag slug nama pelanggan + tag net-si. Ambigu = tidak diubah.
//                  Tidak reboot ONU, tidak mengganggu inform/internet pelanggan.
//   olt_nama       HANYA lewat adapter env OLT_NAME_URL + OLT_NAME_TOKEN
//                  (POST JSON nama+pppoe+mac). Tanpa adapter: menunggu.
//                  Endpoint OLT HSGQ tidak dikarang di sini.
//   noc_peta       bukti Kasir: customers custid persis + koordinat + bukti
//                  sinkron NOC; belum ada bukti sinkron -> antre noc_sync_request
//                  sekali (acc:true), status proses sampai bukti tampil.
//   bot_wa         bukti Kasir: nomor customers cocok ekor nomor riwayat.
//   wo             tidak diselesaikan di sini; endpoint WO RunsNet belum
//                  terpetakan dan WO tidak menghalangi otomatisasi lain.
//
// Env wajib (secret hanya lewat env, jangan di kode/log):
//   MIKROTIK_URL, MIKROTIK_USERNAME, MIKROTIK_PASSWORD (REST read-only, WireGuard)
//   KASIR_API_URL (mis. https://kasirnetsi.vercel.app/api/whatsapp), KASIR_MUSE_SECRET
// Env opsional:
//   GENIEACS_NBI_URL, GENIEACS_NBI_USERNAME, GENIEACS_NBI_PASSWORD
//   OLT_NAME_URL, OLT_NAME_TOKEN
//   POLL_SECONDS (default 60), ONCE=1, PROVISIONING_LIMIT (default 50)

import { pathToFileURL } from 'node:url';
import { slugNamaPelanggan } from '../../src/utils/provisioning.js';

export const GENIEACS_PPPOE_PARAMS = [
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.1.WANPPPConnection.1.Username',
  'InternetGatewayDevice.WANDevice.1.WANConnectionDevice.2.WANPPPConnection.1.Username',
  'Device.PPP.Interface.1.Username',
  'VirtualParameters.pppoeUsername',
];

const truncate = (v, n = 200) => String(v || '').slice(0, n);

async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function kasirCall(env, body, fetchImpl = fetch) {
  const res = await fetchWithTimeout(fetchImpl, env.KASIR_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-muse-secret': env.KASIR_MUSE_SECRET },
    body: JSON.stringify(body),
  }, Number(env.FETCH_TIMEOUT_MS) || 10000);
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.ok === false) {
    throw new Error(truncate(`Kasir ${body.action}: HTTP ${res.status} ${json.error || ''}`.trim()));
  }
  return json;
}

// Map username PPPoE aktif persis -> { mac, count }. caller-id MikroTik = MAC.
export async function fetchMikrotikActive(env, fetchImpl = fetch) {
  const auth = Buffer.from(`${env.MIKROTIK_USERNAME}:${env.MIKROTIK_PASSWORD}`).toString('base64');
  const res = await fetchWithTimeout(fetchImpl, `${String(env.MIKROTIK_URL).replace(/\/$/, '')}/rest/ppp/active`, {
    headers: { Authorization: `Basic ${auth}` },
  }, Number(env.FETCH_TIMEOUT_MS) || 10000);
  if (!res.ok) throw new Error(`MikroTik /rest/ppp/active: HTTP ${res.status}`);
  const rows = await res.json();
  const active = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const username = String(row.name || '').trim();
    if (!username) continue;
    const prev = active.get(username);
    active.set(username, {
      mac: prev?.mac || String(row['caller-id'] || '').trim() || null,
      count: (prev?.count || 0) + 1,
    });
  }
  return active;
}

function paramValue(device, path) {
  let node = device;
  for (const part of path.split('.')) {
    if (!node || typeof node !== 'object') return null;
    node = node[part];
  }
  if (node && typeof node === 'object' && '_value' in node) return node._value;
  return node ?? null;
}

export function exactGenieDevices(devices, pppoeUsername) {
  return (Array.isArray(devices) ? devices : []).filter((device) =>
    GENIEACS_PPPOE_PARAMS.some((path) => String(paramValue(device, path) || '').trim() === pppoeUsername));
}

export async function genieacsStep(row, env, fetchImpl = fetch) {
  if (!env.GENIEACS_NBI_URL) {
    return { status: 'menunggu', note: 'GENIEACS_NBI_URL belum dikonfigurasi di VPS.' };
  }
  const username = String(row.pppoe_username || '').trim();
  if (!username) return { status: 'menunggu', note: 'PPPoE belum terbaca dari RunsNet; device GenieACS belum bisa dipetakan persis.' };
  const base = String(env.GENIEACS_NBI_URL).replace(/\/$/, '');
  const query = { $or: GENIEACS_PPPOE_PARAMS.map((path) => ({ [path]: username })) };
  const projection = ['_id', '_tags', ...GENIEACS_PPPOE_PARAMS].join(',');
  const headers = {};
  if (env.GENIEACS_NBI_USERNAME) {
    headers.Authorization = `Basic ${Buffer.from(`${env.GENIEACS_NBI_USERNAME}:${env.GENIEACS_NBI_PASSWORD || ''}`).toString('base64')}`;
  }
  let devices;
  try {
    const res = await fetchWithTimeout(fetchImpl,
      `${base}/devices/?query=${encodeURIComponent(JSON.stringify(query))}&projection=${encodeURIComponent(projection)}`,
      { headers }, Number(env.FETCH_TIMEOUT_MS) || 10000);
    if (!res.ok) return { status: 'menunggu', note: `GenieACS NBI belum terbaca: HTTP ${res.status}.` };
    devices = await res.json();
  } catch (err) {
    return { status: 'menunggu', note: truncate(`GenieACS NBI belum terbaca: ${err.message}`) };
  }
  const exact = exactGenieDevices(devices, username);
  if (!exact.length) {
    return { status: 'menunggu', note: 'Device belum muncul di GenieACS dengan PPPoE persis (inform belum masuk).' };
  }
  if (exact.length > 1) {
    return { status: 'gagal', note: `Device GenieACS ambigu: ${exact.length} device cocok PPPoE persis; tidak diubah.` };
  }
  const device = exact[0];
  const tags = [slugNamaPelanggan(row.customer_name), 'net-si'];
  const existing = new Set(Array.isArray(device._tags) ? device._tags : []);
  for (const tag of tags) {
    if (existing.has(tag)) continue;
    const res = await fetchWithTimeout(fetchImpl,
      `${base}/devices/${encodeURIComponent(device._id)}/tags/${encodeURIComponent(tag)}`,
      { method: 'PUT', headers }, Number(env.FETCH_TIMEOUT_MS) || 10000).catch((err) => ({ ok: false, status: err.message }));
    if (!res.ok) return { status: 'gagal', note: truncate(`Tag GenieACS ${tag} gagal dipasang: HTTP ${res.status}.`) };
  }
  return { status: 'selesai', note: `Tag GenieACS ${tags[0]} + net-si terpasang pada device PPPoE persis.` };
}

export async function oltStep(row, env, mac, fetchImpl = fetch) {
  if (!env.OLT_NAME_URL || !env.OLT_NAME_TOKEN) {
    return { status: 'menunggu', note: 'adapter OLT belum dikonfigurasi di VPS' };
  }
  if (!mac) {
    return { status: 'menunggu', note: 'Menunggu MAC dari PPPoE aktif MikroTik untuk pemetaan nama OLT yang persis.' };
  }
  try {
    const res = await fetchWithTimeout(fetchImpl, env.OLT_NAME_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.OLT_NAME_TOKEN}` },
      body: JSON.stringify({
        customer_name: row.customer_name,
        custid: row.custid || null,
        pppoe_username: row.pppoe_username || null,
        mac,
      }),
    }, Number(env.FETCH_TIMEOUT_MS) || 10000);
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.ok === false) {
      return { status: 'gagal', note: truncate(`Adapter nama OLT menolak: HTTP ${res.status} ${json.error || json.message || ''}`.trim()) };
    }
    return { status: 'selesai', note: truncate(json.message || 'Nama pelanggan terpasang di OLT lewat adapter.', 300) };
  } catch (err) {
    return { status: 'menunggu', note: truncate(`Adapter nama OLT belum terbaca: ${err.message}`) };
  }
}

const normName = (v) => String(v || '').trim().replace(/\s+/g, ' ').toUpperCase();

// Bukti Kasir untuk NOC/peta + bot WA. Tidak menimpa nama/nomor pelanggan lain:
// custid harus persis dan nama harus cocok; selain itu gagal tercatat.
export function decideKasirEvidence(row) {
  const ev = row.kasir_customer || {};
  if (ev.ambiguous) {
    const note = 'Pelanggan Kasir ambigu untuk custid ini; tidak diubah.';
    return { noc_peta: { status: 'gagal', note }, bot_wa: { status: 'gagal', note }, needsNocQueue: false };
  }
  if (!ev.found) {
    const note = 'Pelanggan belum ditemukan di Kasir dengan custid persis.';
    return { noc_peta: { status: 'menunggu', note }, bot_wa: { status: 'menunggu', note }, needsNocQueue: false };
  }
  if (normName(ev.name) !== normName(row.customer_name)) {
    const note = truncate(`Nama Kasir "${ev.name}" tidak cocok nama riwayat; tidak diubah.`);
    return { noc_peta: { status: 'gagal', note }, bot_wa: { status: 'gagal', note }, needsNocQueue: false };
  }

  let botWa;
  if (!row.phone_tail) {
    botWa = { status: 'menunggu', note: 'Nomor kontak belum ada di riwayat pelanggan baru.' };
  } else if (ev.phone_tail && ev.phone_tail === row.phone_tail) {
    botWa = { status: 'selesai', note: `Nomor pelanggan terdaftar di Kasir (ekor ${row.phone_tail}); bot WA memakai nomor Kasir.` };
  } else {
    botWa = { status: 'menunggu', note: 'Nomor di Kasir belum cocok dengan nomor riwayat; tidak ditimpa otomatis.' };
  }

  const lat = ev.lat ?? row.lat;
  const lng = ev.lng ?? row.lng;
  const hasCoord = [lat, lng].every((v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)));
  const nocEvidence = Boolean(ev.noc_customer_id_present || ev.noc_synced_at);
  let nocPeta;
  let needsNocQueue = false;
  if (!hasCoord) {
    nocPeta = { status: 'menunggu', note: 'Koordinat pelanggan belum ada di Kasir/riwayat; peta belum bisa dipastikan.' };
  } else if (nocEvidence) {
    nocPeta = { status: 'selesai', note: 'Pelanggan ada di Kasir dengan koordinat dan bukti sinkron NOC; tampil di NOC/peta.' };
  } else if (row.provisioning?.noc_peta?.status === 'proses') {
    nocPeta = { status: 'proses', note: row.provisioning.noc_peta.note || 'Sinkron NOC/peta terantre; menunggu bukti pelanggan tampil di NOC/peta.' };
  } else {
    nocPeta = { status: 'proses', note: 'Sinkron NOC/peta akan diantre; menunggu bukti pelanggan tampil di NOC/peta.' };
    needsNocQueue = true;
  }
  return { noc_peta: nocPeta, bot_wa: botWa, needsNocQueue };
}

export async function processRow(row, { env, fetchImpl = fetch, mikrotikActive = new Map(), mikrotikError = null }) {
  const username = String(row.pppoe_username || '').trim();
  const active = username ? mikrotikActive.get(username) : null;
  const mac = active && active.count === 1 ? active.mac : null;

  const runsnet = row.custid && username
    ? { status: 'selesai', note: 'Terdaftar di RunsNet; PPPoE asli terbaca.' }
    : row.custid
      ? { status: 'menunggu', note: 'Terdaftar di RunsNet; PPPoE asli belum terbaca.' }
      : { status: 'menunggu', note: 'Custid RunsNet belum terbaca.' };

  const pppoeMikrotik = !username
    ? { status: 'menunggu', note: 'PPPoE belum terbaca dari RunsNet.' }
    : mikrotikError
      ? { status: 'menunggu', note: truncate(`MikroTik belum terbaca: ${mikrotikError}`) }
      : active
        ? { status: 'selesai', note: mac ? `PPPoE aktif di MikroTik; MAC ${mac}.` : 'PPPoE aktif di MikroTik; MAC belum terbaca persis.' }
        : { status: 'menunggu', note: 'PPPoE belum aktif di MikroTik.' };

  const [genieacs, oltNama] = await Promise.all([
    genieacsStep(row, env, fetchImpl),
    oltStep(row, env, mac, fetchImpl),
  ]);

  const evidence = decideKasirEvidence(row);
  let nocPeta = evidence.noc_peta;
  if (evidence.needsNocQueue) {
    try {
      const queued = await kasirCall(env, { action: 'noc-relay-queue', acc: true, kind: 'noc_sync_request' }, fetchImpl);
      nocPeta = { status: 'proses', note: `Sinkron NOC/peta terantre (relay #${queued.relayId}); menunggu bukti pelanggan tampil di NOC/peta.` };
    } catch (err) {
      nocPeta = { status: 'menunggu', note: truncate(`Antre sinkron NOC/peta gagal: ${err.message}`) };
    }
  }

  const wo = row.wo_status === 'selesai' || row.provisioning?.wo?.status === 'selesai'
    ? { status: 'selesai', note: 'WO RunsNet selesai.' }
    : { status: 'menunggu', note: 'WO RunsNet menunggu endpoint terpetakan; tidak menghalangi otomatisasi lain.' };

  const updates = [
    { system: 'runsnet', ...runsnet },
    { system: 'pppoe_mikrotik', ...pppoeMikrotik },
    { system: 'olt_nama', ...oltNama },
    { system: 'genieacs', ...genieacs },
    { system: 'noc_peta', ...nocPeta },
    { system: 'bot_wa', ...evidence.bot_wa },
    { system: 'wo', ...wo },
  ];
  return kasirCall(env, { action: 'provisioning-update', id: row.id, custid: row.custid, updates }, fetchImpl);
}

export async function once(env = process.env, fetchImpl = fetch) {
  const limit = Math.min(Math.max(Number(env.PROVISIONING_LIMIT) || 50, 1), 100);
  const { pending } = await kasirCall(env, { action: 'provisioning-pending', limit }, fetchImpl);
  if (!pending?.length) {
    console.log('Tidak ada otomatisasi pelanggan baru yang jatuh tempo.');
    return { count: 0, results: [] };
  }
  let mikrotikActive = new Map();
  let mikrotikError = null;
  try {
    mikrotikActive = await fetchMikrotikActive(env, fetchImpl);
  } catch (err) {
    mikrotikError = err.message;
    console.error(truncate(`MikroTik belum terbaca: ${err.message}`));
  }
  const results = [];
  for (const row of pending) {
    try {
      const result = await processRow(row, { env, fetchImpl, mikrotikActive, mikrotikError });
      console.log(`${row.customer_name}: otomatisasi ${result.done}/${result.total} selesai, WO ${result.woStatus}${result.complete ? ', tuntas' : ''}.`);
      results.push(result);
    } catch (err) {
      console.error(`${row.customer_name}: ${truncate(err.message)}`);
      results.push({ ok: false, customer_name: row.customer_name, error: err.message });
    }
  }
  return { count: pending.length, results };
}

async function main() {
  const env = process.env;
  const required = ['MIKROTIK_URL', 'MIKROTIK_USERNAME', 'MIKROTIK_PASSWORD', 'KASIR_API_URL', 'KASIR_MUSE_SECRET'];
  const missing = required.filter((k) => !env[k]);
  if (missing.length) {
    console.error(`Env belum lengkap: ${missing.join(', ')}`);
    process.exit(2);
  }
  if (env.ONCE === '1') {
    await once(env);
    return;
  }
  const seconds = Math.max(10, Number(env.POLL_SECONDS) || 60);
  console.log(`Checker provisioning jalan tiap ${seconds} detik. Ctrl+C untuk berhenti.`);
  for (;;) {
    try { await once(env); } catch (err) { console.error(truncate(err.message)); }
    await new Promise((r) => setTimeout(r, seconds * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
