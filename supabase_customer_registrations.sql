-- Riwayat penambahan pelanggan baru (halaman Tambah Pelanggan, tab Riwayat Pelanggan Baru).
-- Satu baris per penambahan berhasil ke Runsnet; anti-dobel lewat unique custid.
-- Status WO: menunggu -> selesai (hanya sesudah WO RunsNet benar-benar diselesaikan dan terverifikasi).
-- Status PPPoE MikroTik diisi checker VPS selalu-on (scripts/wo-checker) saat PPPoE aktif terbaca.
-- Jalankan di Supabase SQL Editor. Aplikasi tetap jalan bila tabel belum ada (riwayat jatuh ke
-- daftar customers terbaru, penambahan pelanggan tidak gagal).
create table if not exists customer_registrations (
  id bigint generated always as identity primary key,
  custid text unique,
  customer_name text not null,
  phone text,
  address text,
  package_name text,
  price bigint,
  ont_brand text,
  created_by text,
  runsnet_status text not null default 'terdaftar',
  pppoe_username text,
  pppoe_password text,
  pppoe_mikrotik_status text not null default 'menunggu',
  pppoe_active_at timestamptz,
  wo_status text not null default 'menunggu',
  wo_completed_at timestamptz,
  wo_note text,
  created_at timestamptz not null default now()
);
create index if not exists customer_registrations_created on customer_registrations (created_at desc);
create index if not exists customer_registrations_wo_pending on customer_registrations (wo_status) where wo_status = 'menunggu';

alter table customer_registrations enable row level security;

drop policy if exists "registrations select staff" on customer_registrations;
create policy "registrations select staff" on customer_registrations for select to authenticated
using (current_user_has_profile());

drop policy if exists "registrations insert staff" on customer_registrations;
create policy "registrations insert staff" on customer_registrations for insert to authenticated
with check (current_user_has_profile());

drop policy if exists "registrations update staff" on customer_registrations;
create policy "registrations update staff" on customer_registrations for update to authenticated
using (current_user_has_profile()) with check (current_user_has_profile());
