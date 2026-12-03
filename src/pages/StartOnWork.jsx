import { useState, useEffect, useMemo, useRef, useCallback, lazy, Suspense } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { Navigation, MapPin, Flag, LocateFixed, Lock, Clock, Wallet } from 'lucide-react';
import RouteMap from '../components/RouteMap';

// MapLibre besar; hanya dimuat saat admin memakai tampilan 3D.
const NavMap3D = lazy(() => import('../components/NavMap3D'));
import { supabase } from '../lib/supabase';
import { customerVisitStatus, nextSevenDays, buildVisitPayload, formatShortDate, isPaidThisMonth } from '../utils/visits';
import { fetchRoadRoute } from '../utils/routing';
import { distanceMeters, formatDistance, formatDuration, googleMapsNavUrl, snapToRoute } from '../utils/geo';
import { locationAdvice } from '../utils/location';
import { toInputValue } from '../utils/dashboardStats';
import { readWork, writeWork, pickNextTarget, hasArrived, workEarnings, WORK_EVENT_LABELS, ARRIVE_METERS } from '../utils/startOnWork';
import { formatRupiah } from '../utils/format';

const PENDING_KEYS = ['belum_dikunjungi', 'perlu_didatangi'];
const timeOf = (iso) => new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });

// Pilihan laporan kunjungan. "Ada di rumah" = bayar sekarang -> dialihkan ke Transaksi (hak work.pay_direct).
const ReportForm = ({ canPayDirect, onReport, submitLabel = 'Kirim Laporan' }) => {
  const days = nextSevenDays(new Date());
  const [outcome, setOutcome] = useState(null);
  const [date, setDate] = useState(days[0].value);
  const [saving, setSaving] = useState(false);

  const options = [
    ...(canPayDirect ? [['bayar_langsung', 'Ada di rumah']] : []),
    ['uang_belum_ada', 'Ada di rumah, bayar nanti'],
    ['tidak_ada_di_rumah', 'Tidak ada di rumah'],
  ];

  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    await onReport(outcome, { availableOn: date });
    setSaving(false);
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="space-y-2">
        {options.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={outcome === value}
            onClick={() => setOutcome(value)}
            className={`w-full py-3 rounded-xl text-sm font-semibold border ${outcome === value ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-gray-200 text-gray-700'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {outcome === 'uang_belum_ada' && (
        <div>
          <p className="text-[11px] font-semibold text-gray-500 mb-1">Bayarnya kapan?</p>
          <div className="grid grid-cols-4 gap-1.5">
            {days.map((day) => (
              <button
                key={day.value}
                type="button"
                onClick={() => setDate(day.value)}
                className={`py-2 rounded-xl text-[11px] font-semibold border ${date === day.value ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-gray-50 text-gray-700 border-gray-200'}`}
              >
                {day.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <button type="submit" disabled={saving || !outcome} className="w-full bg-gray-900 text-white font-semibold py-3 rounded-xl disabled:opacity-40">
        {saving ? 'Mengirim...' : outcome === 'bayar_langsung' ? 'Lanjut ke Transaksi' : submitLabel}
      </button>
    </form>
  );
};

// Laporan wajib saat GPS mendeteksi admin tiba. Sebelum terkirim, Transaksi dikunci (App.jsx).
const ArrivalSheet = ({ customer, canPayDirect, onReport }) => (
  <div className="fixed inset-0 z-50 bg-gray-900/60 backdrop-blur-sm flex items-end justify-center p-4 animate-backdrop">
    <div className="w-full max-w-sm bg-white rounded-2xl shadow-xl p-5 space-y-4 animate-sheet-up">
      <div>
        <p className="text-xs font-semibold text-emerald-600 flex items-center gap-1"><MapPin size={13} /> Anda sudah sampai</p>
        <h3 className="text-lg font-bold text-gray-900 leading-tight">{customer.name}</h3>
        <p className="text-[11px] text-gray-500 flex items-center gap-1 mt-0.5"><Lock size={11} /> Pembayaran lain dikunci sampai laporan ini dikirim.</p>
      </div>
      <ReportForm canPayDirect={canPayDirect} onReport={onReport} />
    </div>
  </div>
);

// Start On Work: penunjuk arah. Sesi dimulai dari tombol "Mari Mulai" di Beranda (StartWorkCard), lalu rute otomatis dari posisinya ke rumah pelanggan berikutnya,
// tiba (radius ARRIVE_METERS) -> wajib lapor, lalu otomatis menuju rumah berikutnya. Semua langkah dicatat
// di work_logs. Superadmin hanya memantau log semua admin.
const StartOnWork = ({
  session, customers = [], transactions = [], visits = [], position = null, routeOrigin = null,
  locationStatus = 'off', onRetryLocation, onAddVisit, canPayDirect = false, adminFee = 10000,
}) => {
  const navigate = useNavigate();
  const userId = session?.user?.id;
  const isSuper = session?.profile?.role === 'superadmin';
  const adminName = session?.profile?.full_name || null;

  const [work, setWork] = useState(() => readWork(userId));
  const [summary, setSummary] = useState(null); // ringkasan pendapatan setelah Selesai Kerja
  const updateWork = useCallback((next) => { writeWork(next); setWork(next); }, []);

  const [logDate, setLogDate] = useState(() => toInputValue(new Date()));
  const [logs, setLogs] = useState([]);
  const [logAdmin, setLogAdmin] = useState(''); // filter superadmin: '' = semua admin
  const [logError, setLogError] = useState('');

  const [mapMode, setMapModeState] = useState(() => localStorage.getItem('work_map_mode') || '3d');
  const setMapMode = (mode) => { localStorage.setItem('work_map_mode', mode); setMapModeState(mode); };
  const positionRef = useRef(position);
  useEffect(() => { positionRef.current = position; }, [position]);

  const loadLogs = useCallback(async () => {
    const from = new Date(`${logDate}T00:00:00`);
    const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
    const { data, error } = await supabase
      .from('work_logs')
      .select('*')
      .gte('created_at', from.toISOString())
      .lt('created_at', to.toISOString())
      .order('created_at', { ascending: false })
      .limit(300);
    if (error) setLogError(error.message);
    else { setLogError(''); setLogs(data || []); }
  }, [logDate]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch log, setState setelah await
  useEffect(() => { loadLogs(); }, [loadLogs]);

  const logEvent = useCallback(async (event, sessionId, customer = null, note = null) => {
    const pos = positionRef.current;
    const { data, error } = await supabase.from('work_logs').insert({
      session_id: sessionId,
      admin_name: adminName,
      customer_id: customer?.id || null,
      customer_name: customer?.name || null,
      event,
      note,
      lat: pos?.lat ?? null,
      lng: pos?.lng ?? null,
    }).select().single();
    if (error) { setLogError(error.message); return; }
    if (logDate === toInputValue(new Date())) setLogs((prev) => [data, ...prev]);
  }, [adminName, logDate]);

  // Rumah yang masih perlu didatangi: rute superadmin dulu (urut), sisanya (tanpa rute) dipilih terdekat.
  const { routeStops, otherStops, pendingIds } = useMemo(() => {
    const pending = customers.filter((customer) =>
      customer.status !== 'terminate' && PENDING_KEYS.includes(customerVisitStatus(customer, visits, transactions).key));
    const inRoute = (customer) => customer.route_order !== null && customer.route_order !== undefined;
    return {
      routeStops: pending.filter(inRoute).sort((a, b) => a.route_order - b.route_order),
      otherStops: pending.filter((customer) => !inRoute(customer)),
      pendingIds: new Set(pending.map((customer) => customer.id)),
    };
  }, [customers, visits, transactions]);

  const target = work?.targetId ? customers.find((customer) => customer.id === work.targetId) || null : null;
  const arrivedCustomer = work?.arrivedId ? customers.find((customer) => customer.id === work.arrivedId) || null : null;

  // Transisi otomatis yang dipicu GPS & data (sistem luar): pilih tujuan + log "berangkat", tiba + log "tiba",
  // atau lepas tujuan yang basi. stepRef mencegah log ganda saat effect terpanggil ulang.
  const stepRef = useRef('');
  useEffect(() => {
    if (!work || customers.length === 0) return;
    let next = null;
    let log = null;
    if (work.arrivedId) {
      // Pelanggan yang sedang dilapori sudah dihapus: lepas kunci supaya admin tidak tertahan.
      if (!customers.some((customer) => customer.id === work.arrivedId)) next = { ...work, arrivedId: null, targetId: null };
    } else if (work.targetId) {
      if (!pendingIds.has(work.targetId)) next = { ...work, targetId: null }; // sudah dibayar/dilapori admin lain
      else if (hasArrived(position, target)) { next = { ...work, arrivedId: target.id }; log = ['tiba', target]; }
    } else {
      const stop = pickNextTarget({ routeStops, otherStops, position, doneIds: work.doneIds });
      if (stop) { next = { ...work, targetId: stop.id }; log = ['berangkat', stop]; }
    }
    if (!next) return;
    const key = `${work.sessionId}:${next.targetId}:${next.arrivedId}:${next.doneIds.length}`;
    if (stepRef.current === key) return;
    stepRef.current = key;
    updateWork(next);
    if (log) logEvent(log[0], work.sessionId, log[1]);
  }, [work, customers, pendingIds, routeStops, otherStops, position, target, updateWork, logEvent]);

  // Jalur jalan dari posisi admin ke tujuan; dihitung ulang hanya saat admin bergeser > 150 m (routeOrigin).
  const [road, setRoad] = useState({ key: '', data: null });
  const routeKey = routeOrigin && target ? `${routeOrigin.lat},${routeOrigin.lng}>${target.id}` : '';
  useEffect(() => {
    if (!routeKey) return undefined;
    let cancelled = false;
    fetchRoadRoute([routeOrigin, { lat: target.lat, lng: target.lng }]).then((data) => {
      if (!cancelled) setRoad({ key: routeKey, data });
    });
    return () => { cancelled = true; };
    // routeKey mewakili routeOrigin + target.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);
  const roadRoute = road.key === routeKey ? road.data : null;

  const finish = async () => {
    if (!window.confirm('Selesai kerja lapangan hari ini?')) return;
    const earned = workEarnings({ transactions, startedAt: work.startedAt, adminId: userId, adminName, fee: adminFee, noCommission: Boolean(session?.profile?.allowed_paths?.no_commission) });
    await logEvent('selesai', work.sessionId, null,
      `${work.doneIds.length} rumah ditangani · Pendapatan kotor ${formatRupiah(earned.gross)} · Komisi ${formatRupiah(earned.commission)}`);
    updateWork(null);
    setSummary({ ...earned, startedAt: work.startedAt });
  };

  // customer: rumah yang dilapori (otomatis saat tiba, atau manual dari kartu tujuan bila GPS error).
  const report = async (customer, outcome, { availableOn }, manual = false) => {
    if (outcome !== 'bayar_langsung') {
      const ok = await onAddVisit(buildVisitPayload(customer.id, outcome, availableOn));
      if (!ok) return;
    }
    const note = [manual ? 'Lapor manual (GPS tidak mendeteksi tiba)' : null, outcome === 'uang_belum_ada' ? `Janji bayar ${formatShortDate(availableOn)}` : null];
    await logEvent(outcome, work.sessionId, customer, note.filter(Boolean).join(' · ') || null);
    const paying = outcome === 'bayar_langsung' ? { id: customer.id, name: customer.name } : work.paying || null;
    updateWork({ ...work, arrivedId: null, targetId: null, doneIds: [...work.doneIds, customer.id], paying });
    if (outcome === 'bayar_langsung') navigate(`/pos?cust=${encodeURIComponent(customer.id)}`);
  };

  // Dimemo supaya peta tidak menggambar ulang jalur (dan animasinya tidak tersentak) tiap update GPS.
  const doneCount = work?.doneIds.length || 0;
  const stops = useMemo(
    () => (target ? [{ id: target.id, lat: target.lat, lng: target.lng, number: doneCount + 1, tone: 'red', title: target.name }] : []),
    [target, doneCount],
  );
  const routeLine = useMemo(
    () => roadRoute?.coordinates || (routeOrigin && target ? [[routeOrigin.lat, routeOrigin.lng], [target.lat, target.lng]] : null),
    [roadRoute, routeOrigin, target],
  );
  // Tampilan saja: posisi ditempel ke jalan rute (GPS sering meleset keluar jalan). Logika tiba tetap pakai GPS asli.
  const shownPosition = useMemo(() => {
    const snapped = roadRoute?.coordinates ? snapToRoute(position, roadRoute.coordinates) : null;
    return snapped ? { ...position, lat: snapped.lat, lng: snapped.lng, heading: snapped.bearing } : position;
  }, [position, roadRoute]);
  const people = useMemo(
    () => (shownPosition ? [{ id: 'me', lat: shownPosition.lat, lng: shownPosition.lng, accuracy: shownPosition.accuracy, title: 'Posisi Anda', self: true, map_icon: session?.profile?.allowed_paths?.map_icon }] : []),
    [shownPosition, session?.profile?.allowed_paths?.map_icon],
  );
  const remaining = position && target ? distanceMeters(position, target) : null;
  const departedAt = target && logs.find((log) => log.event === 'berangkat' && log.customer_id === target.id && log.session_id === work.sessionId)?.created_at;
  const locationNote = locationAdvice(locationStatus);
  const pendingCount = routeStops.length + otherStops.length;
  const visibleLogs = logs.filter((log) => !logAdmin || (log.admin_name || 'Tanpa nama') === logAdmin);

  return (
    <div className="p-4 space-y-4 pb-28 animate-in fade-in duration-300 web:pb-8">
      {summary && (
        <div className="fixed inset-0 z-[60] bg-gray-900/60 flex items-center justify-center p-4">
          <div role="dialog" aria-label="Ringkasan kerja" className="w-full max-w-sm bg-white rounded-2xl p-5 space-y-4 shadow-xl">
            <div className="text-center">
              <Flag className="mx-auto text-emerald-500" size={30} />
              <p className="text-base font-bold text-gray-900">Kerja selesai</p>
              <p className="text-[11px] text-gray-500">Sejak Mari Mulai pukul {timeOf(summary.startedAt)}</p>
            </div>
            <div className="grid grid-cols-2 gap-2 text-center">
              <div className="bg-indigo-50 rounded-xl py-3">
                <p className="text-[10px] text-indigo-700">Pendapatan kotor</p>
                <p className="text-sm font-black text-indigo-900">{formatRupiah(summary.gross)}</p>
              </div>
              <div className="bg-emerald-50 rounded-xl py-3">
                <p className="text-[10px] text-emerald-700">Komisi</p>
                <p className="text-sm font-black text-emerald-900">{formatRupiah(summary.commission)}</p>
              </div>
            </div>
            <p className="text-[11px] text-gray-500 text-center">{summary.list.length} pelanggan bayar × {formatRupiah(summary.fee)} per pelanggan</p>
            {summary.list.length > 0 && (
              <ul className="max-h-40 overflow-y-auto divide-y divide-gray-100 text-xs">
                {summary.list.map((t) => (
                  <li key={t.id} className="flex justify-between gap-2 py-1.5">
                    <span className="truncate text-gray-700">{t.customer_name || t.customerName}</span>
                    <span className="font-semibold text-gray-900 shrink-0">{formatRupiah(t.price)}</span>
                  </li>
                ))}
              </ul>
            )}
            <button type="button" onClick={() => setSummary(null)} className="w-full py-3 rounded-xl bg-gray-900 text-white text-sm font-semibold">Tutup</button>
          </div>
        </div>
      )}
      <div>
        <h1 className="text-xl font-bold text-gray-900 web:hidden">Start On Work</h1>
        <p className="text-xs text-gray-500">{isSuper ? 'Pantau log kerja lapangan semua admin.' : 'Rute otomatis ke rumah pelanggan dari posisi Anda.'}</p>
      </div>

      {!isSuper && locationNote && locationNote.tone !== 'ok' && (
        <div className="text-[11px] font-semibold rounded-xl px-3 py-2 bg-amber-50 text-amber-800 space-y-2">
          <p className="flex items-start gap-1.5"><LocateFixed size={13} className="shrink-0 mt-0.5" /> {locationNote.text}</p>
          {locationNote.canRetry && onRetryLocation && (
            <button type="button" onClick={onRetryLocation} className="w-full py-2 rounded-lg bg-white text-indigo-700 font-semibold">Aktifkan lokasi</button>
          )}
        </div>
      )}

      {!isSuper && !work && (
        <div className="rounded-2xl bg-gray-50 border border-gray-100 p-5 text-center space-y-2">
          <Navigation className="mx-auto text-gray-300" size={30} />
          <p className="text-sm font-bold text-gray-800">Belum mulai kerja.</p>
          <p className="text-xs text-gray-500">Tekan <b>Mari Mulai</b> di Beranda untuk memulai rute ({pendingCount} rumah perlu didatangi).</p>
          <Link to="/" className="inline-block mt-1 px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold">Ke Beranda</Link>
        </div>
      )}

      {!isSuper && work?.paying && !isPaidThisMonth(work.paying, transactions) && (
        <div className="rounded-2xl bg-amber-50 border border-amber-100 p-3 space-y-2">
          <p className="text-xs text-amber-900">Pembayaran <b>{work.paying.name}</b> belum selesai. Log mencatatnya <b>belum dibayar</b> sampai transaksinya disimpan.</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => navigate(`/pos?cust=${encodeURIComponent(work.paying.id)}`)} className="flex-1 py-2 rounded-xl bg-amber-600 text-white text-xs font-semibold">Lanjutkan pembayaran</button>
            <button type="button" onClick={() => updateWork({ ...work, paying: null })} className="px-3 py-2 rounded-xl bg-white text-amber-800 text-xs font-semibold border border-amber-200">Tutup</button>
          </div>
        </div>
      )}

      {!isSuper && work && (
        <div className="space-y-3">
          {target && position && (
            <div className="flex justify-end">
              <div className="inline-flex rounded-full bg-gray-100 p-0.5 text-[11px] font-bold">
                {[['3d', 'Navigasi 3D'], ['2d', 'Peta 2D']].map(([value, label]) => (
                  <button key={value} type="button" onClick={() => setMapMode(value)}
                    className={`px-3 py-1 rounded-full ${mapMode === value ? 'bg-white text-indigo-700 shadow-sm' : 'text-gray-500'}`}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {target && position && mapMode === '3d' ? (
            <Suspense fallback={<div className="h-[60vh] min-h-[320px] rounded-2xl bg-gray-100 animate-pulse" />}>
              <NavMap3D position={shownPosition} target={target} routeLine={routeLine} />
            </Suspense>
          ) : (people.length > 0 || stops.length > 0) && <RouteMap stops={stops} people={people} routeLine={routeLine} animated={Boolean(target)} />}

          {target ? (
            <div className="bg-white border border-gray-100 rounded-2xl p-4 shadow-sm space-y-3">
              <div>
                <p className="text-[11px] font-semibold text-indigo-600">Menuju rumah ke-{work.doneIds.length + 1}</p>
                <p className="text-base font-bold text-gray-900 leading-tight">{target.name}</p>
                <p className="text-[11px] text-gray-500 flex items-start gap-1 mt-0.5"><MapPin size={12} className="shrink-0 mt-0.5" /> {target.address || 'Alamat belum diisi'}</p>
              </div>
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="bg-gray-50 rounded-xl py-2">
                  <p className="text-[10px] text-gray-500">Jarak</p>
                  <p className="text-xs font-bold text-gray-900">{remaining !== null ? formatDistance(remaining) : '-'}</p>
                </div>
                <div className="bg-gray-50 rounded-xl py-2">
                  <p className="text-[10px] text-gray-500">Perkiraan</p>
                  <p className="text-xs font-bold text-gray-900">{roadRoute ? formatDuration(roadRoute.duration) : '-'}</p>
                </div>
                <div className="bg-gray-50 rounded-xl py-2">
                  <p className="text-[10px] text-gray-500">Berangkat</p>
                  <p className="text-xs font-bold text-gray-900">{departedAt ? timeOf(departedAt) : '-'}</p>
                </div>
              </div>
              <p className="text-[11px] text-gray-500">Laporan muncul otomatis saat Anda dalam {ARRIVE_METERS} m dari rumah ini.</p>
              <a href={googleMapsNavUrl(target)} target="_blank" rel="noopener noreferrer" className="w-full flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-semibold bg-indigo-50 text-indigo-700">
                <Navigation size={14} /> Buka di Google Maps
              </a>
              <details className="rounded-xl border border-gray-100 bg-gray-50 px-3 py-2.5">
                <summary className="text-xs font-semibold text-gray-700 cursor-pointer">GPS error? Lapor manual</summary>
                <div className="pt-3">
                  <ReportForm key={target.id} canPayDirect={canPayDirect} onReport={(outcome, extra) => report(target, outcome, extra, true)} />
                </div>
              </details>
            </div>
          ) : !work.arrivedId && (
            <div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-4 text-center">
              <p className="text-sm font-bold text-emerald-800">Tidak ada rumah lagi yang perlu didatangi.</p>
              <p className="text-[11px] text-emerald-700">{work.doneIds.length} rumah ditangani di sesi ini.</p>
            </div>
          )}

          <button type="button" onClick={finish} disabled={Boolean(work.arrivedId)} className="w-full flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-semibold bg-gray-900 text-white disabled:opacity-50">
            <Flag size={16} /> Selesai Kerja
          </button>
        </div>
      )}

      <div className="bg-white border border-gray-100 rounded-2xl p-4 shadow-sm space-y-3 web:p-5 web:space-y-4">
        <div className="flex items-center justify-between gap-2 web:flex-wrap web:gap-3">
          <p className="text-sm font-bold text-gray-900 flex items-center gap-1.5"><Clock size={15} /> Log Kerja <span className="hidden web:inline text-xs font-semibold text-gray-400">· {visibleLogs.length} catatan</span></p>
          <div className="flex gap-1.5 web:gap-2">
            {isSuper && (
              <select value={logAdmin} onChange={(e) => setLogAdmin(e.target.value)} className="text-xs border border-gray-200 rounded-lg px-1.5 py-1 max-w-[110px] web:max-w-[220px] web:text-[13px] web:px-3 web:py-2">
                <option value="">Semua admin</option>
                {[...new Set(logs.map((log) => log.admin_name || 'Tanpa nama'))].map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            )}
            <input type="date" value={logDate} onChange={(e) => setLogDate(e.target.value)} className="text-xs border border-gray-200 rounded-lg px-2 py-1 web:text-[13px] web:px-3 web:py-2" />
          </div>
        </div>
        {logError && <p className="text-[11px] text-red-700 bg-red-50 rounded-lg p-2">Log gagal: {logError}. Pastikan supabase_start_on_work.sql sudah dijalankan.</p>}
        {logs.length === 0 && !logError && <p className="text-xs text-gray-400 italic text-center py-3">Belum ada log.</p>}
        {visibleLogs.length > 0 && (
          <div className="hidden web:block max-h-[calc(100vh-20rem)] overflow-auto rounded-2xl border border-gray-200">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr>
                  {['Jam', 'Admin', 'Kegiatan', 'Pelanggan', 'Catatan / Status'].map((label) => (
                    <th key={label} className="sticky top-0 z-[5] border-b border-gray-200 bg-gray-50 px-3 py-3 text-[11px] font-black uppercase tracking-wider text-gray-500">{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {visibleLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-gray-50">
                    <td className="px-3 py-2.5 font-semibold text-gray-500 whitespace-nowrap">{timeOf(log.created_at)}</td>
                    <td className="px-3 py-2.5 text-gray-700">{log.admin_name || '-'}</td>
                    <td className="px-3 py-2.5 font-bold text-gray-900 whitespace-nowrap">
                      {log.event === 'bayar_langsung' && <Wallet size={12} className="inline mr-1 text-emerald-600" />}
                      {WORK_EVENT_LABELS[log.event] || log.event}
                    </td>
                    <td className="px-3 py-2.5 text-gray-900">{log.customer_name || '-'}</td>
                    <td className="px-3 py-2.5 text-gray-500">
                      {log.event === 'bayar_langsung' && (isPaidThisMonth({ name: log.customer_name }, transactions, new Date(log.created_at))
                        ? <span className="mr-1.5 px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-700 text-[10px] font-semibold">Sudah dibayar</span>
                        : <span className="mr-1.5 px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-800 text-[10px] font-semibold">Belum dibayar</span>)}
                      {log.note}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="space-y-1.5 max-h-96 overflow-y-auto web:hidden">
          {visibleLogs.map((log) => (
            <div key={log.id} className="flex items-start gap-2.5 text-xs">
              <span className="font-semibold text-gray-500 w-11 shrink-0">{timeOf(log.created_at)}</span>
              <div className="min-w-0">
                <p className="text-gray-900">
                  {log.event === 'bayar_langsung' && <Wallet size={12} className="inline mr-1 text-emerald-600" />}
                  <b>{WORK_EVENT_LABELS[log.event] || log.event}</b>{log.customer_name ? ` ${log.customer_name}` : ''}
                  {/* Status bayar dibaca dari transaksi LUNAS sungguhan, bukan dari pilihan admin. */}
                  {log.event === 'bayar_langsung' && (isPaidThisMonth({ name: log.customer_name }, transactions, new Date(log.created_at))
                    ? <span className="ml-1.5 px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-700 text-[10px] font-semibold">Sudah dibayar</span>
                    : <span className="ml-1.5 px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-800 text-[10px] font-semibold">Belum dibayar</span>)}
                </p>
                {(log.note || (isSuper && log.admin_name)) && (
                  <p className="text-[11px] text-gray-500">{[isSuper ? log.admin_name : null, log.note].filter(Boolean).join(' · ')}</p>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {!isSuper && arrivedCustomer && (
        <ArrivalSheet key={arrivedCustomer.id} customer={arrivedCustomer} canPayDirect={canPayDirect} onReport={(outcome, extra) => report(arrivedCustomer, outcome, extra)} />
      )}
    </div>
  );
};

export default StartOnWork;
