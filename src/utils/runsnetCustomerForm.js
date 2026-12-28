// Logika murni untuk fitur "Tambah Pelanggan" yang mendaftarkan pelanggan baru langsung ke form
// asli Runsnet (pac_* adalah nama field sungguhan, ditemukan lewat pembacaan langsung form Runsnet,
// bukan tebakan — lihat api/_lib/runsnetClient.js untuk pemanggilan sungguhannya).

// Nomor kontak Indonesia: 628xxxxxxxxxx (tanpa -, spasi, +), sesuai instruksi di form Runsnet sendiri.
// Field kontak: awalan +62 sudah tertulis tetap, pengguna menulis nomor sesudahnya (8...).
// Ketikan 812..., 0812..., 62812..., +62812... semua dinormalisasi satu format 628... tanpa dobel.
export function normalizeKontakInput(text) {
  let digits = String(text || '').replace(/[^0-9]/g, '');
  if (digits.startsWith('62')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = digits.slice(1);
  return digits ? `62${digits}` : '';
}
export const kontakDisplaySuffix = (kontak) => String(kontak || '').replace(/^62/, '');

export function sanitizePhoneForRunsnet(phone) {
  if (!phone) return '';
  let clean = String(phone).replace(/[^0-9]/g, '');
  if (clean.startsWith('0')) clean = '62' + clean.slice(1);
  else if (!clean.startsWith('62')) clean = '62' + clean;
  return clean;
}

// Mengubah fragmen HTML "<option value='X'>Label</option>..." (balasan pelanggan_branch.php Runsnet)
// jadi array [{value, label}]. Opsi kosong ("Pilih Cluster"/"Pilih Profile") dibuang karena bukan
// pilihan sungguhan.
export function parseOptionListHtml(html) {
  if (!html) return [];
  const matches = [...html.matchAll(/<option\s+value=['"]([^'"]*)['"]>([^<]*)<\/option>/g)];
  return matches
    .map((m) => ({ value: m[1], label: m[2].trim() }))
    .filter((opt) => opt.value !== '');
}

// Field form KAsir -> field asli form Runsnet (pac_*). branchCode dikunci ke cabang yang didukung
// (lihat SUPPORTED_BRANCHES); pac_code sengaja selalu dikosongkan supaya Runsnet generate otomatis
// (sesuai petunjuk "biarkan kosong untuk autocode" di form aslinya).
// Tanggal isolir pascabayar: 1-31, bawaan tanggal yang sama dengan Tanggal SPK.
export function isolirDayFromSpk(tanggalSpk) {
  const day = Number(String(tanggalSpk || '').slice(8, 10));
  return day >= 1 && day <= 31 ? String(day) : String(new Date().getDate());
}
export function clampIsolirDay(value, tanggalSpk) {
  const day = Number(value);
  return day >= 1 && day <= 31 ? String(day) : isolirDayFromSpk(tanggalSpk);
}

export function buildCustomerPayload(form) {
  return {
    pac_code: '',
    // Jenis terkunci PPPoE saja dan PPPoE dibuat/dikirim RunsNet: pac_user/pac_secr selalu kosong,
    // dibaca balik asli dari RunsNet sesudah terkirim (bukan ditebak dari konvensi).
    pac_jenis: 'pppoe',
    pac_nama: (form.nama || '').trim(),
    pac_user: '',
    pac_secr: '',
    pac_nik: (form.nik || '').trim(),
    pac_npwp: (form.npwp || '').trim(),
    pac_kontak: sanitizePhoneForRunsnet(form.kontak),
    pac_email: (form.email || '').trim(),
    pac_kota: form.branchCode || '',
    pac_cluster: form.clusterValue || '',
    pac_alamat: (form.alamat || '').trim(),
    pac_maps: (form.titikKoordinat || '').trim(),
    pac_agent: (form.agent || '').trim(),
    pac_type: 'Postpaid', // selalu pascabayar, Prepaid dihapus
    pac_service: form.profileValue || '',
    pac_biaya: String(form.biayaBulanan ?? 0),
    pac_installasi: String(form.biayaInstalasi ?? 0),
    pac_spk: form.tanggalSpk || new Date().toISOString().slice(0, 10),
    pac_expired: clampIsolirDay(form.tanggalIsolir, form.tanggalSpk),
  };
}

// Baris tabel customers KAsir untuk pelanggan yang baru didaftarkan ke Runsnet, supaya isian form (HP, alamat,
// titik, paket, harga, jatuh tempo) langsung ada di Kasir, tidak menunggu sinkron Runsnet yang cuma membawa
// nama/paket/status. custId null (Customer ID belum ketemu) -> id sementara, custid diisi saat disamakan nanti.
export function buildKasirCustomer(form, { custId, packageName, coord, pppoeUsername }) {
  // PPPoE asli hasil baca balik RunsNet; kosong bila belum terbaca (jangan menebak konvensi).
  const username = (pppoeUsername || '').trim();
  const isolir = clampIsolirDay(form.tanggalIsolir, form.tanggalSpk);
  return {
    id: custId || `CUST-${Date.now()}`,
    custid: custId || null,
    customer_id: custId || null,
    pppoe_id: username || null,
    name: (form.nama || '').trim(),
    phone: sanitizePhoneForRunsnet(form.kontak) || null,
    address: (form.alamat || '').trim() || null,
    lat: coord ? Number(coord.lat) : null,
    lng: coord ? Number(coord.lng) : null,
    package: packageName || null,
    price: Number(form.biayaBulanan) || null,
    due_date: Number(isolir) || null,
    status: 'aktif',
    source: 'Runsnet',
    last_synced: new Date().toISOString(),
  };
}

// Validasi per-tahap untuk wizard "Tambah Pelanggan" — dikelompokkan sesuai step di UI (lihat
// TambahPelangganRunsnet.jsx). validateCustomerForm (di bawah) DIDERIVASI dari fungsi ini (flatMap
// step 1-3), jadi keduanya otomatis tetap sinkron — tidak ada lagi daftar duplikat yang perlu dijaga
// manual.
export function validateStepFields(step, form) {
  const errors = [];
  if (step === 1) {
    if (!form.nama?.trim()) errors.push('Nama pelanggan wajib diisi.');
    if (!form.kontak?.trim()) errors.push('Nomor kontak wajib diisi.');
    if (form.nik?.trim() && form.nik.trim().length !== 16) errors.push('NIK harus 16 digit kalau diisi (cek hasil scan KTP, sering salah baca).');
  } else if (step === 2) {
    if (!form.branchCode) errors.push('Cabang (Branch) wajib dipilih.');
    if (!form.alamat?.trim()) errors.push('Alamat wajib diisi.');
  } else if (step === 3) {
    if (!form.profileValue) errors.push('Paket (Profile) wajib dipilih.');
    if (!(Number(form.biayaBulanan) > 0)) errors.push('Biaya Bulanan wajib lebih dari Rp 0 (cek harga paket, jangan kirim dengan Rp 0).');
    if (!form.merekOnt) errors.push('Merek ONT yang digunakan wajib dipilih.');
    if (form.merekOnt === 'lainnya' && !form.merekOntLainnya?.trim()) errors.push('Merek ONT lainnya wajib diisi manual.');
  }
  return errors;
}

// Validasi lengkap sebelum submit — field bertanda wajib di form Runsnet asli (nama, kontak, branch,
// alamat, jenis tagihan, profile/paket). Diderivasi dari validateStepFields (step 1-3) supaya
// keduanya tidak bisa drift. Mengembalikan daftar pesan error (kosong = valid).
export function validateCustomerForm(form) {
  return [1, 2, 3].flatMap((step) => validateStepFields(step, form));
}

// Cabang yang didukung fitur ini (fase 1: hanya Kab. Muko Muko, sesuai area operasional utama).
export const SUPPORTED_BRANCHES = [
  { code: '1706', label: 'Kab. Muko Muko' },
];
