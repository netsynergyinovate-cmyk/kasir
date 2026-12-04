import { useState, useEffect } from 'react';
import { BellRing, Send, Loader2, Eye, Save, CheckCircle2, XCircle, History, RefreshCw, Users, Info, Search, ListChecks } from 'lucide-react';
import { supabase } from '../lib/supabase';
import ToggleSwitch from './ToggleSwitch';
import SheetModal from './SheetModal';
import { normalizeAdminAccess } from '../utils/permissions';
import { planAdminReminders, buildAdminIsolirMessage, adminWaPhone, dueIsolirCustomers, isIsolir } from '../utils/isolirReminder';
import { cleanPhoneNumber } from '../utils/whatsappTemplates';
import { notifySaved } from '../utils/savedToast';

const fetchLogs = () => supabase.from('whatsapp_logs').select('*').eq('kind', 'admin_reminder')
  .order('sent_at', { ascending: false }).limit(50);
const isOk = (log) => String(log.status).toLowerCase() === 'success';
const fmtTime = (t) => (t ? new Date(t).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-');
const logCount = (log) => String(log.message || '').match(/\*(\d+) pelanggan ISOLIR\*/)?.[1];
const logError = (log) => {
  try { const d = JSON.parse(log.response_detail); return d?.error?.message || d?.error || d?.message || ''; } catch { return log.response_detail || ''; }
};

const INFO_TEXT = [
  'Admin menerima WA berisi daftar pelanggan miliknya (sesuai akses pelanggan admin; admin tanpa batasan menerima semua) yang ISOLIR HARI INI dan belum ada transaksi bulan ini, lengkap dengan alamat, paket, nomor HP, ODP dan titik GPS.',
  'Isolir hari ini = tanggal jatuh tempo pelanggan hari ini, atau status NOC baru berubah jadi isolir hari ini. Isolir hari Senin hanya diingatkan pada hari Senin itu; yang sudah bayar otomatis keluar dari daftar.',
  'Otomatis: bila saklar Otomatis admin aktif, dikirim tiap 3 jam (07.00, 10.00, 13.00, 16.00, 19.00 WIB) selama masih ada yang belum bayar. Jadwal bisa terlambat beberapa menit.',
  'Pelanggan yang Diingatkan: tekan Pilih Pelanggan lalu centang pelanggan mana saja (dari semua pelanggan). Hanya yang dicentang yang diingatkan, dan baru dikirim saat statusnya ISOLIR & belum bayar bulan ini.',
  'Riwayat Pengiriman: ketuk baris untuk melihat isi pesan yang dikirim.',
].join('\n\n');

// Pengaturan > Pengingat Admin (superadmin): nomor WA tiap admin, saklar pengingat otomatis tiap 3 jam
// (dijalankan .github/workflows/isolir-reminder.yml), dan kirim manual daftar pelanggan ISOLIR belum bayar.
export default function AdminIsolirReminderPanel({ customers = [], transactions = [], companyInfo = {}, session }) {
  const [admins, setAdmins] = useState([]);
  const [accessRows, setAccessRows] = useState([]);
  const [phones, setPhones] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(null); // id admin yang sedang disimpan/dikirim, atau 'all'
  const [results, setResults] = useState({});
  const [preview, setPreview] = useState(null); // { title, message }
  const [logs, setLogs] = useState([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [picked, setPicked] = useState([]); // company_settings.isolir_reminder_customers
  const [pickSupported, setPickSupported] = useState(true);
  const [showPicker, setShowPicker] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerFilter, setPickerFilter] = useState('all'); // all | picked | due

  const reloadLogs = () => {
    setLogsLoading(true);
    fetchLogs().then(({ data }) => { setLogs(data || []); setLogsLoading(false); });
  };

  useEffect(() => {
    Promise.all([
      supabase.from('admin_profiles').select('id, full_name, role, allowed_paths').order('full_name'),
      supabase.from('admin_customer_access').select('admin_id, customer_id'),
      fetchLogs(),
      supabase.from('company_settings').select('*').eq('id', 1).maybeSingle(),
    ]).then(([{ data: profiles, error }, { data: rows }, { data: logRows }, { data: settings }]) => {
      setLogs(logRows || []);
      setPicked(settings?.isolir_reminder_customers || []);
      setPickSupported(Boolean(settings) && 'isolir_reminder_customers' in settings);
      if (error) alert('Gagal memuat admin: ' + error.message);
      const list = (profiles || []).filter((a) => a.role !== 'superadmin');
      setAdmins(list);
      setAccessRows(rows || []);
      setPhones(Object.fromEntries(list.map((a) => [a.id, a.allowed_paths?.wa_phone || ''])));
      setLoading(false);
    });
  }, []);

  const plan = planAdminReminders({ admins, accessRows, customers, transactions, all: true, includedIds: pickSupported ? picked : null });
  const due = dueIsolirCustomers(customers, transactions);
  const dueIds = new Set(due.map((c) => String(c.id)));
  const pickedSet = new Set(picked.map(String));

  // Centang = pelanggan dipilih untuk diingatkan (tetap hanya dikirim saat isolir & belum bayar); disimpan langsung.
  const savePicked = async (next) => {
    const prev = picked;
    setPicked(next);
    const { error } = await supabase.from('company_settings').update({ isolir_reminder_customers: next }).eq('id', 1);
    if (error) {
      setPicked(prev);
      alert('Gagal menyimpan pilihan pelanggan: ' + error.message + '. Jalankan supabase_isolir_reminder.sql di Supabase SQL Editor.');
    } else notifySaved('Pilihan pelanggan tersimpan');
  };
  const toggleCustomer = (id) => {
    const key = String(id);
    savePicked(pickedSet.has(key) ? picked.filter((x) => String(x) !== key) : [...picked, key]);
  };
  const q = pickerQuery.trim().toLowerCase();
  const pickerList = customers
    .filter((c) => (pickerFilter === 'picked' ? pickedSet.has(String(c.id)) : pickerFilter === 'due' ? dueIds.has(String(c.id)) : true))
    .filter((c) => !q || [c.name, c.custid, c.customer_id, c.pppoe_id, c.address].some((v) => String(v || '').toLowerCase().includes(q)))
    .sort((a, b) => Number(dueIds.has(String(b.id))) - Number(dueIds.has(String(a.id))) || String(a.name || '').localeCompare(String(b.name || '')));
  const pickedDue = due.filter((c) => pickedSet.has(String(c.id))).length;

  const messageFor = ({ admin, customers: list }) => buildAdminIsolirMessage({
    adminName: admin.full_name,
    customers: list,
    companyName: companyInfo.name,
    senderName: session?.profile?.full_name || companyInfo.adminName,
  });

  // Gabung ke allowed_paths yang ada (bentuk lama berupa array dinormalkan dulu) supaya menu/izin/komisi tidak hilang.
  const saveAdmin = async (admin, patch) => {
    const raw = admin.allowed_paths;
    const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : normalizeAdminAccess(raw);
    const allowed_paths = { ...base, ...patch };
    setBusy(admin.id);
    const { error } = await supabase.from('admin_profiles').update({ allowed_paths }).eq('id', admin.id);
    setBusy(null);
    if (error) return alert('Gagal menyimpan: ' + error.message);
    setAdmins((prev) => prev.map((a) => (a.id === admin.id ? { ...a, allowed_paths } : a)));
    notifySaved();
  };

  const send = async (entry) => {
    const phone = adminWaPhone(entry.admin);
    if (!phone) return { ok: false, message: 'Nomor WA belum disimpan' };
    if (!entry.customers.length) return { ok: false, message: 'Tidak ada pelanggan isolir' };
    try {
      const response = await fetch('/api/whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
        body: JSON.stringify({ action: 'send-admin-reminder', phone, message: messageFor(entry), senderName: session?.profile?.full_name || 'Superadmin' }),
      });
      const result = await response.json().catch(() => ({}));
      return result.ok ? { ok: true, message: 'Terkirim' } : { ok: false, message: result.error || result.body?.error || `HTTP ${response.status}` };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  };

  const sendOne = async (entry) => {
    setBusy(entry.admin.id);
    const result = await send(entry);
    setResults((prev) => ({ ...prev, [entry.admin.id]: result }));
    setBusy(null);
    reloadLogs();
  };

  const adminByPhone = new Map(admins.map((a) => [adminWaPhone(a), a.full_name]).filter(([p]) => p));
  const lastLog = (admin) => logs.find((l) => cleanPhoneNumber(l.phone_number) === adminWaPhone(admin));

  const ready = plan.filter((p) => adminWaPhone(p.admin) && p.customers.length);
  const sendAll = async () => {
    if (!window.confirm(`Kirim pengingat ke ${ready.length} admin sekarang?`)) return;
    setBusy('all');
    for (const entry of ready) {
      const result = await send(entry);
      setResults((prev) => ({ ...prev, [entry.admin.id]: result }));
    }
    setBusy(null);
    reloadLogs();
  };

  return (
    <div className="space-y-2">
      <h2 className="text-xs font-black text-gray-400 uppercase tracking-[0.2em] ml-1 flex items-center gap-1.5">
        <BellRing size={14} className="text-rose-600" /> Pengingat Tagihan Isolir ke Admin
      </h2>
      <div className="flex gap-1.5">
        <button
          type="button"
          onClick={() => setPreview({ title: 'Cara Kerja Pengingat Isolir', message: INFO_TEXT })}
          className="flex items-center justify-center gap-1 bg-white border border-gray-200 hover:bg-gray-50 text-gray-700 font-bold text-xs rounded-lg px-3"
        >
          <Info size={13} /> Cara Kerja
        </button>
        <button
          type="button"
          onClick={sendAll}
          disabled={busy !== null || !ready.length}
          className="flex-1 flex items-center justify-center gap-1.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-bold text-xs rounded-lg py-2"
        >
          {busy === 'all' ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Kirim ke semua admin ({ready.length})
        </button>
      </div>

      <div className="bg-white rounded-xl border border-gray-100 p-3 flex items-center gap-2">
        <Users size={16} className="text-gray-400 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-black text-gray-700">Pelanggan yang Diingatkan</p>
          <p className="text-[10px] text-gray-500">
            {pickSupported
              ? `${picked.length} dipilih · ${pickedDue} isolir hari ini belum bayar`
              : 'Belum bisa memilih: jalankan supabase_isolir_reminder.sql. Sementara semua isolir ikut.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowPicker(true)}
          disabled={!pickSupported}
          className="shrink-0 flex items-center gap-1 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold text-xs rounded-lg px-3 py-2"
        >
          <ListChecks size={13} /> Pilih Pelanggan
        </button>
      </div>

      {showPicker && (
        <SheetModal title={`Pilih Pelanggan (${picked.length} dipilih)`} onClose={() => setShowPicker(false)}>
          <p className="text-[10px] text-gray-500 -mt-2">Hanya pelanggan yang dicentang yang diingatkan ke admin, dan hanya pada hari dia ISOLIR (jatuh tempo / mulai isolir hari ini) selama belum bayar.</p>
          <div className="relative">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              value={pickerQuery}
              onChange={(e) => setPickerQuery(e.target.value)}
              placeholder="Cari nama, ID, alamat…"
              aria-label="Cari pelanggan"
              className="w-full border border-gray-200 rounded-lg pl-8 pr-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-200"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1 text-[10px] font-bold">
            {[['all', `Semua (${customers.length})`], ['picked', `Dipilih (${picked.length})`], ['due', `Isolir hari ini (${due.length})`]].map(([key, label]) => (
              <button key={key} type="button" onClick={() => setPickerFilter(key)} className={`px-2 py-1 rounded-md ${pickerFilter === key ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>{label}</button>
            ))}
            <span className="flex-1" />
            <button type="button" onClick={() => savePicked([...new Set([...picked.map(String), ...pickerList.map((c) => String(c.id))])])} className="px-2 py-1 rounded-md bg-gray-100 text-gray-600 hover:bg-gray-200">Centang tampil</button>
            <button type="button" onClick={() => { const shown = new Set(pickerList.map((c) => String(c.id))); savePicked(picked.filter((x) => !shown.has(String(x)))); }} className="px-2 py-1 rounded-md bg-gray-100 text-gray-600 hover:bg-gray-200">Lepas tampil</button>
          </div>
          <div className="divide-y divide-gray-50 max-h-[50vh] overflow-y-auto -mx-1">
            {!pickerList.length && <p className="text-[11px] text-gray-400 text-center py-4">Tidak ada pelanggan.</p>}
            {pickerList.map((c) => {
              const key = String(c.id);
              const badge = dueIds.has(key)
                ? ['Isolir hari ini', 'bg-rose-50 text-rose-700']
                : isIsolir(c) ? ['Isolir', 'bg-amber-50 text-amber-700'] : ['Aktif', 'bg-gray-100 text-gray-500'];
              return (
                <label key={key} className="flex items-start gap-2 py-1.5 px-1 cursor-pointer hover:bg-gray-50 rounded-md">
                  <input type="checkbox" checked={pickedSet.has(key)} onChange={() => toggleCustomer(c.id)} className="mt-0.5 accent-blue-600" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[11px] font-bold text-gray-800 truncate">
                      {c.name} <span className="font-medium text-gray-400">{c.custid || c.customer_id || ''}</span>
                    </span>
                    <span className="block text-[10px] text-gray-500 truncate">{c.address || 'Alamat belum diisi'}{c.lat && c.lng ? ' · 📍GPS' : ''}</span>
                  </span>
                  <span className={`shrink-0 text-[9px] font-bold px-1.5 py-0.5 rounded ${badge[1]}`}>{badge[0]}</span>
                </label>
              );
            })}
          </div>
        </SheetModal>
      )}

      {loading && <div className="flex justify-center py-6"><Loader2 size={18} className="animate-spin text-gray-400" /></div>}
      {!loading && !admins.length && <p className="text-xs text-gray-400 text-center py-6">Belum ada akun admin.</p>}

      <div className="grid gap-2 web:grid-cols-2">
        {plan.map((entry) => {
          const { admin, customers: list } = entry;
          const saved = admin.allowed_paths?.wa_phone || '';
          const draft = phones[admin.id] ?? '';
          const result = results[admin.id];
          const last = lastLog(admin);
          return (
            <div key={admin.id} className="bg-white rounded-xl border border-gray-100 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-bold text-sm text-gray-900 truncate">{admin.full_name || 'Admin'}</p>
                  <p className={`text-[11px] font-semibold ${list.length ? 'text-rose-600' : 'text-emerald-600'}`}>
                    {list.length ? `${list.length} pelanggan isolir hari ini belum bayar` : 'Tidak ada isolir hari ini'}
                  </p>
                </div>
                <label className="flex items-center gap-1.5 text-[11px] font-semibold text-gray-500 shrink-0">
                  Otomatis
                  <ToggleSwitch
                    checked={Boolean(admin.allowed_paths?.isolir_reminder)}
                    disabled={busy !== null || !saved}
                    onChange={(on) => saveAdmin(admin, { isolir_reminder: on })}
                    label={`Pengingat otomatis ${admin.full_name}`}
                  />
                </label>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="tel"
                  inputMode="tel"
                  value={draft}
                  onChange={(e) => setPhones((prev) => ({ ...prev, [admin.id]: e.target.value }))}
                  placeholder="No. WA admin, mis. 0812xxxx"
                  aria-label={`Nomor WA ${admin.full_name}`}
                  className="flex-1 min-w-0 border border-gray-200 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-200"
                />
                {draft.trim() !== saved && (
                  <button
                    type="button"
                    onClick={() => saveAdmin(admin, { wa_phone: draft.trim(), ...(draft.trim() ? {} : { isolir_reminder: false }) })}
                    disabled={busy !== null}
                    className="flex items-center gap-1 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold text-xs rounded-lg px-2.5"
                  >
                    {busy === admin.id ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />} Simpan
                  </button>
                )}
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => setPreview({ title: `Pesan untuk ${admin.full_name || 'Admin'}`, message: messageFor(entry) })}
                  disabled={!list.length}
                  className="flex-1 flex items-center justify-center gap-1 border border-gray-200 hover:bg-gray-50 disabled:opacity-50 text-gray-700 font-bold text-xs rounded-lg py-1.5"
                >
                  <Eye size={12} /> Lihat Pesan
                </button>
                <button
                  type="button"
                  onClick={() => sendOne(entry)}
                  disabled={busy !== null || !saved || !list.length}
                  className="flex-1 flex items-center justify-center gap-1 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-xs rounded-lg py-1.5"
                >
                  {busy === admin.id ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />} Kirim Sekarang
                </button>
              </div>
              {last && (
                <p className="text-[10px] text-gray-500">
                  Terakhir dikirim {fmtTime(last.sent_at || last.created_at)} ·{' '}
                  <span className={isOk(last) ? 'text-emerald-600 font-semibold' : 'text-red-600 font-semibold'}>{isOk(last) ? 'berhasil' : 'gagal'}</span>
                  {last.sender_name ? ` · ${last.sender_name}` : ''}
                </p>
              )}
              {!saved && <p className="text-[10px] text-amber-600">Simpan nomor WA dulu untuk mengirim / mengaktifkan otomatis.</p>}
              {result && (
                <p className={`text-[11px] font-semibold flex items-center gap-1 ${result.ok ? 'text-emerald-600' : 'text-red-600'}`}>
                  {result.ok ? <CheckCircle2 size={12} /> : <XCircle size={12} />} {result.message}
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div className="bg-white rounded-xl border border-gray-100 p-3 space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-black text-gray-700 flex items-center gap-1.5">
            <History size={13} className="text-gray-400" /> Riwayat Pengiriman
            <span className="font-semibold text-gray-400">
              ({logs.filter(isOk).length} berhasil · {logs.filter((l) => !isOk(l)).length} gagal)
            </span>
          </h3>
          <button type="button" onClick={reloadLogs} disabled={logsLoading} aria-label="Muat ulang riwayat" className="p-1 rounded-md text-gray-400 hover:bg-gray-100 disabled:opacity-50">
            <RefreshCw size={13} className={logsLoading ? 'animate-spin' : ''} />
          </button>
        </div>
        {!logs.length && <p className="text-[11px] text-gray-400 text-center py-3">Belum ada pengiriman.</p>}
        <div className="divide-y divide-gray-50 max-h-80 web:max-h-[24rem] overflow-y-auto">
          {logs.map((log) => {
            const name = adminByPhone.get(cleanPhoneNumber(log.phone_number));
            const count = logCount(log);
            const err = !isOk(log) && logError(log);
            return (
              <button
                key={log.id}
                type="button"
                onClick={() => setPreview({ title: `${name || log.phone_number} · ${fmtTime(log.sent_at || log.created_at)}`, message: log.message })}
                className="w-full text-left py-1.5 flex items-start gap-2 hover:bg-gray-50 rounded-md px-1"
              >
                {isOk(log) ? <CheckCircle2 size={13} className="text-emerald-500 mt-0.5 shrink-0" /> : <XCircle size={13} className="text-red-500 mt-0.5 shrink-0" />}
                <span className="min-w-0 flex-1">
                  <span className="block text-[11px] font-bold text-gray-800 truncate">
                    {name || 'Nomor lain'} <span className="font-medium text-gray-400">{log.phone_number}</span>
                  </span>
                  <span className="block text-[10px] text-gray-500 truncate">
                    {fmtTime(log.sent_at || log.created_at)}{count ? ` · ${count} pelanggan` : ''}{log.sender_name ? ` · ${log.sender_name}` : ''}
                  </span>
                  {err && <span className="block text-[10px] text-red-600 truncate">{String(err)}</span>}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {preview && (
        <SheetModal title={preview.title} onClose={() => setPreview(null)}>
          <pre className="whitespace-pre-wrap break-words text-xs text-gray-800 bg-gray-50 rounded-lg p-3 max-h-[60vh] overflow-y-auto font-sans">{preview.message}</pre>
        </SheetModal>
      )}
    </div>
  );
}
