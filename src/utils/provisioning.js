// Otomatisasi permanen pelanggan baru: status per sistem di
// customer_registrations.provisioning (jsonb).
//
// Sistem: runsnet, pppoe_mikrotik, olt_nama, genieacs, noc_peta, bot_wa, wo.
// Status: menunggu | proses | selesai | gagal, plus note + updated_at per sistem.
//
// Keputusan WO: WO RunsNet TIDAK menghalangi provisioning_done_at. Endpoint WO
// RunsNet belum terpetakan, jadi menunggu WO akan menahan otomatisasi lain
// selamanya. Status WO tetap ditampilkan apa adanya di Riwayat/pop-up dan
// wo_status legacy tetap sumber kebenaran penyelesaiannya.

export const PROVISIONING_SYSTEMS = [
  'runsnet',
  'pppoe_mikrotik',
  'olt_nama',
  'genieacs',
  'noc_peta',
  'bot_wa',
  'wo',
];

export const PROVISIONING_LABELS = {
  runsnet: 'RunsNet',
  pppoe_mikrotik: 'PPPoE MikroTik',
  olt_nama: 'Nama di OLT',
  genieacs: 'GenieACS',
  noc_peta: 'NOC / Peta',
  bot_wa: 'Bot WA',
  wo: 'WO RunsNet',
};

export const PROVISIONING_STATUSES = ['menunggu', 'proses', 'selesai', 'gagal'];

export const PROVISIONING_STATUS_LABELS = {
  menunggu: 'Menunggu',
  proses: 'Proses',
  selesai: 'Selesai',
  gagal: 'Gagal',
};

// Sistem yang wajib selesai supaya provisioning dianggap tuntas (WO terpisah).
export const PROVISIONING_REQUIRED_SYSTEMS = PROVISIONING_SYSTEMS.filter((s) => s !== 'wo');

const emptyEntry = () => ({ status: 'menunggu', note: '', updated_at: null });

function cleanEntry(raw) {
  if (!raw || typeof raw !== 'object') return emptyEntry();
  return {
    status: PROVISIONING_STATUSES.includes(raw.status) ? raw.status : 'menunggu',
    note: String(raw.note || '').slice(0, 300),
    updated_at: raw.updated_at || null,
  };
}

// Status turunan dari kolom legacy yang sudah ada sebelum provisioning jsonb.
// Hanya boleh MENAIKKAN ke selesai, tidak pernah menurunkan status tersimpan.
function derivedSelesai(row) {
  const derived = {};
  if (!row) return derived;
  if (row.runsnet_status === 'terdaftar' || row.runsnet_status === 'aktif') {
    derived.runsnet = 'Terdaftar di RunsNet.';
  }
  if (row.pppoe_mikrotik_status === 'aktif') {
    derived.pppoe_mikrotik = 'PPPoE aktif di MikroTik.';
  }
  if (row.wo_status === 'selesai') {
    derived.wo = 'WO RunsNet selesai.';
  }
  return derived;
}

// Normalisasi provisioning apa pun (null, parsial, rusak) jadi 7 sistem lengkap.
// row opsional: baris customer_registrations untuk fallback kolom legacy.
export function normalizeProvisioning(raw, row = null) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const derived = derivedSelesai(row);
  const out = {};
  for (const system of PROVISIONING_SYSTEMS) {
    const entry = cleanEntry(source[system]);
    if (derived[system] && entry.status !== 'selesai') {
      out[system] = { status: 'selesai', note: entry.note || derived[system], updated_at: entry.updated_at };
    } else {
      out[system] = entry;
    }
  }
  return out;
}

export function initialProvisioning({ runsnetSelesai = false, note = '' } = {}) {
  const prov = normalizeProvisioning(null);
  if (runsnetSelesai) {
    prov.runsnet = { status: 'selesai', note: note || 'Terdaftar di RunsNet.', updated_at: new Date().toISOString() };
  }
  prov.wo = { status: 'menunggu', note: 'WO RunsNet menunggu endpoint terpetakan; tidak menghalangi otomatisasi lain.', updated_at: null };
  return prov;
}

// Slug nama pelanggan untuk tag GenieACS: huruf kecil ASCII, pemisah '-',
// tanpa karakter lain. Nama tampil tetap nama asli di UI; slug hanya tag.
export function slugNamaPelanggan(name) {
  const slug = String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return slug || 'pelanggan';
}

// Backoff retry checker: 1m, 2m, 5m, 10m, 15m, 30m, lalu mentok 60m.
// attempts = jumlah siklus checker yang sudah dijalankan untuk baris ini.
export function provisioningRetryDelaySeconds(attempts) {
  const steps = [60, 120, 300, 600, 900, 1800, 3600];
  const idx = Math.min(Math.max(Number(attempts) || 0, 0), steps.length - 1);
  return steps[idx];
}

export function isProvisioningComplete(provisioning, row = null) {
  const prov = normalizeProvisioning(provisioning, row);
  return PROVISIONING_REQUIRED_SYSTEMS.every((s) => prov[s].status === 'selesai');
}

export function provisioningSummary(provisioning, row = null) {
  const prov = normalizeProvisioning(provisioning, row);
  const done = PROVISIONING_REQUIRED_SYSTEMS.filter((s) => prov[s].status === 'selesai').length;
  return {
    done,
    total: PROVISIONING_REQUIRED_SYSTEMS.length,
    complete: done === PROVISIONING_REQUIRED_SYSTEMS.length,
    woStatus: prov.wo.status,
    provisioning: prov,
  };
}

export function isProvisioningDue(row, now = new Date()) {
  if (!row) return false;
  if (row.provisioning_done_at) return false;
  if (isProvisioningComplete(row.provisioning, row)) return false;
  if (!row.provisioning_next_retry_at) return true;
  const due = Date.parse(row.provisioning_next_retry_at);
  return Number.isNaN(due) || due <= now.getTime();
}

// Validasi daftar update per sistem. Mengembalikan { updates } ternormalisasi
// atau { error } bila ada sistem/status di luar enum.
export function validateProvisioningUpdates(input) {
  const list = Array.isArray(input) ? input : [input];
  if (!list.length) return { error: 'updates wajib berisi minimal satu sistem' };
  const updates = [];
  const seen = new Set();
  for (const item of list) {
    const system = String(item?.system || '').trim();
    const status = String(item?.status || '').trim();
    if (!PROVISIONING_SYSTEMS.includes(system)) return { error: `sistem tidak dikenal: ${system || '(kosong)'}` };
    if (!PROVISIONING_STATUSES.includes(status)) return { error: `status tidak dikenal untuk ${system}: ${status || '(kosong)'}` };
    if (seen.has(system)) return { error: `sistem dobel dalam satu update: ${system}` };
    seen.add(system);
    updates.push({ system, status, note: String(item?.note || '').slice(0, 300) });
  }
  return { updates };
}

// Gabungkan update ke provisioning tersimpan. Anti-turun: selesai tidak pernah
// ditimpa menunggu/proses/gagal. Update identik (status+note sama) tidak
// mengubah updated_at, supaya polling berulang tidak mengarang kemajuan.
export function mergeProvisioningUpdates(current, updates, now = new Date()) {
  const prov = normalizeProvisioning(current);
  const applied = [];
  const skipped = [];
  for (const update of updates) {
    const existing = prov[update.system];
    if (existing.status === 'selesai' && update.status !== 'selesai') {
      skipped.push({ system: update.system, reason: 'sudah_selesai_anti_turun' });
      continue;
    }
    if (existing.status === update.status && existing.note === update.note) {
      skipped.push({ system: update.system, reason: 'identik' });
      continue;
    }
    prov[update.system] = {
      status: update.status,
      note: update.note,
      updated_at: now.toISOString(),
    };
    applied.push(update.system);
  }
  return { provisioning: prov, applied, skipped, changed: applied.length > 0 };
}

// Terapkan satu siklus update ke baris registrasi: hasilkan patch kolom siap
// simpan (provisioning, attempts, next_retry, done_at, kolom legacy terkait).
// attempts naik sekali per siklus yang benar-benar bekerja (ada perubahan
// atau masih ada sistem belum selesai yang dicoba), bukan per sistem.
export function applyProvisioningUpdates(row, updates, now = new Date()) {
  const current = normalizeProvisioning(row?.provisioning, row);
  const { provisioning, applied, skipped, changed } = mergeProvisioningUpdates(current, updates, now);
  const complete = isProvisioningComplete(provisioning);
  // Sesudah tuntas, perubahan WO saja (mis. WO akhirnya selesai) tetap
  // dicatat tetapi tidak dihitung siklus retry otomatisasi lain.
  const requiredChanged = applied.some((s) => s !== 'wo');
  const alreadyDone = Boolean(row?.provisioning_done_at) && complete && !requiredChanged;
  const attemptsBefore = Number(row?.provisioning_attempts) || 0;
  const attempts = alreadyDone ? attemptsBefore : attemptsBefore + 1;

  const patch = {
    provisioning,
    provisioning_attempts: attempts,
    provisioning_next_retry_at: complete
      ? null
      : new Date(now.getTime() + provisioningRetryDelaySeconds(attempts) * 1000).toISOString(),
    provisioning_done_at: complete ? (row?.provisioning_done_at || now.toISOString()) : null,
  };

  // Sinkron kolom legacy supaya tampilan lama tetap benar.
  if (provisioning.pppoe_mikrotik.status === 'selesai' && row?.pppoe_mikrotik_status !== 'aktif') {
    patch.pppoe_mikrotik_status = 'aktif';
    if (!row?.pppoe_active_at) patch.pppoe_active_at = now.toISOString();
  }
  if (provisioning.wo.status === 'selesai' && row?.wo_status !== 'selesai') {
    patch.wo_status = 'selesai';
    if (!row?.wo_completed_at) patch.wo_completed_at = now.toISOString();
  }
  if (provisioning.runsnet.status === 'selesai' && !row?.runsnet_status) {
    patch.runsnet_status = 'terdaftar';
  }

  return { patch, provisioning, applied, skipped, changed, complete, alreadyDone, attempts };
}
