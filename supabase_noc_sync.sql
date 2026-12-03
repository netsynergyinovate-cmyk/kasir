-- ==========================================
-- MIGRASI: sinkron pelanggan dengan aplikasi Monitoring (NOC). Aman dijalankan ulang.
-- Jalankan SEBELUM deploy kode yang memanggil /api/noc.
--
-- - odp_name         : ODP dari NOC
-- - noc_customer_id  : id pelanggan di NOC (tersambung lewat PPPoE / custid RunsNet)
-- - noc_online       : PPPoE sedang online menurut router NOC
-- - noc_isolir       : status billing NOC 'isolir'
-- - noc_synced_at    : terakhir data NOC mengubah baris ini
-- ==========================================
alter table customers add column if not exists odp_name text;
alter table customers add column if not exists noc_customer_id text;
alter table customers add column if not exists noc_online boolean;
alter table customers add column if not exists noc_isolir boolean;
alter table customers add column if not exists noc_synced_at timestamp with time zone;

-- Verifikasi: 5 baris harus muncul.
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'customers'
  and column_name in ('odp_name', 'noc_customer_id', 'noc_online', 'noc_isolir', 'noc_synced_at');
