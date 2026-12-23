import process from 'node:process';
import { verifyStaff, verifySuperadmin, verifyPermission } from '../_lib/verifySuperadmin.js';
import { getServiceClient } from '../_lib/supabaseAdmin.js';
import { sendWaMessage, loadWaConfig, isWaConfigured, fetchWaInbox } from '../_lib/nocWhatsappClient.js';
import { syncPayment } from '../_lib/paymentSync.js';
import { handleNocAction } from '../_lib/nocSync.js';
import { handleNocVerifiedPayment } from '../_lib/nocPaymentTrigger.js';
import { handleMuseAction } from '../_lib/museApi.js';
import {
  cleanPhoneNumber,
  formatPaymentInvoiceMessage,
  formatDueReminderMessage,
  formatAutoPaymentConfirmedMessage,
} from '../../src/utils/whatsappTemplates.js';
import { formatRupiah } from '../../src/utils/format.js';

// Pemicu invoice ke aplikasi Monitoring (NOC): Kasir hanya mengirim data struk; NOC menyusun teks (format template
// Kasir, kind 'cashier' = bukti pembayaran resmi, 'transfer' = pembayaran otomatis diverifikasi), menggambar bukti
// lunas, dan mengirim keduanya sebagai satu pesan. Nilai dirapikan ke aturan validasi NOC supaya struk yang aneh
// tidak membuat pesannya ditolak. undefined = data kurang, kirim teks Kasir saja.
const clip = (v, max) => String(v || '').trim().slice(0, max);
export function nocReceipt(trx = {}, customer = {}, { kind = 'cashier', companyInfo = {} } = {}) {
  const code = String(trx.invoiceNumber || trx.invoice_number || trx.id || '').trim().replace(/[^A-Za-z0-9/_.-]/g, '-').slice(0, 40);
  const custName = String(trx.customerName || trx.customer_name || customer?.name || '').trim().slice(0, 80);
  if (!code || !custName) return undefined;
  const date = trx.date || trx.created_at;
  // custid Kasir = ID pelanggan RunsNet (pppoe_id hampir selalu kosong); NOC memakainya untuk paket/periode/jatuh tempo.
  const custId = String(trx.pppoeId || trx.pppoe_id || customer?.custid || customer?.customer_id || customer?.pppoe_id || '')
    .split('@')[0].trim().slice(0, 40);
  const packageName = String(trx.packageName || trx.package_name || customer?.package || '').trim().slice(0, 80);
  const method = String(trx.paymentMethod || trx.payment_method || '').trim().slice(0, 40);
  const company = { name: clip(companyInfo?.name, 120), address: clip(companyInfo?.address, 240), phone: clip(companyInfo?.phone, 40) };
  const cashier = clip(trx.cashierName || trx.cashier_name, 60);
  return {
    kind,
    ...(cashier ? { cashier } : {}),
    company: Object.fromEntries(Object.entries(company).filter(([, v]) => v)),
    code,
    custName,
    ...(custId ? { custId } : {}),
    ...(packageName ? { packageName } : {}),
    amount: Math.max(0, Math.round(Number(trx.price || trx.amountPaid || trx.amount_paid) || 0)), // harga tagihan, bukan uang diterima (ada kembalian)
    paidAt: date && !Number.isNaN(Date.parse(date)) ? new Date(date).toISOString() : new Date().toISOString(),
    ...(method ? { method } : {}),
  };
}

const TEST_MESSAGE = 'Tes koneksi WhatsApp (via aplikasi Monitoring) dari KAsir berhasil âœ…';

/**
 * Ekstraksi mendalam URL media/foto dari segala macam format webhook (Fonnte, Baileys, Meta, WPPConnect)
 */
function extractAnyMediaUrl(obj) {
  if (!obj) return null;
  if (typeof obj === 'string') {
    const s = obj.trim();
    if (s.startsWith('http://') || s.startsWith('https://') || s.startsWith('data:image/')) {
      return s;
    }
    if (s.length > 100 && /^[A-Za-z0-9+/=]+$/.test(s.slice(0, 100))) {
      return `data:image/jpeg;base64,${s}`;
    }
    return null;
  }
  if (typeof obj !== 'object') return null;

  // 1. Cek langsung properti kunci
  const directKeys = [
    'media_url', 'mediaUrl', 'imageUrl', 'image_url', 'file_url', 'fileUrl',
    'url', 'image', 'media', 'file', 'attachment', 'link', 'downloadUrl', 'download_url'
  ];
  for (const k of directKeys) {
    const val = obj[k];
    if (typeof val === 'string') {
      const s = val.trim();
      if (s.startsWith('http://') || s.startsWith('https://') || s.startsWith('data:image/')) {
        return s;
      }
      if (s.length > 100 && /^[A-Za-z0-9+/=]+$/.test(s.slice(0, 100))) {
        return `data:image/jpeg;base64,${s}`;
      }
    }
  }

  // 2. Cek thumbnail / base64 WhatsApp (jpegThumbnail)
  const thumbKeys = ['jpegThumbnail', 'base64', 'image_base64', 'file_base64'];
  for (const k of thumbKeys) {
    const val = obj[k];
    if (typeof val === 'string' && val.length > 20) {
      return val.startsWith('data:') ? val : `data:image/jpeg;base64,${val}`;
    }
  }

  // 3. Cek nested object
  if (obj.imageMessage && typeof obj.imageMessage === 'object') {
    const res = extractAnyMediaUrl(obj.imageMessage);
    if (res) return res;
  }
  if (obj.documentMessage && typeof obj.documentMessage === 'object') {
    const res = extractAnyMediaUrl(obj.documentMessage);
    if (res) return res;
  }
  if (obj.message && typeof obj.message === 'object') {
    const res = extractAnyMediaUrl(obj.message);
    if (res) return res;
  }
  if (obj.data && typeof obj.data === 'object') {
    const res = extractAnyMediaUrl(obj.data);
    if (res) return res;
  }
  if (Array.isArray(obj.messages) && obj.messages.length > 0) {
    const res = extractAnyMediaUrl(obj.messages[0]);
    if (res) return res;
  }
  if (Array.isArray(obj.entry) && obj.entry.length > 0) {
    const res = extractAnyMediaUrl(obj.entry[0]);
    if (res) return res;
  }

  return null;
}


/**
 * Helper ekstraksi pesan & nomor dari webhook gateway yang fleksibel
 */
function parseWebhookPayload(rawPayload = {}) {
  let body = rawPayload;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      try {
        const params = new URLSearchParams(body);
        const obj = {};
        for (const [k, v] of params.entries()) obj[k] = v;
        body = obj;
      } catch {
        body = {};
      }
    }
  }

  // Jika payload data berupa string JSON bertingkat (sering terjadi pada webhook proxy)
  if (typeof body.data === 'string' && (body.data.startsWith('{') || body.data.startsWith('['))) {
    try {
      body.data = JSON.parse(body.data);
    } catch { /* biarkan data tetap string */ }
  }

  // 1. Ekstraksi nomor pengirim dari berbagai format gateway (Fonnte, Baileys, WPPConnect, Meta Cloud)
  const rawFrom =
    body.phone ||
    body.number ||
    body.from ||
    body.sender ||
    body.sender_number ||
    body.sender_phone ||
    body.wa_number ||
    body.chatId ||
    body.participant ||
    body.data?.phone ||
    body.data?.number ||
    body.data?.from ||
    body.data?.sender ||
    body.data?.sender_number ||
    body.data?.sender_phone ||
    body.data?.wa_number ||
    body.data?.chatId ||
    body.data?.participant ||
    body.data?.contact?.phone ||
    body.contact?.phone ||
    body.data?.key?.remoteJid ||
    body.key?.remoteJid ||
    body.message?.key?.remoteJid ||
    body.data?.remoteJid ||
    body.remoteJid ||
    body.entry?.[0]?.changes?.[0]?.value?.contacts?.[0]?.wa_id ||
    body.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.from ||
    body.messages?.[0]?.key?.remoteJid ||
    body.messages?.[0]?.from ||
    '';

  const senderPhone = cleanPhoneNumber(rawFrom);

  const senderName =
    body.push_name ||
    body.data?.push_name ||
    body.data?.pushName ||
    body.pushName ||
    body.data?.name ||
    body.name ||
    body.data?.sender_name ||
    body.sender_name ||
    body.data?.notifyName ||
    body.notifyName ||
    '';

  const messageId =
    body.message_id ||
    body.data?.message_id ||
    body.id ||
    body.data?.id ||
    body.key?.id ||
    body.data?.key?.id ||
    body.message?.key?.id ||
    '';

  // Jangan tangani pesan yang dikirim oleh bot/nomor sendiri (fromMe)
  const isFromMe = Boolean(
    body.key?.fromMe ||
    body.data?.key?.fromMe ||
    body.message?.key?.fromMe ||
    body.fromMe ||
    body.data?.fromMe
  );

  // 2. Ekstraksi teks / caption pesan
  const text = (
    body.message?.conversation ||
    body.data?.message?.conversation ||
    body.message?.extendedTextMessage?.text ||
    body.data?.message?.extendedTextMessage?.text ||
    body.message?.imageMessage?.caption ||
    body.data?.message?.imageMessage?.caption ||
    body.message?.documentMessage?.caption ||
    body.data?.message?.documentMessage?.caption ||
    body.data?.message ||
    body.data?.text ||
    body.data?.caption ||
    body.caption ||
    body.body ||
    (typeof body.message === 'string' ? body.message : '') ||
    (typeof body.text === 'string' ? body.text : '') ||
    (typeof body.data === 'string' ? body.data : '') ||
    ''
  ).trim();

  // 3. Ekstraksi URL media / bukti transfer asli dari client
  const mediaUrl = extractAnyMediaUrl(body);

  // 4. Deteksi apakah pesan adalah gambar / dokumen bukti bayar
  const isImage =
    Boolean(mediaUrl) ||
    body.type === 'image' ||
    body.type === 'photo' ||
    body.type === 'media' ||
    body.type === 'document' ||
    body.data?.type === 'image' ||
    body.data?.type === 'photo' ||
    body.data?.type === 'media' ||
    body.data?.type === 'document' ||
    body.messageType === 'imageMessage' ||
    body.data?.messageType === 'imageMessage' ||
    body.messageType === 'documentMessage' ||
    body.data?.messageType === 'documentMessage' ||
    Boolean(body.message?.imageMessage) ||
    Boolean(body.data?.message?.imageMessage) ||
    Boolean(body.message?.documentMessage) ||
    Boolean(body.data?.message?.documentMessage) ||
    body.mediaType === 'image' ||
    body.data?.mediaType === 'image' ||
    Boolean(body.image) ||
    Boolean(body.data?.image) ||
    Boolean(body.document) ||
    Boolean(body.data?.document) ||
    Boolean(body.mimetype?.startsWith('image/')) ||
    Boolean(body.data?.mimetype?.startsWith('image/')) ||
    Boolean(body.mime_type?.startsWith('image/')) ||
    Boolean(body.data?.mime_type?.startsWith('image/'));

  return {
    senderPhone,
    rawSender: rawFrom,
    senderName,
    messageId,
    text,
    mediaUrl,
    isImage,
    isFromMe,
    parsedBody: body
  };
}

// Proses satu pesan WhatsApp masuk (poll-inbox & simulasi). Percakapan dilayani bot Hermes di NOC, jadi KAsir
// hanya mengurus FOTO/DOKUMEN BUKTI BAYAR dari pelanggan terdaftar; pesan lain diabaikan tanpa log.
async function handleInbound(body, res) {
  let adminClient;
  try {
    adminClient = getServiceClient();
  } catch (e) {
    console.error('Inbound webhook Supabase admin error:', e.message);
    res.status(500).json({ error: 'Database service unavailable' });
    return;
  }

  const { senderPhone, rawSender, senderName, messageId, text, mediaUrl, isImage, isFromMe } = parseWebhookPayload(body);
  if (isFromMe || !isImage || !senderPhone) {
    res.status(200).json({ ok: true, status: 'ignored_not_proof' });
    return;
  }

  // Cari data pelanggan lebih awal untuk log yang lengkap
  let customer = null;
  // 'phone' = nomor pengirim cocok dengan nomor terdaftar; 'name' = hanya kemiripan nama (tidak boleh auto-bayar)
  let matchedBy = null;
  const isLid = Boolean(rawSender && String(rawSender).includes('@lid')) || (senderPhone && senderPhone.length >= 14);

  // 1. Coba cari berdasarkan nomor telepon jika bukan LID murni
  if (senderPhone && !isLid) {
    const lastDigits = senderPhone.slice(-8);
    let matchedCustomers = null;
    try {
      const custQuery = adminClient.from('customers').select('*');
      if (typeof custQuery.ilike === 'function') {
        const { data } = await custQuery.ilike('phone', `%${lastDigits}%`);
        matchedCustomers = data;
      } else if (typeof custQuery.not === 'function') {
        const { data } = await custQuery.not('phone', 'is', null);
        matchedCustomers = data;
      } else {
        const { data } = await custQuery;
        matchedCustomers = data;
      }
    } catch (e) {
      console.warn('Error querying customers for log:', e.message);
    }

    customer = matchedCustomers?.find((c) => {
      const cleanDb = cleanPhoneNumber(c.phone);
      if (!cleanDb) return false;
      return (
        cleanDb === senderPhone ||
        (cleanDb.length >= 8 && senderPhone.endsWith(cleanDb.slice(-8))) ||
        (senderPhone.length >= 8 && cleanDb.endsWith(senderPhone.slice(-8)))
      );
    }) || null;
    if (customer) matchedBy = 'phone';
  }

  // 2. Jika belum cocok (atau jika pengirim adalah WhatsApp LID), cari berdasarkan nama / push_name
  if (!customer) {
    try {
      const query = adminClient.from('customers').select('*');
      let allCustomers = [];
      if (typeof query?.then === 'function') {
        const res = await query;
        allCustomers = res?.data || [];
      } else if (typeof query?.ilike === 'function') {
        const res = await query.ilike('name', '%%');
        allCustomers = res?.data || [];
      }
      if (allCustomers && allCustomers.length > 0) {
        // A. Token matching: push_name vs customer.name
        if (senderName) {
          const sTokens = senderName.toLowerCase().split(/[\s,.-]+/).filter((t) => t.length >= 3);
          if (sTokens.length > 0) {
            customer = allCustomers.find((c) => {
              const cTokens = (c.name || '').toLowerCase().split(/[\s,.-]+/).filter((t) => t.length >= 3);
              // Nama depan cocok persis
              if (cTokens.length > 0 && sTokens[0] === cTokens[0]) return true;
              // Atau token nama unik cocok
              return sTokens.some((st) => cTokens.includes(st));
            }) || null;
            if (customer) matchedBy = 'name';
          }
        }

        // B. Cek apakah ada nomor telepon di caption pesan
        if (!customer && text) {
          const foundPhone = text.match(/(?:08|628)[0-9]{8,12}/);
          if (foundPhone) {
            const cleanFound = cleanPhoneNumber(foundPhone[0]);
            customer = allCustomers.find((c) => cleanPhoneNumber(c.phone) === cleanFound) || null;
            if (customer) matchedBy = 'phone';
          }
          if (!customer) {
            customer = allCustomers.find((c) => {
              if (!c.name) return false;
              const cFirst = c.name.split(' ')[0].toLowerCase();
              return cFirst.length >= 3 && text.toLowerCase().includes(cFirst);
            }) || null;
            if (customer) matchedBy = 'name';
          }
        }
      }
    } catch (e) {
      console.warn('Error querying all customers for name match:', e.message);
    }
  }

  // Tentukan nomor telepon tujuan balasan yang valid (prioritaskan nomor HP riil pelanggan dari DB jika pengirim adalah @lid)
  const effectivePhone = (customer?.phone ? cleanPhoneNumber(customer.phone) : '') || (isLid ? '' : senderPhone) || senderPhone;
  const displayName = customer ? (senderName && !customer.name.toLowerCase().includes(senderName.toLowerCase()) ? `${customer.name} (${senderName})` : customer.name) : (senderName || null);

  // Foto bukti asli dari webhook (hanya jika ada file/URL foto asli yang dikirimkan pelanggan)
  const realMediaUrl = isImage ? (mediaUrl || null) : null;

  if (!customer) {
    res.status(200).json({ ok: true, status: 'ignored_unregistered', phone: senderPhone });
    return;
  }

  // Catat bukti bayar yang masuk agar terpantau di Pengaturan
  let inboundLogId = null;
  try {
    const logInsertRes = await adminClient.from('whatsapp_logs').insert({
      phone_number: effectivePhone || senderPhone || 'NO_PHONE',
      message: text 
        ? (isImage ? `[Foto Bukti Masuk] ${text}` : text) 
        : (isImage ? '[Foto Bukti Pembayaran ðŸ“¸]' : '[Pesan Masuk Tanpa Teks]'),
      kind: isImage ? 'inbound_proof' : 'inbound',
      status: isFromMe ? 'ignored_from_me' : (senderPhone ? 'received' : 'ignored_no_phone'),
      sender_name: displayName,
      response_detail: JSON.stringify({
        phone: effectivePhone || senderPhone,
        customerName: customer?.name || null,
        senderName: senderName || null,
        isImage,
        mediaUrl: realMediaUrl,
        whatsappMessageId: messageId || null,
        needsPhotoAttachment: isImage && !realMediaUrl,
        caption: text || null,
        type: isImage ? 'image' : 'text',
        rawSnippet: typeof body === 'object' ? JSON.stringify(body).slice(0, 1000) : String(body).slice(0, 1000)
      }),
    });
    // Ambil ID baris yang baru disisipkan jika didukung
    if (logInsertRes?.data?.[0]?.id) {
      inboundLogId = logInsertRes.data[0].id;
    }
  } catch (logErr) {
    console.warn('Gagal mencatat inbound whatsapp_logs:', logErr.message);
  }

  // Ambil konfigurasi WhatsApp (NOC) & info perusahaan dari company_settings
  const { data: settings } = await adminClient.from('company_settings').select('*').eq('id', 1).maybeSingle();
  const waConfig = {
    url: settings?.api_monitoring_url || process.env.NOC_API_URL || '',
    apiKey: settings?.api_monitoring_key || process.env.NOC_API_KEY || '',
  };
  const whatsappEnabled = (settings?.whatsapp_enabled ?? true) && isWaConfigured(waConfig);

  // Kecocokan hanya lewat nama (mis. pengirim @lid) tidak cukup untuk membayarkan tagihan otomatis:
  // foto tidak diverifikasi, jadi salah orang = pelanggan lain tercatat LUNAS. Serahkan ke admin.
  if (matchedBy !== 'phone') {
    try {
      await adminClient.from('whatsapp_logs').insert({
        phone_number: effectivePhone || senderPhone || 'NO_PHONE',
        message: `[Perlu Verifikasi Manual] Foto bukti dari "${senderName || 'tanpa nama'}" cocok nama dengan ${customer.name}`,
        kind: 'inbound_manual_review',
        status: 'manual_review_required',
        sender_name: 'WhatsApp Bot (Auto)',
        response_detail: JSON.stringify({
          customerName: customer.name,
          senderName: senderName || null,
          mediaUrl: realMediaUrl,
          whatsappMessageId: messageId || null,
          matchedBy,
        }),
      });
    } catch { /* log opsional */ }

    res.status(200).json({
      ok: true,
      status: 'manual_review_required',
      customer: customer.name,
      message: 'Pengirim hanya cocok lewat nama; pembayaran tidak diproses otomatis',
    });
    return;
  }

  // JIKA isImage === true: PELANGGAN MENGIRIMKAN FOTO BUKTI TRANSFER!
  // B. Sudah LUNAS bulan ini (WIB)? Jangan buat transaksi kedua: foto lain (mis. lampu modem ke bot Hermes)
  // atau bayar di muka diserahkan ke admin.
  const wibNow = new Date(Date.now() + 7 * 3600 * 1000);
  const monthStartWib = new Date(Date.UTC(wibNow.getUTCFullYear(), wibNow.getUTCMonth(), 1) - 7 * 3600 * 1000).toISOString();
  let paidThisMonth;
  try {
    const trxQuery = adminClient
      .from('transactions')
      .select('*')
      .eq('customer_name', customer.name)
      .gte('date', monthStartWib)
      .eq('status', 'LUNAS');
    const resTrx = typeof trxQuery?.order === 'function'
      ? await trxQuery.order('date', { ascending: false }).limit(1)
      : await trxQuery;
    paidThisMonth = resTrx?.data || [];
  } catch {
    paidThisMonth = [];
  }

  if (paidThisMonth.length > 0) {
    const existing = paidThisMonth[0];
    try {
      await adminClient.from('whatsapp_logs').insert({
        phone_number: effectivePhone,
        message: `[Cek Manual] ${customer.name} kirim bukti lagi, padahal sudah LUNAS bulan ini (${existing.invoice_number || existing.id})`,
        kind: 'inbound_manual_review',
        status: 'manual_review_required',
        sender_name: 'WhatsApp Bot (Auto)',
        response_detail: JSON.stringify({ customerName: customer.name, mediaUrl: realMediaUrl, existingTransactionId: existing.id, whatsappMessageId: messageId || null }),
      });
    } catch { /* log opsional */ }
    res.status(200).json({ ok: true, status: 'already_paid_this_month', transaction: existing });
    return;
  }

  // C. Tentukan nominal pembayaran: customer.price -> packages table -> settings
  let trxPrice = Number(customer.price) || 0;
  if (trxPrice <= 0 && customer.package) {
    try {
      const { data: matchedPkg } = await adminClient
        .from('packages')
        .select('price')
        .ilike('name', `%${customer.package.trim()}%`)
        .maybeSingle();
      if (matchedPkg?.price) {
        trxPrice = Number(matchedPkg.price);
      }
    } catch { /* lanjut ke sumber harga berikutnya */ }
  }
  if (trxPrice <= 0 && settings?.invoice_internet_packages) {
    const pkgList = Array.isArray(settings.invoice_internet_packages) ? settings.invoice_internet_packages : [];
    const found = pkgList.find((p) => p.name && customer.package && p.name.toLowerCase().includes(customer.package.toLowerCase()));
    if (found?.price) {
      trxPrice = Number(found.price);
    }
  }

  // D. EKSEKUSI PEMBAYARAN OTOMATIS (AUTO-PAYMENT DI KASIR)
  const now = new Date();
  const localId = `INV-WA-${Date.now()}`;
  const invoiceNumber = customer.pppoe_id
    ? `INV-${customer.pppoe_id}-${now.getMonth() + 1}${now.getFullYear()}`
    : `INV-${Date.now()}`;

  const newTransaction = {
    id: localId,
    invoice_number: invoiceNumber,
    date: now.toISOString(),
    customer_name: customer.name,
    package_name: customer.package || 'Internet',
    price: trxPrice,
    amount_paid: trxPrice,
    status: 'LUNAS',
    payment_method: 'Transfer WA',
    cashier_name: 'WhatsApp Bot (Auto)',
    type: 'retail',
  };

  // 1. Simpan transaksi lunas baru
  const { error: trxErr } = await adminClient.from('transactions').insert([newTransaction]);
  if (trxErr) {
    console.error('Gagal membuat transaksi auto-payment WA:', trxErr.message);
    res.status(500).json({ error: 'Gagal mencatat transaksi pembayaran otomatis: ' + trxErr.message });
    return;
  }

  // 2. Perbarui status pelanggan menjadi aktif dan isi last_payment_date
  await adminClient.from('customers').update({
    status: 'aktif',
    last_payment_date: now.toISOString(),
  }).eq('id', customer.id);

  // 3. Simpan tautan bukti transfer ke runsnet_proofs HANYA jika ada file foto asli riil yang dikirim
  const proofImage = mediaUrl || null;

  if (proofImage) {
    try {
      await adminClient.from('runsnet_proofs').insert({
        transaction_id: newTransaction.id,
        image: proofImage,
        uploaded_by_name: 'WhatsApp Pelanggan',
        created_at: now.toISOString(),
      });
    } catch (proofErr) {
      console.warn('Gagal menyimpan runsnet_proofs:', proofErr.message);
    }
  }

  // Tautkan ID transaksi ke baris log pesan masuk awal agar sinkron di Pengaturan
  if (inboundLogId) {
    try {
      const updatedInboundDetail = {
        phone: effectivePhone || senderPhone,
        customerName: customer.name,
        senderName: senderName || null,
        isImage: true,
        mediaUrl: proofImage,
        transactionId: newTransaction.id,
        invoice: invoiceNumber,
        nominal: trxPrice,
        whatsappMessageId: messageId || null,
        needsPhotoAttachment: !proofImage,
      };
      await adminClient.from('whatsapp_logs').update({
        response_detail: JSON.stringify(updatedInboundDetail)
      }).eq('id', inboundLogId);
    } catch (e) {
      console.warn('Gagal update inbound log dengan transactionId:', e.message);
    }
  }

  // 4. Sinkronisasi otomatis ke Runsnet jika terhubung
  try {
    await syncPayment(adminClient, newTransaction);
  } catch (syncErr) {
    console.warn('Runsnet sync note on WA auto-payment:', syncErr.message);
  }

  // 5. Kirim balasan WhatsApp resmi: "Terima kasih atas pembayaran Anda!"
  let replyOk = false;
  let replyError = null;
  if (whatsappEnabled && effectivePhone) {
    const confirmMsg = formatAutoPaymentConfirmedMessage(customer, newTransaction, settings);
    try {
      const receipt = nocReceipt(newTransaction, customer, { kind: 'transfer', companyInfo: settings });
      const replyResult = await sendWaMessage(waConfig, receipt ? { number: effectivePhone, receipt } : { number: effectivePhone, message: confirmMsg });
      replyOk = replyResult.ok;
      if (!replyResult.ok) {
        replyError = replyResult.body?.message || JSON.stringify(replyResult.body);
      }
    } catch (replyErr) {
      replyError = replyErr.message;
      console.warn('Gagal kirim balasan WA:', replyErr.message);
    }
  }

  // 6. Catat log transaksi sukses dengan foto bukti dan rincian lengkap
  try {
    await adminClient.from('whatsapp_logs').insert({
      phone_number: effectivePhone,
      message: `Auto-Payment Berhasil: ${customer.name} - ${newTransaction.package_name} (${formatRupiah(newTransaction.price)})`,
      kind: 'auto_payment',
      status: replyOk ? 'success' : 'payment_saved_wa_pending',
      sender_name: 'WhatsApp Bot (Auto)',
      response_detail: JSON.stringify({
        transactionId: newTransaction.id,
        invoice: invoiceNumber,
        customerName: customer.name,
        senderName: senderName || null,
        phone: effectivePhone,
        nominal: trxPrice,
        mediaUrl: proofImage,
        whatsappMessageId: messageId || null,
        needsPhotoAttachment: !proofImage,
        replyOk,
        replyError,
      }),
    });
  } catch (logErr) {
    console.warn('Gagal mencatat log auto_payment:', logErr.message);
  }

  res.status(200).json({
    ok: true,
    status: 'auto_payment_success',
    customer: customer.name,
    transaction: newTransaction,
    proofImage,
    replySent: replyOk,
    replyError,
  });
}

export default async function handler(req, res) {
  // 1. GET: Webhook verification / health check
  if (req.method === 'GET') {
    res.status(200).json({ ok: true, service: 'kasir-whatsapp-dispatcher', time: new Date().toISOString() });
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  let body = req.body || {};
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      try {
        const params = new URLSearchParams(body);
        const obj = {};
        for (const [k, v] of params.entries()) obj[k] = v;
        body = obj;
      } catch { /* body tetap string */ }
    }
  }

  const action = body.action || req.query?.action;

  // API penuh Kasir untuk Muse (invoice instansi, cek tagihan, kirim WA ber-ACC).
  // Menumpang fungsi ini karena batas jumlah Vercel Function; auth x-muse-secret di museApi.
  if (req.headers['x-muse-secret']) { await handleMuseAction(req, res, body); return; }

  if (action === 'noc-sync' || action === 'noc-import' || action === 'noc-ping') {
    await handleNocAction(req, res, action, body);
    return;
  }

  if (action === 'noc-verified-payment') {
    await handleNocVerifiedPayment(req, res, body);
    return;
  }

  // Retry assignment RunsNet transaksi Kasir existing yang sync-nya gagal (fetch failed).
  // Dipanggil loop gateway Muse tiap 10 menit dengan kunci API NOC yang sama dengan
  // konfigurasi WA Kasir. Idempoten: syncPayment melewati yang sudah success/PAID.
  if (action === 'retry-runsnet-sync') {
    const adminClient = getServiceClient();
    const waConfig = await loadWaConfig(adminClient);
    const candidate = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!waConfig.apiKey || candidate !== waConfig.apiKey) {
      res.status(401).json({ ok: false, error: 'unauthorized' });
      return;
    }
    const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    const { data: failed, error } = await adminClient.from('runsnet_sync_log')
      .select('transaction_id,created_at').eq('stage', 'payment').eq('status', 'failed')
      .gte('created_at', since).order('created_at', { ascending: false }).limit(20);
    if (error) { res.status(500).json({ ok: false, error: error.message }); return; }
    const ids = [...new Set((failed || []).map((r) => r.transaction_id).filter(Boolean))];
    const results = [];
    for (const transactionId of ids) {
      const { data: tx } = await adminClient.from('transactions').select('*').eq('id', transactionId).maybeSingle();
      if (!tx) { results.push({ transactionId, status: 'not_found' }); continue; }
      const r = await syncPayment(adminClient, tx);
      results.push({ transactionId, customerName: tx.customer_name || null, ...r });
    }
    res.status(200).json({ ok: true, count: results.length, results });
    return;
  }

  // =========================================================================
  // 2. SIMULASI PESAN MASUK (tombol uji di Pengaturan, superadmin) â€” jalur sama dengan poll-inbox.
  // =========================================================================
  if (action === 'simulate-inbound') {
    const staff = await verifySuperadmin(req);
    if (staff.error) {
      res.status(staff.error.status).json({ error: staff.error.message });
      return;
    }
    await handleInbound(body, res);
    return;
  }

  // =========================================================================
  // 3. OUTBOUND ACTIONS (Dipicu dari aplikasi KAsir)
  // =========================================================================

  // A0. Action: 'poll-inbox' â€” tarik pesan masuk dari NOC (Hermes) lalu proses seperti webhook.
  // Dipicu berkala oleh aplikasi KAsir yang sedang terbuka. Kursor di company_settings di-klaim per pesan
  // (compare-and-set) supaya dua browser yang memicu bersamaan tidak memproses pesan yang sama dua kali.
  if (action === 'poll-inbox') {
    const staff = await verifyStaff(req);
    if (staff.error) {
      res.status(staff.error.status).json({ error: staff.error.message });
      return;
    }
    const { adminClient } = staff;
    const waConfig = await loadWaConfig(adminClient);
    if (!waConfig.enabled || !isWaConfigured(waConfig)) {
      res.status(200).json({ ok: true, processed: 0, skipped: 'not_configured' });
      return;
    }

    const { data: cursorRow } = await adminClient.from('company_settings').select('whatsapp_inbox_cursor').eq('id', 1).maybeSingle();
    let cursor = cursorRow?.whatsapp_inbox_cursor ?? null;
    const claim = async (from, to) => {
      const q = adminClient.from('company_settings').update({ whatsapp_inbox_cursor: to }).eq('id', 1);
      const { data } = await (from === null ? q.is('whatsapp_inbox_cursor', null) : q.eq('whatsapp_inbox_cursor', from)).select('id');
      return Boolean(data?.length);
    };

    // Pertama kali: lompat ke pesan terbaru tanpa memproses riwayat lama (bisa membuat transaksi LUNAS basi).
    if (cursor === null) {
      let next = 0;
      for (let i = 0; i < 50; i++) {
        const page = await fetchWaInbox(waConfig, next, 100);
        if (!page.ok) {
          res.status(502).json({ error: 'Gagal membaca inbox aplikasi Monitoring.', status: page.status, body: page.body });
          return;
        }
        if (!page.data.length) break;
        next = page.next;
      }
      await claim(null, next);
      res.status(200).json({ ok: true, processed: 0, cursor: next, baseline: true });
      return;
    }

    const page = await fetchWaInbox(waConfig, cursor, 10);
    if (!page.ok) {
      res.status(502).json({ error: 'Gagal membaca inbox aplikasi Monitoring.', status: page.status, body: page.body });
      return;
    }

    const results = [];
    for (const m of page.data) {
      if (!(await claim(cursor, m.id))) break; // sudah diambil proses lain
      cursor = m.id;
      // Bukti transfer WhatsApp kini diverifikasi oleh NOC Billing (Gemini Vision) lalu dipicu
      // langsung ke Kasir lewat action 'noc-verified-payment'. poll-inbox tidak boleh lagi
      // menjalankan auto-payment lama agar tidak membuat transaksi dobel atau mengirim bukti bayar 2x.
      results.push({ id: m.id, status: 'delegated_to_noc_billing' });
    }

    res.status(200).json({ ok: true, processed: results.length, cursor, results });
    return;
  }

  // A. Action: 'ping' (Uji koneksi test message, sebelumnya di ping.js)
  if (action === 'ping') {
    const staff = await verifySuperadmin(req);
    if (staff.error) {
      res.status(staff.error.status).json({ error: staff.error.message });
      return;
    }

    const { to, senderName } = body;
    // Form Pengaturan boleh menguji URL/key yang belum tersimpan; selain itu pakai yang tersimpan.
    const saved = await loadWaConfig(staff.adminClient);
    const waConfig = { url: body.url || saved.url, apiKey: body.apiKey || saved.apiKey };
    if (!isWaConfigured(waConfig)) {
      res.status(400).json({ error: 'URL / API Key aplikasi Monitoring (NOC) belum diisi.' });
      return;
    }
    if (!to) {
      res.status(400).json({ error: 'Nomor tujuan tes belum diisi.' });
      return;
    }

    const targetPhone = cleanPhoneNumber(to);
    let result;
    try {
      result = await sendWaMessage(waConfig, { number: targetPhone, message: TEST_MESSAGE });
    } catch (err) {
      result = { ok: false, status: 0, body: { error: err.message } };
    }

    try {
      await staff.adminClient.from('whatsapp_logs').insert({
        phone_number: targetPhone,
        message: TEST_MESSAGE,
        kind: 'test',
        status: result.ok ? 'success' : 'failed',
        response_detail: typeof result.body === 'string' ? result.body.slice(0, 500) : JSON.stringify(result.body).slice(0, 500),
        sender_name: senderName || null,
      });
    } catch (logErr) {
      console.error('Gagal mencatat whatsapp_logs:', logErr.message);
    }

    res.status(200).json(result);
    return;
  }

  // C. Action: 'send-invoice' (Kirim Invoice WhatsApp Resmi Pasca-Kasir)
  if (action === 'send-invoice') {
    const staff = await verifyPermission(req, 'whatsapp.invoice');
    if (staff.error) {
      res.status(staff.error.status).json({ error: staff.error.message });
      return;
    }

    const { transaction, customer, companyInfo, senderName } = body;
    if (!transaction) {
      res.status(400).json({ error: 'Data transaksi diperlukan.' });
      return;
    }

    const phone = cleanPhoneNumber(customer?.phone || transaction?.customerPhone || transaction?.phone);
    if (!phone) {
      res.status(400).json({ error: 'Pelanggan tidak memiliki nomor WhatsApp yang valid.' });
      return;
    }

    const waConfig = await loadWaConfig(staff.adminClient);
    if (!isWaConfigured(waConfig)) {
      res.status(400).json({ error: 'Integrasi WhatsApp belum aktif: URL / API Key aplikasi Monitoring (NOC) belum diatur.' });
      return;
    }

    const message = formatPaymentInvoiceMessage(transaction, customer, companyInfo);
    let result;
    try {
      const receipt = nocReceipt(transaction, customer, { companyInfo });
      result = await sendWaMessage(waConfig, receipt ? { number: phone, receipt } : { number: phone, message });
    } catch (err) {
      result = { ok: false, status: 0, body: { error: err.message } };
    }

    try {
      await staff.adminClient.from('whatsapp_logs').insert({
        phone_number: phone,
        message,
        kind: 'invoice',
        status: result.ok ? 'success' : 'failed',
        response_detail: typeof result.body === 'string' ? result.body.slice(0, 500) : JSON.stringify(result.body).slice(0, 500),
        sender_name: senderName || staff.callerId || null,
      });
    } catch (logErr) {
      console.warn('Log error:', logErr.message);
    }

    res.status(200).json(result);
    return;
  }

  // Pengingat tagihan isolir ke ADMIN (Pengaturan > Pengingat Admin). Pesan disusun di klien dengan
  // src/utils/isolirReminder.js (sama dengan skrip otomatis 3 jam); hanya superadmin yang boleh mengirim.
  if (action === 'send-admin-reminder') {
    const staff = await verifySuperadmin(req);
    if (staff.error) {
      res.status(staff.error.status).json({ error: staff.error.message });
      return;
    }
    const phone = cleanPhoneNumber(body.phone);
    const message = String(body.message || '').slice(0, 20000);
    if (!phone || !message.trim()) {
      res.status(400).json({ error: 'Nomor WA admin dan isi pesan wajib diisi.' });
      return;
    }
    const waConfig = await loadWaConfig(staff.adminClient);
    if (!isWaConfigured(waConfig)) {
      res.status(400).json({ error: 'Integrasi WhatsApp belum aktif: URL / API Key aplikasi Monitoring (NOC) belum diatur.' });
      return;
    }
    let result;
    try {
      result = await sendWaMessage(waConfig, { number: phone, message });
    } catch (err) {
      result = { ok: false, status: 0, body: { error: err.message } };
    }
    try {
      await staff.adminClient.from('whatsapp_logs').insert({
        phone_number: phone,
        message,
        kind: 'admin_reminder',
        status: result.ok ? 'success' : 'failed',
        response_detail: typeof result.body === 'string' ? result.body.slice(0, 500) : JSON.stringify(result.body).slice(0, 500),
        sender_name: body.senderName || staff.callerId || null,
      });
    } catch { /* log opsional */ }
    res.status(200).json(result);
    return;
  }

  // C. Action: 'send-reminder' (Kirim Pengingat Jatuh Tempo & Peringatan Isolir ke 1 Pelanggan)
  if (action === 'send-reminder') {
    const staff = await verifyPermission(req, 'whatsapp.reminder');
    if (staff.error) {
      res.status(staff.error.status).json({ error: staff.error.message });
      return;
    }

    const { customer, daysLeft = 1, companyInfo, senderName } = body;
    if (!customer) {
      res.status(400).json({ error: 'Data pelanggan diperlukan.' });
      return;
    }

    const phone = cleanPhoneNumber(customer.phone);
    if (!phone) {
      res.status(400).json({ error: 'Pelanggan tidak memiliki nomor WhatsApp.' });
      return;
    }

    const waConfig = await loadWaConfig(staff.adminClient);
    if (!isWaConfigured(waConfig)) {
      res.status(400).json({ error: 'Integrasi WhatsApp belum aktif: URL / API Key aplikasi Monitoring (NOC) belum diatur.' });
      return;
    }

    const message = formatDueReminderMessage(customer, daysLeft, companyInfo);
    let result;
    try {
      result = await sendWaMessage(waConfig, { number: phone, message });
    } catch (err) {
      result = { ok: false, status: 0, body: { error: err.message } };
    }

    try {
      await staff.adminClient.from('whatsapp_logs').insert({
        phone_number: phone,
        message,
        kind: 'reminder',
        status: result.ok ? 'success' : 'failed',
        response_detail: typeof result.body === 'string' ? result.body.slice(0, 500) : JSON.stringify(result.body).slice(0, 500),
        sender_name: senderName || staff.callerId || null,
      });
    } catch { /* log opsional */ }

    res.status(200).json(result);
    return;
  }

  // D. Action: 'send-reminders' (Kirim Pengingat Jatuh Tempo & Peringatan Isolir Masal / Batch)
  if (action === 'send-reminders') {
    const staff = await verifyPermission(req, 'whatsapp.reminder');
    if (staff.error) {
      res.status(staff.error.status).json({ error: staff.error.message });
      return;
    }

    const { customers = [], companyInfo, senderName } = body;
    const waConfig = await loadWaConfig(staff.adminClient);
    if (!isWaConfigured(waConfig)) {
      res.status(400).json({ error: 'Integrasi WhatsApp belum aktif: URL / API Key aplikasi Monitoring (NOC) belum diatur.' });
      return;
    }

    let sent = 0;
    let failed = 0;
    const logs = [];

    for (const cust of customers) {
      const phone = cleanPhoneNumber(cust.phone);
      if (!phone) {
        failed++;
        continue;
      }

      const daysLeft = Number(cust.daysLeft ?? 1);
      const message = formatDueReminderMessage(cust, daysLeft, companyInfo);

      try {
        const resKirim = await sendWaMessage(waConfig, { number: phone, message });
        if (resKirim.ok) sent++; else failed++;
        logs.push({
          phone_number: phone,
          message,
          kind: 'reminder',
          status: resKirim.ok ? 'success' : 'failed',
          sender_name: senderName || null,
        });
      } catch {
        failed++;
      }

      // Jeda 300ms antar-pengiriman agar tidak memicu proteksi spam WhatsApp
      await new Promise((resolve) => setTimeout(resolve, 300));
    }

    if (logs.length > 0) {
      try {
        await staff.adminClient.from('whatsapp_logs').insert(logs);
      } catch { /* log opsional */ }
    }

    res.status(200).json({ ok: true, total: customers.length, sent, success: sent, failed });
    return;
  }

  res.status(400).json({ error: `Aksi tidak dikenali: ${action}` });
}

