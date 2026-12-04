-- Log editan nama / no HP / titik pelanggan di Kasir. Tombol "Push Runsnet" (halaman Pelanggan) hanya mengirim
-- pelanggan yang punya log belum terkirim (pushed_at kosong), lalu menandainya terkirim.
create table if not exists customer_edit_logs (
  id bigint generated always as identity primary key,
  customer_id text not null,
  custid text,
  customer_name text,
  changes jsonb not null,           -- { "name": {"from": "...", "to": "..."}, "phone": ..., "titik": ... }
  edited_by text,
  created_at timestamptz not null default now(),
  pushed_at timestamptz,
  push_message text
);
create index if not exists customer_edit_logs_pending on customer_edit_logs (customer_id) where pushed_at is null;

alter table customer_edit_logs enable row level security;

drop policy if exists "edit logs select staff" on customer_edit_logs;
create policy "edit logs select staff" on customer_edit_logs for select to authenticated
using (current_user_has_profile());

drop policy if exists "edit logs insert staff" on customer_edit_logs;
create policy "edit logs insert staff" on customer_edit_logs for insert to authenticated
with check (current_user_has_profile());

drop policy if exists "edit logs update staff" on customer_edit_logs;
create policy "edit logs update staff" on customer_edit_logs for update to authenticated
using (current_user_has_profile()) with check (current_user_has_profile());
