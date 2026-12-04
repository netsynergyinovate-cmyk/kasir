-- ==========================================
-- MIGRASI: Pengingat isolir ke admin (Pengaturan > Pengingat Admin)
-- Aman dijalankan ulang.
--
-- Daftar id pelanggan yang dikecualikan superadmin dari pengingat WA isolir ke admin
-- (manual & otomatis tiap 3 jam, lihat src/utils/isolirReminder.js).
-- Nomor WA & saklar otomatis tiap admin tetap di admin_profiles.allowed_paths (wa_phone, isolir_reminder).
-- ==========================================

alter table company_settings add column if not exists isolir_reminder_excluded jsonb not null default '[]'::jsonb;
