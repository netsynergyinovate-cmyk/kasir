import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { UserPlus, Send, Loader2, CheckCircle2, XCircle, ArrowLeft, ArrowRight, Copy, Check, Router, Search, X, ExternalLink } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { validateCustomerForm, validateStepFields, SUPPORTED_BRANCHES, buildKasirCustomer, isolirDayFromSpk, normalizeKontakInput, kontakDisplaySuffix } from '../utils/runsnetCustomerForm';
import { ONT_OPTIONS, ONT_GUIDES, ontLabel } from '../utils/ontGuide';
import { notifySaved } from '../utils/savedToast';
import { PROVISIONING_SYSTEMS, PROVISIONING_LABELS, PROVISIONING_STATUS_LABELS, normalizeProvisioning, initialProvisioning, provisioningSummary } from '../utils/provisioning';
import LocationPicker from '../components/LocationPicker';
import KtpScanner from '../components/KtpScanner';

// Jenis terkunci PPPoE saja (PPPoE SOHO/Radio/Hotspot dihapus atas perintah pengguna).

const BRANCH = SUPPORTED_BRANCHES[0]; // fase 1: hanya Kab. Muko Muko

const rupiah = (n) => `Rp ${Number(n || 0).toLocaleString('id-ID')}`;
const parseRupiahInput = (text) => Number(String(text || '').replace(/[^0-9]/g, '')) || 0;

const STEP_LABELS = ['Data', 'Lokasi', 'Paket', 'Ringkasan'];

const todaySpk = new Date().toISOString().slice(0, 10);
const emptyForm = {
  jenis: 'pppoe',
  nama: '',
  nik: '',
  npwp: '',
  kontak: '',
  email: '',
  branchCode: BRANCH.code,
  clusterValue: '',
  alamat: '',
  titikKoordinat: '',
  agent: '',
  jenisTagihan: 'Postpaid',
  merekOnt: '',
  merekOntLainnya: '',
  profileValue: '',
  biayaBulanan: 0,
  biayaInstalasi: 0,
  tanggalSpk: todaySpk,
  tanggalIsolir: isolirDayFromSpk(todaySpk),
};

const fmtJam = (iso) => (iso ? new Date(iso).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const woLabel = (r) => (r.wo_status === 'selesai' ? 'WO selesai' : r.pppoe_mikrotik_status === 'aktif' ? 'PPPoE aktif, WO menunggu' : 'Menunggu PPPoE aktif');

// Registrasi pelanggan baru LANGSUNG ke Runsnet (form "Tambah Pelanggan" asli, bukan simpan lokal
// dulu). Cluster & Paket dimuat live dari Runsnet berdasarkan cabang (fase 1: hanya Kab. Muko Muko);
// Agent/Koordinator jadi isian bebas karena dropdownnya di Runsnet sendiri belum ada datanya.
//
// Dipecah jadi wizard 4 tahap (Data Pelanggan -> Lokasi -> Paket & Biaya -> Ringkasan & Akses) supaya
// field terkait dikerjakan bersama-sama dan Username/Secret Access (jarang diisi manual) gak
// tenggelam di tengah form. "Lanjut" dikunci sampai field wajib tahap itu keisi (validateStepFields);
// validateCustomerForm (semua field) tetap jadi pengaman terakhir sebelum kirim ke Runsnet.
const TambahPelangganRunsnet = ({ session, onSaved }) => {
  const navigate = useNavigate();
  const [form, setForm] = useState(emptyForm);
  const [step, setStep] = useState(1);
  const [clusters, setClusters] = useState([]);
  const [profiles, setProfiles] = useState([]);
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState(null);
  const [successInfo, setSuccessInfo] = useState(null);
  const [copiedField, setCopiedField] = useState(null);
  const [touched, setTouched] = useState({});
  const [tab, setTab] = useState('tambah');
  const [riwayat, setRiwayat] = useState([]);
  const [riwayatNote, setRiwayatNote] = useState('');
  const [riwayatLoading, setRiwayatLoading] = useState(false);
  const [riwayatSearch, setRiwayatSearch] = useState('');
  const [riwayatFilter, setRiwayatFilter] = useState('semua');
  const [detail, setDetail] = useState(null);
  const [ontOpen, setOntOpen] = useState(false);

  const markTouched = (key) => () => setTouched((t) => ({ ...t, [key]: true }));
  const fieldClass = (key, isEmpty, base = 'bg-gray-50 border-gray-200') =>
    `w-full p-3 border rounded-xl outline-none text-sm transition-colors ${touched[key] && isEmpty ? 'bg-red-50 border-red-400 focus:border-red-500' : base}`;

  const copyToClipboard = (field, value) => {
    if (!value) return;
    navigator.clipboard.writeText(value)
      .then(() => {
        setCopiedField(field);
        setTimeout(() => setCopiedField(null), 1500);
      })
      .catch(() => {
        // Diamkan — clipboard bisa diblokir browser (izin/konteks tidak aman); nilai tetap kelihatan buat disalin manual.
      });
  };

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const authHeaders = () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` });

  useEffect(() => {
    let cancelled = false;
    const loadOptions = async () => {
      setLoadingOptions(true);
      try {
        const { data: { session: authSession } } = await supabase.auth.getSession();
        const res = await fetch('/api/runsnet/customer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authSession?.access_token}` },
          body: JSON.stringify({ action: 'form-options', branchCode: form.branchCode, jenis: form.jenis }),
        });
        const json = await res.json();
        if (cancelled) return;
        if (res.ok) {
          setClusters(json.clusters || []);
          setProfiles(json.profiles || []);
        }
      } catch {
        // Diamkan — pengguna masih bisa isi field lain sambil dropdown kosong; error muncul saat submit.
      }
      if (!cancelled) setLoadingOptions(false);
    };
    loadOptions();
    return () => { cancelled = true; };
  }, [form.branchCode, form.jenis]);

  const loadRiwayat = async () => {
    setRiwayatLoading(true);
    try {
      const { data, error } = await supabase.from('customer_registrations').select('*').order('created_at', { ascending: false }).limit(100);
      if (!error && data) { setRiwayat(data); setRiwayatNote(''); setRiwayatLoading(false); return; }
      // Tabel riwayat belum dibuat: jatuh ke pelanggan Kasir terbaru dari RunsNet, jangan kosong palsu.
      const { data: custs } = await supabase.from('customers').select('id,custid,name,phone,address,package,price,pppoe_id,created_at,status,lat,lng')
        .eq('source', 'Runsnet').order('created_at', { ascending: false }).limit(50);
      setRiwayat((custs || []).map((c) => ({
        id: c.id, custid: c.custid, customer_name: c.name, phone: c.phone, address: c.address,
        package_name: c.package, price: c.price, ont_brand: null, created_by: null,
        runsnet_status: c.status, pppoe_username: c.pppoe_id, pppoe_password: null,
        pppoe_mikrotik_status: 'menunggu', pppoe_active_at: null, wo_status: 'menunggu',
        wo_completed_at: null, created_at: c.created_at, lat: c.lat ?? null, lng: c.lng ?? null, provisioning: null,
      })));
      setRiwayatNote('Tabel riwayat belum aktif di database; yang tampil pelanggan RunsNet terbaru. Jalankan supabase_customer_registrations.sql di Supabase supaya merek ONT, oleh siapa, dan status WO tercatat.');
    } catch {
      setRiwayatNote('Riwayat gagal dimuat. Coba lagi.');
    }
    setRiwayatLoading(false);
  };

  const [biayaAuto, setBiayaAuto] = useState(false);
  const [biayaFlash, setBiayaFlash] = useState(false);
  const [loadingPrice, setLoadingPrice] = useState(false);

  const handleProfileChange = async (e) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, profileValue: value }));
    if (!value) return;
    setLoadingPrice(true);
    try {
      const { data: { session: authSession } } = await supabase.auth.getSession();
      const res = await fetch('/api/runsnet/customer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authSession?.access_token}` },
        body: JSON.stringify({ action: 'profile-price', profileValue: value }),
      });
      const json = await res.json();
      if (res.ok) {
        setForm((f) => ({ ...f, biayaBulanan: json.price }));
        setBiayaAuto(json.price > 0);
        setBiayaFlash(true);
        setTimeout(() => setBiayaFlash(false), 900);
      }
    } catch {
      // Biarkan Biaya Bulanan tetap bisa diisi manual kalau auto-isi gagal.
    }
    setLoadingPrice(false);
  };

  const [coordValue, setCoordValue] = useState(null);

  const handleCoordChange = (coord) => {
    setCoordValue(coord);
    setForm((f) => ({ ...f, titikKoordinat: coord ? `${coord.lat}, ${coord.lng}` : '' }));
  };

  const handleSubmit = async () => {
    const errors = validateCustomerForm(form);
    if (errors.length > 0) {
      setResult({ success: false, message: errors.join(' ') });
      return;
    }
    if (!window.confirm(`Kirim pelanggan "${form.nama}" langsung ke Runsnet? Tindakan ini membuat data sungguhan, tidak ada mode uji coba.`)) return;

    setSubmitting(true);
    setResult(null);
    try {
      const res = await fetch('/api/runsnet/customer', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ action: 'add-customer', ...form }) });
      const json = await res.json();
      if (res.ok && json.success) {
        let custId = null;
        let matchCount = 0;
        let pppoeUsername = null;
        let pppoePassword = null;
        try {
          const { data: { session: authSession } } = await supabase.auth.getSession();
          const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${authSession?.access_token}` };
          const findRes = await fetch('/api/runsnet/customer', {
            method: 'POST', headers,
            body: JSON.stringify({ action: 'find-customer', name: form.nama }),
          });
          const findJson = await findRes.json();
          if (findRes.ok && findJson.success) {
            matchCount = findJson.matches.length;
            if (matchCount === 1) custId = findJson.matches[0].custid;
          }
          // Baca balik PPPoE ASLI dari RunsNet (dibuat RunsNet, bukan ditebak dari konvensi).
          if (custId) {
            const readRes = await fetch('/api/runsnet/customer', {
              method: 'POST', headers,
              body: JSON.stringify({ action: 'read-pppoe', custid: custId }),
            });
            const readJson = await readRes.json();
            if (readRes.ok && readJson.success) {
              pppoeUsername = readJson.pppoeUsername;
              pppoePassword = readJson.pppoePassword;
            }
          }
        } catch {
          // Diamkan — layar sukses tetap tampil dengan catatan cek manual di RunsNet.
        }
        const packageName = profiles.find((pp) => pp.value === form.profileValue)?.label;
        let kasirError = null;
        try {
          const row = buildKasirCustomer(form, { custId, packageName, coord: coordValue, pppoeUsername });
          if (custId) {
            const { data: existing } = await supabase.from('customers').select('id').eq('custid', custId).limit(1);
            if (existing?.[0]) row.id = existing[0].id;
          }
          const { error } = await supabase.from('customers').upsert(row);
          kasirError = error?.message || null;
        } catch (err) {
          kasirError = err.message;
        }
        // Catat Riwayat Pelanggan Baru (anti-dobel: unique custid, upsert abaikan dobel).
        // Bila tabel belum dibuat, penambahan pelanggan tetap sukses; riwayat jatuh ke customers.
        try {
          const registration = {
            custid: custId,
            customer_name: form.nama.trim(),
            phone: form.kontak || null,
            address: form.alamat || null,
            package_name: packageName || null,
            price: Number(form.biayaBulanan) || null,
            ont_brand: ontLabel(form) || null,
            created_by: session?.profile?.full_name || session?.user?.email || null,
            runsnet_status: 'terdaftar',
            pppoe_username: pppoeUsername,
            pppoe_password: pppoePassword,
            pppoe_mikrotik_status: 'menunggu',
            wo_status: 'menunggu',
          };
          const withProvisioning = {
            ...registration,
            lat: coordValue ? Number(coordValue.lat) : null,
            lng: coordValue ? Number(coordValue.lng) : null,
            provisioning: initialProvisioning({ runsnetSelesai: Boolean(custId) }),
            provisioning_attempts: 0,
            provisioning_next_retry_at: null,
            provisioning_done_at: null,
          };
          const { error: regError } = await supabase.from('customer_registrations')
            .upsert(withProvisioning, { onConflict: 'custid', ignoreDuplicates: true });
          if (regError) {
            // Kolom provisioning belum dijalankan di Supabase: riwayat tetap
            // tercatat tanpa kolom baru, otomatisasi menyusul sesudah SQL jalan.
            await supabase.from('customer_registrations')
              .upsert(registration, { onConflict: 'custid', ignoreDuplicates: true });
          }
        } catch { /* tabel belum ada: jangan gagalkan layar sukses */ }
        if (!kasirError) { notifySaved('Pelanggan tersimpan di Runsnet & Kasir'); onSaved?.(); }
        setSuccessInfo({
          nama: form.nama,
          kasirError,
          custId,
          matchCount,
          ontBrand: ontLabel(form),
          username: pppoeUsername,
          secret: pppoePassword,
        });
      } else {
        setResult({ success: false, message: json.error || 'Runsnet menolak permintaan.' });
      }
    } catch (err) {
      setResult({ success: false, message: 'Gagal menghubungi server: ' + err.message });
    }
    setSubmitting(false);
  };

  const startNewRegistration = () => {
    setSuccessInfo(null);
    setResult(null);
    setForm(emptyForm);
    setCoordValue(null);
    setBiayaAuto(false);
    setTouched({});
    setStep(1);
  };

  const [showKtpScanner, setShowKtpScanner] = useState(false);

  const handleKtpApply = ({ nik, nama }) => {
    setForm((f) => ({ ...f, nik, nama }));
    setTouched((t) => ({ ...t, nama: true }));
  };

  const stepErrors = validateStepFields(step, form);

  return (
    <div className="p-4 pb-32 web:pb-8 animate-in fade-in duration-300">
      <div className="bg-gradient-to-r from-emerald-700 to-teal-800 rounded-3xl p-6 text-white mb-4 shadow-lg flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold">Tambah Pelanggan</h2>
          <p className="text-emerald-100 text-xs mt-1">Registrasi langsung ke Runsnet — {BRANCH.label}</p>
        </div>
        <UserPlus size={40} className="text-emerald-200 opacity-50" />
      </div>

      <div className="flex bg-white border border-gray-100 rounded-2xl p-1 gap-1 mb-4 shadow-sm web:max-w-3xl">
        {[['tambah', 'Tambah Pelanggan'], ['riwayat', 'Riwayat Pelanggan Baru']].map(([value, label]) => (
          <button key={value} type="button" onClick={() => { setTab(value); if (value === 'riwayat') loadRiwayat(); }}
            className={`flex-1 py-2.5 rounded-xl text-xs font-black transition-all active:scale-95 ${tab === value ? 'bg-emerald-600 text-white shadow-sm' : 'text-gray-500'}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'riwayat' ? (
        <div className="space-y-3 web:max-w-3xl">
          <div className="flex gap-2">
            <div className="flex-1 flex items-center gap-2 bg-white border border-gray-200 rounded-xl px-3">
              <Search size={16} className="text-gray-400 shrink-0" />
              <input value={riwayatSearch} onChange={(e) => setRiwayatSearch(e.target.value)} placeholder="Cari nama / PPPoE" className="flex-1 min-w-0 py-3 outline-none text-sm bg-transparent" />
            </div>
            <select value={riwayatFilter} onChange={(e) => setRiwayatFilter(e.target.value)} className="bg-white border border-gray-200 rounded-xl px-2 text-xs font-bold text-gray-600 outline-none">
              <option value="semua">Semua status</option>
              <option value="menunggu">Menunggu PPPoE aktif</option>
              <option value="aktif">PPPoE aktif</option>
              <option value="selesai">WO selesai</option>
            </select>
          </div>
          {riwayatNote && <p className="text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2">{riwayatNote}</p>}
          {riwayatLoading ? <p className="text-sm text-gray-400 flex items-center gap-2"><Loader2 size={16} className="animate-spin" /> Memuat riwayat...</p>
            : riwayat.filter((r) => {
              const q = riwayatSearch.trim().toLowerCase();
              const cocok = !q || r.customer_name?.toLowerCase().includes(q) || r.pppoe_username?.toLowerCase().includes(q);
              const status = r.wo_status === 'selesai' ? 'selesai' : r.pppoe_mikrotik_status === 'aktif' ? 'aktif' : 'menunggu';
              return cocok && (riwayatFilter === 'semua' || riwayatFilter === status);
            }).map((r) => (
              <button key={r.id} type="button" onClick={() => setDetail(r)} className="w-full text-left bg-white p-4 rounded-2xl shadow-sm border border-gray-100 active:scale-[0.99] transition-all">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <span className="block text-sm font-black text-gray-900 truncate">{r.customer_name}</span>
                    <span className="block text-[11px] text-gray-400">{fmtJam(r.created_at)}{r.created_by ? ` · oleh ${r.created_by}` : ''}</span>
                    <span className="block text-[11px] text-gray-500 truncate">{r.pppoe_username || 'PPPoE belum terbaca'} · {r.package_name || '—'}{r.ont_brand ? ` · ${r.ont_brand}` : ''}</span>
                    <span className="block text-[11px] font-bold text-emerald-700">Otomatisasi {provisioningSummary(r.provisioning, r).done}/{provisioningSummary(r.provisioning, r).total} selesai · WO {PROVISIONING_STATUS_LABELS[provisioningSummary(r.provisioning, r).woStatus]}</span>
                  </div>
                  <span className={`shrink-0 text-[10px] font-black px-2 py-1 rounded-full ${r.wo_status === 'selesai' ? 'bg-emerald-50 text-emerald-700' : r.pppoe_mikrotik_status === 'aktif' ? 'bg-sky-50 text-sky-700' : 'bg-amber-50 text-amber-700'}`}>{woLabel(r)}</span>
                </div>
              </button>
            ))}
          {!riwayatLoading && riwayat.length === 0 && <p className="text-sm text-gray-400">Belum ada riwayat penambahan pelanggan baru.</p>}
        </div>
      ) : successInfo ? (
        <div className="space-y-4 web:max-w-2xl">
          <div className="bg-white p-6 rounded-3xl shadow-sm border border-gray-100 flex flex-col items-center text-center gap-2">
            <CheckCircle2 size={44} className="text-emerald-600" />
            <h3 className="text-lg font-black text-gray-900">Pelanggan Terdaftar!</h3>
            <p className="text-xs text-gray-500">&quot;{successInfo.nama}&quot; berhasil dikirim ke Runsnet.</p>
            {successInfo.kasirError
              ? <p className="text-xs text-red-600 bg-red-50 rounded-lg p-2">Gagal menyimpan ke Kasir: {successInfo.kasirError}. Pelanggan akan masuk lewat sinkron Runsnet, tapi no HP/alamat/titik perlu diisi lewat Edit.</p>
              : <p className="text-xs text-emerald-700">Data lengkap (HP, alamat, titik, paket, harga) juga tersimpan di Kasir.</p>}
          </div>

          <div className="bg-white p-5 rounded-3xl shadow-sm border border-gray-100 space-y-3">
            <div>
              <span className="block text-[10px] font-bold text-gray-400 uppercase">Customer ID</span>
              {successInfo.custId ? (
                <span className="text-sm font-black text-emerald-700 block">{successInfo.custId}</span>
              ) : (
                <span className="text-xs font-bold text-amber-600 block">
                  {successInfo.matchCount > 1
                    ? `Ada ${successInfo.matchCount} pelanggan bernama "${successInfo.nama}" — cek manual di daftar Pelanggan Runsnet buat mastiin yang baru.`
                    : 'Tidak ditemukan otomatis — cek manual di daftar Pelanggan Runsnet.'}
                </span>
              )}
            </div>
            <div>
              <span className="block text-[10px] font-bold text-gray-400 uppercase">Username PPPoE</span>
              <div className="flex items-center gap-2">
                <span className="text-sm font-black text-gray-800 flex-1 break-all">{successInfo.username || 'Cek manual di Runsnet'}</span>
                {successInfo.username && (
                  <button
                    type="button"
                    onClick={() => copyToClipboard('username', successInfo.username)}
                    className="shrink-0 p-1.5 bg-gray-100 hover:bg-gray-200 text-gray-600 rounded-lg active:scale-95 transition-all"
                    title="Salin Username"
                  >
                    {copiedField === 'username' ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                  </button>
                )}
              </div>
              <span className="text-[10px] font-bold text-gray-400">Dibuat RunsNet, dibaca balik asli dari RunsNet.</span>
            </div>
            <div>
              <span className="block text-[10px] font-bold text-gray-400 uppercase">Secret / Password</span>
              <div className="flex items-center gap-2">
                <span className="text-sm font-black text-gray-800 flex-1 break-all">{successInfo.secret || 'Cek manual di Runsnet'}</span>
                {successInfo.secret && (
                  <button
                    type="button"
                    onClick={() => copyToClipboard('secret', successInfo.secret)}
                    className="shrink-0 p-1.5 bg-gray-100 hover:bg-gray-200 text-gray-600 rounded-lg active:scale-95 transition-all"
                    title="Salin Secret/Password"
                  >
                    {copiedField === 'secret' ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                  </button>
                )}
              </div>
              <span className="text-[10px] font-bold text-gray-400">WO RunsNet diselesaikan sesudah PPPoE ini aktif di MikroTik. Lihat tab Riwayat Pelanggan Baru.</span>
            </div>
          </div>
        </div>
      ) : (
        <>
      <div className="mb-4 web:max-w-3xl">
        <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden mb-2">
          <div className="h-full bg-emerald-600 rounded-full transition-all duration-300" style={{ width: `${((step - 1) / (STEP_LABELS.length - 1)) * 100}%` }} />
        </div>
        <div className="flex items-center justify-between">
          {STEP_LABELS.map((label, i) => {
            const n = i + 1;
            const active = step === n;
            const done = step > n;
            return (
              <div key={label} className="flex-1 flex flex-col items-center gap-1">
                <div className={`w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-black transition-all ${
                  done ? 'bg-emerald-600 text-white' : active ? 'bg-emerald-600 text-white ring-4 ring-emerald-100' : 'bg-gray-100 text-gray-400'
                }`}
                >
                  {done ? '✓' : n}
                </div>
                <span className={`text-[9px] font-bold uppercase tracking-wide ${active ? 'text-emerald-700' : 'text-gray-400'}`}>{label}</span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="bg-white p-5 web:p-8 rounded-3xl shadow-sm border border-gray-100 overflow-hidden">
      <div key={step} className="space-y-4 web:space-y-0 web:grid web:grid-cols-2 web:gap-x-6 web:gap-y-4 animate-in fade-in slide-in-from-right-3 duration-300">
        {step === 1 && (
          <>
            <div className="web:col-span-2">
              <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Jenis</label>
              <div className="bg-emerald-600 text-white rounded-xl py-2.5 text-center text-xs font-black">PPPoE</div>
            </div>

            <button
              type="button"
              onClick={() => setShowKtpScanner(true)}
              className="w-full web:col-span-2 flex items-center justify-center gap-2 px-4 py-3 bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-700 text-sm font-black rounded-xl active:scale-95 transition-all"
            >
              Scan KTP (isi NIK &amp; Nama otomatis)
            </button>

            <div className="web:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-1">Nama Pelanggan *</label>
              <input
                value={form.nama}
                onChange={set('nama')}
                onBlur={markTouched('nama')}
                type="text"
                placeholder="Nama lengkap"
                className={fieldClass('nama', !form.nama.trim())}
              />
            </div>

            <div className="grid grid-cols-2 gap-3 web:contents">
              <div>
                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">NIK</label>
                <input value={form.nik} onChange={set('nik')} type="text" className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-xs" />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">NPWP</label>
                <input value={form.npwp} onChange={set('npwp')} type="text" className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-xs" />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 web:contents">
              <div>
                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Kontak *</label>
                <div className={`flex items-center border rounded-xl overflow-hidden ${touched.kontak && !form.kontak.trim() ? 'border-red-400 bg-red-50' : 'border-gray-200 bg-gray-50'}`}>
                  <span className="px-2.5 py-3 text-xs font-bold text-gray-500 bg-gray-100 border-r border-gray-200 shrink-0">+62</span>
                  <input
                    value={kontakDisplaySuffix(form.kontak)}
                    onChange={(e) => setForm((f) => ({ ...f, kontak: normalizeKontakInput(e.target.value) }))}
                    onBlur={markTouched('kontak')}
                    type="tel"
                    inputMode="numeric"
                    placeholder="812xxxxxxxx"
                    className="flex-1 min-w-0 p-3 bg-transparent outline-none text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Email</label>
                <input value={form.email} onChange={set('email')} type="email" className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-xs" />
              </div>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <div>
              <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Cabang</label>
              <div className="w-full p-3 bg-emerald-50 border border-emerald-100 rounded-xl text-sm font-bold text-emerald-800">{BRANCH.label}</div>
            </div>

            <div>
              <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Cluster</label>
              <select value={form.clusterValue} onChange={set('clusterValue')} disabled={loadingOptions} className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-sm disabled:opacity-50">
                <option value="">{loadingOptions ? 'Memuat...' : clusters.length === 0 ? 'Belum ada cluster terdaftar (boleh kosong)' : 'Pilih Cluster'}</option>
                {clusters.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </div>

            <div className="web:col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-1">Alamat *</label>
              <textarea
                value={form.alamat}
                onChange={set('alamat')}
                onBlur={markTouched('alamat')}
                rows="2"
                className={fieldClass('alamat', !form.alamat.trim())}
              />
            </div>

            <div className="web:col-span-2">
              <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Titik Koordinat</label>
              <LocationPicker value={coordValue} onChange={handleCoordChange} />
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <div>
              <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Jenis Tagihan</label>
              <div className="bg-emerald-600 text-white rounded-xl py-2.5 text-center text-xs font-black">Postpaid (Pascabayar)</div>
              <p className="text-[10px] text-gray-400 mt-1 ml-1">Selalu pascabayar: isolir di tanggal yang sama dengan Tanggal SPK tiap bulan.</p>
            </div>

            <div>
              <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Agent / Koordinator (catatan internal)</label>
              <input value={form.agent} onChange={set('agent')} type="text" placeholder="Nama sales/teknisi" className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-sm" />
              <p className="text-[10px] text-amber-600 mt-1 ml-1">Belum ada daftar Agent resmi di Runsnet — isian ini TIDAK tersimpan ke Runsnet (dropdown Agent-nya sendiri masih kosong), cuma pengingat internal kalau nanti dicek manual.</p>
            </div>

            <div className="web:col-span-2">
              <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Paket (Profile) *</label>
              <select
                value={form.profileValue}
                onChange={handleProfileChange}
                onBlur={markTouched('profileValue')}
                disabled={loadingOptions}
                className={`${fieldClass('profileValue', !form.profileValue)} disabled:opacity-50`}
              >
                <option value="">{loadingOptions ? 'Memuat...' : 'Pilih Paket'}</option>
                {profiles.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
              {form.profileValue && !loadingPrice && (
                form.biayaBulanan > 0 ? (
                  <p className="text-[11px] font-bold text-emerald-700 mt-1 ml-1">Harga: {rupiah(form.biayaBulanan)} / bulan</p>
                ) : (
                  <p className="text-[11px] font-bold text-red-600 mt-1 ml-1">
                    Runsnet balikin harga Rp 0 untuk paket ini — JANGAN kirim sebelum Biaya Bulanan diisi manual, cek harga aslinya di Runsnet dulu.
                  </p>
                )
              )}
              {form.profileValue && loadingPrice && (
                <p className="text-[11px] font-bold text-gray-400 mt-1 ml-1">Mengambil harga...</p>
              )}
            </div>

            <div className="web:col-span-2 relative">
              <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Merek ONT yang Digunakan *</label>
              <button type="button" onClick={() => setOntOpen((o) => !o)} onBlur={() => setTimeout(() => setOntOpen(false), 200)}
                className={`w-full flex items-center gap-3 p-3 border rounded-xl text-left ${touched.merekOnt && !form.merekOnt ? 'bg-red-50 border-red-400' : 'bg-gray-50 border-gray-200'}`}>
                <Router size={20} className="text-emerald-700 shrink-0" />
                {ONT_OPTIONS.find((o) => o.value === form.merekOnt)?.logo && (
                  <img src={ONT_OPTIONS.find((o) => o.value === form.merekOnt).logo} alt="" className="h-7 max-w-[110px] object-contain shrink-0" />
                )}
                <span className={`flex-1 text-sm font-bold ${form.merekOnt ? 'text-gray-800' : 'text-gray-400'}`}>{ontLabel(form) || 'Pilih Merek ONT'}</span>
                <span className="text-gray-400 text-xs">▾</span>
              </button>
              {ontOpen && (
                <div className="absolute z-30 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-2xl shadow-xl overflow-hidden">
                  {ONT_OPTIONS.map((o) => (
                    <button key={o.value} type="button"
                      onClick={() => { setForm((f) => ({ ...f, merekOnt: o.value })); setTouched((t) => ({ ...t, merekOnt: true })); setOntOpen(false); }}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 text-left active:bg-emerald-50 ${form.merekOnt === o.value ? 'bg-emerald-50' : ''}`}>
                      <Router size={20} className="text-emerald-700 shrink-0" />
                      {o.logo ? <img src={o.logo} alt="" className="h-8 w-[120px] object-contain object-left shrink-0" /> : <span className="w-[120px] shrink-0 text-xs font-black text-gray-400">LAINNYA</span>}
                      <span className="text-sm font-bold text-gray-800">{o.label}</span>
                    </button>
                  ))}
                </div>
              )}
              {form.merekOnt === 'lainnya' && (
                <input value={form.merekOntLainnya} onChange={set('merekOntLainnya')} type="text" placeholder="Tulis merek + model ONT"
                  className="w-full mt-2 p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-sm" />
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 web:contents">
              <div>
                <div className="flex items-center gap-1.5 mb-1 ml-1">
                  <label className="block text-[10px] font-bold text-gray-400 uppercase">Biaya Bulanan</label>
                  {loadingPrice && <Loader2 size={11} className="animate-spin text-emerald-600" />}
                  {!loadingPrice && biayaAuto && (
                    <span className="text-[9px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded-full">Otomatis dari paket</span>
                  )}
                </div>
                <input
                  value={rupiah(form.biayaBulanan)}
                  onChange={(e) => { setBiayaAuto(false); setForm((f) => ({ ...f, biayaBulanan: parseRupiahInput(e.target.value) })); }}
                  onBlur={markTouched('biayaBulanan')}
                  type="text"
                  inputMode="numeric"
                  className={`w-full p-3 border rounded-xl outline-none text-sm transition-all duration-300 ${
                    biayaFlash
                      ? 'bg-emerald-50 border-emerald-400 ring-2 ring-emerald-200'
                      : touched.biayaBulanan && form.biayaBulanan <= 0
                        ? 'bg-red-50 border-red-400'
                        : 'bg-gray-50 border-gray-200'
                  }`}
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Biaya Installasi</label>
                <input
                  value={rupiah(form.biayaInstalasi)}
                  onChange={(e) => setForm((f) => ({ ...f, biayaInstalasi: parseRupiahInput(e.target.value) }))}
                  type="text"
                  inputMode="numeric"
                  className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 web:contents">
              <div>
                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Tanggal SPK</label>
                <input value={form.tanggalSpk} type="date" className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-sm"
                  onChange={(e) => setForm((f) => ({ ...f, tanggalSpk: e.target.value, tanggalIsolir: isolirDayFromSpk(e.target.value) }))} />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Tanggal Isolir</label>
                <select value={form.tanggalIsolir} onChange={set('tanggalIsolir')} className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-sm">
                  {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{`Tanggal ${d}`}</option>)}
                </select>
                <p className="text-[10px] text-gray-400 mt-1 ml-1">Otomatis sama dengan Tanggal SPK, pilihan 1–31.</p>
              </div>
            </div>
          </>
        )}

        {step === 4 && (
          <>
            <div className="web:col-span-2 bg-emerald-600 text-white rounded-2xl p-4">
              <span className="block text-[10px] font-black uppercase tracking-wide text-emerald-100">PPPoE — paling atas</span>
              <span className="block text-sm font-black mt-1">PPPoE dibuat &amp; dikirim RunsNet sesudah tombol Kirim ke Runsnet ditekan.</span>
              <span className="block text-[11px] text-emerald-50 mt-1">Username + password PPPoE asli tampil paling atas di layar sukses, Riwayat Pelanggan Baru, dan pop-up detail. Input ke ONT mengikuti panduan klik per halaman di bawah.</span>
            </div>
            <div className="p-3.5 web:col-span-2 bg-gray-50 border border-gray-200 rounded-xl grid grid-cols-2 gap-3">
              <div>
                <span className="block text-[10px] font-bold text-gray-400 uppercase">Nama</span>
                <span className="text-sm font-bold text-gray-800 truncate block">{form.nama || '—'}</span>
              </div>
              <div>
                <span className="block text-[10px] font-bold text-gray-400 uppercase">Kontak</span>
                <span className="text-sm font-bold text-gray-800 truncate block">{form.kontak || '—'}</span>
              </div>
              <div className="col-span-2">
                <span className="block text-[10px] font-bold text-gray-400 uppercase">Alamat</span>
                <span className="text-sm font-bold text-gray-800 block">{form.alamat || '—'}</span>
              </div>
              <div className="col-span-2">
                <span className="block text-[10px] font-bold text-gray-400 uppercase">Paket & Harga</span>
                <span className="text-sm font-bold text-gray-800 block">
                  {profiles.find((p) => p.value === form.profileValue)?.label || '—'} · {rupiah(form.biayaBulanan)} / bulan
                </span>
              </div>
            </div>

            {(() => {
              const opt = ONT_OPTIONS.find((o) => o.value === form.merekOnt);
              const guide = ONT_GUIDES[form.merekOnt] || ONT_GUIDES.lainnya;
              return (
                <div className="web:col-span-2 space-y-3">
                  <div className="flex items-center gap-3 bg-emerald-50 border border-emerald-100 rounded-2xl p-4">
                    <Router size={28} className="text-emerald-700 shrink-0" />
                    {opt?.logo && <img src={opt.logo} alt="" className="h-9 max-w-[140px] object-contain shrink-0" />}
                    <div className="min-w-0">
                      <span className="block text-[10px] font-bold text-emerald-600 uppercase">Merek ONT yang digunakan</span>
                      <span className="block text-sm font-black text-gray-900">{ontLabel(form) || '—'}</span>
                    </div>
                  </div>
                  <div className="bg-white border border-gray-200 rounded-2xl p-4 space-y-3">
                    <h4 className="text-sm font-black text-gray-900">Panduan Input PPPoE {ontLabel(form)}</h4>
                    <p className="text-[11px] text-gray-500">PPPoE dibuat RunsNet dan tampil di layar sukses/Riwayat sesudah terkirim. Input username + password PPPoE itu ke ONT langkah per langkah di bawah. Jangan Reset ONT; cek label bawah ONT dulu.</p>
                    <div className="flex flex-wrap gap-2">
                      {guide.ip && <a href={`http://${guide.ip}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[11px] font-black text-white bg-emerald-600 px-3 py-2 rounded-full active:scale-95"><ExternalLink size={13} /> Buka IP ONT {guide.ip}</a>}
                      {guide.ipAlt && <a href={`http://${guide.ipAlt}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[11px] font-black text-emerald-700 bg-emerald-50 px-3 py-2 rounded-full active:scale-95"><ExternalLink size={13} /> IP alternatif {guide.ipAlt}</a>}
                      {guide.youtube && <a href={guide.youtube} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[11px] font-black text-red-700 bg-red-50 px-3 py-2 rounded-full active:scale-95"><ExternalLink size={13} /> Video YouTube</a>}
                    </div>
                    <p className="text-[11px] text-gray-500">Login ONT: <b className="text-gray-800">{guide.login}</b>. HP/laptop wajib tersambung WiFi/LAN ONT itu dulu baru link IP terbuka. VLAN ID sesuai VLAN internet NET.SI.</p>
                    <div className="space-y-4">
                      {guide.steps.map((stepGuide) => (
                        <div key={stepGuide.judul} className="border-t border-gray-100 pt-3">
                          <h5 className="text-xs font-black text-gray-900">{stepGuide.judul}</h5>
                          <p className="text-[11px] text-gray-500 mt-1">{stepGuide.teks}</p>
                          {stepGuide.img && (
                            <div className="relative mt-2 w-full max-w-sm mx-auto">
                              <img src={stepGuide.img} alt={stepGuide.judul} loading="lazy" className="w-full rounded-2xl border border-gray-200" />
                              {stepGuide.klik?.kotak && (
                                <span className="absolute pointer-events-none" style={{ left: `${stepGuide.klik.kotak.x}%`, top: `${stepGuide.klik.kotak.y}%`, width: `${stepGuide.klik.kotak.w}%`, height: `${stepGuide.klik.kotak.h}%` }}>
                                  <span className="absolute -inset-1 rounded-md border-[3px] border-red-500 bg-red-500/10 shadow-[0_0_0_2px_rgba(255,255,255,0.85)] animate-pulse" />
                                  <span className="absolute left-0 -top-6 bg-red-600 text-white text-[10px] font-black px-2 py-0.5 rounded-full whitespace-nowrap shadow">{stepGuide.klik.label}</span>
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })()}
          </>
        )}

        {step < 4 && stepErrors.length > 0 && (
          <p className="text-[11px] web:col-span-2 font-bold text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2">
            Lengkapi dulu: {stepErrors.join(' ')}
          </p>
        )}
      </div>
      </div>
        </>
      )}

      {result && (
        <div className={`mt-4 p-3.5 rounded-xl text-xs font-medium flex items-center gap-2 ${result.success ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-red-50 text-red-800 border border-red-200'}`}>
          {result.success ? <CheckCircle2 size={16} className="shrink-0" /> : <XCircle size={16} className="shrink-0" />}
          <span>{result.message}</span>
        </div>
      )}

      {tab === 'tambah' && (
      <div className="fixed bottom-0 left-0 right-0 max-w-md mx-auto bg-white/95 backdrop-blur-md border-t border-gray-100 shadow-[0_-6px_20px_rgba(15,23,42,0.05)] h-[calc(72px+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)] flex items-center gap-3 px-4 z-20 web:sticky web:bottom-4 web:left-auto web:right-auto web:max-w-none web:mx-0 web:mt-6 web:rounded-2xl web:border web:justify-end">
        {successInfo ? (
          <>
            <button
              type="button"
              onClick={() => navigate('/customers')}
              className="shrink-0 p-3.5 bg-gray-100 text-gray-600 rounded-2xl active:scale-95 transition-all"
            >
              <ArrowLeft size={18} />
            </button>
            <button
              type="button"
              onClick={startNewRegistration}
              className="flex-1 web:flex-none web:px-10 bg-emerald-600 hover:bg-emerald-700 text-white font-black py-3.5 rounded-2xl shadow-[0_10px_25px_rgba(5,150,105,0.35)] transition-all active:scale-95 flex items-center justify-center gap-2"
            >
              <UserPlus size={18} />
              Daftar Pelanggan Baru
            </button>
          </>
        ) : (
          <>
        <button
          type="button"
          onClick={() => { setResult(null); if (step > 1) { setStep((s) => s - 1); } else { navigate('/customers'); } }}
          className="shrink-0 p-3.5 bg-gray-100 text-gray-600 rounded-2xl active:scale-95 transition-all"
        >
          <ArrowLeft size={18} />
        </button>
        {step < 4 ? (
          <button
            type="button"
            onClick={() => { if (stepErrors.length === 0) { setResult(null); setStep((s) => s + 1); } }}
            disabled={stepErrors.length > 0}
            className="flex-1 web:flex-none web:px-10 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-black py-3.5 rounded-2xl shadow-[0_10px_25px_rgba(5,150,105,0.35)] transition-all active:scale-95 flex items-center justify-center gap-2"
          >
            Lanjut
            <ArrowRight size={18} />
          </button>
        ) : (
          <button type="button" onClick={handleSubmit} disabled={submitting} className="flex-1 web:flex-none web:px-10 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-black py-3.5 rounded-2xl shadow-[0_10px_25px_rgba(5,150,105,0.35)] transition-all active:scale-95 flex items-center justify-center gap-2">
            {submitting ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />}
            {submitting ? 'Mengirim ke Runsnet...' : 'Kirim ke Runsnet'}
          </button>
        )}
          </>
        )}
      </div>

      )}

      {detail && (
        <div className="fixed inset-0 z-40 bg-black/50 flex items-end web:items-center justify-center p-0 web:p-6" onClick={() => setDetail(null)}>
          <div className="bg-white w-full web:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-3xl web:rounded-3xl p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-black text-gray-900">{detail.customer_name}</h3>
                <p className="text-[11px] text-gray-400">{fmtJam(detail.created_at)}{detail.created_by ? ` · ditambah oleh ${detail.created_by}` : ''}</p>
              </div>
              <button type="button" onClick={() => setDetail(null)} className="p-2 bg-gray-100 rounded-xl active:scale-95"><X size={16} /></button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-sm">
              {[['Kontak', detail.phone], ['Alamat', detail.address], ['Paket', detail.package_name], ['Harga', detail.price ? `${rupiah(detail.price)} / bulan` : null], ['Merek ONT', detail.ont_brand], ['Status RunsNet', detail.runsnet_status]].map(([k, v]) => (
                <div key={k} className={k === 'Alamat' ? 'col-span-2' : ''}>
                  <span className="block text-[10px] font-bold text-gray-400 uppercase">{k}</span>
                  <span className="font-bold text-gray-800 break-words">{v || '—'}</span>
                </div>
              ))}
            </div>
            <div className="bg-gray-50 border border-gray-200 rounded-2xl p-4 space-y-3">
              <div>
                <span className="block text-[10px] font-bold text-gray-400 uppercase">PPPoE dari RunsNet</span>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-black text-gray-800 flex-1 break-all">{detail.pppoe_username || 'Belum terbaca dari RunsNet'}</span>
                  {detail.pppoe_username && <button type="button" onClick={() => copyToClipboard('detail-user', detail.pppoe_username)} className="p-1.5 bg-white border border-gray-200 rounded-lg">{copiedField === 'detail-user' ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}</button>}
                </div>
                <div className="flex items-center gap-2 mt-1">
                  <span className="text-sm font-black text-gray-800 flex-1 break-all">{detail.pppoe_password || '—'}</span>
                  {detail.pppoe_password && <button type="button" onClick={() => copyToClipboard('detail-pass', detail.pppoe_password)} className="p-1.5 bg-white border border-gray-200 rounded-lg">{copiedField === 'detail-pass' ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}</button>}
                </div>
                {detail.pppoe_username && detail.pppoe_password && (
                  <button type="button" onClick={() => copyToClipboard('detail-both', `${detail.pppoe_username} / ${detail.pppoe_password}`)} className="mt-2 text-[11px] font-black text-emerald-700 bg-emerald-50 px-3 py-1.5 rounded-full active:scale-95">Salin PPPoE</button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div><span className="block text-[10px] font-bold text-gray-400 uppercase">PPPoE di MikroTik</span><span className="font-bold text-gray-800">{detail.pppoe_mikrotik_status === 'aktif' ? `Aktif · ${fmtJam(detail.pppoe_active_at)}` : 'Menunggu aktif'}</span></div>
                <div><span className="block text-[10px] font-bold text-gray-400 uppercase">WO RunsNet</span><span className="font-bold text-gray-800">{detail.wo_status === 'selesai' ? `Selesai · ${fmtJam(detail.wo_completed_at)}` : 'Menunggu'}</span></div>
              </div>
            </div>
            <div className="bg-white border border-gray-200 rounded-2xl p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h4 className="text-sm font-black text-gray-900">Status Otomatisasi Pelanggan Baru</h4>
                  <p className="text-[11px] text-gray-400">{detail.customer_name} · {provisioningSummary(detail.provisioning, detail).done}/{provisioningSummary(detail.provisioning, detail).total} sistem selesai. WO RunsNet ditampilkan terpisah dan tidak menghalangi otomatisasi lain.</p>
                </div>
                <span className={`shrink-0 text-[10px] font-black px-2 py-1 rounded-full ${provisioningSummary(detail.provisioning, detail).complete ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{provisioningSummary(detail.provisioning, detail).complete ? 'Otomatisasi tuntas' : 'Otomatisasi berjalan'}</span>
              </div>
              <div className="space-y-2">
                {PROVISIONING_SYSTEMS.map((system) => {
                  const entry = normalizeProvisioning(detail.provisioning, detail)[system];
                  const badge = entry.status === 'selesai'
                    ? 'bg-emerald-50 text-emerald-700'
                    : entry.status === 'gagal'
                      ? 'bg-red-50 text-red-700'
                      : entry.status === 'proses'
                        ? 'bg-sky-50 text-sky-700'
                        : 'bg-amber-50 text-amber-700';
                  return (
                    <div key={system} className="flex items-start justify-between gap-3 bg-gray-50 border border-gray-100 rounded-xl px-3 py-2">
                      <div className="min-w-0">
                        <span className="block text-xs font-black text-gray-800">{PROVISIONING_LABELS[system]}</span>
                        {entry.note && <span className="block text-[11px] text-gray-500 break-words">{entry.note}</span>}
                        {entry.updated_at && <span className="block text-[10px] text-gray-400">{fmtJam(entry.updated_at)}</span>}
                      </div>
                      <span className={`shrink-0 text-[10px] font-black px-2 py-1 rounded-full ${badge}`}>{PROVISIONING_STATUS_LABELS[entry.status]}</span>
                    </div>
                  );
                })}
              </div>
              {detail.provisioning_next_retry_at && !provisioningSummary(detail.provisioning, detail).complete && (
                <p className="text-[11px] text-gray-400">Pemeriksaan otomatis berikut: {fmtJam(detail.provisioning_next_retry_at)}{detail.provisioning_attempts ? ` · sudah ${detail.provisioning_attempts} kali diperiksa` : ''}</p>
              )}
            </div>
            <button type="button" onClick={() => setDetail(null)} className="w-full bg-emerald-600 text-white font-black py-3.5 rounded-2xl active:scale-95">Tutup</button>
          </div>
        </div>
      )}

      {showKtpScanner && (
        <KtpScanner onApply={handleKtpApply} onClose={() => setShowKtpScanner(false)} />
      )}
    </div>
  );
};

export default TambahPelangganRunsnet;
