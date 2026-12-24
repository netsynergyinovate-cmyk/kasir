import { stripHtml } from './runsnetSync.js';
import { parseCoordinates } from './geo.js';

// Status Runsnet dipetakan ke nilai yang dipahami KAsir (dipakai filter pelanggan aktif di Dashboard/Rute).
// Terminate dipisah supaya tidak muncul lagi di daftar pembayaran Transaksi; selain itu (Isolir, Cuti, dll) nonaktif.
export function mapRunsnetStatus(runsnetStatus) {
  const status = stripHtml(runsnetStatus);
  if (status === 'Active') return 'aktif';
  return /^terminat/i.test(status) ? 'terminate' : 'nonaktif';
}

// Kolom tabel Pelanggan Runsnet (lihat api/_lib/runsnetClient.js fetchAllCustomers):
// 0 checkbox(value=custid), 1 ikon+custid, 2 Nama, 3 Service, 4 Agent, 5 Type, 6 SPK,
// 7 Active(tanggal), 8 Expired, 9 Konektivitas, 10 Status, 11 Action.
export function parsePelangganRow(row) {
  const checkboxMatch = String(row[0] || '').match(/value=['"]([^'"]+)['"]/);
  const custid = checkboxMatch?.[1];
  if (!custid) return null;

  return {
    custid,
    name: stripHtml(row[2]),
    package: stripHtml(row[3]),
    type: stripHtml(row[5]),
    status: mapRunsnetStatus(row[10]),
    connection: stripHtml(row[9]) || null, // Terhubung / Sambungan Terputus / Tidak Terhubung
    runsnetStatus: stripHtml(row[10]) || null, // Active / Terminate
    // Tautan tombol Edit (kode pelanggan terenkripsi per baris, tidak bisa dirakit sendiri).
    editHref: decodeEntities(String(row[11] || '').match(/href=["']([^"']+)["']/)?.[1] || '') || null,
  };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const attrsOf = (tag) => {
  const attrs = {};
  for (const m of tag.matchAll(/([\w:[\]-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
};

// Isi form Edit Pelanggan Runsnet persis seperti yang dikirim browser saat Simpan ditekan tanpa mengubah apa pun
// (FormData): input apa adanya, select = opsi terpilih (atau opsi pertama; select tanpa opsi tidak ikut),
// textarea = isinya; file/tombol/yang disabled dilewati. null = form tidak ada (mis. sesi habis).
export function parseRunsnetEditForm(html) {
  const start = html.search(/<form\b[^>]*multipart\/form-data/i);
  if (start < 0) return null;
  const form = html.slice(start, html.indexOf('</form>', start));
  const fields = {};
  for (const m of form.matchAll(/<input\b([^>]*)>/gi)) {
    const a = attrsOf(m[1]);
    const type = (a.type || 'text').toLowerCase();
    if (!a.name || 'disabled' in a || ['file', 'submit', 'button', 'reset', 'image'].includes(type)) continue;
    if ((type === 'checkbox' || type === 'radio') && !('checked' in a)) continue;
    fields[a.name] = a.value ?? (type === 'checkbox' || type === 'radio' ? 'on' : '');
  }
  for (const m of form.matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gi)) {
    const a = attrsOf(m[1]);
    if (a.name && !('disabled' in a)) fields[a.name] = decodeEntities(m[2].replace(/^\r?\n/, ''));
  }
  for (const m of form.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const a = attrsOf(m[1]);
    if (!a.name || 'disabled' in a) continue;
    const options = [...m[2].matchAll(/<option\b([^>]*)>([\s\S]*?)(?=<option\b|$)/gi)].map((o) => {
      const oa = attrsOf(o[1]);
      return { value: oa.value ?? stripHtml(decodeEntities(o[2])), selected: 'selected' in oa };
    });
    if (options.length) fields[a.name] = (options.find((o) => o.selected) || options[0]).value;
  }
  return fields;
}

// Nama, no HP & titik dari Kasir ditulis ke form Runsnet; kolom lain (paket, harga, dll) dibiarkan apa adanya.
// Nilai kosong dari Kasir tidak menghapus isi Runsnet. changed=false -> tidak perlu dikirim.
export function applyKasirEdit(fields, { name, phone, lat, lng }) {
  const next = { ...fields };
  const cleanName = String(name || '').trim();
  if (cleanName) next.pac_nama = cleanName;
  const cleanPhone = String(phone || '').replace(/\D/g, '');
  if (cleanPhone) next.pac_kontak = cleanPhone.startsWith('0') ? `62${cleanPhone.slice(1)}` : cleanPhone;
  const hasPoint = lat != null && lng != null && lat !== '' && lng !== '' && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
  if (hasPoint) next.pac_maps = `${Number(lat).toFixed(6)}, ${Number(lng).toFixed(6)}`;
  const changed = ['pac_nama', 'pac_kontak', 'pac_maps'].some((k) => (next[k] ?? '') !== (fields[k] ?? ''));
  return { changed, fields: next };
}

// Payload upsert ke tabel customers KAsir. Kalau pelanggan sudah ada (dicocokkan lewat custid),
// pertahankan id/phone/address/dll yang sudah ada — cuma perbarui identitas & status dari Runsnet,
// supaya data yang diisi manual di KAsir (nomor HP, alamat) tidak tertimpa kosong.
export function buildCustomerUpsert(parsed, existing) {
  return {
    id: existing?.id || parsed.custid,
    custid: parsed.custid,
    customer_id: parsed.custid,
    name: parsed.name,
    nickname: existing?.nickname ?? null,
    address: existing?.address ?? null,
    package: parsed.package,
    phone: existing?.phone ?? null,
    status: parsed.status,
    source: 'Runsnet',
    last_synced: new Date().toISOString(),
  };
}

// Isian form Edit Runsnet -> kolom Kasir yang MASIH KOSONG saja (isian Kasir tidak pernah ditimpa).
// Hasil: patch untuk tabel customers ({} = tidak ada yang perlu dilengkapi).
export function fillFromRunsnetForm(kasir, fields) {
  const empty = (v) => v == null || String(v).trim() === '';
  const coord = parseCoordinates(fields.pac_maps);
  const expired = String(fields.pac_expired || '').trim();
  const found = {
    pppoe_id: String(fields.pac_user || '').trim() || null,
    phone: String(fields.pac_kontak || '').replace(/\D/g, '') || null,
    address: String(fields.pac_alamat || '').trim() || null,
    price: Number(String(fields.pac_biaya || '').replace(/\D/g, '')) || null,
    due_date: Number(expired.length > 2 ? expired.slice(8, 10) : expired) || null,
  };
  const patch = {};
  for (const [k, v] of Object.entries(found)) if (v != null && empty(kasir[k])) patch[k] = v;
  if (coord && kasir.lat == null && kasir.lng == null) Object.assign(patch, { lat: coord.lat, lng: coord.lng });
  return patch;
}

const sameName = (a, b) => String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();

// Rencana sinkron otomatis Runsnet -> KAsir (dijalankan tiap aplikasi dibuka). Runsnet = sumber kebenaran untuk
// nama, paket, status pelanggan dan harga paket. Hanya baris yang BERUBAH yang ditulis; tidak pernah menghapus.
// Pengecualian terminate: keputusan berhenti di Kasir tidak dihidupkan lagi oleh status Runsnet yang belum
// ikut terminate (tagihan/pengingat harus tetap berhenti); nama/paket tetap disinkronkan.
// protectedIds = id pelanggan Kasir yang editannya belum di-push ke Runsnet: namanya tidak ditimpa nama Runsnet.
// Pelanggan Runsnet baru dilewati kalau namanya sama dengan pelanggan KAsir lama tanpa custid (biar tidak dobel,
// itu urusan penyamaan manual).
export function planAutoSync({ runsnetCustomers, kasirCustomers, runsnetPackages, kasirPackages, protectedIds = new Set() }) {
  const byCustid = new Map(kasirCustomers.filter((c) => c.custid).map((c) => [c.custid, c]));
  const unlinked = kasirCustomers.filter((c) => !c.custid);

  const customerUpdates = [];
  const customerInserts = [];
  runsnetCustomers.forEach((r) => {
    const existing = byCustid.get(r.custid);
    if (existing) {
      const name = protectedIds.has(String(existing.id)) ? existing.name : r.name;
      const status = String(existing.status || '').trim().toLowerCase() === 'terminate' ? 'terminate' : r.status;
      if (existing.name !== name || existing.package !== r.package || existing.status !== status) {
        customerUpdates.push({ id: existing.id, name, package: r.package, status, last_synced: new Date().toISOString() });
      }
    } else if (!unlinked.some((c) => sameName(c.name, r.name))) {
      customerInserts.push(buildCustomerUpsert(r, null));
    }
  });

  const packageUpdates = [];
  const packageInserts = [];
  const seen = new Set(); // Runsnet bisa punya nama paket dobel: cukup satu yang diproses
  runsnetPackages.forEach((p) => {
    const key = String(p.name || '').trim().toUpperCase();
    if (!key || !(p.price > 0) || seen.has(key)) return;
    seen.add(key);
    const existing = kasirPackages.find((k) => sameName(k.name, p.name));
    if (!existing) packageInserts.push({ name: p.name, price: p.price });
    else if (Number(existing.price) !== p.price) packageUpdates.push({ id: existing.id, price: p.price });
  });

  return { customerUpdates, customerInserts, packageUpdates, packageInserts };
}
