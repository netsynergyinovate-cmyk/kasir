-- ==========================================
-- MIGRASI: WhatsApp lewat aplikasi Monitoring (NOC), Watbiz tidak dipakai lagi.
-- Aman dijalankan ulang. Jalankan BERSAMAAN dengan deploy kode yang memakai whatsapp_logs.
--
-- - watbiz_logs -> whatsapp_logs (riwayat lama tetap ada)
-- - company_settings.watbiz_enabled -> whatsapp_enabled
-- - company_settings.watbiz_token dihapus (URL & key kini dari api_monitoring_url / api_monitoring_key)
-- - company_settings.whatsapp_inbox_cursor: id terakhir inbox Hermes (NOC) yang sudah diproses
-- ==========================================

do $$
begin
  if to_regclass('public.watbiz_logs') is not null and to_regclass('public.whatsapp_logs') is null then
    alter table watbiz_logs rename to whatsapp_logs;
    alter index if exists watbiz_logs_sent_at_idx rename to whatsapp_logs_sent_at_idx;
  end if;

  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'company_settings' and column_name = 'watbiz_enabled')
     and not exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'company_settings' and column_name = 'whatsapp_enabled') then
    alter table company_settings rename column watbiz_enabled to whatsapp_enabled;
  end if;
end $$;

-- Database baru (belum pernah punya tabel Watbiz)
create table if not exists whatsapp_logs (
  id bigint primary key generated always as identity,
  sent_at timestamp with time zone default timezone('utc'::text, now()),
  phone_number text not null,
  message text,
  kind text default 'test', -- 'test' | 'reminder' | 'invoice' | 'inbound' dst.
  status text not null,
  response_detail text,
  sender_name text,
  created_at timestamp with time zone default timezone('utc'::text, now())
);
create index if not exists whatsapp_logs_sent_at_idx on whatsapp_logs(sent_at desc);
alter table whatsapp_logs disable row level security;

alter table company_settings add column if not exists whatsapp_enabled boolean default false;
alter table company_settings drop column if exists watbiz_token;
alter table company_settings add column if not exists whatsapp_inbox_cursor bigint;

notify pgrst, 'reload schema';
