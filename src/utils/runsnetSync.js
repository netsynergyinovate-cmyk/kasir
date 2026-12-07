// Logika murni untuk sinkronisasi pembayaran KAsir -> Runsnet. Dipakai oleh Vercel Function
// (api/runsnet/webhook.js) yang tidak bisa diuji langsung (memanggil Runsnet sungguhan),
// jadi aturan keputusannya dipisah ke sini supaya bisa diuji.

// Transaksi yang layak disinkron: pembayaran yang benar-benar tercatat sukses.
// KASBON tetap disinkron sebagai PAID di Runsnet walau kasir menerima kurang dari harga paket —
// selisihnya (piutang) HANYA dicatat internal di KAsir (lihat status/amountPaid transaksi), supaya
// data Runsnet tetap sama dengan pembayaran nyata yang terjadi dan tidak ada selisih/pelanggan
// keisolir gara-gara kekurangan bayar.
// payment_method 'CS' = penyesuaian customer service, bukan uang yang benar-benar diterima.
export function shouldSyncTransaction(transaction) {
  const isSuccess = transaction.status === 'LUNAS' || transaction.status === 'KASBON' || transaction.type === 'instansi';
  return isSuccess && transaction.payment_method !== 'CS';
}

// Kata kunci pencarian invoice di Runsnet: PPPoE ID paling akurat (unik per pelanggan),
// lalu ID pelanggan, baru nama (bisa ganda/typo, cadangan terakhir).
export function buildSearchQuery(transaction) {
  const candidate = transaction.pppoe_id || transaction.custid || transaction.customer_name;
  const trimmed = (candidate || '').trim();
  return trimmed || null;
}

const PLACEHOLDER = 'REPLACE_ME';

// true jika nilai konfigurasi Runsnet (nama field/URL) belum diisi dengan nilai asli hasil
// tangkapan DevTools. Dipakai untuk menolak mengirim permintaan yang ditebak.
export function isConfigPlaceholder(value) {
  return !value || value === PLACEHOLDER;
}

const STATUS_TEXT = {
  success: { text: 'PAID di Runsnet (terbukti)', className: 'bg-emerald-100 text-emerald-700' },
  failed: { text: 'Gagal', className: 'bg-red-100 text-red-700' },
  dry_run: { text: 'Uji coba — TIDAK dikirim', className: 'bg-amber-100 text-amber-700' },
  skipped_disabled: { text: 'Dilewati (sinkron mati)', className: 'bg-gray-100 text-gray-500' },
  skipped_not_configured: { text: 'Dilewati (belum dikonfigurasi)', className: 'bg-gray-100 text-gray-500' },
};

// Label + warna lencana untuk satu baris log sinkronisasi, dalam bahasa yang mudah dibaca superadmin.
export function describeSyncStatus(status) {
  return STATUS_TEXT[status] || { text: status, className: 'bg-gray-100 text-gray-500' };
}

// Membuang tag HTML dari isi satu sel tabel Runsnet, mengembalikan teksnya saja.
export function stripHtml(html) {
  return String(html || '').replace(/<[^>]*>/g, '').trim();
}

// Mengurai respons DataTables server-side dari endpoint pencarian invoice Runsnet
// (model/previewc/query/invoice.php). Kolom ke-2 (indeks 1) berisi kode invoice.
//
// Sengaja menolak memilih kalau hasilnya lebih dari 1 (mis. dua pelanggan nama mirip) — pembayaran
// hanya boleh jalan kalau invoice-nya jelas tunggal, supaya tidak salah bayar invoice orang lain.
export function parseInvoiceListResponse(json) {
  const rows = json?.data || [];
  if (rows.length !== 1) return null;
  const invoiceCode = stripHtml(rows[0][1]);
  return invoiceCode ? { id: invoiceCode, custName: stripHtml(rows[0][3]) || null } : null;
}

// Nada warna untuk notifikasi status sinkron: hijau (berhasil), merah (gagal), abu-abu (lainnya —
// mode uji coba, dimatikan, atau belum dikonfigurasi; bukan kegagalan, jadi tidak perlu merah).
export function syncToastTone(status) {
  if (status === 'success') return 'ok';
  if (status === 'failed') return 'bad';
  return 'info';
}

const STAGE_TEXT = {
  invoice_lookup: { text: 'Cek nomor invoice', className: 'bg-indigo-100 text-indigo-700' },
  payment: { text: 'Kirim pembayaran', className: 'bg-blue-100 text-blue-700' },
  reversal: { text: 'Reversal pembayaran', className: 'bg-rose-100 text-rose-700' },
  check: { text: 'Cek status', className: 'bg-slate-100 text-slate-600' },
};

// Label + warna lencana untuk tahap sebuah baris log: 'invoice_lookup' (dijalankan saat transaksi
// dibuat, mencari nomor invoice asli Runsnet) atau 'payment' (dijalankan setelah lunas, mengirim
// tanda bayar ke Runsnet). Baris log lama (sebelum kolom stage ada) dianggap 'payment'.
export function describeLogStage(stage) {
  return STAGE_TEXT[stage] || { text: stage, className: 'bg-gray-100 text-gray-500' };
}

// Keputusan status+pesan log untuk hasil pencarian nomor invoice (dipanggil saat transaksi baru
// dibuat, BUKAN saat pembayaran). Dipisah dari endpoint API supaya bisa diuji tanpa memanggil Runsnet.
export function buildInvoiceLookupLog({ configured, invoice, query }) {
  if (!configured) {
    return { status: 'skipped_not_configured', runsnet_ref: null, message: 'Field Runsnet belum dikonfigurasi, nomor invoice lokal dipakai.' };
  }
  if (invoice) {
    return { status: 'success', runsnet_ref: String(invoice.id), message: `Nomor invoice Runsnet ${invoice.id} ditemukan untuk "${query}"${invoice.paid ? ' (sudah PAID di Runsnet)' : ''} dan dipakai.` };
  }
  return { status: 'failed', runsnet_ref: null, message: `Invoice Runsnet tidak ditemukan untuk "${query}", nomor invoice lokal dipakai.` };
}

// Nomor invoice final yang dipakai transaksi: kode Runsnet kalau ketemu, kalau tidak (tidak
// ketemu / Runsnet mati / belum dikonfigurasi) pakai id lokal supaya kasir tidak pernah terhambat.
export function pickInvoiceNumber({ localId, invoice }) {
  return invoice?.id || localId;
}

// Invoice yang akan dibayar di Runsnet: kalau transaksi sudah membawa nomor invoice ASLI Runsnet (dicari saat
// transaksi dibuat, disimpan di invoice_number) pakai itu — tepat sasaran. Kalau belum (nomor lokal INV-...),
// cari lewat PPPoE ID / ID pelanggan / nama.
export function pickPaymentTarget(transaction) {
  const number = String(transaction.invoice_number || transaction.invoiceNumber || '').trim();
  // Kode lokal Kasir memakai awalan "INV-" (mis. INV-1796..., INV-17060001561-runsnet.id-122026),
  // sedangkan kode invoice asli RunsNet memakai format seperti "INVRT202612001258" (tanpa tanda hubung).
  const isRunsnetCode = number && number !== transaction.id && !/^INV-/i.test(number);
  return { code: isRunsnetCode ? number : null, query: buildSearchQuery(transaction) };
}

// Menilai respons HTTP dari perintah bayar Runsnet. Dialihkan (302) ke login.php berarti SESI TIDAK VALID: perintah
// tidak dijalankan sama sekali, walau HTTP-nya bukan error. Hanya status "ok" yang layak dianggap terkirim.
export function describePayResponse({ status, location }) {
  const where = location ? ` → ${location}` : '';
  // Runsnet 2026-11: sesi yang ditendang login lain dialihkan ke "../?result=Q4" (bukan login.php lagi).
  if (status >= 300 && status < 400 && /login\.php|[?&]result=Q\d/i.test(location || '')) {
    return { ok: false, reason: `Sesi login Runsnet tidak valid (HTTP ${status}${where}); perintah bayar TIDAK dijalankan.` };
  }
  if (status >= 400) {
    return { ok: false, reason: `Runsnet menolak perintah bayar (HTTP ${status}${where}).` };
  }
  return { ok: true, reason: `HTTP ${status}${where}` };
}

// Mengurai respons DataTables daftar PEMBAYARAN Runsnet (model/previewc/query/payment.php). Kolom: 0 checkbox
// (value = kode pembayaran), 2 InvoiceCode, 3 CustID, 4 CustNama, 5 Periode, 6 PayDate, 7 PayAmount, 8 Methode,
// 10 Operator. invoiceCode (opsional) = hanya pembayaran milik invoice itu. Kode pembayaran divalidasi (PAY + angka)
// karena akan dimasukkan ke URL reversal.
export function parsePaymentRows(json, invoiceCode) {
  return (json?.data || [])
    .filter((row) => !invoiceCode || stripHtml(row[2]) === invoiceCode)
    .map((row) => ({
      paymentCode: (String(row[0]).match(/value=['"]([^'"]+)['"]/) || [])[1] || null,
      invoiceCode: stripHtml(row[2]) || null,
      custId: stripHtml(row[3]) || null,
      custName: stripHtml(row[4]) || null,
      periode: stripHtml(row[5]) || null,
      payDate: stripHtml(row[6]),
      amount: stripHtml(row[7]),
      method: stripHtml(row[8]) || null,
      operator: stripHtml(row[10]) || null,
    }))
    .filter((payment) => /^PAY\d+$/.test(payment.paymentCode || ''));
}

// Satu pembayaran Runsnet dalam kalimat untuk log: invoice, tanggal bayar, kode, nominal, metode.
export function describeRunsnetPayment(p) {
  return `${p.invoiceCode} dibayar ${p.payDate} (${p.paymentCode}, Rp ${p.amount}${p.method ? `, ${p.method}` : ''})`;
}

// Siapa yang membayar lewat KAsir: nama kasir + role akunnya (Admin / Superadmin).
export function describePayer({ cashierName, role } = {}) {
  const roleLabel = role === 'superadmin' ? 'Superadmin' : role === 'admin' ? 'Admin' : null;
  if (!cashierName) return roleLabel ? `akun ${roleLabel}` : 'staf KAsir';
  return roleLabel ? `${cashierName} (${roleLabel})` : cashierName;
}

// Pembayaran Runsnet yang pasti milik tagihan transaksi ini: nama pelanggan sama persis (tanpa beda huruf besar)
// DAN periode invoice-nya di bulan yang sama dengan tanggal transaksi. Hanya kalau tepat satu — kalau ragu, null
// (lebih baik tetap "gagal" + info daripada salah menyatakan lunas).
export function pickPaidPaymentForTransaction(payments, transaction) {
  const name = String(transaction.customer_name || transaction.instansi_name || '').trim().toUpperCase();
  const month = String(transaction.date || transaction.created_at || '').slice(0, 7);
  if (!name || !month) return null;
  const hits = payments.filter((p) => String(p.custName || '').trim().toUpperCase() === name && String(p.periode || '').slice(0, 7) === month);
  return hits.length === 1 ? hits[0] : null;
}

const CHECK_STATUS_MESSAGE = {
  PAID: 'PAID di Runsnet.',
  PENDING: 'Masih PENDING (belum lunas) di Runsnet.',
  CANCEL: 'CANCEL di Runsnet.',
  NOT_FOUND: 'Tidak ditemukan di Runsnet.',
};

// Baris log stage 'check' untuk satu kode invoice yang statusnya baru dibaca dari Runsnet (tombol "Cek
// ulang"/"Cek status PAID" di Riwayat, atau pengecekan otomatis saat halaman Riwayat dibuka) — supaya alur
// kerja pengecekan itu sendiri terlihat di log Runsnet, bukan cuma pembayaran/reversal.
// transactionId dipakai sebagai kunci upsert supaya hasil cek TERBARU menimpa yang lama (bukan menumpuk
// baris baru tiap kali di-refresh); id disepakati `check:<kode>` di pemanggilnya (lihat invoice-status.js).
export function buildStatusCheckLog(code, status) {
  return {
    runsnet_ref: code,
    search_query: code,
    status: status === 'NOT_FOUND' ? 'failed' : 'success',
    message: `Status Runsnet untuk ${code}: ${CHECK_STATUS_MESSAGE[status] || status}`,
  };
}
