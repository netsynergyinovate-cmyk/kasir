import { getServiceClient } from '../_lib/supabaseAdmin.js';
import { isValidVerificationToken, toPublicVerification } from '../../src/utils/invoiceVerification.js';

// Endpoint PUBLIK (tanpa login) untuk halaman /verifikasi/<token> — dibuka dari QR tanda tangan
// elektronik di invoice/faktur instansi. Hanya bisa mencari lewat token acak 32-hex (bukan nomor
// invoice), dan hanya mengembalikan data yang memang tercetak di dokumen.
export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  res.setHeader('Cache-Control', 'no-store');

  const token = req.query?.token ?? new URL(req.url, 'http://localhost').searchParams.get('token');
  if (!isValidVerificationToken(token)) {
    res.status(404).json({ valid: false, error: 'Kode verifikasi tidak dikenal.' });
    return;
  }

  try {
    const supabase = getServiceClient();
    const [invoiceRes, settingsRes] = await Promise.all([
      supabase
        .from('instansi_invoices')
        .select('kind, invoice_number, issued_date, due_date, amount, status, method, created_at, client:instansi_clients(institution_name, client_code)')
        .eq('verification_token', token)
        .maybeSingle(),
      supabase.from('company_settings').select('name, logo_url, invoice_cs_name').eq('id', 1).maybeSingle(),
    ]);

    if (invoiceRes.error) throw invoiceRes.error;
    if (!invoiceRes.data) {
      res.status(404).json({ valid: false, error: 'Kode verifikasi tidak dikenal.' });
      return;
    }

    res.status(200).json({
      valid: true,
      document: toPublicVerification(invoiceRes.data, invoiceRes.data.client, settingsRes.data),
    });
  } catch (err) {
    console.error('[instansi/verify]', err);
    res.status(500).json({ error: 'Verifikasi sedang tidak bisa diproses. Coba lagi beberapa saat lagi.' });
  }
}
