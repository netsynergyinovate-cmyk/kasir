import process from 'node:process';
import crypto from 'node:crypto';
import { getServiceClient } from './supabaseAdmin.js';
import { loadWaConfig, isWaConfigured, sendWaMessage, nocBaseUrl } from './nocWhatsappClient.js';
import { planAdminReminders, buildAdminIsolirMessage, adminWaPhone, isolirSincePatches } from '../../src/utils/isolirReminder.js';
import { normalizeProvisioning, validateProvisioningUpdates, applyProvisioningUpdates, isProvisioningDue, provisioningSummary } from '../../src/utils/provisioning.js';
import { syncPayment } from './paymentSync.js';
import { getRunsnetSession, inspectRunsnetTerminate, terminateRunsnetCustomer, isRunsnetConfigured, inspectRunsnetWorkOrder, findCustomersByName } from './runsnetClient.js';
import { planCustomerActivation } from '../../src/utils/customerActivate.js';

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

export async function handleMuseAction(req, res, parsedBody) {
  if (!authorized(req)) return res.status(401).json({ ok: false, error: 'unauthorized' });
  const body = parsedBody || req.body || {};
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

    // Baca/ubah nomor WhatsApp pelanggan reguler Kasir (customers.phone).
    // Perintah pengguna 20 Des 2026: nomor pelanggan diinput ke semua database.
    if (action === 'customer-phone') {
      const { name, custid, phone } = body;
      if (!name && !custid) return res.status(422).json({ ok: false, error: 'name atau custid wajib' });
      let q = db.from('customers').select('id,name,custid,phone');
      q = custid ? q.eq('custid', custid) : q.ilike('name', name);
      const { data: rows, error } = await q.limit(2);
      if (error) throw error;
      if (!rows?.length) return res.status(404).json({ ok: false, error: 'pelanggan Kasir tidak ditemukan' });
      if (rows.length > 1) return res.status(409).json({ ok: false, error: 'pelanggan Kasir ambigu', candidates: rows.map((r) => r.name) });
      const cust = rows[0];
      if (!phone) {
        const cur = String(cust.phone || '').replace(/[^0-9]/g, '');
        return res.json({ ok: true, name: cust.name, custid: cust.custid, phoneTail: cur ? cur.slice(-4) : null });
      }
      let digits = String(phone).replace(/[^0-9]/g, '');
      if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
      if (!/^62[0-9]{8,13}$/.test(digits)) return res.status(422).json({ ok: false, error: 'nomor tidak valid' });
      const { data: updated, error: upErr } = await db.from('customers')
        .update({ phone: digits }).eq('id', cust.id).select('id,name,custid,phone').single();
      if (upErr) throw upErr;
      return res.json({ ok: true, name: updated.name, custid: updated.custid, phoneTail: digits.slice(-4) });
    }

    // Terminate pelanggan berhenti berlangganan: Kasir status='terminate' (nilai resmi existing:
    // tidak ditagih pengingat isolir, keluar daftar pembayaran) + Runsnet terminate bila field
    // status form Edit-nya terbukti ada. TIDAK menghapus customers/transactions/invoice/payment,
    // TIDAK mengosongkan phone (audit/kontak tetap), tidak reboot modem.
    // dryRun:true = inspect Kasir+Runsnet saja. Eksekusi wajib acc:true + custid persis +
    // expectedName cocok di Kasir dan Runsnet (bila ditemukan), supaya tidak salah pelanggan.
    if (action === 'customer-terminate') {
      const { custid, expectedName, acc, dryRun } = body;
      if (!custid) return res.status(422).json({ ok: false, error: 'custid wajib' });
      if (!dryRun && acc !== true) return res.status(403).json({ ok: false, error: 'acc:true wajib untuk terminate' });
      const { data: rows, error } = await db.from('customers').select('*').eq('custid', String(custid)).limit(2);
      if (error) throw error;
      if (!rows?.length) return res.status(404).json({ ok: false, error: 'pelanggan Kasir tidak ditemukan' });
      if (rows.length > 1) return res.status(409).json({ ok: false, error: 'pelanggan Kasir ambigu', candidates: rows.map((r) => r.name) });
      const cust = rows[0];
      const normName = (v) => String(v || '').trim().toUpperCase();
      if (expectedName && normName(cust.name) !== normName(expectedName)) {
        return res.status(409).json({ ok: false, error: `nama Kasir "${cust.name}" tidak cocok expectedName`, custid: cust.custid });
      }
      const txCount = async () => {
        const { count, error: txErr } = await db.from('transactions')
          .select('id', { count: 'exact', head: true }).eq('customer_name', cust.name);
        if (txErr) throw txErr;
        return count ?? null;
      };
      const phoneTail = String(cust.phone || '').replace(/[^0-9]/g, '').slice(-4) || null;
      const kasirBefore = {
        id: cust.id, name: cust.name, custid: cust.custid, status: cust.status ?? null,
        package: cust.package ?? null, price: cust.price ?? null, phoneTail,
        nocIsolir: 'noc_isolir' in cust ? cust.noc_isolir : undefined,
        transactionsByName: await txCount(),
      };
      let runsnet = null;
      let runsnetError = null;
      if (!isRunsnetConfigured()) {
        runsnetError = 'RUNSNET_USERNAME/PASSWORD belum terkonfigurasi di Vercel';
      } else {
        try {
          const session = await getRunsnetSession(db);
          runsnet = dryRun
            ? { status: 'inspect', ...(await inspectRunsnetTerminate(session, String(custid))) }
            : await terminateRunsnetCustomer(session, String(custid));
          const runsnetName = runsnet.name || runsnet.before?.name;
          if (expectedName && runsnetName && normName(runsnetName) !== normName(expectedName)) {
            return res.status(409).json({ ok: false, error: `nama Runsnet "${runsnetName}" tidak cocok expectedName`, kasirBefore, runsnet });
          }
        } catch (err) {
          runsnetError = err.message;
        }
      }
      if (dryRun) return res.json({ ok: !runsnetError, dryRun: true, kasirBefore, runsnet, runsnetError });

      const patch = { status: 'terminate' };
      if ('isolir_since' in cust) patch.isolir_since = null;
      if ('noc_isolir' in cust) patch.noc_isolir = false;
      if ('last_synced' in cust) patch.last_synced = new Date().toISOString();
      const { data: updated, error: upErr } = await db.from('customers')
        .update(patch).eq('id', cust.id).select('*').single();
      if (upErr) throw upErr;
      const kasirAfter = {
        id: updated.id, name: updated.name, custid: updated.custid, status: updated.status ?? null,
        package: updated.package ?? null, price: updated.price ?? null,
        phoneTail: String(updated.phone || '').replace(/[^0-9]/g, '').slice(-4) || null,
        nocIsolir: 'noc_isolir' in updated ? updated.noc_isolir : undefined,
        transactionsByName: await txCount(),
      };
      const runsnetOk = ['terminated', 'already_terminate'].includes(runsnet?.status);
      return res.json({
        ok: kasirAfter.status === 'terminate' && runsnetOk,
        partial: kasirAfter.status === 'terminate' && !runsnetOk,
        kasirBefore, kasirAfter, runsnet, runsnetError,
        note: 'Invoice/transaksi/payment tidak dihapus; phone dipertahankan.',
      });
    }

    // Aktivasi pelanggan Kasir yang statusnya basi nonaktif padahal Runsnet (sumber kebenaran
    // status, sinkron otomatis tiap aplikasi dibuka) sudah Active. dryRun:true = baca saja.
    // Eksekusi wajib acc:true + custid persis + expectedName cocok di Kasir dan Runsnet.
    // Terminate ditolak; invoice/transaksi/payment tidak disentuh; WA tidak dikirim.
    if (action === 'customer-activate') {
      const { custid, expectedName, acc, dryRun } = body;
      if (!custid || !expectedName) return res.status(422).json({ ok: false, error: 'custid dan expectedName wajib' });
      if (!dryRun && acc !== true) return res.status(403).json({ ok: false, error: 'acc:true wajib untuk aktivasi' });
      const { data: rows, error } = await db.from('customers').select('*').eq('custid', String(custid)).limit(2);
      if (error) throw error;
      if (!rows?.length) return res.status(404).json({ ok: false, error: 'pelanggan Kasir tidak ditemukan' });
      if (rows.length > 1) return res.status(409).json({ ok: false, error: 'pelanggan Kasir ambigu', candidates: rows.map((r) => r.name) });
      const cust = rows[0];
      const txCount = async () => {
        const { count, error: txErr } = await db.from('transactions')
          .select('id', { count: 'exact', head: true }).eq('customer_name', cust.name);
        if (txErr) throw txErr;
        return count ?? null;
      };
      const snapshot = (row) => ({
        id: row.id, name: row.name, custid: row.custid, status: row.status ?? null,
        package: row.package ?? null, price: row.price ?? null,
        phoneTail: String(row.phone || '').replace(/[^0-9]/g, '').slice(-4) || null,
        nocIsolir: 'noc_isolir' in row ? row.noc_isolir : undefined,
        isolirSince: 'isolir_since' in row ? row.isolir_since : undefined,
        lastSynced: 'last_synced' in row ? row.last_synced : undefined,
      });
      const kasirBefore = { ...snapshot(cust), transactionsByName: await txCount() };
      if (!isRunsnetConfigured()) {
        return res.status(503).json({ ok: false, error: 'RUNSNET_USERNAME/PASSWORD belum terkonfigurasi di Vercel', kasirBefore });
      }
      const session = await getRunsnetSession(db);
      const found = (await findCustomersByName(session, String(custid))).filter((c) => c.custid === String(custid));
      if (found.length > 1) return res.status(409).json({ ok: false, error: 'pelanggan Runsnet ambigu', kasirBefore });
      const runsnetRow = found[0] || null;
      const runsnet = runsnetRow ? {
        custid: runsnetRow.custid, name: runsnetRow.name, package: runsnetRow.package,
        runsnetStatus: runsnetRow.runsnetStatus, status: runsnetRow.status, connection: runsnetRow.connection,
      } : null;
      const plan = planCustomerActivation({ kasir: cust, runsnet: runsnetRow, expectedName });
      if (!plan.ok) return res.status(plan.code || 409).json({ ok: false, error: plan.error, kasirBefore, runsnet });
      if (dryRun) return res.json({ ok: true, dryRun: true, alreadyActive: plan.alreadyActive, kasirBefore, runsnet });
      if (plan.alreadyActive) {
        return res.json({ ok: true, alreadyActive: true, kasirBefore, kasirAfter: kasirBefore, runsnet, note: 'Sudah aktif; tidak ada tulisan. Invoice/WA tidak disentuh.' });
      }
      const { data: updated, error: upErr } = await db.from('customers')
        .update(plan.patch).eq('id', cust.id).eq('custid', String(custid)).eq('status', cust.status)
        .select('*').single();
      if (upErr) throw upErr;
      const { data: readback, error: rbErr } = await db.from('customers').select('*').eq('custid', String(custid)).single();
      if (rbErr) throw rbErr;
      const kasirAfter = { ...snapshot(readback), transactionsByName: await txCount() };
      return res.json({
        ok: kasirAfter.status === 'aktif' && updated.status === 'aktif',
        alreadyActive: false, kasirBefore, kasirAfter, runsnet,
        note: 'Status Kasir disamakan ke Runsnet Active. Invoice/transaksi/payment tidak disentuh; WA tidak dikirim.',
      });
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


    // Cek log pengingat isolir hari ini (WIB) + kirim sekali ke admin bernama bila belum terkirim.
    // Dipakai saat slot 07.00 terlewat; acc:true wajib dari ACC pengguna.
    if (action === 'isolir-reminder-once') {
      const { adminName = 'Wahyu', acc, dryRun } = body;
      const now = new Date();
      const wibToday = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
      const dayStartUtc = new Date(`${wibToday}T00:00:00+07:00`).toISOString();
      const { data: logsToday } = await db.from('whatsapp_logs').select('*')
        .eq('kind', 'admin_reminder').gte('created_at', dayStartUtc).order('created_at', { ascending: false });
      const [settingsRes, adminsRes, accessRes, customersRes, txRes] = await Promise.all([
        db.from('company_settings').select('*').eq('id', 1).maybeSingle(),
        db.from('admin_profiles').select('id,full_name,role,allowed_paths'),
        db.from('admin_customer_access').select('admin_id,customer_id'),
        db.from('customers').select('*').order('id'),
        db.from('transactions').select('*').gte('date', new Date(now.getFullYear(), now.getMonth() - 1, 25).toISOString()).order('date'),
      ]);
      const settings = settingsRes.data;
      let customers = customersRes.data || [];
      const config = await loadWaConfig(db);
      if (customers.length && 'isolir_since' in customers[0] && isWaConfigured(config)) {
        let nocRows = null;
        try {
          const r = await fetch(`${nocBaseUrl(config.url)}/api/customers`, { headers: { Authorization: `Bearer ${config.apiKey}` } });
          const b = await r.json().catch(() => null);
          if (r.ok && Array.isArray(b?.data)) nocRows = b.data;
        } catch { /* pakai status Kasir */ }
        for (const { id, patch } of isolirSincePatches(customers, nocRows, now)) {
          if (!dryRun) await db.from('customers').update(patch).eq('id', id);
          Object.assign(customers.find((c) => c.id === id), patch);
        }
      }
      const plan = planAdminReminders({
        admins: adminsRes.data || [], accessRows: accessRes.data || [], customers,
        transactions: txRes.data || [], now, onlyAuto: false,
        includedIds: null, // seluruh isolir sesuai perintah pengguna 20 Des 2026
      }).filter((p) => (p.admin.full_name || '').toLowerCase().includes(String(adminName).toLowerCase()));
      const target = plan[0];
      if (!target) return res.json({ ok: true, found: false, logsToday: (logsToday || []).length });
      const phone = adminWaPhone(target.admin);
      const alreadySent = (logsToday || []).some((l) => l.status === 'success'
        && String(l.phone_number || '').replace(/[^0-9]/g, '').endsWith(phone.slice(-9)));
      const names = target.customers.map((c) => c.name);
      if (alreadySent || dryRun || acc !== true || !target.customers.length) {
        return res.json({ ok: true, found: true, admin: target.admin.full_name, count: target.customers.length, names, alreadySent, sent: false, logsToday: (logsToday || []).length});
      }
      if (!isWaConfigured(config)) return res.status(503).json({ ok: false, error: 'WhatsApp Monitoring belum dikonfigurasi di Kasir' });
      const message = buildAdminIsolirMessage({ adminName: target.admin.full_name, customers: target.customers, companyName: settings?.name, senderName: settings?.admin_name || 'Superadmin' });
      const sent = await sendWaMessage(config, { number: phone, message });
      await db.from('whatsapp_logs').insert({
        phone_number: phone, message, kind: 'admin_reminder',
        status: sent.ok ? 'success' : 'failed',
        response_detail: JSON.stringify(sent.body ?? null).slice(0, 500),
        sender_name: 'Otomatis (tgl 20-25)',
      });
      return res.status(sent.ok ? 200 : 502).json({ ok: sent.ok, found: true, admin: target.admin.full_name, count: target.customers.length, names, alreadySent: false, sent: sent.ok, status: sent.status });
    }


    // Retry assignment RunsNet untuk transaksi Kasir yang sudah LUNAS tetapi sync-nya gagal
    // (mis. fetch failed). Transaksi existing dipakai ulang, tidak membuat payment baru;
    // syncPayment idempoten: yang sudah success dilewati, yang sudah PAID tidak dibayar ulang.
    if (action === 'retry-runsnet-sync') {
      let ids = Array.isArray(body.transactionIds) ? body.transactionIds.map(String).filter(Boolean) : [];
      if (!ids.length) {
        const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
        const { data: failed, error } = await db.from('runsnet_sync_log')
          .select('transaction_id,created_at').eq('stage', 'payment').eq('status', 'failed')
          .gte('created_at', since).order('created_at', { ascending: false }).limit(20);
        if (error) throw error;
        ids = [...new Set((failed || []).map((r) => r.transaction_id).filter(Boolean))];
      }
      const results = [];
      for (const transactionId of ids.slice(0, 20)) {
        const { data: tx } = await db.from('transactions').select('*').eq('id', transactionId).maybeSingle();
        if (!tx) { results.push({ transactionId, status: 'not_found' }); continue; }
        const r = await syncPayment(db, tx);
        results.push({ transactionId, customerName: tx.customer_name || null, ...r });
      }
      return res.json({ ok: true, count: results.length, results });
    }

    // Retry bukti lunas yang gagal diantre ke NOC (mis. server ori 502 saat kasir
    // menyimpan payment, kasus Masjid 21 Des 2026): tanpa ini bukti tidak pernah
    // terkirim karena tidak ada antrean yang bisa diambil gateway. Dipanggil loop
    // gateway tiap 10 menit; idempoten per invoice (log success invoice sama =
    // lewati, dedup NOC/gateway per invoice mencegah dobel ke pelanggan).
    if (action === 'retry-failed-receipts') {
      const config = await loadWaConfig(db); // receipt: trigger VPS, bukan antre ORI
      const since = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString();
      const { data: logs, error } = await db.from('whatsapp_logs')
        .select('created_at,status,phone_number,message').eq('kind', 'invoice')
        .gte('created_at', since).order('created_at', { ascending: false }).limit(100);
      if (error) throw error;
      // Kode invoice dua format: RunsNet INVRT2026... (tanpa strip) dan id
      // transaksi Kasir INV-<timestamp>. Log gagal/sukses bisa memuat format
      // yang berbeda untuk invoice sama, jadi kumpulkan SEMUA kode per log;
      // tanpa ini bukti INVRT tidak pernah di-retry (Mulyono 21 Des) dan
      // bukti INV- di-retry selamanya walau sudah sukses (Masjid/Hasan).
      const codesOf = (m) => [...new Set((String(m || '').match(/INVRT\d{6,}|INV[-/][A-Z0-9][A-Z0-9/-]*/gi) || []).map((c) => c.toUpperCase()))];
      const successCodes = new Set((logs || []).filter((l) => l.status === 'success').flatMap((l) => codesOf(l.message)));
      const failed = (logs || []).filter((l) => l.status === 'failed' && codesOf(l.message).length && !codesOf(l.message).some((c) => successCodes.has(c)));
      const results = [];
      for (const log of failed.slice(0, 10)) {
        const code = codesOf(log.message)[0];
        if (successCodes.has(code)) continue;
        const { data: txs } = await db.from('transactions').select('*')
          .or(`id.eq.${code},invoice_number.eq.${code}`).limit(2);
        const tx = txs?.length === 1 ? txs[0] : null;
        if (!tx) { results.push({ code, status: 'tx_not_found' }); continue; }
        // Log gagal bisa berkode INV-<id> sedangkan log sukses berkode
        // INVRT... untuk transaksi sama: cek silang kedua kode transaksi.
        if ([tx.id, tx.invoice_number].some((c) => c && successCodes.has(String(c).toUpperCase()))) continue;
        const { data: custs } = await db.from('customers').select('*').ilike('name', tx.customer_name).limit(2);
        const customer = custs?.length === 1 ? custs[0] : null;
        const phone = String(customer?.phone || log.phone_number || '').replace(/[^0-9]/g, '');
        if (!phone) { results.push({ code, status: 'no_phone' }); continue; }
        const receipt = { kind: 'cashier', code: String(tx.invoice_number || tx.id).slice(0, 40), custName: tx.customer_name,
          ...(customer?.custid ? { custId: String(customer.custid).split('@')[0].slice(0, 40) } : {}),
          ...(tx.package_name ? { packageName: tx.package_name } : {}), amount: Math.round(Number(tx.price) || 0),
          paidAt: new Date(tx.date).toISOString(), ...(tx.payment_method ? { method: tx.payment_method } : {}),
          ...(tx.cashier_name ? { cashier: tx.cashier_name } : {}) };
        const sent = await sendWaMessage(config, { number: phone, receipt });
        await db.from('whatsapp_logs').insert({ phone_number: phone, message: `Bukti pembayaran ${tx.customer_name} ${tx.invoice_number || tx.id}`, kind: 'invoice', status: sent.ok ? 'success' : 'failed', response_detail: JSON.stringify(sent.body ?? null).slice(0, 500), sender_name: 'Muse (retry bukti gagal)' });
        if (sent.ok) { successCodes.add(code); if (tx.invoice_number) successCodes.add(String(tx.invoice_number).toUpperCase()); if (tx.id) successCodes.add(String(tx.id).toUpperCase()); }
        results.push({ code, customerName: tx.customer_name, status: sent.ok ? 'vps_trigger' : 'failed', http: sent.status });
      }
      return res.json({ ok: true, count: results.length, results });
    }

    // Trigger bukti payment dieksekusi VPS selalu on (22 Des 2026): gateway
    // VPS menarik daftar ini tiap 5 detik, mengantre bukti di VPS lokal dan
    // mengirim WA. Kasir/billing info tetap terhubung NOC ORI; bukti tidak
    // pernah diantre ke ORI, jadi NOC down tidak menahan payment.
    if (action === 'pending-receipts' || action === 'mark-receipt-queued') {
      if (action === 'mark-receipt-queued') {
        const code = String(body.code || '').slice(0, 40);
        if (!code) return res.status(422).json({ ok: false, error: 'code wajib' });
        await db.from('whatsapp_logs').insert({ phone_number: String(body.phoneTail || ''), message: `Bukti pembayaran ${code} vps_queued`, kind: 'invoice', status: 'vps_queued', response_detail: 'queued_vps', sender_name: 'Gateway VPS' });
        return res.json({ ok: true, code, queued: 'vps' });
      }
      const since = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString();
      const [txRes, logRes] = await Promise.all([
        db.from('transactions').select('*').eq('status', 'LUNAS').gte('date', since).order('date', { ascending: false }).limit(20),
        db.from('whatsapp_logs').select('created_at,status,phone_number,message,response_detail').eq('kind', 'invoice').gte('created_at', since).order('created_at', { ascending: false }).limit(200),
      ]);
      if (txRes.error) throw txRes.error;
      const codesOf = (m) => [...new Set((String(m || '').match(/INVRT\d{6,}|INV[-/][A-Z0-9][A-Z0-9/-]*/gi) || []).map((c) => c.toUpperCase()))];
      const queuedCodes = new Set((logRes.data || []).filter((l) => l.status === 'vps_queued').flatMap((l) => codesOf(l.message)));
      const triggerCodes = new Set((logRes.data || []).filter((l) => l.status === 'failed' || String(l.response_detail || '').includes('vps_trigger')).flatMap((l) => codesOf(`${l.message} ${l.response_detail || ''}`)));
      const loggedCodes = new Set((logRes.data || []).flatMap((l) => codesOf(l.message)));
      const receipts = [];
      for (const tx of txRes.data || []) {
        const codes = [tx.id, tx.invoice_number].filter(Boolean).map((c) => String(c).toUpperCase());
        if (codes.some((c) => queuedCodes.has(c))) continue;
        const recentNoLog = Date.now() - new Date(tx.date).getTime() < 30 * 60 * 1000 && !codes.some((c) => loggedCodes.has(c));
        if (!codes.some((c) => triggerCodes.has(c)) && !recentNoLog) continue;
        const { data: custs } = await db.from('customers').select('*').ilike('name', tx.customer_name).limit(2);
        const customer = custs?.length === 1 ? custs[0] : null;
        const logPhone = (logRes.data || []).find((l) => codesOf(l.message).some((c) => codes.includes(c)))?.phone_number;
        const phone = String(customer?.phone || logPhone || '').replace(/[^0-9]/g, '');
        if (!phone) continue;
        const code = String(tx.invoice_number || tx.id).slice(0, 40);
        receipts.push({ code, phone, receipt: { kind: 'cashier', code, custName: tx.customer_name,
          ...(customer?.custid ? { custId: String(customer.custid).split('@')[0].slice(0, 40) } : {}),
          ...(tx.package_name ? { packageName: tx.package_name } : {}), amount: Math.round(Number(tx.price) || 0),
          paidAt: new Date(tx.date).toISOString(), ...(tx.payment_method ? { method: tx.payment_method } : {}),
          ...(tx.cashier_name ? { cashier: tx.cashier_name } : {}) } });
      }
      return res.json({ ok: true, count: receipts.length, receipts });
    }


    // Relay sinkron/ping Kasir -> BACKUP SERVER (ORI down): gateway VPS
    // menarik permintaan pending, menjalankan sinkron ke NOC BACKUP lokal
    // dengan key BACKUP terpisah, lalu melapor lewat noc-relay-complete.
    if (action === 'noc-relay-pending' || action === 'noc-relay-complete') {
      if (action === 'noc-relay-complete') {
        const id = Number(body.id);
        if (!id) return res.status(422).json({ ok: false, error: 'id wajib' });
        const updates = Array.isArray(body.updates) ? body.updates.slice(0, 500) : [];
        if (updates.length) {
          const { error } = await db.from('customers').upsert(updates, { onConflict: 'id' });
          if (error) throw error;
        }
        const pendingIds = Array.isArray(body.pendingIds) ? body.pendingIds.slice(0, 500) : [];
        if (body.success && pendingIds.length) {
          await db.from('customers').update({ noc_synced_at: new Date().toISOString() }).in('id', pendingIds);
        }
        const { error } = await db.from('whatsapp_logs').update({
          status: body.success ? 'success' : 'failed',
          message: String(body.message || 'Relay BACKUP selesai').slice(0, 500),
          response_detail: JSON.stringify({ server: 'BACKUP SERVER', matched: body.matched ?? null, updated: updates.length, sent: body.sent ?? null }).slice(0, 500),
        }).eq('id', id).eq('status', 'pending');
        if (error) throw error;
        return res.json({ ok: true, id });
      }
      const { data: logs, error } = await db.from('whatsapp_logs')
        .select('id,kind,created_at').in('kind', ['noc_sync_request', 'noc_ping_request'])
        .eq('status', 'pending').order('created_at', { ascending: true }).limit(1);
      if (error) throw error;
      const reqLog = logs?.[0];
      if (!reqLog) return res.json({ ok: true, count: 0 });
      let customers = [];
      if (reqLog.kind === 'noc_sync_request') {
        const cols = 'id, name, custid, customer_id, pppoe_id, phone, address, package, price, status, lat, lng, odp_name, noc_customer_id, noc_online, noc_isolir, noc_synced_at';
        for (let from = 0; ; from += 1000) {
          const { data, error: cErr } = await db.from('customers').select(cols).order('id').range(from, from + 999);
          if (cErr) throw cErr;
          customers.push(...data);
          if (data.length < 1000) break;
        }
      }
      return res.json({ ok: true, count: 1, request: reqLog, customers });
    }

    // Arahkan antre WA Kasir ke server aktif utama (VPS/BACKUP SERVER saat ori
    // flapping, pengguna 21 Des 2026 12.39): hanya URL yang diubah, key tetap.
    // acc:true wajib; origin dikembalikan untuk verifikasi wa-diagnostics.
    if (action === 'noc-relay-queue') {
      if (body.acc !== true) return res.status(403).json({ ok: false, error: 'acc:true wajib' });
      const kind = body.kind === 'noc_sync_request' ? 'noc_sync_request' : 'noc_ping_request';
      const { data, error } = await db.from('whatsapp_logs').insert({
        phone_number: '-', message: kind === 'noc_sync_request' ? 'Sinkron pelanggan NOC via BACKUP SERVER' : 'Tes ping NOC via BACKUP SERVER',
        kind, status: 'pending', response_detail: 'relay_backup', sender_name: 'Kasir',
      }).select('id').single();
      if (error) throw error;
      return res.json({ ok: true, queued: true, relayId: data.id, server: 'BACKUP SERVER' });
    }

    if (action === 'set-wa-config') {
      if (body.acc !== true) return res.status(403).json({ ok: false, error: 'acc:true wajib' });
      const origin = nocBaseUrl(body.url);
      if (!origin || !/^https:\/\//.test(origin)) return res.status(422).json({ ok: false, error: 'url https valid wajib' });
      const patch = { api_monitoring_url: origin };
      if (typeof body.apiKey === 'string' && body.apiKey.startsWith('noc_')) patch.api_monitoring_key = body.apiKey;
      const { error } = await db.from('company_settings').update(patch).eq('id', 1);
      if (error) throw error;
      return res.json({ ok: true, nocOrigin: origin, keyUpdated: Boolean(patch.api_monitoring_key) });
    }

    // Diagnosa jalur WA Kasir -> NOC + kirim ulang bukti lunas payment terakhir yang belum terkirim.
    if (action === 'wa-diagnostics' || action === 'resend-payment-receipt') {
      const config = await loadWaConfig(db);
      const [txRes, logRes, syncRes] = await Promise.all([
        db.from('transactions').select('id,date,customer_name,package_name,price,amount_paid,status,payment_method,cashier_name,invoice_number,type').order('date',{ascending:false}).limit(5),
        db.from('whatsapp_logs').select('created_at,phone_number,kind,status,response_detail,sender_name').order('created_at',{ascending:false}).limit(10),
        db.from('runsnet_sync_log').select('transaction_id,stage,status,customer_name,runsnet_ref,message,created_at').order('created_at',{ascending:false}).limit(5),
      ]);
      const diag = { ok:true, wa:{ configured:isWaConfigured(config), enabled:config.enabled, nocOrigin:nocBaseUrl(config.url), keyPresent:Boolean(config.apiKey) },
        latestTransactions:txRes.data||[], whatsappLogs:(logRes.data||[]).map(l=>({...l,phone_number:String(l.phone_number||'').replace(/.(?=.{4})/g,'*')})),
        runsnetSync:syncRes.data||[] };
      if (action === 'wa-diagnostics') return res.json(diag);
      if (body.acc !== true) return res.status(403).json({ok:false,error:'acc:true wajib'});
      // invoiceNumber: cari transaksi persisnya (bukti lama di luar 5 terakhir,
      // mis. Pemdes/SMP 21 Des tertahan dedup); tanpa itu perilaku lama.
      let tx = null;
      if (body.invoiceNumber) {
        const { data: byInv } = await db.from('transactions').select('*').eq('invoice_number', body.invoiceNumber).limit(2);
        if (byInv?.length !== 1) return res.status(404).json({ok:false,error:'transaksi invoice tidak ditemukan/ambigu',invoiceNumber:body.invoiceNumber});
        tx = byInv[0];
      } else {
        tx = (txRes.data||[]).find(t=>!body.transactionId || t.id===body.transactionId) || (txRes.data||[])[0];
      }
      if (!tx) return res.status(404).json({ok:false,error:'transaksi tidak ditemukan'});
      const { data: custs } = await db.from('customers').select('*').ilike('name', tx.customer_name).limit(2);
      const customer = custs?.length===1 ? custs[0] : null;
      const phone = String(customer?.phone||'').replace(/[^0-9]/g,'');
      if (!phone) return res.status(422).json({ok:false,error:'nomor pelanggan tidak ada/ambigu',transaction:tx});
      const already = (logRes.data||[]).some(l=>l.kind==='invoice'&&l.status==='success'&&String(l.phone_number||'').endsWith(phone.slice(-9)));
      // Cek log lebih dalam khusus invoice ini
      const { data: invLogs } = await db.from('whatsapp_logs').select('created_at,status,phone_number,message').eq('kind','invoice').order('created_at',{ascending:false}).limit(50);
      // Dedup hanya per invoice ini; nama pelanggan sama di invoice lain bukan dobel.
      const dup = (invLogs||[]).some(l=>l.status==='success'&&String(l.phone_number||'').endsWith(phone.slice(-9))&&((tx.invoice_number&&String(l.message||'').includes(tx.invoice_number))||String(l.message||'').includes(tx.id)));
      if (dup && !body.force) return res.json({ok:true,alreadySent:true,transaction:tx});
      if (!isWaConfigured(config)) return res.status(503).json({ok:false,error:'WA NOC belum dikonfigurasi',diag});
      const receipt={kind:'cashier',code:String(tx.invoice_number||tx.id).slice(0,40),custName:tx.customer_name,
        ...(customer?.custid?{custId:String(customer.custid).split('@')[0].slice(0,40)}:{}),
        ...(tx.package_name?{packageName:tx.package_name}:{}),amount:Math.round(Number(tx.price)||0),
        paidAt:new Date(tx.date).toISOString(),...(tx.payment_method?{method:tx.payment_method}:{}),
        ...(tx.cashier_name?{cashier:tx.cashier_name}:{})};
      const sent=await sendWaMessage(config,{number:phone,receipt});
      await db.from('whatsapp_logs').insert({phone_number:phone,message:`Bukti pembayaran ${tx.customer_name} ${tx.invoice_number||tx.id}`,kind:'invoice',status:sent.ok?'success':'failed',response_detail:JSON.stringify(sent.body??null).slice(0,500),sender_name:'Muse (kirim ulang)'});
      return res.status(sent.ok?200:502).json({ok:sent.ok,status:sent.status,body:sent.body,transaction:tx,phoneTail:phone.slice(-4)});
    }


    // Otomatisasi permanen pelanggan baru (provisioning per sistem). Checker VPS
    // scripts/provisioning menarik provisioning-pending, membuktikan tiap sistem
    // (MikroTik/GenieACS/adapter OLT/bukti Kasir), lalu melapor satu batch
    // provisioning-update per pelanggan per siklus. WO tidak menghalangi
    // provisioning_done_at (endpoint WO RunsNet belum terpetakan); status WO
    // tetap tampil. Password PPPoE tidak pernah ikut respons kedua action ini.
    if (action === 'provisioning-pending') {
      const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 100);
      const dueOnly = body.dueOnly !== false;
      const cols = 'id,custid,customer_name,phone,package_name,ont_brand,runsnet_status,pppoe_username,pppoe_mikrotik_status,pppoe_active_at,wo_status,wo_completed_at,lat,lng,provisioning,provisioning_attempts,provisioning_next_retry_at,provisioning_done_at,created_at';
      const now = new Date();
      let pendingQuery = db.from('customer_registrations')
        .select(cols).is('provisioning_done_at', null);
      if (dueOnly) {
        pendingQuery = pendingQuery.or(`provisioning_next_retry_at.is.null,provisioning_next_retry_at.lte.${now.toISOString()}`);
      }
      const { data, error } = await pendingQuery
        .order('created_at', { ascending: true }).limit(200);
      if (error) return res.status(503).json({ ok: false, error: error.message, hint: 'Jalankan supabase_customer_registrations.sql terbaru di Supabase (kolom provisioning).' });
      const rows = (data || []).filter((r) => !dueOnly || isProvisioningDue(r, now)).slice(0, limit);

      // Bukti Kasir untuk noc_peta + bot_wa: baris customers dengan custid persis.
      const custids = [...new Set(rows.map((r) => r.custid).filter(Boolean))];
      const evidenceByCustid = new Map();
      if (custids.length) {
        let { data: custs, error: custErr } = await db.from('customers')
          .select('id,name,custid,phone,lat,lng,pppoe_id,noc_customer_id,noc_synced_at,status')
          .in('custid', custids);
        if (custErr) {
          // Kolom NOC belum ada di customers: bukti dasar tetap dibaca,
          // noc_peta akan menunggu bukti sinkron, bukan mengarang selesai.
          ({ data: custs, error: custErr } = await db.from('customers')
            .select('id,name,custid,phone,lat,lng,pppoe_id,status')
            .in('custid', custids));
        }
        if (!custErr) {
          for (const c of custs || []) {
            const list = evidenceByCustid.get(String(c.custid)) || [];
            list.push(c);
            evidenceByCustid.set(String(c.custid), list);
          }
        }
      }
      const tail = (v) => String(v || '').replace(/[^0-9]/g, '').slice(-4) || null;
      const pending = rows.map((r) => {
        const matches = r.custid ? (evidenceByCustid.get(String(r.custid)) || []) : [];
        const cust = matches.length === 1 ? matches[0] : null;
        return {
          id: r.id, custid: r.custid, customer_name: r.customer_name,
          phone_tail: tail(r.phone), package_name: r.package_name, ont_brand: r.ont_brand,
          runsnet_status: r.runsnet_status, pppoe_username: r.pppoe_username,
          pppoe_mikrotik_status: r.pppoe_mikrotik_status, pppoe_active_at: r.pppoe_active_at,
          wo_status: r.wo_status, wo_completed_at: r.wo_completed_at,
          lat: r.lat, lng: r.lng,
          provisioning: normalizeProvisioning(r.provisioning, r),
          provisioning_attempts: r.provisioning_attempts || 0,
          provisioning_next_retry_at: r.provisioning_next_retry_at,
          created_at: r.created_at,
          kasir_customer: {
            found: Boolean(cust),
            ambiguous: matches.length > 1,
            name: cust?.name || null,
            phone_tail: cust ? tail(cust.phone) : null,
            lat: cust?.lat ?? null,
            lng: cust?.lng ?? null,
            pppoe_matches: Boolean(cust && r.pppoe_username && cust.pppoe_id === r.pppoe_username),
            noc_customer_id_present: Boolean(cust?.noc_customer_id),
            noc_synced_at: cust?.noc_synced_at || null,
          },
        };
      });
      return res.json({ ok: true, count: pending.length, pending });
    }

    if (action === 'provisioning-update') {
      const rawUpdates = Array.isArray(body.updates)
        ? body.updates
        : [{ system: body.system, status: body.status, note: body.note }];
      const validated = validateProvisioningUpdates(rawUpdates);
      if (validated.error) return res.status(422).json({ ok: false, error: validated.error });
      if (!body.id && !body.custid) return res.status(422).json({ ok: false, error: 'id atau custid wajib' });
      let query = db.from('customer_registrations').select('*');
      query = body.id ? query.eq('id', body.id) : query.eq('custid', String(body.custid));
      const { data: rows, error } = await query.limit(2);
      if (error) return res.status(503).json({ ok: false, error: error.message, hint: 'Jalankan supabase_customer_registrations.sql terbaru di Supabase (kolom provisioning).' });
      if (!rows?.length) return res.status(404).json({ ok: false, error: 'riwayat pelanggan baru tidak ditemukan' });
      if (rows.length > 1) return res.status(409).json({ ok: false, error: 'riwayat pelanggan baru ambigu, tidak diubah', candidates: rows.map((r) => r.customer_name) });
      const row = rows[0];
      if (!('provisioning' in row)) {
        return res.status(503).json({ ok: false, error: 'kolom provisioning belum ada', hint: 'Jalankan supabase_customer_registrations.sql terbaru di Supabase.' });
      }
      const result = applyProvisioningUpdates(row, validated.updates, new Date());
      // Kunci optimistis per attempts: dua checker bersamaan tidak saling menimpa.
      const { data: updated, error: upErr } = await db.from('customer_registrations')
        .update(result.patch)
        .eq('id', row.id)
        .eq('provisioning_attempts', Number(row.provisioning_attempts) || 0)
        .select('id,custid,customer_name,provisioning,provisioning_attempts,provisioning_next_retry_at,provisioning_done_at,pppoe_mikrotik_status,wo_status')
        .maybeSingle();
      if (upErr) return res.status(503).json({ ok: false, error: upErr.message });
      if (!updated) return res.status(409).json({ ok: false, error: 'provisioning berubah bersamaan, coba siklus berikut', customer_name: row.customer_name });
      const summary = provisioningSummary(updated.provisioning, updated);
      return res.json({
        ok: true,
        customer_name: updated.customer_name,
        custid: updated.custid,
        applied: result.applied,
        skipped: result.skipped,
        complete: result.complete,
        alreadyDone: result.alreadyDone,
        done: summary.done,
        total: summary.total,
        woStatus: summary.woStatus,
        provisioning: summary.provisioning,
        provisioning_attempts: updated.provisioning_attempts,
        provisioning_next_retry_at: updated.provisioning_next_retry_at,
        provisioning_done_at: updated.provisioning_done_at,
      });
    }

    // WO pelanggan baru: checker VPS selalu-on membaca PPPoE aktif MikroTik (WireGuard), lalu
    // memanggil dua action ini. wo-pending = daftar riwayat yang WO-nya masih menunggu;
    // wo-pppoe-active = catat PPPoE aktif persis username-nya (anti-dobel: hanya baris yang
    // masih menunggu yang diubah, jam aktif pertama tidak ditimpa). WO RunsNet TIDAK diklaim
    // selesai di sini karena endpoint WO RunsNet belum terpetakan (lihat wo-inspect read-only);
    // wo_status baru 'selesai' sesudah penyelesaian RunsNet terverifikasi.
    if (action === 'wo-pending') {
      const { data, error } = await db.from('customer_registrations')
        .select('id,custid,customer_name,pppoe_username,wo_status,pppoe_mikrotik_status,created_at')
        .eq('wo_status', 'menunggu').not('pppoe_username', 'is', null)
        .order('created_at', { ascending: true }).limit(100);
      if (error) return res.json({ ok: false, error: error.message, hint: 'Tabel customer_registrations belum ada? Jalankan supabase_customer_registrations.sql.' });
      return res.json({ ok: true, pending: data || [] });
    }
    if (action === 'wo-pppoe-active') {
      const username = String(body.pppoeUsername || '').trim();
      if (!username) return res.status(422).json({ ok: false, error: 'pppoeUsername wajib' });
      const activeAt = body.activeAt && !Number.isNaN(Date.parse(body.activeAt)) ? new Date(body.activeAt).toISOString() : new Date().toISOString();
      const { data: rows, error } = await db.from('customer_registrations')
        .select('id,custid,customer_name,pppoe_mikrotik_status,pppoe_active_at,wo_status')
        .eq('pppoe_username', username).limit(2);
      if (error) return res.json({ ok: false, error: error.message });
      if (!rows?.length) return res.status(404).json({ ok: false, error: 'PPPoE tidak ada di riwayat pelanggan baru', pppoeUsername: username });
      if (rows.length > 1) return res.status(409).json({ ok: false, error: 'PPPoE ambigu di riwayat, tidak diubah', pppoeUsername: username });
      const row = rows[0];
      if (row.pppoe_mikrotik_status === 'aktif') return res.json({ ok: true, alreadyActive: true, registration: row });
      const { data: updated, error: upErr } = await db.from('customer_registrations')
        .update({ pppoe_mikrotik_status: 'aktif', pppoe_active_at: activeAt, wo_note: 'PPPoE aktif di MikroTik; WO RunsNet menunggu endpoint terpetakan.' })
        .eq('id', row.id).neq('pppoe_mikrotik_status', 'aktif')
        .select('id,custid,customer_name,pppoe_mikrotik_status,pppoe_active_at,wo_status').single();
      if (upErr) return res.json({ ok: false, error: upErr.message });
      return res.json({ ok: true, registration: updated, woRunsnet: 'belum_diselesaikan_endpoint_belum_terpetakan' });
    }
    if (action === 'wo-inspect') {
      const custid = String(body.custid || '').trim();
      if (!custid) return res.status(422).json({ ok: false, error: 'custid wajib' });
      if (!isRunsnetConfigured()) return res.status(503).json({ ok: false, error: 'RunsNet belum dikonfigurasi' });
      const session = await getRunsnetSession(db);
      return res.json({ ok: true, ...(await inspectRunsnetWorkOrder(session, custid)) });
    }

    return res.status(422).json({ ok: false, error: `action tidak dikenal: ${action}` });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
}
