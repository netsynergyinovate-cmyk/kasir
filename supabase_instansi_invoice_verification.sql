-- ==========================================
-- MIGRASI: Verifikasi tanda tangan elektronik invoice/faktur instansi (QR di dokumen).
-- Jalankan sekali di Supabase SQL Editor, SETELAH supabase_instansi_invoicing.sql. Aman dijalankan ulang.
--
-- Setiap invoice/faktur mendapat verification_token: 32 karakter hex acak (dari gen_random_uuid,
-- 122 bit acak) yang TIDAK bisa ditebak dari nomor invoice. Token ini dicetak sebagai kode QR di
-- area tanda tangan; saat discan, QR membuka /verifikasi/<token> yang menampilkan data asli dari
-- database (nomor, instansi, tanggal, total). Dokumen palsu tidak punya token yang cocok, dan
-- dokumen yang angkanya diubah akan terlihat berbeda dari data di halaman verifikasi.
--
-- Baris lama ikut terisi token acak otomatis (default volatile dievaluasi per baris saat ALTER).
-- ==========================================

alter table instansi_invoices
  add column if not exists verification_token text not null
  default replace(gen_random_uuid()::text, '-', '');

create unique index if not exists instansi_invoices_verification_token_idx
  on instansi_invoices(verification_token);

notify pgrst, 'reload schema';
