import { verifyPermission } from '../_lib/verifySuperadmin.js';
import {
  getRunsnetSession,
  findCustomersByName,
  submitNewCustomer,
  fetchCustomerFormOptions,
  fetchProfilePrice,
  updateRunsnetCustomer,
  readRunsnetCustomer,
  inspectRunsnetWorkOrder,
} from '../_lib/runsnetClient.js';
import { buildCustomerPayload, validateCustomerForm } from '../../src/utils/runsnetCustomerForm.js';
import { fillFromRunsnetForm } from '../../src/utils/runsnetCustomers.js';

// Digabung dari 4 endpoint terpisah (find-customer, add-customer, customer-form-options,
// customer-profile-price) ke satu file — Vercel Hobby plan cuma boleh maksimal 12 Serverless
// Function per deployment, dan project ini sudah mepet limitnya. Dipilih lewat body.action, bukan
// path terpisah, supaya tetap satu function.
async function handleFormOptions(req, res, session) {
  const { branchCode, jenis } = req.body || {};
  if (!branchCode) {
    res.status(400).json({ error: 'branchCode wajib diisi.' });
    return;
  }
  const options = await fetchCustomerFormOptions(session, branchCode, jenis || 'pppoe');
  res.status(200).json({ success: true, ...options });
}

async function handleProfilePrice(req, res, session) {
  const { profileValue } = req.body || {};
  if (!profileValue) {
    res.status(400).json({ error: 'profileValue wajib diisi.' });
    return;
  }
  const price = await fetchProfilePrice(session, profileValue);
  res.status(200).json({ success: true, price });
}

// Mendaftarkan pelanggan baru langsung ke Runsnet (form "Tambah Pelanggan" asli). PERINGATAN: efek
// samping nyata — begitu berhasil, baris pelanggan sungguhan langsung ada di Runsnet, tidak ada
// mode uji coba/pratinjau di sisi Runsnet-nya.
async function handleAddCustomer(req, res, session) {
  const form = req.body || {};
  const validationErrors = validateCustomerForm(form);
  if (validationErrors.length > 0) {
    res.status(400).json({ error: validationErrors.join(' ') });
    return;
  }
  const payload = buildCustomerPayload(form);
  const result = await submitNewCustomer(session, payload);
  res.status(200).json({ success: true, ...result });
}

// Dipakai layar sukses "Tambah Pelanggan" buat menebak Customer ID pelanggan yang baru saja
// dikirim — submitNewCustomer tidak mengembalikan Customer ID sama sekali. Caller (front-end)
// yang menangani kasus 0 atau >1 hasil (nama kembar), bukan endpoint ini.
async function handleFindCustomer(req, res, session) {
  const { name } = req.body || {};
  if (!name) {
    res.status(400).json({ error: 'name wajib diisi.' });
    return;
  }
  const matches = await findCustomersByName(session, name);
  res.status(200).json({ success: true, matches });
}

// Tombol "Push ke Runsnet" (halaman Pelanggan): nama, no HP & titik dari Kasir ditulis ke Runsnet, maks 5
// pelanggan per panggilan (front-end mengulang sampai habis). Berhenti di error pertama (stopped=true).
async function handleUpdateCustomers(req, res, session) {
  const list = Array.isArray(req.body?.customers) ? req.body.customers.slice(0, 5) : [];
  const results = [];
  for (const c of list) {
    const custid = String(c?.custid || '').trim();
    if (!custid) continue;
    try {
      results.push({ custid, ...(await updateRunsnetCustomer(session, custid, c)) });
    } catch (err) {
      results.push({ custid, status: 'error', message: err.message });
      res.status(200).json({ success: false, stopped: true, results });
      return;
    }
  }
  res.status(200).json({ success: true, results });
}

const PULL_LABELS = { pppoe_id: 'PPPoE', phone: 'no HP', address: 'alamat', lat: 'titik', price: 'harga', due_date: 'jatuh tempo' };

// Lengkapi pelanggan Kasir dari form Edit Runsnet (maks 5 per panggilan): hanya kolom Kasir yang masih kosong
// yang diisi. Berhenti di error pertama.
async function handlePullDetails(req, res, session, adminClient) {
  const list = Array.isArray(req.body?.custids) ? req.body.custids.slice(0, 5) : [];
  const results = [];
  for (const raw of list) {
    const custid = String(raw || '').trim();
    if (!custid) continue;
    try {
      const fields = await readRunsnetCustomer(session, custid);
      if (!fields) { results.push({ custid, status: 'not_found', message: 'Tidak ada di Runsnet.' }); continue; }
      const { data: kasir, error } = await adminClient.from('customers').select('id, pppoe_id, phone, address, lat, lng, price, due_date').eq('custid', custid);
      if (error) throw error;
      if (!kasir?.length) { results.push({ custid, status: 'not_found', message: 'Tidak ada di Kasir.' }); continue; }
      const labels = new Set();
      for (const row of kasir) {
        const patch = fillFromRunsnetForm(row, fields);
        if (!Object.keys(patch).length) continue;
        const { error: upErr } = await adminClient.from('customers').update(patch).eq('id', row.id);
        if (upErr) throw upErr;
        Object.keys(patch).forEach((k) => PULL_LABELS[k] && labels.add(PULL_LABELS[k]));
      }
      results.push(labels.size ? { custid, status: 'filled', message: `Dilengkapi: ${[...labels].join(', ')}` } : { custid, status: 'unchanged', message: 'Sudah lengkap / Runsnet juga kosong.' });
    } catch (err) {
      results.push({ custid, status: 'error', message: err.message });
      res.status(200).json({ success: false, stopped: true, results });
      return;
    }
  }
  res.status(200).json({ success: true, results });
}

// Baca balik PPPoE ASLI pelanggan dari form Edit Runsnet (pac_user/pac_secr) sesudah penambahan.
// PPPoE dibuat RunsNet (pac_user/pac_secr dikirim kosong), jadi nilai ini satu-satunya sumber
// kebenaran untuk layar sukses/Riwayat/checker WO — bukan konvensi tebakan.
async function handleReadPppoe(req, res, session) {
  const custid = String(req.body?.custid || '').trim();
  if (!custid) { res.status(400).json({ error: 'custid wajib diisi.' }); return; }
  const fields = await readRunsnetCustomer(session, custid);
  if (!fields) { res.status(404).json({ error: 'Pelanggan tidak ditemukan di Runsnet.' }); return; }
  res.status(200).json({
    success: true,
    custid,
    pppoeUsername: String(fields.pac_user || '').trim() || null,
    pppoePassword: String(fields.pac_secr || '').trim() || null,
  });
}

// Inspect WO Runsnet read-only (memetakan tombol/modal WO, tidak mengeksekusi apa pun).
async function handleWoInspect(req, res, session) {
  const custid = String(req.body?.custid || '').trim();
  if (!custid) { res.status(400).json({ error: 'custid wajib diisi.' }); return; }
  res.status(200).json({ success: true, ...(await inspectRunsnetWorkOrder(session, custid)) });
}

const ACTIONS = {
  'form-options': handleFormOptions,
  'profile-price': handleProfilePrice,
  'add-customer': handleAddCustomer,
  'find-customer': handleFindCustomer,
  'update-customers': handleUpdateCustomers,
  'pull-details': handlePullDetails,
  'read-pppoe': handleReadPppoe,
  'wo-inspect': handleWoInspect,
};
const ACTION_PERMISSION = { 'update-customers': 'customers.edit', 'pull-details': 'customers.edit' }; // lainnya: customers.create

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const action = ACTIONS[req.body?.action];
  if (!action) {
    res.status(400).json({ error: 'action tidak dikenali.' });
    return;
  }

  const { error, adminClient } = await verifyPermission(req, ACTION_PERMISSION[req.body.action] || 'customers.create');
  if (error) {
    res.status(error.status).json({ error: error.message });
    return;
  }

  try {
    const session = await getRunsnetSession(adminClient);
    await action(req, res, session, adminClient);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
