// Rencana aktivasi pelanggan Kasir dari status Runsnet (sumber kebenaran status).
// Hanya nonaktif -> aktif bila Runsnet terbukti Active untuk custid+nama yang sama.
// Terminate di Kasir tidak pernah dihidupkan lewat jalur ini (akun lama tetap terminate),
// invoice/transaksi/WA tidak disentuh.
const norm = (v) => String(v || '').trim().toUpperCase();

export function planCustomerActivation({ kasir, runsnet, expectedName, now = new Date() }) {
  if (!kasir) return { ok: false, code: 404, error: 'pelanggan Kasir tidak ditemukan' };
  if (expectedName && norm(kasir.name) !== norm(expectedName)) {
    return { ok: false, code: 409, error: `nama Kasir "${kasir.name}" tidak cocok expectedName` };
  }
  if (norm(kasir.status) === 'TERMINATE') {
    return { ok: false, code: 409, error: 'status Kasir terminate; aktivasi ditolak, akun terminate tidak dihidupkan' };
  }
  if (!runsnet) return { ok: false, code: 409, error: 'pelanggan tidak ditemukan di Runsnet; aktivasi ditolak' };
  if (String(runsnet.custid) !== String(kasir.custid)) {
    return { ok: false, code: 409, error: 'custid Runsnet tidak sama dengan Kasir; aktivasi ditolak' };
  }
  if (expectedName && norm(runsnet.name) !== norm(expectedName)) {
    return { ok: false, code: 409, error: `nama Runsnet "${runsnet.name}" tidak cocok expectedName` };
  }
  if (runsnet.runsnetStatus !== 'Active' || runsnet.status !== 'aktif') {
    return {
      ok: false, code: 409,
      error: `status Runsnet "${runsnet.runsnetStatus || runsnet.status || '-'}" bukan Active; aktivasi Kasir ditolak agar tidak tertimpa sinkron`,
    };
  }
  if (norm(kasir.status) === 'AKTIF') return { ok: true, alreadyActive: true, patch: null };
  const patch = { status: 'aktif' };
  if ('isolir_since' in kasir) patch.isolir_since = null;
  if ('noc_isolir' in kasir) patch.noc_isolir = false;
  if ('last_synced' in kasir) patch.last_synced = now.toISOString();
  return { ok: true, alreadyActive: false, patch };
}
