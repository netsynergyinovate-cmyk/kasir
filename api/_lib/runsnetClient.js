import process from 'node:process';
import { Buffer } from 'node:buffer';
import { parseInvoiceListResponse, stripHtml, describePayResponse, parsePaymentRows } from '../../src/utils/runsnetSync.js';
import { parsePelangganRow, parseRunsnetEditForm, applyKasirEdit } from '../../src/utils/runsnetCustomers.js';
import { parseOptionListHtml } from '../../src/utils/runsnetCustomerForm.js';

// Dibaca lewat fungsi (bukan konstanta top-level) supaya skrip lokal yang memuat .env.local
// setelah statement import tetap melihat nilainya.
const getBaseUrl = () => process.env.RUNSNET_BASE_URL || 'https://app.runsnet.id';

// ==========================================================================
// Runsnet tidak punya API resmi: semua navigasi lewat satu file `view/index.php` dengan satu
// parameter GET "kunci menu" yang NAMA dan NILAINYA obfuskasi (base64 di atas sesuatu yang
// terenkripsi) DAN BERUBAH — terbukti 2026-09-22: kunci yang terverifikasi jalan sehari sebelumnya
// sudah tidak berlaku esoknya (menuju ke halaman lain, bukan error). Jadi TIDAK ADA yang dihardcode
// di sini lagi. Sebagai gantinya, discoverMenuMap() membaca kunci yang BERLAKU SAAT INI langsung dari
// menu resmi Runsnet sendiri (persis seperti membuka menunya di browser) tiap kali sesi login dibuat,
// lalu disimpan bersama cookie-nya (lihat getRunsnetSession) supaya tidak perlu ditemukan ulang tiap
// pemanggilan.
//
// Yang TETAP (bukan kunci menu, terbukti stabil karena berupa path/ID biasa, bukan token obfuskasi):
const SEARCH_PATH = 'model/previewc/query/invoice.php';
const PAYMENT_LIST_PATH = 'model/previewc/query/payment.php';
const CUSTOMERS_PATH = 'model/previewc/query/pelanggan.php';
const BRANCH_OPTIONS_PATH = 'model/previewc/fungsi/pelanggan_branch.php';
const PROFILE_PRICE_PATH = 'model/previewc/fungsi/pelanggan_profile.php';
const MITRA_TARGET = 'ID00000000024';

// Sejak update UI Runsnet (2026-11): semua endpoint AJAX menolak (HTTP 403) tanpa header X-CSRF-Token
// yang nilainya dari <meta name="csrf-token"> halaman. Token ini ikut disimpan di menu_map per sesi.
const csrfHeader = (menu) => (menu?.csrfToken ? { 'X-CSRF-Token': menu.csrfToken } : {});

async function loginToRunsnet() {
  const username = process.env.RUNSNET_USERNAME;
  const password = process.env.RUNSNET_PASSWORD;
  if (!username || !password) {
    throw new Error('RUNSNET_USERNAME / RUNSNET_PASSWORD belum di-set di Environment Variables Vercel.');
  }

  // Field asli hasil tangkapan DevTools (2026-09-21): username, password, simpan (kosong).
  // Radio "Admin/HR" di halaman login TIDAK benar-benar terkirim sebagai field terpisah.
  const body = new URLSearchParams({ username, password, simpan: '' });
  const response = await fetch(`${getBaseUrl()}/view/control/bagan_login.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    redirect: 'manual',
  });

  // Yang dikirim balik ke server hanya pasangan nama=nilai (bukan atribut path/expires dari Set-Cookie).
  const cookie = response.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  if (!cookie) {
    throw new Error('Login Runsnet gagal: server tidak mengirim cookie sesi. Cek RUNSNET_USERNAME/PASSWORD.');
  }
  return cookie;
}

export function isRunsnetConfigured() {
  return Boolean(process.env.RUNSNET_USERNAME && process.env.RUNSNET_PASSWORD);
}

// Uji koneksi: hanya mencoba login, tidak menyentuh menu/pembayaran. Dipakai tombol "Uji Koneksi" di Pengaturan.
export async function pingRunsnet() {
  try {
    await loginToRunsnet();
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error.message };
  }
}

// Label -> nilai kunci menu yang WAJIB ditemukan supaya fitur sinkron bisa jalan. Nama label persis
// seperti teks <span> di menu Runsnet sendiri (previewc/FTTH -> GROUP 3 "Invoice", "Payment"; GROUP 2
// "Pelanggan").
const REQUIRED_MENU_LABELS = ['Invoice', 'Payment', 'Pelanggan'];

// Membaca kunci-kunci menu yang BERLAKU SAAT INI lewat menu resmi Runsnet sendiri:
// 1. Submenu FTTH (previewc) -> daftar link <a href="?<kunciMenu>=<nilai>"><span>Label</span></a>,
//    dari situ didapat nama parameter kunci menu + nilai utk Invoice/Payment/Pelanggan.
// 2. Buka halaman Invoice pakai nilainya -> baca teks fungsi createpayment() utk nilai eksekusi bayar.
// 3. Buka halaman Payment pakai nilainya -> baca teks fungsi createreversal() utk nilai eksekusi reversal.
// Semua langkah ini GET/POST biasa (hanya membaca), sama seperti membuka menu itu sendiri di browser.
export async function discoverMenuMap(cookie) {
  const subRes = await fetch(`${getBaseUrl()}/view/control/function/function_get_menu.php?menu=previewc_invoice&master=previewc&level=LVL06`, {
    method: 'POST',
    headers: { 'X-Requested-With': 'XMLHttpRequest', Cookie: cookie },
  });
  const subHtml = await subRes.text();

  let menuKeyParam = null;
  const byLabel = {};
  const linkRe = /href="\?([A-Za-z0-9+/=]+)=([A-Za-z0-9+/=]+)"[^>]*>[\s\S]{0,300}?<span>([^<]+)<\/span>/g;
  let m;
  while ((m = linkRe.exec(subHtml)) !== null) {
    menuKeyParam = m[1];
    byLabel[m[3].trim()] = m[2];
  }

  const missingLabels = REQUIRED_MENU_LABELS.filter((label) => !byLabel[label]);
  if (!menuKeyParam || missingLabels.length > 0) {
    throw new Error(`Tidak menemukan menu Runsnet (${missingLabels.join(', ') || 'kunci menu'}). Struktur menu Runsnet mungkin berubah.`);
  }

  const fetchMenuPage = async (value) => {
    const url = new URL(`${getBaseUrl()}/view/index.php`);
    url.searchParams.set(menuKeyParam, value);
    const response = await fetch(url, { headers: { Cookie: cookie } });
    return response.text();
  };

  // Nilai eksekusi (createpayment/createreversal) ditemukan dari isi fungsi JS itu di halaman terkait —
  // bentuknya persis window.open('?<kunciMenu>=<nilai>&data1=' + ..., '_self').
  // Sejak update UI Runsnet (2026-11) script halaman dibungkus <script src="data:...;base64,...">, jadi
  // di-decode dulu supaya isi fungsi createpayment/createreversal bisa dibaca seperti dulu.
  const withInlineScripts = (html) => html + [...html.matchAll(/data:text\/javascript;charset=utf-8;base64,([A-Za-z0-9+/=]+)/g)]
    .map((s) => Buffer.from(s[1], 'base64').toString('utf8')).join('\n');
  const extractActionValue = (rawHtml, fnName, keyParam) => {
    const html = withInlineScripts(rawHtml);
    const i = html.indexOf(`function ${fnName}(`);
    if (i < 0) return null;
    const re = new RegExp(`window\\.open\\('\\?${keyParam}=([A-Za-z0-9+/=]+)&`);
    const found = html.slice(i, i + 800).match(re);
    return found ? found[1] : null;
  };

  const invoiceHtml = await fetchMenuPage(byLabel.Invoice);
  if (!invoiceHtml.includes('InvoiceCode') && /name="username"/.test(invoiceHtml)) throw new Error(SESSION_KICKED_MESSAGE);
  const paymentActionValue = extractActionValue(invoiceHtml, 'createpayment', menuKeyParam);

  const paymentHtml = await fetchMenuPage(byLabel.Payment);
  const reversalActionValue = extractActionValue(paymentHtml, 'createreversal', menuKeyParam);

  if (!paymentActionValue || !reversalActionValue) {
    throw new Error('Tidak menemukan tombol Bayar/Reversal di halaman Runsnet. Struktur halaman Runsnet mungkin berubah.');
  }

  // Tombol "+ Tambah Data" di halaman Pelanggan membuka form pelanggan baru lewat nilai kunci menu
  // LAIN (bukan customersMenuValue) — dibaca dari link <a href="?<kunciMenu>=<nilai>">...Tambah
  // Data</a> di HTML halaman Pelanggan itu sendiri.
  const pelangganHtml = await fetchMenuPage(byLabel.Pelanggan);
  const addCustomerRe = new RegExp(`href="\\?${menuKeyParam}=([A-Za-z0-9+/=]+)"[^>]*>\\s*<b>\\s*<i class="fa fa-plus-square"><\\/i> Tambah Data`);
  const addCustomerMatch = pelangganHtml.match(addCustomerRe);

  return {
    menuKeyParam,
    invoiceListMenuValue: byLabel.Invoice,
    paymentPageMenuValue: byLabel.Payment,
    customersMenuValue: byLabel.Pelanggan,
    paymentMenuValue: paymentActionValue,
    reversalMenuValue: reversalActionValue,
    addCustomerMenuValue: addCustomerMatch ? addCustomerMatch[1] : null,
    csrfToken: (invoiceHtml.match(/<meta name="csrf-token" content="([^"]+)"/) || [])[1] || null,
  };
}

// true kalau cookie+menu (sesi tersimpan) masih benar-benar diterima Runsnet HARI INI: memuat daftar
// invoice pakai kunci itu betul-betul menampilkan daftar invoice (dicek lewat penanda 'InvoiceCode' di
// isinya), bukan cuma HTTP 200 (halaman lain pun bisa 200). Ini menangkap DUA jenis basi sekaligus:
// cookie yang sudah tidak valid, ATAU kunci menu yang sudah berganti sejak terakhir disimpan.
async function isMenuMapStillValid(cookie, menu) {
  if (!menu?.menuKeyParam || !menu?.invoiceListMenuValue || !menu?.csrfToken) return false;
  const url = new URL(`${getBaseUrl()}/view/index.php`);
  url.searchParams.set(menu.menuKeyParam, menu.invoiceListMenuValue);
  const response = await fetch(url, { method: 'GET', headers: { Cookie: cookie }, redirect: 'manual' });
  if (response.status !== 200) return false;
  const html = await response.text();
  return html.includes('InvoiceCode');
}

// Sejak update Runsnet 2026-11: SATU akun hanya boleh SATU sesi. Login baru (dari browser siapa pun atau dari
// pemanggilan KAsir lain yang berjalan bersamaan) membuat sesi lama dialihkan ke ?result=Q4.
export const SESSION_KICKED_MESSAGE = 'Sesi Runsnet terputus karena akun yang sama login di tempat lain (Runsnet hanya mengizinkan 1 sesi per akun). Coba kirim ulang; sebaiknya KAsir memakai akun Runsnet tersendiri.';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Titik masuk utama: cookie login + kunci menu yang TERBUKTI berlaku saat ini. Karena login baru menendang sesi
// lain (lihat SESSION_KICKED_MESSAGE), login dihindari selama sesi tersimpan masih hidup: kalau sudah > 1 jam,
// kunci menu ditemukan ulang memakai cookie yang SAMA. Kalau login+temukan gagal karena tertendang (biasanya
// pemanggilan KAsir lain login bersamaan), tunggu sebentar lalu pakai sesi yang baru disimpan pemanggilan itu.
export async function getRunsnetSession(supabaseAdmin) {
  const ONE_HOUR = 60 * 60 * 1000;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await sleep(1500 + Math.random() * 1500);
    const { data } = await supabaseAdmin.from('runsnet_session').select('cookie, menu_map, updated_at').eq('id', 1).maybeSingle();
    const ageMs = data?.updated_at ? Date.now() - new Date(data.updated_at).getTime() : Infinity;

    if (data?.cookie && (await isMenuMapStillValid(data.cookie, data.menu_map))) {
      if (ageMs < ONE_HOUR) return { cookie: data.cookie, menu: data.menu_map };
      try {
        const menu = await discoverMenuMap(data.cookie);
        await supabaseAdmin.from('runsnet_session').upsert({ id: 1, cookie: data.cookie, menu_map: menu, updated_at: new Date().toISOString() });
        return { cookie: data.cookie, menu };
      } catch { /* kunci menu tak bisa dibaca ulang dengan cookie lama: login ulang di bawah */ }
    }

    try {
      const cookie = await loginToRunsnet();
      const menu = await discoverMenuMap(cookie);
      await supabaseAdmin.from('runsnet_session').upsert({ id: 1, cookie, menu_map: menu, updated_at: new Date().toISOString() });
      return { cookie, menu };
    } catch (error) {
      lastError = error;
      if (error.message !== SESSION_KICKED_MESSAGE) throw error;
    }
  }
  throw lastError;
}

// Kolom filter tanggal endpoint pencarian (format MM/DD/YYYY, sesuai input date-range Runsnet).
// Rentang lebar (dari lama, sampai +90 hari ke depan) supaya invoice yang jatuh tempo di masa
// depan dekat (seperti pada tangkapan nyata: due date 3 hari setelah dibuat) tidak terlewat.
function formatMmDdYyyy(date) {
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${mm}/${dd}/${date.getFullYear()}`;
}

// Satu permintaan pencarian ke endpoint daftar invoice Runsnet (DataTables server-side). status: kode dari filter
// halaman Runsnet sendiri — P = PENDING, A = PAID, C = CANCEL. Hanya membaca. Mengembalikan JSON mentahnya.
async function postInvoiceSearch({ cookie, menu }, { status, search = '', length = 10, from, to }) {
  const now = new Date();
  const dateFrom = formatMmDdYyyy(from || new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()));
  const dateTo = formatMmDdYyyy(to || new Date(now.getFullYear(), now.getMonth(), now.getDate() + 90));

  const listUrl = new URL(`${getBaseUrl()}/view/index.php`);
  listUrl.searchParams.set(menu.menuKeyParam, menu.invoiceListMenuValue);

  const searchUrl = new URL(`${getBaseUrl()}/view/${SEARCH_PATH}`);
  searchUrl.searchParams.set('data1', dateFrom);
  searchUrl.searchParams.set('data2', dateTo);
  searchUrl.searchParams.set('data3', status);
  searchUrl.searchParams.set('data4', '');
  searchUrl.searchParams.set('data5', '');
  searchUrl.searchParams.set('target', MITRA_TARGET);

  // Kolom tabel sesuai urutan <thead> Runsnet: checkbox, InvoiceCode, CustID, CustNama,
  // Periode, Tempo, Tagihan, SisaTagihan, Agent, Broadcast, File, Action.
  const columnNames = ['', 'InvoiceCode', 'CustID', 'CustNama', 'Periode', 'Tempo', 'Tagihan', 'SisaTagihan', 'Agent', 'Broadcast', 'File', 'Action'];
  const body = new URLSearchParams({ draw: '1', start: '0', length: String(length), 'search[value]': search, 'search[regex]': 'false' });
  columnNames.forEach((name, i) => {
    body.set(`columns[${i}][data]`, String(i));
    body.set(`columns[${i}][name]`, name);
    body.set(`columns[${i}][searchable]`, i === 0 || i === 11 ? 'false' : 'true');
    body.set(`columns[${i}][orderable]`, i === 0 || i >= 9 ? 'false' : 'true');
    body.set(`columns[${i}][search][value]`, '');
    body.set(`columns[${i}][search][regex]`, 'false');
  });
  body.set('order[0][column]', '1');
  body.set('order[0][dir]', 'desc');

  const response = await fetch(searchUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: listUrl.toString(),
      Cookie: cookie,
      ...csrfHeader(menu),
    },
    body,
  });
  if (!response.ok) throw new Error(`Pencarian invoice Runsnet gagal: HTTP ${response.status}`);
  return response.json();
}

// Mencari invoice di Runsnet berdasarkan query (PPPoE ID / custid / nama / kode invoice). Mengembalikan
// { id: <kode invoice> } atau null jika tidak ketemu (atau hasilnya lebih dari satu). Default hanya invoice
// PENDING ('P'); status 'A' = PAID dipakai untuk membuktikan pembayaran sudah tercatat.
export async function searchInvoice(session, query, status = 'P') {
  const json = await postInvoiceSearch(session, { status, search: query, length: 10 });
  return parseInvoiceListResponse(json);
}

const STATUS_LABELS = { A: 'PAID', P: 'PENDING', C: 'CANCEL' };

// CustID pelanggan yang punya invoice PAID di Runsnet pada bulan berjalan (tanggal 1 s/d akhir bulan). Hanya membaca.
// Dipakai halaman Transaksi untuk menyembunyikan pelanggan yang sudah bayar lewat billing.
export async function fetchPaidCustIdsThisMonth(session, now = new Date()) {
  const from = new Date(now.getFullYear(), now.getMonth(), 1);
  const to = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const json = await postInvoiceSearch(session, { status: 'A', length: 5000, from, to });
  return [...new Set((json?.data || []).map((row) => stripHtml(row[2])).filter(Boolean))];
}

// Status NYATA di Runsnet untuk sekumpulan kode invoice: { KODE: 'PAID' | 'PENDING' | 'CANCEL' | 'NOT_FOUND' }.
// Mengambil daftar invoice per status untuk rentang tanggal sekitar sekarang (3 bulan ke belakang, 3 bulan ke
// depan), lalu kode yang tidak ada di daftar dicari satu-satu di rentang lebar (maks. 10 kode).
export async function fetchInvoiceStatuses(session, codes) {
  const wanted = [...new Set(codes.filter(Boolean))];
  const result = {};
  if (wanted.length === 0) return result;

  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth() - 3, 1);
  const to = new Date(now.getFullYear(), now.getMonth() + 4, 0);
  const wantedSet = new Set(wanted);

  for (const [statusCode, label] of Object.entries(STATUS_LABELS)) {
    const json = await postInvoiceSearch(session, { status: statusCode, length: 1000, from, to });
    (json?.data || []).forEach((row) => {
      const code = stripHtml(row[1]);
      if (wantedSet.has(code)) result[code] = label;
    });
  }

  const missing = wanted.filter((code) => !result[code]);
  for (const code of missing.slice(0, 10)) {
    for (const [statusCode, label] of Object.entries(STATUS_LABELS)) {
      const found = parseInvoiceListResponse(await postInvoiceSearch(session, { status: statusCode, search: code, length: 10 }));
      if (found?.id === code) { result[code] = label; break; }
    }
  }
  wanted.forEach((code) => { if (!result[code]) result[code] = 'NOT_FOUND'; });
  return result;
}

// Bukti pembayaran: true kalau Runsnet sendiri menunjukkan invoice ini berstatus PAID (pencarian status 'A'
// dengan kode invoice sebagai kata kunci; kode invoice unik, jadi harus tepat satu hasil).
export async function verifyInvoicePaid(session, invoiceCode) {
  const found = await searchInvoice(session, invoiceCode, 'A');
  return found?.id === invoiceCode;
}

// Daftar pembayaran milik satu invoice, dibaca dari halaman Payment Runsnet (hanya membaca). Dipakai reversal
// untuk menemukan kode pembayaran (PAY...) dari kode invoice.
export async function findPaymentsForInvoice(session, invoiceCode) {
  return searchPayments(session, invoiceCode, invoiceCode);
}

// Pencarian di menu Payment Runsnet (1 tahun terakhir), terbaru dulu — hanya membaca. search = kode invoice / nama
// pelanggan / CustID; invoiceCode (opsional) menyaring hanya pembayaran milik invoice itu.
export async function searchPayments({ cookie, menu }, search, invoiceCode, length = 20) {
  const now = new Date();
  const pageUrl = new URL(`${getBaseUrl()}/view/index.php`);
  pageUrl.searchParams.set(menu.menuKeyParam, menu.paymentPageMenuValue);

  const url = new URL(`${getBaseUrl()}/view/${PAYMENT_LIST_PATH}`);
  url.searchParams.set('data1', formatMmDdYyyy(new Date(now.getFullYear() - 1, now.getMonth(), now.getDate())));
  url.searchParams.set('data2', formatMmDdYyyy(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2)));
  url.searchParams.set('data4', '');
  url.searchParams.set('target', MITRA_TARGET);

  const columnNames = ['', 'PaymentCode', 'InvoiceCode', 'CustID', 'CustNama', 'Periode', 'PayDate', 'PayAmount', 'Methode', 'Agent', 'Operator', 'Action'];
  const body = new URLSearchParams({ draw: '1', start: '0', length: String(length), 'search[value]': search, 'search[regex]': 'false' });
  columnNames.forEach((name, i) => {
    body.set(`columns[${i}][data]`, String(i));
    body.set(`columns[${i}][name]`, name);
    body.set(`columns[${i}][searchable]`, i === 0 || i === 11 ? 'false' : 'true');
    body.set(`columns[${i}][orderable]`, i === 0 || i === 6 || i >= 10 ? 'false' : 'true');
    body.set(`columns[${i}][search][value]`, '');
    body.set(`columns[${i}][search][regex]`, 'false');
  });
  body.set('order[0][column]', '1');
  body.set('order[0][dir]', 'desc');

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: pageUrl.toString(),
      Cookie: cookie,
      ...csrfHeader(menu),
    },
    body,
  });
  if (!response.ok) throw new Error(`Membaca daftar pembayaran Runsnet gagal: HTTP ${response.status}`);
  return parsePaymentRows(await response.json(), invoiceCode);
}

// Membatalkan (reversal) SATU pembayaran Runsnet berdasarkan kode pembayarannya. PERINGATAN: GET dengan efek
// samping nyata dan langsung — hanya dipanggil dari api/_lib/paymentReversal.js setelah semua pengaman
// (superadmin, sinkron LIVE, tepat satu pembayaran).
export async function reversePaymentByCode({ cookie, menu }, paymentCode) {
  if (!/^PAY\d+$/.test(paymentCode)) throw new Error(`Kode pembayaran tidak valid: ${paymentCode}`);

  const pageUrl = new URL(`${getBaseUrl()}/view/index.php`);
  pageUrl.searchParams.set(menu.menuKeyParam, menu.paymentPageMenuValue);

  const url = new URL(`${getBaseUrl()}/view/index.php`);
  url.searchParams.set(menu.menuKeyParam, menu.reversalMenuValue);
  url.searchParams.set('data1', paymentCode);

  const response = await fetch(url, {
    method: 'GET',
    headers: { Cookie: cookie, Referer: pageUrl.toString() },
    redirect: 'manual',
  });
  const verdict = describePayResponse({ status: response.status, location: response.headers.get('location') });
  if (!verdict.ok) throw new Error(verdict.reason);
  return { paymentCode, response: verdict.reason };
}

// Menjalankan pembayaran tunai untuk satu invoice. PERINGATAN: ini GET dengan efek samping nyata (langsung
// membayar) — hanya dipanggil dari alur yang sudah lolos cek saklar + anti-dobel + BUKAN mode uji coba.
export async function payInvoiceCash({ cookie, menu }, invoiceCode) {
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const url = new URL(`${getBaseUrl()}/view/index.php`);
  url.searchParams.set(menu.menuKeyParam, menu.paymentMenuValue);
  url.searchParams.set('data1', invoiceCode);
  url.searchParams.set('data2', 'Pembayaran Tunai');
  url.searchParams.set('data3', today);

  const listUrl = new URL(`${getBaseUrl()}/view/index.php`);
  listUrl.searchParams.set(menu.menuKeyParam, menu.invoiceListMenuValue);

  const response = await fetch(url, {
    method: 'GET',
    headers: { Cookie: cookie, Referer: listUrl.toString() },
    redirect: 'manual',
  });
  const verdict = describePayResponse({ status: response.status, location: response.headers.get('location') });
  if (!verdict.ok) throw new Error(verdict.reason);
  return { invoiceCode, paidAt: today, response: verdict.reason };
}

// Kolom tabel Pelanggan Runsnet, sama urutan dengan <thead> aslinya.
const CUSTOMER_COLUMNS = ['', 'CustID', 'Nama', 'Service', 'Agent', 'Type', 'SPK', 'Active', 'Expired', 'Konektivitas', 'Status', 'Action'];
const CUSTOMER_PAGE_SIZE = 100;

// Mengambil SELURUH daftar pelanggan Runsnet (dipaginasi otomatis). Dipakai fitur "Sinkron
// Pelanggan Runsnet" — hanya membaca, tidak mengubah apa pun di Runsnet.
export async function fetchAllCustomers({ cookie, menu }) {
  const listUrl = new URL(`${getBaseUrl()}/view/index.php`);
  listUrl.searchParams.set(menu.menuKeyParam, menu.customersMenuValue);

  const customers = [];
  let start = 0;
  let total = Infinity;

  while (start < total) {
    const searchUrl = new URL(`${getBaseUrl()}/view/${CUSTOMERS_PATH}`);
    searchUrl.searchParams.set('data1', '');
    searchUrl.searchParams.set('data2', '');
    searchUrl.searchParams.set('data3', '');
    searchUrl.searchParams.set('data4', '');
    searchUrl.searchParams.set('target', MITRA_TARGET);
    searchUrl.searchParams.set('data6', '');

    const body = new URLSearchParams({ draw: '1', start: String(start), length: String(CUSTOMER_PAGE_SIZE), 'search[value]': '', 'search[regex]': 'false' });
    CUSTOMER_COLUMNS.forEach((name, i) => {
      body.set(`columns[${i}][data]`, String(i));
      body.set(`columns[${i}][name]`, name);
      body.set(`columns[${i}][searchable]`, 'true');
      body.set(`columns[${i}][orderable]`, i === 0 || i === 11 ? 'false' : 'true');
      body.set(`columns[${i}][search][value]`, '');
      body.set(`columns[${i}][search][regex]`, 'false');
    });
    body.set('order[0][column]', '1');
    body.set('order[0][dir]', 'asc');

    const response = await fetch(searchUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest', Referer: listUrl.toString(), Cookie: cookie, ...csrfHeader(menu) },
      body,
    });
    if (!response.ok) throw new Error(`Mengambil daftar pelanggan Runsnet gagal: HTTP ${response.status}`);

    const json = await response.json();
    total = json.recordsFiltered ?? 0;
    const rows = json.data || [];
    rows.forEach((row) => {
      const parsed = parsePelangganRow(row);
      if (parsed) customers.push(parsed);
    });

    if (rows.length === 0) break; // pengaman: jangan sampai berputar tanpa henti
    start += CUSTOMER_PAGE_SIZE;
  }

  return customers;
}

// Cari pelanggan lewat kotak pencarian nama di daftar Pelanggan Runsnet (server-side DataTables
// search, satu halaman saja — bukan seperti fetchAllCustomers yang menyedot semua). Dipakai buat
// menebak Customer ID pelanggan yang baru saja didaftarkan (submitNewCustomer tidak mengembalikan
// Customer ID sama sekali, cuma konfirmasi redirect). Nama bisa kembar, makanya caller wajib
// menangani kemungkinan 0 atau lebih dari 1 hasil, bukan asumsi selalu tepat 1.
async function searchCustomerRows({ cookie, menu }, name) {
  const listUrl = new URL(`${getBaseUrl()}/view/index.php`);
  listUrl.searchParams.set(menu.menuKeyParam, menu.customersMenuValue);

  const searchUrl = new URL(`${getBaseUrl()}/view/${CUSTOMERS_PATH}`);
  searchUrl.searchParams.set('data1', '');
  searchUrl.searchParams.set('data2', '');
  searchUrl.searchParams.set('data3', '');
  searchUrl.searchParams.set('data4', '');
  searchUrl.searchParams.set('target', MITRA_TARGET);
  searchUrl.searchParams.set('data6', '');

  const body = new URLSearchParams({ draw: '1', start: '0', length: '20', 'search[value]': name, 'search[regex]': 'false' });
  CUSTOMER_COLUMNS.forEach((colName, i) => {
    body.set(`columns[${i}][data]`, String(i));
    body.set(`columns[${i}][name]`, colName);
    body.set(`columns[${i}][searchable]`, 'true');
    body.set(`columns[${i}][orderable]`, i === 0 || i === 11 ? 'false' : 'true');
    body.set(`columns[${i}][search][value]`, '');
    body.set(`columns[${i}][search][regex]`, 'false');
  });
  body.set('order[0][column]', '1');
  body.set('order[0][dir]', 'asc');

  const response = await fetch(searchUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest', Referer: listUrl.toString(), Cookie: cookie, ...csrfHeader(menu) },
    body,
  });
  if (!response.ok) throw new Error(`Mencari pelanggan Runsnet gagal: HTTP ${response.status}`);

  const json = await response.json();
  return json.data || [];
}

export async function findCustomersByName(session, name) {
  const rows = await searchCustomerRows(session, name);
  return rows.map(parsePelangganRow).filter(Boolean);
}

// Cluster & Paket tersedia untuk satu cabang (form Tambah Pelanggan mengisi dua dropdown ini lewat
// AJAX begitu Branch dipilih — dibaca langsung dari endpoint yang sama, bukan hardcode). jenis =
// pac_jenis ('pppoe' dst).
export async function fetchCustomerFormOptions({ cookie, menu }, branchCode, jenis = 'pppoe') {
  const pageUrl = new URL(`${getBaseUrl()}/view/index.php`);
  pageUrl.searchParams.set(menu.menuKeyParam, menu.addCustomerMenuValue);

  const url = new URL(`${getBaseUrl()}/view/${BRANCH_OPTIONS_PATH}`);
  url.searchParams.set('data1', branchCode);
  url.searchParams.set('data2', MITRA_TARGET);
  url.searchParams.set('data3', jenis);

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: pageUrl.toString(), Cookie: cookie, ...csrfHeader(menu) },
  });
  if (!response.ok) throw new Error(`Mengambil daftar cluster/paket Runsnet gagal: HTTP ${response.status}`);
  const json = await response.json();
  return {
    clusters: parseOptionListHtml(json?.data?.data_a),
    profiles: parseOptionListHtml(json?.data?.data_b),
  };
}

// Harga bulanan resmi satu paket (dipakai form Tambah Pelanggan buat auto-isi Biaya Bulanan begitu
// Profile dipilih, sama seperti perilaku form aslinya).
export async function fetchProfilePrice({ cookie, menu }, profileValue) {
  const pageUrl = new URL(`${getBaseUrl()}/view/index.php`);
  pageUrl.searchParams.set(menu.menuKeyParam, menu.addCustomerMenuValue);

  const url = new URL(`${getBaseUrl()}/view/${PROFILE_PRICE_PATH}`);
  url.searchParams.set('data1', profileValue);

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: pageUrl.toString(), Cookie: cookie, ...csrfHeader(menu) },
  });
  if (!response.ok) throw new Error(`Mengambil harga paket Runsnet gagal: HTTP ${response.status}`);
  const json = await response.json();
  const raw = json?.data?.data_a;
  // Runsnet kadang balikin harga sebagai string berformat ("Rp 300.000", "300,000"), bukan angka murni —
  // buang semua karakter selain digit dulu supaya tidak diam-diam jatuh ke 0.
  const digitsOnly = String(raw ?? '').replace(/[^0-9]/g, '');
  return digitsOnly ? Number(digitsOnly) : 0;
}

// Mendaftarkan pelanggan baru langsung ke Runsnet (POST form "Tambah Pelanggan" asli). PERINGATAN:
// efek samping nyata — membuat baris pelanggan sungguhan di Runsnet, tidak ada "mode uji coba".
// payload harus sudah berbentuk field pac_* asli (lihat buildCustomerPayload di
// src/utils/runsnetCustomerForm.js).
//
// Dua hal terbukti lewat tes nyata (2026-09-22), berbeda dari aksi bayar/reversal:
// 1. Tombol submit asli <button type="submit" name="simpan" id="simpan">Simpan Data</button> WAJIB
//    ikut terkirim sebagai field "simpan" — kalau tidak, Runsnet diam-diam menganggap ini bukan
//    submit (merender ulang halaman kosong, sama persis seperti GET biasa, tanpa data tersimpan).
// 2. Tanda sukses BUKAN HTTP redirect (302), melainkan tag <meta http-equiv='refresh' ...> di
//    dalam HTML (status tetap 200) yang mengarah balik ke halaman daftar Pelanggan.
export function buildMultipartBody(fields, emptyFileFields = []) {
  const boundary = `----KAsirFormBoundary${Date.now().toString(16)}`;
  const parts = Object.entries(fields).map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  emptyFileFields.forEach((name) => parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename=""\r\nContent-Type: application/octet-stream\r\n\r\n\r\n`));
  return { body: `${parts.join('')}--${boundary}--\r\n`, contentType: `multipart/form-data; boundary=${boundary}` };
}

export async function submitNewCustomer({ cookie, menu }, payload) {
  const url = new URL(`${getBaseUrl()}/view/index.php`);
  url.searchParams.set(menu.menuKeyParam, menu.addCustomerMenuValue);
  const result = await postCustomerForm(url, cookie, payload, menu.csrfToken, 'pelanggan');
  return { response: `Pelanggan tersimpan (${result}).` };
}

// Kirim form pelanggan (Tambah / Edit) seperti browser: multipart + dua input file kosong (Form Order, Lampiran;
// dibuang FormData bawaan Node — makanya dirakit manual), field "simpan" (tombol submit) dan _csrf.
// Sejak update UI 2026-11 sukses = redirect, atau HTML 200 berisi <meta http-equiv='refresh'> ke daftar Pelanggan.
async function postCustomerForm(url, cookie, payload, csrfToken, what) {
  const fields = { ...payload, simpan: '', ...(csrfToken ? { _csrf: csrfToken } : {}) };
  const { body, contentType } = buildMultipartBody(fields, ['pac_formorder[]', 'pac_lampiran[]']);
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': contentType, Referer: url.toString(), Cookie: cookie },
    body,
    redirect: 'manual',
  });

  const location = response.headers.get('location') || '';
  if (response.status >= 300 && response.status < 400) {
    if (/login\.php|[?&]result=Q\d/i.test(location)) {
      throw new Error(`Sesi login Runsnet tidak valid (HTTP ${response.status}); ${what} TIDAK dikirim.`);
    }
    return `Runsnet mengarahkan ke ${location || 'halaman lain'}`;
  }
  if (response.status === 403) {
    throw new Error(`Runsnet menolak form (token halaman kedaluwarsa); ${what} TIDAK dikirim. Coba lagi.`);
  }
  if (response.status !== 200) {
    throw new Error(`Runsnet membalas HTTP ${response.status} yang tidak dikenali. Cek manual di daftar Pelanggan Runsnet sebelum coba lagi.`);
  }

  const html = await response.text();
  if (/<meta\s+http-equiv=['"]refresh['"][^>]*>/i.test(html)) return 'Runsnet mengarahkan balik ke daftar Pelanggan';
  throw new Error(`Runsnet tidak mengonfirmasi ${what} tersimpan (form ditampilkan ulang tanpa tanda sukses — kemungkinan ada field yang ditolak). Cek manual di daftar Pelanggan Runsnet sebelum coba lagi.`);
}

// Buka form Edit Pelanggan Runsnet (GET biasa, sama seperti menekan tombol Edit) dan baca isinya.
async function loadEditForm(cookie, editHref) {
  const url = new URL(`${getBaseUrl()}/view/index.php${editHref.startsWith('?') ? editHref : `?${editHref.split('?')[1] || ''}`}`);
  const response = await fetch(url, { headers: { Cookie: cookie } });
  const html = await response.text();
  const fields = parseRunsnetEditForm(html);
  if (!fields?.pac_code) {
    if (/name="username"/.test(html)) throw new Error(SESSION_KICKED_MESSAGE);
    throw new Error('Form Edit Pelanggan Runsnet tidak terbaca. Struktur halaman Runsnet mungkin berubah.');
  }
  return { url, fields, html, csrfToken: (html.match(/<meta name="csrf-token" content="([^"]+)"/) || [])[1] || null };
}

// Isi form Edit pelanggan Runsnet (hanya baca, tidak menyimpan apa pun). null = tidak ada di Runsnet.
export async function readRunsnetCustomer({ cookie, menu }, custid) {
  const row = (await findCustomersByName({ cookie, menu }, custid)).find((c) => c.custid === custid);
  if (!row) return null;
  if (!row.editHref) throw new Error('Tombol Edit pelanggan tidak ditemukan di daftar Runsnet.');
  const { fields } = await loadEditForm(cookie, row.editHref);
  if (fields.pac_code !== custid) throw new Error(`Form Runsnet milik ${fields.pac_code}, bukan ${custid}; dibatalkan.`);
  return fields;
}

// Menulis nama, no HP & titik koordinat dari Kasir ke pelanggan Runsnet (form Edit asli, kolom lain dikirim
// apa adanya seperti menekan Simpan tanpa mengubah). Tidak mengirim apa pun bila nilainya sudah sama.
// Sesudah kirim, form dibuka lagi: SEMUA kolom harus persis seperti yang dikirim, kalau tidak -> error
// (push massal berhenti di pelanggan itu, supaya kesalahan tidak menjalar ke pelanggan lain).
const EDIT_LABELS = { pac_nama: 'nama', pac_kontak: 'no HP', pac_maps: 'titik' };
export async function updateRunsnetCustomer({ cookie, menu }, custid, edit) {
  const row = (await findCustomersByName({ cookie, menu }, custid)).find((c) => c.custid === custid);
  if (!row) return { status: 'not_found', message: 'Tidak ada di Runsnet.' };
  if (!row.editHref) throw new Error('Tombol Edit pelanggan tidak ditemukan di daftar Runsnet.');

  const { url, fields, csrfToken } = await loadEditForm(cookie, row.editHref);
  if (fields.pac_code !== custid) throw new Error(`Form Runsnet milik ${fields.pac_code}, bukan ${custid}; dibatalkan.`);
  const { changed, fields: next } = applyKasirEdit(fields, edit);
  if (!changed) return { status: 'unchanged', message: 'Sudah sama.' };
  const changes = Object.keys(EDIT_LABELS).filter((k) => (next[k] ?? '') !== (fields[k] ?? ''))
    .map((k) => `${EDIT_LABELS[k]}: "${fields[k] || '-'}" → "${next[k]}"`);

  await postCustomerForm(url, cookie, next, csrfToken || menu.csrfToken, 'perubahan pelanggan');
  const after = (await loadEditForm(cookie, row.editHref)).fields;
  const wrong = [...new Set([...Object.keys(next), ...Object.keys(after)])].filter((k) => (after[k] ?? '') !== (next[k] ?? ''));
  if (wrong.length) {
    throw new Error(`Runsnet menyimpan, tapi isi ${wrong.join(', ')} berbeda dari yang dikirim. Cek pelanggan ${custid} di Runsnet.`);
  }
  return { status: 'updated', message: changes.join('; ') };
}

// --- Terminate pelanggan Runsnet (berhenti berlangganan, BUKAN hapus) ---
// Runsnet tidak punya API resmi; jalur yang terbukti ada di repo ini hanya form Edit Pelanggan
// dan tombol-tombol di kolom Action daftar Pelanggan. Terminate HANYA dieksekusi bila form Edit
// benar-benar punya field status dengan opsi Terminate yang terbaca dari HTML aslinya. Bila tidak,
// inspect mengembalikan label tombol + nama fungsi JS-nya (nilai kunci menu/terenkripsi disamarkan)
// supaya jalur resminya bisa dipastikan dulu — tidak menebak endpoint hapus/terminate.
const redactRunsnetSecrets = (s) => String(s || '')
  .replace(/[A-Za-z0-9+/=_-]{24,}/g, '<redacted>')
  .replace(/\s+/g, ' ')
  .slice(0, 600);

function parseSelectOptions(html) {
  const selects = [];
  for (const m of String(html).matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const name = (m[1].match(/\bname=["']([^"']+)["']/i) || [])[1];
    if (!name) continue;
    const options = [...m[2].matchAll(/<option\b([^>]*)>([\s\S]*?)(?=<option\b|$)/gi)].map((o) => ({
      value: (o[1].match(/\bvalue=["']([^"']*)["']/i) || [])[1] ?? stripHtml(o[2]),
      label: stripHtml(o[2]),
      selected: /\bselected\b/i.test(o[1]),
    }));
    selects.push({ name, options });
  }
  return selects;
}

function statusCandidates(fields, html) {
  const candidates = [];
  for (const sel of parseSelectOptions(html)) {
    const terminate = sel.options.find((o) => /terminat/i.test(`${o.value} ${o.label}`));
    if (terminate || /status|state|aktif|terminat/i.test(sel.name)) {
      candidates.push({
        field: sel.name, kind: 'select', current: fields[sel.name] ?? null,
        options: sel.options, terminateValue: terminate ? terminate.value : null,
      });
    }
  }
  // Radio/checkbox status: nilai Terminate harus benar-benar ada di HTML untuk field yang sama.
  for (const [field, current] of Object.entries(fields)) {
    if (!/status|state|aktif|terminat/i.test(field) || candidates.some((c) => c.field === field)) continue;
    const values = [...String(html).matchAll(new RegExp(`name=["']${field}["'][^>]*\\bvalue=["']([^"']*)["']|\\bvalue=["']([^"']*)["'][^>]*name=["']${field}["']`, 'gi'))]
      .map((m) => m[1] ?? m[2]);
    const terminateValue = values.find((v) => /terminat/i.test(v)) || null;
    candidates.push({ field, kind: 'input', current, options: values.map((value) => ({ value, label: value })), terminateValue });
  }
  return candidates;
}

function actionButtons(rawRow) {
  const html = String(rawRow?.[11] || '');
  const buttons = [];
  for (const m of html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const attrs = m[2];
    buttons.push({
      label: stripHtml(m[3]) || null,
      onclickFn: (attrs.match(/onclick=["'][^"']*?([A-Za-z_$][\w$]*)\s*\(/i) || [])[1] || null,
      hasHref: /\bhref=["'][^"']+["']/i.test(attrs),
      title: (attrs.match(/\btitle=["']([^"']+)["']/i) || [])[1] || null,
    });
  }
  return buttons;
}

async function pelangganPageHints({ cookie, menu }) {
  const listUrl = new URL(`${getBaseUrl()}/view/index.php`);
  listUrl.searchParams.set(menu.menuKeyParam, menu.customersMenuValue);
  const response = await fetch(listUrl, { headers: { Cookie: cookie } });
  const rawHtml = await response.text();
  const html = rawHtml + [...rawHtml.matchAll(/data:text\/javascript;charset=utf-8;base64,([A-Za-z0-9+/=]+)/g)]
    .map((s) => Buffer.from(s[1], 'base64').toString('utf8')).join('\n');
  const hints = [];
  for (const m of html.matchAll(/terminat|berhenti|nonaktif|hapus|delete/gi)) {
    const start = Math.max(0, m.index - 220);
    const snippet = redactRunsnetSecrets(html.slice(start, m.index + 380));
    if (snippet && !hints.includes(snippet)) hints.push(snippet);
    if (hints.length >= 8) break;
  }
  const functions = [...new Set([...html.matchAll(/function\s+([A-Za-z_$][\w$]*(?:terminat|hapus|delete|nonaktif)[\w$]*)\s*\(/gi)].map((m) => m[1]))];
  return { functions, hints };
}

export async function inspectRunsnetTerminate(session, custid) {
  const rawRows = await searchCustomerRows(session, custid);
  const parsedRows = rawRows.map(parsePelangganRow).filter(Boolean);
  const row = parsedRows.find((c) => c.custid === custid) || null;
  if (!row) return { found: false, custid };
  const rawRow = rawRows[parsedRows.indexOf(row)];
  let edit = null;
  if (row.editHref) {
    const { fields, html } = await loadEditForm(session.cookie, row.editHref);
    if (fields.pac_code !== custid) throw new Error(`Form Runsnet milik ${fields.pac_code}, bukan ${custid}; dibatalkan.`);
    edit = {
      fieldNames: Object.keys(fields),
      statusCandidates: statusCandidates(fields, html),
      // Nilai non-PII yang relevan saja; nama/HP/alamat tidak dikembalikan.
      pacExpired: fields.pac_expired ?? null,
      pacType: fields.pac_type ?? null,
    };
  }
  const page = await pelangganPageHints(session).catch((err) => ({ functions: [], hints: [], error: err.message }));
  return {
    found: true,
    custid: row.custid,
    name: row.name,
    package: row.package,
    runsnetStatus: row.runsnetStatus,
    kasirStatus: row.status,
    connection: row.connection,
    actionButtons: actionButtons(rawRow),
    edit,
    page,
  };
}

export async function terminateRunsnetCustomer(session, custid) {
  const before = await inspectRunsnetTerminate(session, custid);
  if (!before.found) return { status: 'not_found', before };
  if (/^terminat/i.test(before.runsnetStatus || '') || before.kasirStatus === 'terminate') {
    return { status: 'already_terminate', before, after: before };
  }
  const candidates = (before.edit?.statusCandidates || []).filter((c) => c.terminateValue != null && String(c.current ?? '') !== String(c.terminateValue));
  if (candidates.length !== 1) {
    return {
      status: 'blocked_no_status_field',
      message: candidates.length === 0
        ? 'Form Edit Runsnet tidak punya field status dengan opsi Terminate yang terbaca; terminate tidak ditebak lewat hapus/endpoint lain.'
        : `Field status Terminate ambigu (${candidates.map((c) => c.field).join(', ')}); tidak dieksekusi.`,
      before,
    };
  }
  const [candidate] = candidates;
  const row = (await findCustomersByName(session, custid)).find((c) => c.custid === custid);
  const { url, fields, csrfToken } = await loadEditForm(session.cookie, row.editHref);
  if (fields.pac_code !== custid) throw new Error(`Form Runsnet milik ${fields.pac_code}, bukan ${custid}; dibatalkan.`);
  const next = { ...fields, [candidate.field]: candidate.terminateValue };
  await postCustomerForm(url, session.cookie, next, csrfToken || session.menu.csrfToken, 'terminate pelanggan');
  const afterFields = (await loadEditForm(session.cookie, row.editHref)).fields;
  const changedFields = [...new Set([...Object.keys(next), ...Object.keys(afterFields)])]
    .filter((k) => (afterFields[k] ?? '') !== (fields[k] ?? ''));
  const after = await inspectRunsnetTerminate(session, custid);
  const ok = /^terminat/i.test(after.runsnetStatus || '') || after.kasirStatus === 'terminate';
  return {
    status: ok ? 'terminated' : 'submitted_not_terminated',
    field: candidate.field,
    from: candidate.current,
    to: candidate.terminateValue,
    changedFields,
    before,
    after,
  };
}

// --- Work Order (WO) Runsnet: inspect READ-ONLY ---
// Endpoint/modal WO belum terpetakan di repo ini. Fungsi ini hanya membaca tombol aksi baris
// pelanggan + petunjuk kata WO/work order di halaman Pelanggan (nilai terenkripsi disamarkan),
// TIDAK mengeksekusi WO apa pun dan tidak menebak endpoint. Hasilnya dipakai memetakan jalur
// resmi penyelesaian WO sebelum checker MikroTik boleh menyelesaikannya otomatis.
export async function inspectRunsnetWorkOrder(session, custid) {
  const rawRows = await searchCustomerRows(session, custid);
  const parsedRows = rawRows.map(parsePelangganRow).filter(Boolean);
  const row = parsedRows.find((c) => c.custid === custid) || null;
  if (!row) return { found: false, custid };
  const rawRow = rawRows[parsedRows.indexOf(row)];
  const listUrl = new URL(`${getBaseUrl()}/view/index.php`);
  listUrl.searchParams.set(session.menu.menuKeyParam, session.menu.customersMenuValue);
  let page;
  try {
    const response = await fetch(listUrl, { headers: { Cookie: session.cookie } });
    const rawHtml = await response.text();
    const html = rawHtml + [...rawHtml.matchAll(/data:text\/javascript;charset=utf-8;base64,([A-Za-z0-9+/=]+)/g)]
      .map((s) => Buffer.from(s[1], 'base64').toString('utf8')).join('\n');
    const hints = [];
    for (const m of html.matchAll(/work\s*order|\bWO\b|pekerjaan|tiket|ticket/gi)) {
      const snippet = redactRunsnetSecrets(html.slice(Math.max(0, m.index - 220), m.index + 380));
      if (snippet && !hints.includes(snippet)) hints.push(snippet);
      if (hints.length >= 8) break;
    }
    const functions = [...new Set([...html.matchAll(/function\s+([A-Za-z_$][\w$]*(?:work|order|tiket|ticket)[\w$]*)\s*\(/gi)].map((m) => m[1]))];
    page = { functions, hints };
  } catch (err) {
    page = { functions: [], hints: [], error: err.message };
  }
  return {
    found: true,
    custid: row.custid,
    name: row.name,
    runsnetStatus: row.runsnetStatus,
    actionButtons: actionButtons(rawRow),
    page,
    woEndpointMapped: false,
    note: 'Inspect read-only: WO tidak dieksekusi. Endpoint WO Runsnet belum terpetakan; jangan selesaikan WO otomatis sebelum jalur resminya terbukti dari hasil inspect ini.',
  };
}
