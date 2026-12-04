-- ==========================================
-- MIGRASI: Pengingat isolir ke admin (Pengaturan > Pengingat Admin)
-- Aman dijalankan ulang.
--
-- isolir_reminder_customers: id pelanggan yang DIPILIH superadmin untuk diingatkan ke admin (manual & otomatis
-- tiap 3 jam, lihat src/utils/isolirReminder.js); tetap hanya dikirim saat pelanggan isolir & belum bayar.
-- isolir_reminder_excluded: versi awal (daftar pengecualian), tidak dipakai lagi.
-- Nomor WA & saklar otomatis tiap admin tetap di admin_profiles.allowed_paths (wa_phone, isolir_reminder).
-- ==========================================

alter table company_settings add column if not exists isolir_reminder_excluded jsonb not null default '[]'::jsonb;
alter table company_settings add column if not exists isolir_reminder_customers jsonb not null default '[]'::jsonb;

-- isolir_since: kapan pelanggan mulai terlihat isolir (dicatat skrip pengingat dari status NOC, dihapus saat
-- aktif lagi). Pengingat hanya untuk yang isolir HARI INI: jatuh tempo (due_date) hari ini atau isolir_since hari ini.
alter table customers add column if not exists isolir_since timestamptz;
-- Pelanggan yang sudah isolir sebelum kolom ini ada dianggap mulai kemarin, supaya tidak semuanya diingatkan hari ini.
update customers set isolir_since = now() - interval '1 day'
where isolir_since is null
  and lower(coalesce(status, '')) <> 'terminate'
  and (coalesce(noc_isolir, false) or lower(coalesce(status, '')) <> 'aktif');
