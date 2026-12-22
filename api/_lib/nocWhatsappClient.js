import process from 'node:process';
import { Buffer } from 'node:buffer';

// WhatsApp lewat aplikasi Monitoring (NOC SYSTEM): pesan diantre ke Hermes (POST /api/v1/wa/messages) dan pesan
// masuk ditarik dari GET /api/v1/wa/inbox. Auth `Authorization: Bearer noc_...` (key read-write, akun billing:manage).
// Dipanggil dari Vercel Function supaya key tidak bolak-balik dari browser.
// URL boleh berisi path apa pun (mis. URL E-Billing lama); hanya origin-nya yang dipakai.
export function nocBaseUrl(url) {
  try {
    return new URL(String(url || '').trim()).origin;
  } catch {
    return '';
  }
}

// Konfigurasi dibaca server dari company_settings (pengaturan "API Monitoring"), tidak dipercaya dari klien.
export async function loadWaConfig(adminClient) {
  const { data } = await adminClient
    .from('company_settings')
    .select('api_monitoring_url, api_monitoring_key, whatsapp_enabled')
    .eq('id', 1)
    .maybeSingle();
  return {
    url: data?.api_monitoring_url || process.env.NOC_API_URL || '',
    apiKey: data?.api_monitoring_key || process.env.NOC_API_KEY || '',
    enabled: data?.whatsapp_enabled ?? true,
  };
}

export function isWaConfigured(config) {
  return Boolean(nocBaseUrl(config?.url) && config?.apiKey);
}

const NOT_CONFIGURED = { ok: false, status: 0, body: { error: 'URL / API Key aplikasi Monitoring (NOC) belum diatur.' } };

async function nocFetch(config, path, init = {}) {
  return fetch(`${nocBaseUrl(config.url)}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${config.apiKey}`, ...(init.headers || {}) },
  });
}

async function readBody(response) {
  const raw = await response.text();
  try { return JSON.parse(raw); } catch { return raw; /* balasan bukan JSON (mis. halaman error proxy) */ }
}

// Antre pesan teks ke satu nomor. ok = diterima antrean NOC (202); Hermes mengirimnya ±10 detik kemudian.
// `receipt` (lihat nocReceipt) tanpa message: NOC menyusun teks format Kasir + gambar bukti lunas, satu pesan;
// body.data.image = id pesan bergambar, atau alasan bila gambar tidak dilampirkan (teks tetap terkirim).
export async function sendWaMessage(config, { number, message, receipt }) {
  if (receipt) {
    // Jangan antre ORI: bukti dieksekusi VPS (poller gateway 5 detik).
    return { ok: true, status: 202, body: { data: { id: `vps-trigger-${receipt.code || 'receipt'}`, queued: 'vps_trigger' } } };
  }
  if (!isWaConfigured(config)) return NOT_CONFIGURED;
  const response = await nocFetch(config, '/api/v1/wa/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ to: number, ...(message ? { text: message } : {}), ...(receipt ? { receipt } : {}) }),
  });
  const body = await readBody(response);
  return { ok: response.status === 202 && Boolean(body?.data?.id), status: response.status, body };
}

// Pesan masuk setelah kursor `after`: { ok, data: [{ id, phone, name, text, hasMedia, mediaMime }], next }.
export async function fetchWaInbox(config, after, limit = 20) {
  if (!isWaConfigured(config)) return { ...NOT_CONFIGURED, data: [], next: after };
  const response = await nocFetch(config, `/api/v1/wa/inbox?after=${Number(after) || 0}&limit=${limit}`);
  const body = await readBody(response);
  return {
    ok: response.ok && Array.isArray(body?.data),
    status: response.status,
    body,
    data: Array.isArray(body?.data) ? body.data : [],
    next: body?.next ?? after,
  };
}

// File media pesan masuk sebagai data URL (dipakai sebagai foto bukti transfer), atau null bila gagal.
export async function fetchWaInboxMedia(config, id, mime) {
  const response = await nocFetch(config, `/api/v1/wa/inbox/${id}/media`);
  if (!response.ok) return null;
  const type = response.headers?.get?.('content-type') || mime || 'application/octet-stream';
  const base64 = Buffer.from(await response.arrayBuffer()).toString('base64');
  return `data:${type.split(';')[0]};base64,${base64}`;
}
