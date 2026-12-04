import { useRef, useState } from 'react';
import { DownloadCloud, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import SheetModal from './SheetModal';
import { notifySaved } from '../utils/savedToast';

const BATCH = 5; // sama dengan batas server (api/runsnet/customer.js pull-details)
const FIELDS = { pppoe_id: 'PPPoE', phone: 'HP', address: 'alamat', lat: 'titik', price: 'harga', due_date: 'jatuh tempo' };
const missingOf = (c) => Object.keys(FIELDS).filter((k) => c[k] == null || String(c[k]).trim() === '').map((k) => FIELDS[k]);

// Lengkapi data pelanggan Kasir (PPPoE, HP, alamat, titik, harga, jatuh tempo) dari form Edit Runsnet.
// Hanya mengisi kolom yang masih kosong di Kasir; tidak menulis apa pun ke Runsnet.
export default function RunsnetPullModal({ customers, session, onClose, onDone }) {
  const [state, setState] = useState('idle'); // idle | running | done | stopped
  const [done, setDone] = useState(0);
  const [results, setResults] = useState({});
  const cancelRef = useRef(false);
  const [targets] = useState(() => customers.filter((c) => c.custid && missingOf(c).length));

  const run = async () => {
    cancelRef.current = false;
    setState('running');
    setDone(0);
    setResults({});
    for (let i = 0; i < targets.length; i += BATCH) {
      if (cancelRef.current) break;
      const custids = targets.slice(i, i + BATCH).map((c) => c.custid);
      let body;
      try {
        const res = await fetch('/api/runsnet/customer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
          body: JSON.stringify({ action: 'pull-details', custids }),
        });
        body = await res.json().catch(() => ({}));
        if (!res.ok) body = { stopped: true, results: [{ custid: custids[0], status: 'error', message: body.error || `HTTP ${res.status}` }] };
      } catch (err) {
        body = { stopped: true, results: [{ custid: custids[0], status: 'error', message: err.message }] };
      }
      setResults((prev) => ({ ...prev, ...Object.fromEntries((body.results || []).map((r) => [r.custid, r])) }));
      setDone(Math.min(i + BATCH, targets.length));
      if (body.stopped) { setState('stopped'); onDone?.(); return; }
    }
    setState(cancelRef.current ? 'stopped' : 'done');
    if (!cancelRef.current) notifySaved('Data pelanggan dilengkapi dari Runsnet');
    onDone?.();
  };

  const filled = Object.values(results).filter((r) => r.status === 'filled').length;
  const busy = state === 'running';

  return (
    <SheetModal title="Lengkapi Data dari Runsnet" onClose={busy ? () => {} : onClose}>
      <p className="text-xs text-gray-600">
        Mengisi <b>PPPoE, no HP, alamat, titik, harga &amp; jatuh tempo</b> yang masih kosong di Kasir dari data Runsnet. Isian Kasir tidak ditimpa, Runsnet tidak diubah.
      </p>
      {targets.length === 0 && <p className="text-xs text-gray-500 bg-gray-50 rounded-lg p-3 text-center">Semua pelanggan ber-ID sudah lengkap.</p>}
      {targets.length > 0 && (
        <ul className="max-h-64 overflow-y-auto space-y-1">
          {targets.map((c) => {
            const r = results[c.custid];
            return (
              <li key={c.id} className={`rounded-lg p-2 text-[11px] ${r?.status === 'error' ? 'bg-red-50' : r?.status === 'filled' ? 'bg-emerald-50' : 'bg-gray-50'}`}>
                <b>{c.name}</b> <span className="font-mono text-gray-400">{c.custid}</span>
                <span className="block text-[10px] text-gray-500">{r ? r.message : `Kosong: ${missingOf(c).join(', ')}`}</span>
              </li>
            );
          })}
        </ul>
      )}
      {state !== 'idle' && <p className="text-[11px] text-gray-500">{done}/{targets.length} dicek · {filled} dilengkapi</p>}
      {state === 'stopped' && <p className="text-xs text-red-600 flex items-start gap-1"><AlertCircle size={14} className="shrink-0 mt-0.5" /> Dihentikan. Periksa pesan di atas.</p>}
      {state === 'done' && <p className="text-xs text-emerald-700 flex items-center gap-1"><CheckCircle2 size={14} /> Selesai.</p>}
      {busy ? (
        <button type="button" onClick={() => { cancelRef.current = true; }} className="w-full py-3 rounded-xl border border-gray-200 text-sm font-bold text-gray-700 flex items-center justify-center gap-2">
          <Loader2 size={16} className="animate-spin" /> Memproses… (Hentikan)
        </button>
      ) : (
        <button type="button" onClick={run} disabled={!targets.length || state === 'done'} className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50">
          <DownloadCloud size={16} /> Lengkapi {targets.length} Pelanggan
        </button>
      )}
    </SheetModal>
  );
}
