import { toJpeg } from 'html-to-image';
import { jsPDF } from 'jspdf';
import JSZip from 'jszip';

// Merasterisasi satu elemen preview A4 (.printable-invoice) jadi satu halaman PDF A4 (210x297mm).
// Dipakai untuk "Unduh PDF" satu invoice dan untuk membangun arsip ZIP di Multipate.
// Isi yang lebih tinggi dari A4 tidak dipencet: gambar dipotong per 297mm ke halaman PDF berikutnya.
async function renderPageToPdf(pdf, pageEl, isFirstPage) {
  const dataUrl = await toJpeg(pageEl, { quality: 0.95, pixelRatio: 2, backgroundColor: '#ffffff' });
  const imgHeight = pageEl.offsetWidth ? (210 * pageEl.offsetHeight) / pageEl.offsetWidth : 297;
  for (let y = 0; y === 0 || y < imgHeight - 1; y += 297) {
    if (!isFirstPage || y > 0) pdf.addPage();
    pdf.addImage(dataUrl, 'JPEG', 0, -y, 210, imgHeight);
  }
}

// containerEl = elemen yang membungkus satu atau lebih .printable-invoice (untuk invoice multi-halaman).
export async function buildInvoicePdf(containerEl) {
  const pages = containerEl.querySelectorAll('.printable-invoice');
  const pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });
  const pageList = pages.length > 0 ? Array.from(pages) : [containerEl];
  for (let i = 0; i < pageList.length; i++) {
    await renderPageToPdf(pdf, pageList[i], i === 0);
  }
  return pdf;
}

const MONTHS_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const safePart = (text, fallback) => String(text || fallback).trim().replace(/[/\\?%*:|"<>]+/g, '-').replace(/\s+/g, '-') || fallback;

// Nama file PDF final perintah pengguna: Bulan-NamaPelanggan-ID-NomorInvoice.pdf
// contoh: Desember-Puskesmas-Tunggal-Jaya-1706001-INV-001.pdf
export function invoicePdfFilename({ issuedDate, month, name, institutionName, customerName, id, clientId, invoiceNumber } = {}) {
  const monthName = typeof month === 'string' && month
    ? month
    : MONTHS_ID[(Number(month) >= 1 && Number(month) <= 12 ? Number(month) - 1 : new Date(issuedDate || Date.now()).getMonth())] || 'Bulan';
  return [
    safePart(monthName, 'Bulan'),
    safePart(name || institutionName || customerName, 'Pelanggan'),
    safePart(id || clientId, 'ID'),
    safePart(invoiceNumber, 'NomorInvoice'),
  ].join('-') + '.pdf';
}

// Nama ZIP final: NamaInstansi-RentangBulan-NamaInvoice-ID.zip
// contoh: Contoh-Instansi-Juni-Desember-INV-CONTOH-001-CONTOH-001.zip
export function invoiceZipFilename(items = []) {
  const names = [...new Set(items.map((i) => i.institutionName || i.name).filter(Boolean))];
  const ids = [...new Set(items.map((i) => i.clientId || i.id).filter(Boolean))];
  const months = items.map((i) => new Date(i.issuedDate || Date.now()).getMonth()).filter((m) => m >= 0 && m <= 11);
  const range = months.length
    ? (Math.min(...months) === Math.max(...months) ? MONTHS_ID[Math.min(...months)] : `${MONTHS_ID[Math.min(...months)]}-${MONTHS_ID[Math.max(...months)]}`)
    : 'Bulan';
  const invoiceName = items.length === 1 ? items[0].invoiceNumber : 'Invoice';
  return [
    safePart(names.length === 1 ? names[0] : 'Semua-Instansi', 'Instansi'),
    safePart(range, 'Bulan'),
    safePart(invoiceName, 'Invoice'),
    safePart(ids.length === 1 ? ids[0] : 'Semua-ID', 'ID'),
  ].join('-') + '.zip';
}

export async function downloadInvoicePdf(containerEl, meta) {
  const pdf = await buildInvoicePdf(containerEl);
  pdf.save(invoicePdfFilename(meta));
  return invoicePdfFilename(meta);
}

// items: [{ el, issuedDate, institutionName, clientId, invoiceNumber }] — satu elemen render per
// invoice (dari container off-screen yang me-render semua invoice batch sekaligus).
export async function downloadInvoicesZip(items, onProgress) {
  const zip = new JSZip();
  for (let i = 0; i < items.length; i++) {
    const { el, institutionName } = items[i];
    onProgress?.(i + 1, items.length, institutionName);
    const pdf = await buildInvoicePdf(el);
    zip.file(invoicePdfFilename(items[i]), pdf.output('blob'));
  }
  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(zipBlob);
  link.download = invoiceZipFilename(items);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(link.href);
  return link.download;
}
