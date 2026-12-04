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
