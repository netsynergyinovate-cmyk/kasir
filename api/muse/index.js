import process from 'node:process';
import crypto from 'node:crypto';
import { getServiceClient } from '../_lib/supabaseAdmin.js';
import { loadWaConfig, isWaConfigured, sendWaMessage } from '../_lib/nocWhatsappClient.js';

// API penuh Kasir untuk Muse: perintah pengguna ke Muse diteruskan ke sini.
// Auth: header x-muse-secret / Authorization Bearer. Nilai secret tidak ada di repo;
// yang tertanam hanya hash SHA-256-nya (pola sama seperti nocPaymentTrigger).
// Env MUSE_KASIR_SECRET di Vercel, bila diisi, mengalahkan hash tertanam (rotasi).
const MUSE_SECRET_SHA256 = 'c0464b4af91e6c94322f5aa0660585462a131c50660a6291ac509953fe25cff0';
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

function safeEqual(a, b) {
  const ba = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
function authorized(req) {
  const candidate = req.headers['x-muse-secret']
    || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!candidate) return false;
  const envSecret = process.env.MUSE_KASIR_SECRET || '';
  if (envSecret) return safeEqual(candidate, envSecret);
  return safeEqual(crypto.createHash('sha256').update(candidate).digest('hex'), MUSE_SECRET_SHA256);
}
const rp = (n) => `Rp${new Intl.NumberFormat('id-ID').format(Number(n) || 0)}`;

async function nextSequence(db) {
  const { data } = await db.from('instansi_invoices').select('invoice_number');
  let max = 0;
  for (const row of data || []) {
    const m = /INV-(\d+)/.exec(row.invoice_number || '');
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

async function findClient(db, name) {
  const { data, error } = await db.from('instansi_clients').select('*')
    .ilike('institution_name', `%${name}%`);
  if (error) throw error;
  return data || [];
}

export default async function handler(req, res) {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'unauthorized' });
  const body = req.method === 'GET' ? req.query : (req.body || {});
  const action = body.action || 'ping';
  try {
    const db = getServiceClient();
    if (action === 'ping') return res.json({ ok: true, service: 'kasir-muse-api', time: new Date().toISOString() });

    if (action === 'list-instansi-clients') {
      const { data, error } = await db.from('instansi_clients').select('*').order('institution_name');
      if (error) throw error;
      return res.json({ ok: true, clients: data });
    }

    if (action === 'create-instansi-client') {
      const { clientCode, institutionName, email, servicePackage, address } = body;
      if (!clientCode || !institutionName) return res.status(422).json({ ok: false, error: 'clientCode dan institutionName wajib' });
      const payload = { client_code: clientCode, institution_name: institutionName };
      if (email) payload.email = email;
      if (servicePackage) payload.service_package = servicePackage;
      if (address) payload.address = address;
      const { data, error } = await db.from('instansi_clients').insert(payload).select('*').single();
      if (error) throw error;
      return res.json({ ok: true, client: data });
    }

    // Buat invoice instansi per bulan dalam rentang (pola Multipate existing).
    // status selalu pending (draf tagihan) kecuali diminta lain; WA tidak dikirim di sini.
    if (action === 'create-instansi-invoices') {
      const { institutionName, clientId, startMonth, endMonth, year, monthlyAmount, method = 'TRANSFER' } = body;
      if (!startMonth || !endMonth || !year || !monthlyAmount) {
        return res.status(422).json({ ok: false, error: 'startMonth, endMonth, year, monthlyAmount wajib' });
      }
      let client = null;
      if (clientId) {
        const { data } = await db.from('instansi_clients').select('*').eq('id', clientId).maybeSingle();
        client = data;
      } else if (institutionName) {
        const found = await findClient(db, institutionName);
        if (found.length === 1) client = found[0];
        else if (found.length > 1) return res.status(409).json({ ok: false, error: 'klien ambigu', candidates: found.map((c) => c.institution_name) });
      }
      if (!client) return res.status(404).json({ ok: false, error: 'klien instansi tidak ditemukan, buat dulu dengan create-instansi-client' });

      // Cegah dobel: invoice bulan yang sama untuk klien ini dilewati dan dilaporkan.
      const { data: existing } = await db.from('instansi_invoices')
        .select('invoice_number, issued_date, amount, status').eq('client_id', client.id).eq('kind', 'invoice');
      const existingMonths = new Set((existing || []).map((i) => String(i.issued_date).slice(0, 7)));

      let seq = await nextSequence(db);
      const created = []; const skipped = [];
      for (let m = Number(startMonth); m <= Number(endMonth); m++) {
        const key = `${year}-${String(m).padStart(2, '0')}`;
        if (existingMonths.has(key)) { skipped.push({ month: MONTHS[m - 1], reason: 'sudah ada invoice bulan ini' }); continue; }
        const issued = `${key}-01`;
        const dueDay = m === 2 ? 28 : new Date(Number(year), m, 0).getDate();
        const due = `${key}-${String(dueDay).padStart(2, '0')}`;
        let inserted = null;
        for (let tries = 0; tries < 5 && !inserted; tries++) {
          const invoiceNumber = `INV-${String(seq).padStart(3, '0')}/${client.client_code}/NSI/${ROMAN[m - 1]}/${year}`;
          const { data, error } = await db.from('instansi_invoices').insert({
            invoice_number: invoiceNumber, kind: 'invoice', client_id: client.id,
            amount: Number(monthlyAmount), status: 'pending', method,
            issued_date: issued, due_date: due,
          }).select('*').single();
          if (!error) inserted = data;
          else if (error.code === '23505') seq += 1;
          else throw error;
        }
        if (inserted) { created.push(inserted); seq += 1; }
      }
      const total = created.reduce((s, i) => s + Number(i.amount), 0);
      return res.json({
        ok: true, client: client.institution_name, created, skipped,
        totalCreated: total, totalFormatted: rp(total),
        note: 'Draf tagihan pending. WA belum dikirim, menunggu ACC pengguna.',
      });
    }

    if (action === 'check-billing') {
      const { institutionName, clientId } = body;
      let query = db.from('instansi_invoices')
        .select('*, client:instansi_clients(institution_name, client_code)')
        .order('issued_date', { ascending: true });
      if (clientId) query = query.eq('client_id', clientId);
      const { data, error } = await query;
      if (error) throw error;
      const rows = (data || []).filter((i) => !institutionName
        || (i.client?.institution_name || '').toLowerCase().includes(String(institutionName).toLowerCase()));
      const pending = rows.filter((i) => i.status !== 'paid');
      return res.json({
        ok: true, invoices: rows,
        pendingCount: pending.length,
        pendingTotal: pending.reduce((s, i) => s + Number(i.amount), 0),
      });
    }

    if (action === 'update-invoice-status') {
      const { invoiceNumber, status } = body;
      if (!invoiceNumber || !['pending', 'paid'].includes(status)) {
        return res.status(422).json({ ok: false, error: 'invoiceNumber dan status pending|paid wajib' });
      }
      const { data, error } = await db.from('instansi_invoices')
        .update({ status }).eq('invoice_number', invoiceNumber).select('*').single();
      if (error) throw error;
      return res.json({ ok: true, invoice: data });
    }

    // Kirim WA hanya dengan acc:true eksplisit dari perintah pengguna yang sudah ACC isi+penerima.
    if (action === 'send-wa') {
      const { phone, message, acc } = body;
      if (acc !== true) return res.status(403).json({ ok: false, error: 'WA hanya dikirim sesudah ACC pengguna (acc:true)' });
      if (!phone || !message) return res.status(422).json({ ok: false, error: 'phone dan message wajib' });
      const config = await loadWaConfig(db);
      if (!isWaConfigured(config)) return res.status(503).json({ ok: false, error: 'WhatsApp Monitoring belum dikonfigurasi di Kasir' });
      const sent = await sendWaMessage(config, { number: phone, message });
      return res.status(sent.ok ? 200 : 502).json({ ok: sent.ok, status: sent.status, body: sent.body });
    }

    return res.status(422).json({ ok: false, error: `action tidak dikenal: ${action}` });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
}
