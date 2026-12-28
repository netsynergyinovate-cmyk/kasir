-- Riwayat penambahan pelanggan baru (halaman Tambah Pelanggan, tab Riwayat Pelanggan Baru).
-- Satu baris per penambahan berhasil ke Runsnet; anti-dobel lewat unique custid.
-- Status WO: menunggu -> selesai (hanya sesudah WO RunsNet benar-benar diselesaikan dan terverifikasi).
-- Status PPPoE MikroTik diisi checker VPS selalu-on (scripts/wo-checker) saat PPPoE aktif terbaca.
-- Jalankan di Supabase SQL Editor. Aplikasi tetap jalan bila tabel belum ada (riwayat jatuh ke
-- daftar customers terbaru, penambahan pelanggan tidak gagal).
--
-- Otomatisasi permanen pelanggan baru (provisioning): status per sistem
-- (runsnet, pppoe_mikrotik, olt_nama, genieacs, noc_peta, bot_wa, wo) dengan
-- nilai menunggu/proses/selesai/gagal + note + updated_at di kolom jsonb
-- provisioning. provisioning_done_at terisi bila semua sistem SELAIN wo
-- selesai; WO RunsNet tidak menghalangi (endpoint WO belum terpetakan) tetapi
-- statusnya tetap ditampilkan. Checker VPS: scripts/provisioning.
-- Seluruh file ini idempoten: aman dijalankan ulang di tabel yang sudah ada.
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
  lat double precision,
  lng double precision,
  provisioning jsonb not null default '{}'::jsonb,
  provisioning_attempts integer not null default 0,
  provisioning_next_retry_at timestamptz,
  provisioning_done_at timestamptz,
  created_at timestamptz not null default now()
);

-- Tabel yang sudah terlanjur dibuat sebelum provisioning: tambah kolomnya.
alter table customer_registrations add column if not exists lat double precision;
alter table customer_registrations add column if not exists lng double precision;
alter table customer_registrations add column if not exists provisioning jsonb not null default '{}'::jsonb;
alter table customer_registrations add column if not exists provisioning_attempts integer not null default 0;
alter table customer_registrations add column if not exists provisioning_next_retry_at timestamptz;
alter table customer_registrations add column if not exists provisioning_done_at timestamptz;

create index if not exists customer_registrations_created on customer_registrations (created_at desc);
create index if not exists customer_registrations_wo_pending on customer_registrations (wo_status) where wo_status = 'menunggu';
create index if not exists customer_registrations_provisioning_pending
  on customer_registrations (provisioning_next_retry_at, created_at)
  where provisioning_done_at is null;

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
