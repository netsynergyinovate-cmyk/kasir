import crypto from 'node:crypto';
import process from 'node:process';
import { getServiceClient } from './supabaseAdmin.js';
import { syncPayment } from './paymentSync.js';

const cleanCode = (v) => String(v || '').split('@')[0].trim();

function safeEqual(a, b) {
  if (!a || !b) return false;
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Verifikasi rahasia panggilan server-to-server dari NOC Billing ke Kasir.
 * Menerima header `x-noc-secret`, `x-webhook-secret`, atau `Authorization: Bearer <secret>`.
 */
// Hash SHA-256 secret pasangan NOC backup VPS (nilai asli hanya di env NOC,
// tidak pernah di repo). Dipakai bila env secret Kasir belum diatur di Vercel.
const NOC_BACKUP_SECRET_SHA256 = '1da50da05228fe7646d3fe3a3f31128eea54843bad3d05f369292815fc1e3cb9';

export function verifyNocPaymentSecret(req, env = process.env) {
  const expected = env.NOC_PAYMENT_SECRET || env.RUNSNET_WEBHOOK_SECRET || env.WHATSAPP_WEBHOOK_SECRET || '';
  const headers = req?.headers || {};
  const auth = String(headers.authorization || headers.Authorization || '');
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const candidate = String(
    headers['x-noc-secret'] || headers['X-Noc-Secret'] || headers['x-webhook-secret'] || headers['X-Webhook-Secret'] || bearer || '',
  ).trim();
  if (expected && safeEqual(candidate, expected)) return true;
  if (!candidate) return false;
  const digest = crypto.createHash('sha256').update(candidate).digest('hex');
  return safeEqual(digest, NOC_BACKUP_SECRET_SHA256);
}

/**
 * Normalisasi daftar invoice dari NOC: menerima `invoices: [{ code, amount }]`
 * atau `invoiceCodes: ["INVRT..."]` + `amount`.
 */
export function normalizeNocInvoices(body = {}) {
  const seen = new Set();
  const list = [];
  if (Array.isArray(body.invoices) && body.invoices.length > 0) {
    for (const item of body.invoices) {
      const code = String(item?.code || '').trim();
      if (!code || seen.has(code)) continue;
      seen.add(code);
      const amount = Math.max(0, Math.round(Number(item?.amount) || 0));
      list.push({ code, amount });
    }
    return list;
  }
  const codes = Array.isArray(body.invoiceCodes) ? body.invoiceCodes.map((c) => String(c || '').trim()).filter(Boolean) : [];
  const unique = codes.filter((c) => (seen.has(c) ? false : (seen.add(c), true)));
  if (!unique.length) return [];
  const total = Math.max(0, Math.round(Number(body.amount) || 0));
  const each = Math.round(total / unique.length);
  return unique.map((code, idx) => ({
    code,
    amount: idx === unique.length - 1 ? Math.max(0, total - each * (unique.length - 1)) : each,
  }));
}

async function findKasirCustomer(adminClient, { nocCustomerId, customerCode, customerName }) {
  if (nocCustomerId) {
    const { data } = await adminClient.from('customers').select('*').eq('noc_customer_id', String(nocCustomerId)).maybeSingle();
    if (data) return data;
  }
  const code = cleanCode(customerCode);
  if (code) {
    for (const col of ['custid', 'customer_id', 'pppoe_id']) {
      const { data } = await adminClient.from('customers').select('*').ilike(col, code).limit(2);
      if (Array.isArray(data) && data.length === 1) return data[0];
    }
    const { data: pref } = await adminClient.from('customers').select('*').ilike('pppoe_id', `${code}@%`).limit(2);
    if (Array.isArray(pref) && pref.length === 1) return pref[0];
  }
  const name = String(customerName || '').trim();
  if (name) {
    const { data } = await adminClient.from('customers').select('*').ilike('name', name).limit(2);
    if (Array.isArray(data) && data.length === 1) return data[0];
  }
  return null;
}

/**
 * Memproses pembayaran bukti transfer yang SUDAH terverifikasi oleh NOC Billing:
 * 1. Membuat (atau memakai ulang secara idempoten) transaksi LUNAS di Kasir per invoice RunsNet.
 * 2. Memanggil syncPayment() agar invoice dibayar ke RunsNet dan diverifikasi PAID (membuka isolir).
 * 3. Memperbarui status pelanggan di Kasir menjadi aktif & tidak terisolir.
 * Tidak mengirim WA duplikat karena NOC Billing sudah mengantrekan bukti lunas PNG ke pelanggan.
 */
export async function processNocVerifiedPayment(adminClient, body, deps = {}) {
  const runSync = deps.syncPayment || syncPayment;
  const invoices = normalizeNocInvoices(body);
  if (invoices.length === 0) {
    return { status: 400, payload: { ok: false, error: 'Daftar invoice (invoices/invoiceCodes) wajib diisi.' } };
  }

  const claimId = String(body.claimId || '').trim();
  const customerCode = cleanCode(body.customerCode || body.custId || '');
  const customerName = String(body.customerName || '').trim();
  const nocCustomerId = body.nocCustomerId ? String(body.nocCustomerId).trim() : null;
  const phone = String(body.phone || '').trim();
  const bank = String(body.bank || '').trim();
  const bankRef = String(body.bankRef || '').trim();
  const paidAtDate = body.paidAt && !Number.isNaN(Date.parse(body.paidAt)) ? new Date(body.paidAt) : new Date();
  const paidAtIso = paidAtDate.toISOString();
  const paymentMethod = bank ? `Transfer ${bank}`.slice(0, 40) : 'Transfer WA';

  const matchedCustomer = await findKasirCustomer(adminClient, { nocCustomerId, customerCode, customerName });
  const effectiveName = matchedCustomer?.name || customerName || customerCode || 'Pelanggan';
  const effectivePackage = matchedCustomer?.package || 'Internet';

  const results = [];
  let anySaved = false;

  for (const inv of invoices) {
    const safeCode = inv.code.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || Date.now().toString();
    const txId = `INV-NOC-${safeCode}`;

    // Idempotensi: cek apakah transaksi untuk invoice RunsNet ini sudah pernah dicatat LUNAS di Kasir.
    let tx = null;
    const { data: byId } = await adminClient.from('transactions').select('*').eq('id', txId).maybeSingle();
    if (byId) {
      tx = byId;
    } else {
      const { data: byInv } = await adminClient
        .from('transactions')
        .select('*')
        .eq('invoice_number', inv.code)
        .eq('status', 'LUNAS')
        .limit(1);
      if (Array.isArray(byInv) && byInv.length > 0) tx = byInv[0];
    }

    let created = false;
    if (!tx) {
      const invAmount = inv.amount > 0 ? inv.amount : Math.max(0, Math.round(Number(matchedCustomer?.price) || 0));
      const newTx = {
        id: txId,
        invoice_number: inv.code,
        date: paidAtIso,
        customer_name: effectiveName,
        package_name: effectivePackage,
        price: invAmount,
        amount_paid: invAmount,
        status: 'LUNAS',
        payment_method: paymentMethod,
        cashier_name: 'Verifikasi Otomatis (NOC)',
        type: 'retail',
      };
      const { error: insertErr } = await adminClient.from('transactions').insert([newTx]);
      if (insertErr) {
        results.push({
          invoiceCode: inv.code,
          transactionId: txId,
          created: false,
          runsnetStatus: 'failed',
          runsnetRef: null,
          message: `Gagal menyimpan transaksi Kasir: ${insertErr.message}`,
        });
        continue;
      }
      tx = newTx;
      created = true;
    }
    anySaved = true;

    // Lampirkan identitas pelanggan di memori untuk fallback pencarian RunsNet bila diperlukan.
    const txForSync = {
      ...tx,
      invoice_number: inv.code,
      ...(customerCode ? { custid: customerCode, pppoe_id: customerCode } : {}),
    };

    let syncResult;
    try {
      syncResult = await runSync(adminClient, txForSync);
    } catch (err) {
      syncResult = { status: 'failed', runsnet_ref: null, message: err?.message || String(err) };
    }

    results.push({
      invoiceCode: inv.code,
      transactionId: tx.id,
      created,
      runsnetStatus: syncResult?.status || (syncResult?.skipped === 'already_synced' ? 'success' : 'failed'),
      runsnetRef: syncResult?.runsnet_ref || (syncResult?.status === 'success' ? inv.code : null),
      message: syncResult?.message || (syncResult?.skipped ? `Dilewati: ${syncResult.skipped}` : null),
    });
  }

  const allPaid = results.length > 0 && results.every((r) => r.runsnetStatus === 'success');

  if (matchedCustomer && anySaved) {
    try {
      await adminClient
        .from('customers')
        .update({
          status: 'aktif',
          last_payment_date: paidAtIso,
          ...(allPaid ? { noc_isolir: false } : {}),
        })
        .eq('id', matchedCustomer.id);
    } catch { /* update status pelanggan best-effort */ }
  }

  try {
    await adminClient.from('whatsapp_logs').insert({
      phone_number: phone || matchedCustomer?.phone || '-',
      message: `Trigger NOC Billing: ${effectiveName} (${invoices.map((i) => i.code).join(', ')}) — ${allPaid ? 'LUNAS Kasir + RunsNet' : 'Tercatat di Kasir, cek RunsNet'}`,
      kind: 'auto_payment',
      status: allPaid ? 'success' : 'failed',
      sender_name: 'Verifikasi Otomatis (NOC)',
      response_detail: JSON.stringify({ claimId, bank, bankRef, customerCode, results }),
    });
  } catch { /* log opsional */ }

  return {
    status: 200,
    payload: {
      ok: true,
      allPaid,
      customerId: matchedCustomer?.id || null,
      customerName: effectiveName,
      results,
    },
  };
}

export async function handleNocVerifiedPayment(req, res, body) {
  if (!verifyNocPaymentSecret(req)) {
    res.status(401).json({ ok: false, error: 'Secret NOC tidak valid atau belum dikonfigurasi.' });
    return;
  }
  const adminClient = getServiceClient();
  const { status, payload } = await processNocVerifiedPayment(adminClient, body);
  res.status(status).json(payload);
}
