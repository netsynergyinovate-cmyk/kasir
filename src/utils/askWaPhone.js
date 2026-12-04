import { supabase } from '../lib/supabase';

// Nomor WA pelanggan kosong saat kirim bukti bayar: kasir mengetik nomornya, lalu disimpan ke data pelanggan
// supaya berikutnya tidak ditanya lagi. null = kasir membatalkan / nomor tidak valid (sudah diberi tahu).
export async function askWaPhone(customer, name) {
  const phone = window.prompt(`Nomor WhatsApp ${name || 'pelanggan'} belum ada.\nKetik nomornya agar bukti pembayaran terkirim:`, '')?.trim();
  if (!phone) {
    alert(`Bukti pembayaran ${name || ''} TIDAK dikirim lewat WhatsApp (nomor kosong).`);
    return null;
  }
  if (!isWaPhone(phone)) {
    alert(`Nomor "${phone}" tidak valid. Bukti pembayaran belum dikirim.`);
    return null;
  }
  if (customer?.id) {
    const { error } = await supabase.from('customers').update({ phone }).eq('id', customer.id);
    if (error) alert(`Nomor dipakai untuk kiriman ini, tapi belum tersimpan ke data pelanggan: ${error.message}`);
  }
  return phone;
}

export const isWaPhone = (v) => {
  const d = String(v || '').replace(/\D/g, '');
  return d.length >= 9 && d.length <= 15;
};
