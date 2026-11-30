// Verifikasi tanda tangan elektronik invoice/faktur instansi.
// Token dibuat database (kolom instansi_invoices.verification_token, lihat
// supabase_instansi_invoice_verification.sql): 32 karakter hex acak, tidak bisa ditebak dari nomor invoice.

export const VERIFICATION_PATH = '/verifikasi';

const TOKEN_PATTERN = /^[0-9a-f]{32}$/;

export const isValidVerificationToken = (token) => typeof token === 'string' && TOKEN_PATTERN.test(token);

// URL yang dicetak di QR. Origin = alamat aplikasi tempat dokumen dibuat (domain resmi KAsir),
// jadi orang yang memindai bisa melihat sendiri bahwa halaman verifikasi ada di domain resmi.
export function buildVerificationUrl(token, origin = typeof window !== 'undefined' ? window.location.origin : '') {
  if (!isValidVerificationToken(token)) return null;
  return `${origin.replace(/\/+$/, '')}${VERIFICATION_PATH}/${token}`;
}

// Bentuk data yang ditampilkan halaman verifikasi: HANYA data yang memang tercetak di dokumen, supaya bisa
// dicocokkan, tanpa kolom internal (id, client_id, token itu sendiri, dll).
export function toPublicVerification(invoice, client, settings) {
  return {
    kind: invoice.kind === 'faktur' ? 'faktur' : 'invoice',
    invoiceNumber: invoice.invoice_number,
    issuedDate: invoice.issued_date,
    dueDate: invoice.due_date || null,
    amount: Number(invoice.amount) || 0,
    status: invoice.status === 'paid' ? 'paid' : 'pending',
    method: invoice.method || null,
    signedAt: invoice.created_at,
    institutionName: client?.institution_name || null,
    clientCode: client?.client_code || null,
    companyName: settings?.name || 'PT NET SYNERGY INOVATE',
    logoUrl: settings?.logo_url || null,
    signerName: settings?.invoice_cs_name || null,
  };
}

// Memanggil RPC verify_instansi_invoice (lihat migrasi). Mengembalikan:
// { status: 'valid', doc } | { status: 'invalid' } | { status: 'error', message }.
export async function fetchVerification(client, token) {
  if (!isValidVerificationToken(token)) return { status: 'invalid' };
  const { data, error } = await client.rpc('verify_instansi_invoice', { p_token: token });
  if (error) return { status: 'error', message: 'Verifikasi sedang tidak bisa diproses. Coba lagi beberapa saat lagi.' };
  if (!data?.invoice) return { status: 'invalid' };
  return { status: 'valid', doc: toPublicVerification(data.invoice, data.client, data.settings) };
}
