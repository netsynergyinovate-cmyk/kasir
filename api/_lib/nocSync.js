import { verifyStaff, verifyPermission } from './verifySuperadmin.js';
import { loadWaConfig, isWaConfigured, nocBaseUrl } from './nocWhatsappClient.js';

// Sinkron dua arah dengan aplikasi Monitoring (NOC), memakai URL & API key yang sama dengan WhatsApp.
// - Tarik GET /api/customers: titik, alamat, ODP (NOC sumber utama), status online & isolir -> customers Kasir.
// - Kirim semua pelanggan Kasir ke PUT /api/v1/kasir/customers (antrean "Pelanggan dari Kasir" di NOC).
// - Pengecualian: titik/alamat/ODP yang baru diedit di Kasir (noc_synced_at dikosongkan saat simpan, lihat
//   handleUpdateCustomerDB di App.jsx) dipertahankan dan dikirim dengan overwrite:true supaya NOC ikut berubah.
// Kunci pencocokan = PPPoE tanpa @domain, huruf kecil; di Kasir itu custid (ID pelanggan RunsNet), sama
// dengan cara NOC mencocokkan RunsNet.

export const pppoeKey = (v) => String(v || '').split('@')[0].trim().toLowerCase();
const kasirKey = (c) => pppoeKey(c.custid || c.customer_id || c.pppoe_id);
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const clip = (v, max) => String(v ?? '').trim().slice(0, max) || null;

const KASIR_COLS = 'id, name, custid, customer_id, pppoe_id, phone, address, package, price, status, lat, lng, odp_name, noc_customer_id, noc_online, noc_isolir, noc_synced_at';

// Editan Kasir yang belum terkirim ke NOC (pelanggan tersambung, noc_synced_at kosong).
export const kasirEditPending = (c) => Boolean(c.noc_customer_id && 'noc_synced_at' in c && !c.noc_synced_at);

// Patch per pelanggan Kasir yang tersambung (hanya yang berubah) + pelanggan NOC yang belum ada di Kasir.
export function planNocSync(kasirRows, nocRows, now = new Date().toISOString()) {
  const byKey = new Map();
  for (const n of nocRows) if (pppoeKey(n.pppoeUsername)) byKey.set(pppoeKey(n.pppoeUsername), n);
  const linked = new Set();
  const updates = [];
  for (const c of kasirRows) {
    const n = byKey.get(kasirKey(c));
    if (!n) continue;
    linked.add(n.id);
    const lat = num(n.latitude);
    const lng = num(n.longitude);
    const hasPoint = lat !== null && lng !== null;
    const pending = kasirEditPending(c);
    const kasirPoint = c.lat != null && c.lng != null;
    const usePoint = pending ? !kasirPoint && hasPoint : hasPoint; // editan Kasir menang, NOC hanya mengisi yang kosong
    const nocAddress = String(n.address || '').trim();
    const next = {
      lat: usePoint ? lat : c.lat ?? null,
      lng: usePoint ? lng : c.lng ?? null,
      address: (pending ? c.address || nocAddress : nocAddress || c.address) || null,
      odp_name: (pending ? c.odp_name || n.odpName : n.odpName || c.odp_name) || null,
      noc_customer_id: String(n.id),
      noc_online: Boolean(n.isOnline),
      noc_isolir: n.billingStatus === 'isolir',
    };
    // Nomor WA terdaftar di NOC (bot, nomor utama dulu) hanya MENGISI nomor Kasir yang kosong, tidak pernah menimpa.
    if (!String(c.phone || '').trim() && Array.isArray(n.phones) && n.phones[0]) next.phone = String(n.phones[0]);
    if (Object.keys(next).some((k) => next[k] !== (c[k] ?? null))) {
      updates.push({ id: c.id, name: c.name, ...next, noc_synced_at: pending ? null : now });
    }
  }
  const missing = nocRows
    .filter((n) => !linked.has(n.id))
    .map((n) => ({
      id: n.id, name: n.name, pppoeUsername: n.pppoeUsername, address: n.address || '',
      odpName: n.odpName || '', isOnline: Boolean(n.isOnline), billingStatus: n.billingStatus,
      hasPoint: num(n.latitude) !== null && num(n.longitude) !== null,
    }));
  return { updates, missing, matched: linked.size };
}

// Bentuk yang lolos validator NOC (panjang dibatasi, harga bulat >= 0).
export function toNocCustomer(c) {
  const overwrite = kasirEditPending(c);
  const price = num(c.price);
  return {
    kasirId: clip(c.id, 100),
    name: clip(c.name, 160),
    phone: clip(c.phone, 30),
    address: clip(c.address, 500),
    packageName: clip(c.package, 100),
    price: price === null ? null : Math.max(0, Math.round(price)),
    pppoeUsername: clip(String(c.custid || c.customer_id || c.pppoe_id || '').split('@')[0], 100),
    latitude: num(c.lat) !== null && Math.abs(c.lat) <= 90 ? num(c.lat) : null,
    longitude: num(c.lng) !== null && Math.abs(c.lng) <= 180 ? num(c.lng) : null,
    kasirStatus: clip(c.status, 30),
    ...(overwrite ? { overwrite: true } : {}), // NOC lama (tanpa field ini) menolak seluruh kiriman: update NOC dulu
  };
}

// 404 = jalurnya tidak terbuka di alamat NOC (mis. Tailscale Funnel hanya membuka /api/v1/wa), bukan salah key.
function nocError(route, status) {
  if (status === 404) {
    return `Jalur ${route.split(' ')[1]} tidak ditemukan di server NOC (HTTP 404). Alamat NOC baru membuka sebagian jalur: `
      + 'buka juga /api/customers dan /api/v1/kasir (mis. di Tailscale Funnel), atau update aplikasi NOC.';
  }
  if (status === 401 || status === 403) return `NOC menolak ${route} (HTTP ${status}). API key salah atau tanpa izin billing:manage.`;
  return `NOC menolak ${route} (HTTP ${status}). Periksa URL & API key.`;
}

async function nocRequest(config, path, init = {}) {
  const response = await fetch(`${nocBaseUrl(config.url)}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const raw = await response.text();
  let body = raw;
  try { body = JSON.parse(raw); } catch { /* bukan JSON, mis. halaman error proxy */ }
  return { ok: response.ok, status: response.status, body };
}

async function fetchNocCustomers(config) {
  const r = await nocRequest(config, '/api/customers');
  if (!r.ok || !Array.isArray(r.body?.data)) {
    throw new Error(nocError('GET /api/customers', r.status));
  }
  return r.body.data;
}

// PostgREST membatasi 1000 baris per select.
async function fetchKasirCustomers(adminClient) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await adminClient.from('customers').select(KASIR_COLS).order('id').range(from, from + 999);
    if (error) throw new Error(`Gagal membaca pelanggan Kasir: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

async function sync(adminClient, config) {
  const [nocRows, kasirRows] = await Promise.all([fetchNocCustomers(config), fetchKasirCustomers(adminClient)]);
  const plan = planNocSync(kasirRows, nocRows);

  // shortcut: upsert bisa menghidupkan lagi pelanggan yang dihapus di detik yang sama; abaikan selama jarang.
  for (let i = 0; i < plan.updates.length; i += 500) {
    const { error } = await adminClient.from('customers').upsert(plan.updates.slice(i, i + 500), { onConflict: 'id' });
    if (error) throw new Error(`Gagal menyimpan data NOC ke Kasir: ${error.message}`);
  }

  const outgoing = kasirRows.map(toNocCustomer).filter((c) => c.kasirId && c.name);
  let sent = 0;
  let pushError = null;
  for (let i = 0; i < outgoing.length; i += 500) {
    const r = await nocRequest(config, '/api/v1/kasir/customers', {
      method: 'PUT',
      body: JSON.stringify({ customers: outgoing.slice(i, i + 500) }),
    });
    if (!r.ok) { pushError = nocError('PUT /api/v1/kasir/customers', r.status); break; }
    sent += r.body?.data?.received || 0;
  }

  // Editan Kasir sudah diterima NOC: tandai terkirim supaya sinkron berikutnya kembali memakai data NOC.
  const pendingIds = kasirRows.filter(kasirEditPending).map((c) => c.id);
  if (!pushError && pendingIds.length) {
    const { error } = await adminClient.from('customers').update({ noc_synced_at: new Date().toISOString() }).in('id', pendingIds);
    if (error) pushError = `Gagal menandai editan Kasir terkirim: ${error.message}`;
  }

  return {
    success: !pushError,
    matched: plan.matched,
    updated: plan.updates.length,
    sent,
    missing: plan.missing,
    message: pushError
      || `${plan.matched} pelanggan tersambung ke NOC, ${plan.updates.length} diperbarui, ${sent} dikirim ke NOC, ${plan.missing.length} pelanggan NOC belum ada di Kasir.`,
  };
}

async function importFromNoc(adminClient, config, ids) {
  const wanted = new Set(ids.map(String));
  const now = new Date().toISOString();
  const rows = (await fetchNocCustomers(config))
    .filter((n) => wanted.has(String(n.id)))
    .map((n) => {
      const lat = num(n.latitude);
      const lng = num(n.longitude);
      const custid = String(n.pppoeUsername || '').split('@')[0].trim() || null;
      return {
        id: `NOC-${n.id}`,
        custid, customer_id: custid, pppoe_id: n.pppoeUsername || null,
        name: String(n.name || custid || 'Pelanggan NOC').trim(),
        address: n.address || null,
        phone: Array.isArray(n.phones) && n.phones[0] ? String(n.phones[0]) : null,
        lat: lat !== null && lng !== null ? lat : null,
        lng: lat !== null && lng !== null ? lng : null,
        odp_name: n.odpName || null,
        noc_customer_id: String(n.id),
        noc_online: Boolean(n.isOnline),
        noc_isolir: n.billingStatus === 'isolir',
        noc_synced_at: now,
        source: 'NOC',
        status: 'aktif',
        last_synced: now,
      };
    });
  if (rows.length) {
    const { error } = await adminClient.from('customers').upsert(rows, { onConflict: 'id', ignoreDuplicates: true });
    if (error) throw new Error(`Gagal menyimpan pelanggan: ${error.message}`);
  }
  return { success: true, imported: rows.length, message: `${rows.length} pelanggan NOC diimpor. Lengkapi paket & harganya di halaman Pelanggan.` };
}

// ORI tidak terjangkau (502/down): antrekan relay ke BACKUP SERVER. Gateway VPS
// menarik antrean ini (muse action noc-relay-pending), sinkron ke NOC BACKUP
// lokal dengan API key BACKUP yang berbeda dari ORI, lalu melapor selesai.
// Kasir tidak pernah memegang key BACKUP dan tidak membuka Funnel baru.
export async function queueNocRelay(adminClient, kind) {
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data: pending } = await adminClient.from('whatsapp_logs')
    .select('id,created_at').eq('kind', kind).eq('status', 'pending')
    .gte('created_at', since).order('created_at', { ascending: false }).limit(1);
  if (pending?.length) return pending[0].id;
  const { data, error } = await adminClient.from('whatsapp_logs').insert({
    phone_number: '-', message: kind === 'noc_sync_request' ? 'Sinkron pelanggan NOC via BACKUP SERVER' : 'Tes ping NOC via BACKUP SERVER',
    kind, status: 'pending', response_detail: 'relay_backup', sender_name: 'Kasir',
  }).select('id').single();
  if (error) throw new Error(`Gagal mengantre relay BACKUP: ${error.message}`);
  return data.id;
}

// Aksi 'noc-sync' / 'noc-import' lewat /api/whatsapp (Vercel Hobby dibatasi 12 function).
export async function handleNocAction(req, res, action, body) {
  const staff = action === 'noc-import' ? await verifyPermission(req, 'customers.create') : await verifyStaff(req);
  if (staff.error) {
    res.status(staff.error.status).json({ error: staff.error.message });
    return;
  }

  const config = await loadWaConfig(staff.adminClient);
  if (!isWaConfigured(config)) {
    res.status(400).json({ success: false, message: 'URL / API Key aplikasi Monitoring (NOC) belum diatur di Pengaturan.' });
    return;
  }

  try {
    if (action === 'noc-ping') {
      try {
        const rows = await fetchNocCustomers(config);
        res.status(200).json({ success: true, server: 'ORI', message: `Ping ORI berhasil, ${rows.length} pelanggan terbaca.` });
      } catch {
        const id = await queueNocRelay(staff.adminClient, 'noc_ping_request');
        res.status(200).json({ success: true, queued: true, relayId: id, server: 'BACKUP SERVER', message: 'ORI tidak terjangkau. Tes ping diantrekan ke BACKUP SERVER, hasil masuk log ±15 detik.' });
      }
      return;
    }
    if (action === 'noc-sync') {
      try {
        res.status(200).json(await sync(staff.adminClient, config));
      } catch (err) {
        const id = await queueNocRelay(staff.adminClient, 'noc_sync_request');
        res.status(200).json({ success: true, queued: true, relayId: id, server: 'BACKUP SERVER', message: `ORI tidak terjangkau (${err.message}). Sinkron diantrekan ke BACKUP SERVER, hasil masuk log ±15 detik.` });
      }
      return;
    }
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 500) : [];
    res.status(200).json(await importFromNoc(staff.adminClient, config, ids));
  } catch (err) {
    res.status(502).json({ success: false, message: err.message });
  }
}
