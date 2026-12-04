import { useEffect, useRef, useState } from 'react';
import { UploadCloud, Loader2, CheckCircle2, AlertCircle, History } from 'lucide-react';
import SheetModal from './SheetModal';
import { supabase } from '../lib/supabase';
import { notifySaved } from '../utils/savedToast';
import { groupPendingLogs } from '../utils/customerEditLog';

const BATCH = 5; // sama dengan batas server (api/runsnet/customer.js update-customers)
const FIELD_LABEL = { name: 'Nama', phone: 'No HP', titik: 'Titik' };
const fmtTime = (iso) => new Date(iso).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

// Push Kasir -> Runsnet: hanya pelanggan yang nama/no HP/titiknya diedit di Kasir dan belum terkirim
// (customer_edit_logs.pushed_at kosong). Nilai yang dikirim = data pelanggan terbaru di Kasir; paket/harga tidak.
// Berhenti di error pertama supaya kesalahan tidak menjalar.
export default function RunsnetPushModal({ customers, session, onClose }) {
  const [pending, setPending] = useState(null); // null = memuat
  const [history, setHistory] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [state, setState] = useState('idle'); // idle | running | done | stopped
  const [done, setDone] = useState(0);
  const [results, setResults] = useState({});
  const cancelRef = useRef(false);

  const load = async () => {
    const [p, h] = await Promise.all([
      supabase.from('customer_edit_logs').select('*').is('pushed_at', null).order('created_at'),
      supabase.from('customer_edit_logs').select('*').not('pushed_at', 'is', null).order('pushed_at', { ascending: false }).limit(20),
    ]);
    if (p.error) { setLoadError(p.error.message); setPending([]); return; }
    setPending(groupPendingLogs(p.data || []));
    setHistory(h.data || []);
  };
  // eslint-disable-next-line react-hooks/set-state-in-effect -- muat log sekali saat dibuka
  useEffect(() => { load(); }, []);

  const byId = new Map(customers.map((c) => [String(c.id), c]));
  const targets = (pending || []).filter((g) => g.custid);

  const markPushed = async (group, message) => {
    await supabase.from('customer_edit_logs').update({ pushed_at: new Date().toISOString(), push_message: message || null }).in('id', group.ids);
  };

  const run = async () => {
    cancelRef.current = false;
    setState('running');
    setDone(0);
    setResults({});
    for (let i = 0; i < targets.length; i += BATCH) {
      if (cancelRef.current) break;
      const groups = targets.slice(i, i + BATCH);
      const batch = groups.map((g) => {
        const c = byId.get(String(g.customer_id)) || {};
        return { custid: g.custid, name: c.name ?? g.name, phone: c.phone, lat: c.lat, lng: c.lng };
      });
      let body;
      try {
        const res = await fetch('/api/runsnet/customer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
          body: JSON.stringify({ action: 'update-customers', customers: batch }),
        });
        body = await res.json().catch(() => ({}));
        if (!res.ok) body = { stopped: true, results: [{ custid: batch[0].custid, status: 'error', message: body.error || `HTTP ${res.status}` }] };
      } catch (err) {
        body = { stopped: true, results: [{ custid: batch[0].custid, status: 'error', message: err.message }] };
      }
      for (const r of body.results || []) {
        const group = groups.find((g) => g.custid === r.custid);
        if (group && (r.status === 'updated' || r.status === 'unchanged')) await markPushed(group, r.message);
        setResults((prev) => ({ ...prev, [r.custid]: r }));
      }
      setDone(Math.min(i + BATCH, targets.length));
      if (body.stopped) { setState('stopped'); return; }
    }
    setState(cancelRef.current ? 'stopped' : 'done');
    if (!cancelRef.current) notifySaved('Push ke Runsnet selesai');
    load();
  };

  const count = (status) => Object.values(results).filter((r) => r.status === status).length;
  const busy = state === 'running';

  return (
    <SheetModal title="Push Editan ke Runsnet" onClose={busy ? () => {} : onClose}>
      <p className="text-xs text-gray-600">
        Hanya pelanggan yang <b>nama, no HP atau titiknya diedit di Kasir</b> dan belum terkirim. Paket &amp; harga di Runsnet tidak diubah.
      </p>

      {loadError && <p className="text-xs text-red-600">Log belum bisa dibaca: {loadError}. Jalankan supabase_customer_edit_logs.sql di Supabase SQL Editor.</p>}
      {pending === null && <p className="text-xs text-gray-400 flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> Memuat log editan…</p>}
      {pending?.length === 0 && !loadError && <p className="text-xs text-gray-500 bg-gray-50 rounded-lg p-3 text-center">Tidak ada editan yang menunggu dikirim.</p>}

      {pending?.length > 0 && (
        <ul className="max-h-64 overflow-y-auto space-y-1.5">
          {pending.map((g) => {
            const r = results[g.custid];
            const tone = !g.custid ? 'bg-gray-50 text-gray-400' : r?.status === 'error' ? 'bg-red-50' : r?.status === 'updated' || r?.status === 'unchanged' ? 'bg-emerald-50' : 'bg-orange-50/60';
            return (
              <li key={g.customer_id} className={`rounded-lg p-2 text-[11px] ${tone}`}>
                <p className="font-bold text-gray-800">{g.name || g.customer_id} <span className="font-mono font-normal text-gray-500">{g.custid || 'tanpa ID, dilewati'}</span></p>
                {Object.entries(g.changes).map(([field, ch]) => (
                  <p key={field} className="text-gray-600">{FIELD_LABEL[field] || field}: <span className="line-through">{ch.from || '-'}</span> → <b>{ch.to || '-'}</b></p>
                ))}
                <p className="text-[10px] text-gray-400">{g.editors.join(', ') || '-'} · {fmtTime(g.last)}</p>
                {r && <p className={`text-[10px] font-bold ${r.status === 'error' ? 'text-red-600' : r.status === 'not_found' ? 'text-amber-600' : 'text-emerald-700'}`}>{r.status === 'unchanged' ? 'Runsnet sudah sama' : r.message}</p>}
              </li>
            );
          })}
        </ul>
      )}

      {state !== 'idle' && (
        <p className="text-[11px] text-gray-500">
          {done}/{targets.length} dicek · {count('updated')} diperbarui · {count('unchanged')} sudah sama · {count('not_found')} tidak ada di Runsnet
        </p>
      )}
      {state === 'stopped' && <p className="text-xs text-red-600 flex items-start gap-1"><AlertCircle size={14} className="shrink-0 mt-0.5" /> Dihentikan. Periksa pesan di atas sebelum push lagi.</p>}
      {state === 'done' && <p className="text-xs text-emerald-700 flex items-center gap-1"><CheckCircle2 size={14} /> Selesai.</p>}

      {busy ? (
        <button type="button" onClick={() => { cancelRef.current = true; }} className="w-full py-3 rounded-xl border border-gray-200 text-sm font-bold text-gray-700 flex items-center justify-center gap-2">
          <Loader2 size={16} className="animate-spin" /> Memproses… (Hentikan)
        </button>
      ) : (
        <button type="button" onClick={run} disabled={!targets.length} className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50">
          <UploadCloud size={16} /> Push {targets.length} Pelanggan ke Runsnet
        </button>
      )}

      {history.length > 0 && (
        <details className="text-[11px]">
          <summary className="cursor-pointer font-bold text-gray-500 flex items-center gap-1"><History size={12} /> Riwayat terkirim ({history.length} terakhir)</summary>
          <ul className="mt-2 space-y-1 max-h-48 overflow-y-auto">
            {history.map((h) => (
              <li key={h.id} className="bg-gray-50 rounded-lg p-2 text-gray-600">
                <b>{h.customer_name || h.customer_id}</b> {h.custid && <span className="font-mono text-gray-400">{h.custid}</span>}
                <span className="block text-[10px] text-gray-400">{h.edited_by || '-'} · diedit {fmtTime(h.created_at)} · terkirim {fmtTime(h.pushed_at)}</span>
                {h.push_message && <span className="block text-[10px]">{h.push_message}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </SheetModal>
  );
}
