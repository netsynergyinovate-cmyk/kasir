import process from 'node:process';

// WhatsApp dikirim lewat aplikasi Monitoring (NOC SYSTEM): POST /api/whatsapp/send dengan API key NOC
// (`Authorization: Bearer noc_...`). Dipanggil dari Vercel Function supaya key tidak bolak-balik dari browser.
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

// Kirim pesan teks ke satu nomor. Sukses hanya bila NOC membalas { ok: true } (gateway benar-benar terkirim).
export async function sendWaMessage(config, { number, message }) {
  if (!isWaConfigured(config)) {
    return { ok: false, status: 0, body: { error: 'URL / API Key aplikasi Monitoring (NOC) belum diatur.' } };
  }

  const response = await fetch(`${nocBaseUrl(config.url)}/api/whatsapp/send`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ target: number, message, alertKind: 'kasir' }),
  });

  const raw = await response.text();
  let body = raw;
  try { body = JSON.parse(raw); } catch { /* balasan bukan JSON (mis. halaman error proxy) */ }

  return { ok: response.ok && body?.ok === true, status: response.status, body };
}
