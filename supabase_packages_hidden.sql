-- Hapus paket di Kasir = permanen: paket ditandai hidden (tidak tampil), barisnya tetap ada supaya
-- sinkron otomatis Runsnet (mencocokkan per nama) tidak menambahkannya lagi.
alter table packages add column if not exists hidden boolean not null default false;
