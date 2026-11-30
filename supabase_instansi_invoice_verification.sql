-- ==========================================
-- MIGRASI: Verifikasi tanda tangan elektronik invoice/faktur instansi (QR di dokumen).
-- Jalankan sekali di Supabase SQL Editor, SETELAH supabase_instansi_invoicing.sql. Aman dijalankan ulang.
--
-- Setiap invoice/faktur mendapat verification_token: 32 karakter hex acak (dari gen_random_uuid,
-- 122 bit acak) yang TIDAK bisa ditebak dari nomor invoice. Token ini dicetak sebagai kode QR di
-- area tanda tangan; saat discan, QR membuka /verifikasi/<token> yang menampilkan data asli dari
-- database (nomor, instansi, tanggal, total) lewat fungsi verify_instansi_invoice di bawah. Dokumen palsu tidak punya token yang cocok, dan
-- dokumen yang angkanya diubah akan terlihat berbeda dari data di halaman verifikasi.
--
-- Baris lama ikut terisi token acak otomatis (default volatile dievaluasi per baris saat ALTER).
-- ==========================================

alter table instansi_invoices
  add column if not exists verification_token text not null
  default replace(gen_random_uuid()::text, '-', '');

create unique index if not exists instansi_invoices_verification_token_idx
  on instansi_invoices(verification_token);

-- Dipanggil halaman publik /verifikasi/<token> lewat anon key (tanpa login). security definer supaya
-- tetap jalan walau nanti RLS tabel instansi_* dinyalakan. HANYA mencari lewat token (bukan nomor
-- invoice) dan HANYA mengembalikan data yang tercetak di dokumen; null kalau token tidak terdaftar.
-- (Sengaja RPC, bukan Vercel Function: paket Vercel Hobby dibatasi 12 function dan kuotanya sudah penuh.)
create or replace function public.verify_instansi_invoice(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'invoice', jsonb_build_object(
      'kind', i.kind,
      'invoice_number', i.invoice_number,
      'issued_date', i.issued_date,
      'due_date', i.due_date,
      'amount', i.amount,
      'status', i.status,
      'method', i.method,
      'created_at', i.created_at
    ),
    'client', case when c.id is null then null else jsonb_build_object(
      'institution_name', c.institution_name,
      'client_code', c.client_code
    ) end,
    'settings', (
      select jsonb_build_object('name', s.name, 'logo_url', s.logo_url, 'invoice_cs_name', s.invoice_cs_name)
      from company_settings s where s.id = 1
    )
  )
  from instansi_invoices i
  left join instansi_clients c on c.id = i.client_id
  where p_token ~ '^[0-9a-f]{32}$'
    and i.verification_token = p_token
  limit 1;
$$;

revoke all on function public.verify_instansi_invoice(text) from public;
grant execute on function public.verify_instansi_invoice(text) to anon, authenticated;

notify pgrst, 'reload schema';
