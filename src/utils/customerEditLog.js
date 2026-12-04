// Log editan pelanggan di Kasir (tabel customer_edit_logs, supabase_customer_edit_logs.sql) untuk tombol
// "Push Runsnet": hanya nama, no HP & titik yang dicatat karena hanya itu yang ditulis ke Runsnet.

const text = (v) => String(v ?? '').trim();
const point = (c) => (c?.lat != null && c?.lng != null && c.lat !== '' && c.lng !== '' ? `${Number(c.lat).toFixed(6)}, ${Number(c.lng).toFixed(6)}` : '');

// Perubahan nama/no HP/titik antara data lama & baru; null = tidak ada yang berubah. Kolom yang tidak ikut
// disimpan (tidak ada di `after`) dianggap tetap.
export function buildEditChanges(before, after) {
  const changes = {};
  if ('name' in after && text(after.name) !== text(before?.name)) changes.name = { from: text(before?.name), to: text(after.name) };
  if ('phone' in after && text(after.phone) !== text(before?.phone)) changes.phone = { from: text(before?.phone), to: text(after.phone) };
  if ('lat' in after && point(after) !== point(before)) changes.titik = { from: point(before), to: point(after) };
  return Object.keys(changes).length ? changes : null;
}

// Log belum terkirim digabung per pelanggan (urut waktu): perubahan pertama "from" -> perubahan terakhir "to".
export function groupPendingLogs(logs) {
  const byCustomer = new Map();
  for (const log of [...logs].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) {
    const entry = byCustomer.get(log.customer_id) || { customer_id: log.customer_id, custid: log.custid, name: log.customer_name, changes: {}, editors: new Set(), last: log.created_at, ids: [] };
    for (const [field, change] of Object.entries(log.changes || {})) {
      entry.changes[field] = { from: entry.changes[field]?.from ?? change.from, to: change.to };
    }
    if (log.edited_by) entry.editors.add(log.edited_by);
    entry.custid = log.custid || entry.custid;
    entry.name = log.customer_name || entry.name;
    entry.last = log.created_at;
    entry.ids.push(log.id);
    byCustomer.set(log.customer_id, entry);
  }
  return [...byCustomer.values()].map((e) => ({ ...e, editors: [...e.editors] }));
}
