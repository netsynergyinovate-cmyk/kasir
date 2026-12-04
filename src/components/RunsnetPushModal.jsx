import { useRef, useState } from 'react';
import { UploadCloud, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import SheetModal from './SheetModal';
import { notifySaved } from '../utils/savedToast';

const BATCH = 5; // sama dengan batas server (api/runsnet/customer.js update-customers)

// Push massal Kasir -> Runsnet: nama, no HP & titik semua pelanggan ber-ID ditulis ke Runsnet (paket/harga tidak).
// Pelanggan yang datanya sudah sama dilewati server; berhenti di error pertama supaya tidak menjalar.
export default function RunsnetPushModal({ customers, session, onClose }) {
  const targets = customers.filter((c) => c.custid || c.customer_id);
  const [state, setState] = useState('idle'); // idle | running | done | stopped
  const [done, setDone] = useState(0);
  const [results, setResults] = useState([]);
  const cancelRef = useRef(false);

  const run = async () => {
    cancelRef.current = false;
    setState('running');
    setDone(0);
    setResults([]);
    for (let i = 0; i < targets.length; i += BATCH) {
      if (cancelRef.current) { setState('stopped'); return; }
      const batch = targets.slice(i, i + BATCH).map((c) => ({ custid: c.custid || c.customer_id, name: c.name, phone: c.phone, lat: c.lat, lng: c.lng }));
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
      const names = new Map(targets.map((c) => [String(c.custid || c.customer_id), c.name]));
      setResults((prev) => [...prev, ...(body.results || []).map((r) => ({ ...r, name: names.get(String(r.custid)) }))]);
      setDone(Math.min(i + BATCH, targets.length));
      if (body.stopped) { setState('stopped'); return; }
    }
    setState('done');
    notifySaved('Push ke Runsnet selesai');
  };

  const count = (status) => results.filter((r) => r.status === status).length;
  const shown = results.filter((r) => r.status !== 'unchanged');

  return (
    <SheetModal title="Push Data ke Runsnet" onClose={state === 'running' ? () => {} : onClose}>
      <p className="text-xs text-gray-600">
        Nama, no HP &amp; titik koordinat <b>{targets.length}</b> pelanggan Kasir (yang punya ID Pelanggan) ditulis ke Runsnet.
        Paket, harga &amp; data lain di Runsnet tidak diubah. Data yang sudah sama dilewati. Proses berhenti di error pertama.
      </p>

      {state !== 'idle' && (
        <div className="space-y-1">
          <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
            <div className="h-full bg-orange-500 transition-all" style={{ width: `${targets.length ? (done / targets.length) * 100 : 0}%` }} />
          </div>
          <p className="text-[11px] text-gray-500">
            {done}/{targets.length} dicek · {count('updated')} diperbarui · {count('unchanged')} sudah sama · {count('not_found')} tidak ada di Runsnet
          </p>
        </div>
      )}

      {shown.length > 0 && (
        <ul className="max-h-60 overflow-y-auto space-y-1 text-[11px]">
          {shown.map((r) => (
            <li key={r.custid} className={`rounded-lg p-2 ${r.status === 'error' ? 'bg-red-50 text-red-700' : r.status === 'updated' ? 'bg-emerald-50 text-emerald-800' : 'bg-gray-50 text-gray-600'}`}>
              <b>{r.name || r.custid}</b> ({r.custid}): {r.message}
            </li>
          ))}
        </ul>
      )}

      {state === 'stopped' && (
        <p className="text-xs text-red-600 flex items-start gap-1"><AlertCircle size={14} className="shrink-0 mt-0.5" /> Dihentikan. Periksa pesan di atas sebelum push lagi.</p>
      )}
      {state === 'done' && (
        <p className="text-xs text-emerald-700 flex items-center gap-1"><CheckCircle2 size={14} /> Selesai.</p>
      )}

      {state === 'running' ? (
        <button type="button" onClick={() => { cancelRef.current = true; }} className="w-full py-3 rounded-xl border border-gray-200 text-sm font-bold text-gray-700 flex items-center justify-center gap-2">
          <Loader2 size={16} className="animate-spin" /> Memproses… (Hentikan)
        </button>
      ) : (
        <button type="button" onClick={run} disabled={!targets.length} className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50">
          <UploadCloud size={16} /> {state === 'idle' ? `Push ${targets.length} Pelanggan ke Runsnet` : 'Push Lagi'}
        </button>
      )}
    </SheetModal>
  );
}
