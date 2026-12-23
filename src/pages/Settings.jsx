import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useSearchParamSync } from '../hooks/useSearchParamSync';
import {
  Building2, Trash2, 
  AlertTriangle, Printer, User, LogOut, Image, 
  Activity, CheckCircle2, XCircle, Send,
  Zap, RefreshCw, Server, ShieldCheck, Crown, SlidersHorizontal, Users, MessageCircle,
  Webhook, ExternalLink, ZoomIn, X, ChevronDown, ChevronUp, 
  ImagePlus, Loader2, FileText, BellRing, Menu
} from 'lucide-react';
import { formatRupiah } from '../utils/format';
import MoneyInput from '../components/MoneyInput';
import { supabase } from '../lib/supabase';
import { testBillingSystemConnection, getEbillingLogs, clearEbillingLogs } from '../utils/billingApi';
import AdminAccountsPanel from '../components/AdminAccountsPanel';
import AdminIsolirReminderPanel from '../components/AdminIsolirReminderPanel';
import RunsnetSyncPanel from '../components/RunsnetSyncPanel';
import InstansiInvoiceSettingsPanel from '../components/InstansiInvoiceSettingsPanel';
import ToggleSwitch from '../components/ToggleSwitch';
import NocConnectionCard from '../components/NocConnectionCard';
import SheetModal from '../components/SheetModal';
import { resizeImageFile } from '../utils/imageResize';
import { forceUpdate, BUILD_TIME } from '../utils/appUpdate';
import { MAP_ICON_TYPES, MAP_ICON_COLORS, getDeterministicColor, getInitials } from '../utils/adminMapIcons';
import { normalizeAdminAccess, hasPermission, visibleMenusForRole, PERMISSION_MODULES } from '../utils/permissions';
import { notifySaved } from '../utils/savedToast';

const parseLogDetail = (detail) => {
  if (!detail) return {};
  if (typeof detail === 'object') return detail;
  try {
    return JSON.parse(detail);
  } catch {
    return { raw: String(detail) };
  }
};

const Settings = ({ 
  packages, onAddPackage, onDeletePackage, companyInfo, setCompanyInfo, 
  btDevice, isConnecting, connectBluetooth, disconnectBluetooth, reconnectBluetooth, savedDeviceName,
  deferredPrompt, onInstall, onSyncNoc, onImportNoc, onUpdateMyName, session,
  customers = [], transactions = []
}) => {
  const [newPkgName, setNewPkgName] = useState('');
  const [newPkgPrice, setNewPkgPrice] = useState('');
  const [myName, setMyName] = useState('');
  const [savingMyName, setSavingMyName] = useState(false);
  const [myNameError, setMyNameError] = useState(null);

  // Kustomisasi Icon Map Akun Sendiri
  const myAccess = normalizeAdminAccess(session?.profile?.allowed_paths);
  const myIconConfig = myAccess.map_icon || {};
  const [myIconType, setMyIconType] = useState(myIconConfig.type || (session?.profile?.role === 'superadmin' ? 'crown' : 'motor'));
  const [myIconColor, setMyIconColor] = useState(myIconConfig.color || getDeterministicColor(session?.user?.id || session?.profile?.full_name || 'Admin'));
  const [myIconLabel, setMyIconLabel] = useState(myIconConfig.label || getInitials(session?.profile?.full_name || 'Admin'));
  const [savingMyIcon, setSavingMyIcon] = useState(false);
  const [myIconSaved, setMyIconSaved] = useState(false);

  // Icon peta mengikuti perubahan allowed_paths dari session; disesuaikan saat render, bukan di effect
  const sessionAllowedPaths = session?.profile?.allowed_paths;
  const [lastAllowedPaths, setLastAllowedPaths] = useState(sessionAllowedPaths);
  if (sessionAllowedPaths !== lastAllowedPaths) {
    setLastAllowedPaths(sessionAllowedPaths);
    if (sessionAllowedPaths) {
      const acc = normalizeAdminAccess(sessionAllowedPaths);
      if (acc.map_icon) {
        if (acc.map_icon.type) setMyIconType(acc.map_icon.type);
        if (acc.map_icon.color) setMyIconColor(acc.map_icon.color);
        if (acc.map_icon.label) setMyIconLabel(acc.map_icon.label);
      }
    }
  }

  const saveMyMapIcon = async () => {
    if (!session?.user?.id) return;
    setSavingMyIcon(true);
    setMyIconSaved(false);
    try {
      const current = normalizeAdminAccess(session?.profile?.allowed_paths);
      const updated = {
        ...current,
        map_icon: {
          type: myIconType,
          color: myIconColor,
          label: (myIconLabel || getInitials(myName || 'Admin')).substring(0, 3).toUpperCase(),
        },
      };

      const { error } = await supabase
        .from('admin_profiles')
        .update({ allowed_paths: updated })
        .eq('id', session.user.id);

      if (error) throw error;
      setMyIconSaved(true);
      notifySaved('Icon peta berhasil tersimpan');
      setTimeout(() => setMyIconSaved(false), 2500);
    } catch (err) {
      alert('Gagal menyimpan icon peta: ' + err.message);
    } finally {
      setSavingMyIcon(false);
    }
  };

  const [localCompany, setLocalCompany] = useState(() => ({
    ...companyInfo,
    whatsappEnabled: companyInfo?.whatsappEnabled ?? (typeof window !== 'undefined' ? localStorage.getItem('whatsapp_enabled') !== 'false' : true),
  }));

  const [isTestingApi, setIsTestingApi] = useState(false);
  const [isSyncingCust, setIsSyncingCust] = useState(false);
  const [syncCustResult, setSyncCustResult] = useState(null);
  const [pickedNoc, setPickedNoc] = useState([]);
  const [isImportingNoc, setIsImportingNoc] = useState(false);
  const [testApiResult, setTestApiResult] = useState(null);
  const [ebillingLogs, setEbillingLogs] = useState([]);
  const [livePingStatus, setLivePingStatus] = useState(null);
  const [searchParams, setSearchParams] = useSearchParams();
  // Tab tersimpan bisa tidak tersedia untuk akun ini (mis. tab superadmin saat "Lihat sebagai Admin");
  // tab yang dipakai (activeTab) jatuh ke Umum, lihat di bawah TABS.
  const [selectedTab, setActiveTab] = useState(() => {
    return searchParams.get('tab') || localStorage.getItem('kasir_settings_tab') || 'umum';
  });

  useSearchParamSync(setSearchParams, 'tab', selectedTab, 'umum', 'kasir_settings_tab');
  const [whatsappTestNumber, setWhatsappTestNumber] = useState('');
  const [showWaTest, setShowWaTest] = useState(false);
  const [showTabMenu, setShowTabMenu] = useState(false);
  const [showMyAccess, setShowMyAccess] = useState(false);
  const [showWaInbound, setShowWaInbound] = useState(null); // 'info' | 'sim'
  const [isTestingWhatsapp, setIsTestingWhatsapp] = useState(false);
  const [whatsappTestResult, setWhatsappTestResult] = useState(null);
  const [whatsappLogs, setWhatsappLogs] = useState([]);

  // Simulasi Webhook Lokal (Auto-payment test langsung dari localhost)
  const [simCustomerPhone, setSimCustomerPhone] = useState('');
  const [simType, setSimType] = useState('photo'); // 'photo' | 'text'
  const [simProofFile, setSimProofFile] = useState(null);
  const [simProofPreview, setSimProofPreview] = useState(null);
  const [isSimulating, setIsSimulating] = useState(false);
  const [simResult, setSimResult] = useState(null);

  const isLocalhost = typeof window !== 'undefined' && (
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1' ||
    window.location.hostname.startsWith('192.168.') ||
    window.location.hostname.startsWith('10.')
  );

  const [logFilter, setLogFilter] = useState('all');
  const [expandedLogId, setExpandedLogId] = useState(null);
  const [previewImageModal, setPreviewImageModal] = useState(null);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);

  const loadWhatsappLogs = async (showLoading = false) => {
    if (showLoading) setIsLoadingLogs(true);
    try {
      const query = supabase.from('whatsapp_logs').select('*');
      const res = typeof query?.order === 'function'
        ? await query.order('sent_at', { ascending: false }).limit(60)
        : await query;
      if (res?.data) setWhatsappLogs(res.data);
    } catch (err) {
      console.warn('Gagal memuat whatsapp_logs:', err);
    } finally {
      if (showLoading) setIsLoadingLogs(false);
    }
  };

  const handleUploadRealProof = async (e, log) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const resized = await resizeImageFile(file, 1000, { type: 'image/jpeg', quality: 0.85 });
      const detail = parseLogDetail(log.response_detail);
      detail.mediaUrl = resized;
      detail.needsPhotoAttachment = false;

      // 1. Cari transactionId jika belum ada di log
      let trxId = detail.transactionId;
      if (!trxId) {
        const custName = detail.customerName || log.sender_name;
        if (custName) {
          const { data: matchedTrx } = await supabase.from('transactions')
            .select('id, invoice_number, price')
            .ilike('customer_name', `%${custName.trim()}%`)
            .order('date', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (matchedTrx?.id) {
            trxId = matchedTrx.id;
            detail.transactionId = trxId;
            if (!detail.invoice) detail.invoice = matchedTrx.invoice_number;
            if (!detail.nominal) detail.nominal = matchedTrx.price;
          }
        }
      }

      // 2. Simpan foto asli ke whatsapp_logs
      await supabase.from('whatsapp_logs').update({
        response_detail: JSON.stringify(detail)
      }).eq('id', log.id);

      // 3. Jika ada transaksi terkait, simpan ke runsnet_proofs
      if (trxId) {
        await supabase.from('runsnet_proofs').upsert({
          transaction_id: trxId,
          image: resized,
          uploaded_by_name: session?.profile?.full_name || 'Admin WhatsApp',
          created_at: new Date().toISOString()
        }, { onConflict: 'transaction_id' });
      }

      window.dispatchEvent(new CustomEvent('kasir:proof-updated', { detail: { transactionId: trxId } }));
      await loadWhatsappLogs(true);
      notifySaved('Foto bukti berhasil tersimpan');
    } catch (err) {
      alert('Gagal mengunggah foto bukti: ' + err.message);
    }
  };

  // Membuka tab WhatsApp memulai pengambilan data (dengan indikator loading) lalu polling tiap 8 detik
  useEffect(() => {
    if (selectedTab === 'whatsapp') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- memulai fetch + indikator loading
      loadWhatsappLogs(true);
      const interval = setInterval(() => {
        loadWhatsappLogs(false);
      }, 8000);
      return () => clearInterval(interval);
    }
  }, [selectedTab]);


  const currentUser = session?.user;
  const isSuper = session?.profile?.role === 'superadmin';
  const can = (perm) => hasPermission(session?.profile?.role, perm, session?.profile?.allowed_paths);
  const canToko = can('settings.company') || can('settings.packages');
  const myFullName = session?.profile?.full_name || '';

  // Kolom nama mengikuti nama profil yang sedang login; disesuaikan saat render, bukan di effect
  const [lastMyFullName, setLastMyFullName] = useState(null);
  if (myFullName !== lastMyFullName) {
    setLastMyFullName(myFullName);
    setMyName(myFullName);
  }

  // Nama tampilan akun yang SEDANG login (header, struk) — tiap admin/superadmin mengatur miliknya
  // sendiri, bukan satu nama bersama untuk semua akun (lihat handleUpdateMyName di App.jsx).
  const saveMyName = async () => {
    const trimmed = myName.trim();
    if (!trimmed || trimmed === myFullName) { setMyName(myFullName); return; }
    setSavingMyName(true);
    setMyNameError(null);
    const error = await onUpdateMyName?.(trimmed);
    if (error) setMyNameError(error);
    setSavingMyName(false);
  };

  const TABS = [
    { key: 'umum', label: 'Umum', icon: SlidersHorizontal },
    ...(canToko ? [{ key: 'toko', label: 'Toko', icon: Building2 }] : []),
    ...(can('settings.company') ? [{ key: 'invoice-instansi', label: 'Invoice Instansi', icon: FileText }] : []),
    ...(isSuper || can('whatsapp.logs') ? [{ key: 'whatsapp', label: 'WhatsApp', icon: MessageCircle }] : []),
    ...(isSuper ? [
      { key: 'ebilling', label: 'E-Billing', icon: Activity },
      { key: 'admin', label: 'Admin', icon: Users },
      { key: 'pengingat-admin', label: 'Pengingat Admin', icon: BellRing },
      { key: 'runsnet', label: 'Runsnet', icon: Zap },
    ] : []),
  ];

  const activeTab = TABS.some((t) => t.key === selectedTab) ? selectedTab : 'umum';
  const activeTabInfo = TABS.find((t) => t.key === activeTab);

  const [isUpdatingApp, setIsUpdatingApp] = useState(false);
  const handleForceUpdate = async () => {
    if (!window.confirm('Muat ulang aplikasi ke versi terbaru? Struk atau isian yang belum disimpan akan hilang.')) return;
    setIsUpdatingApp(true);
    await forceUpdate();
  };

  // Tombol "Test Ping" WhatsApp: kirim satu pesan tes sungguhan lewat server KAsir -> aplikasi Monitoring (NOC).
  const handleTestWhatsapp = async () => {
    if (!localCompany.apiMonitoringUrl || !localCompany.apiMonitoringKey) {
      setWhatsappTestResult({ success: false, message: 'Isi URL dan API Key aplikasi Monitoring terlebih dahulu.' });
      return;
    }
    if (!whatsappTestNumber.trim()) {
      setWhatsappTestResult({ success: false, message: 'Isi nomor WhatsApp tujuan tes (contoh: 628123456789).' });
      return;
    }
    setIsTestingWhatsapp(true);
    setWhatsappTestResult(null);
    try {
      const { data: { session: authSession } } = await supabase.auth.getSession();
      const response = await fetch('/api/whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authSession?.access_token}` },
        body: JSON.stringify({ action: 'ping', url: localCompany.apiMonitoringUrl, apiKey: localCompany.apiMonitoringKey, to: whatsappTestNumber.trim(), senderName: myFullName || null }),
      });
      const result = await response.json();
      if (response.ok && result.ok) {
        setWhatsappTestResult({ success: true, message: `Pesan tes masuk antrean Hermes, terkirim ke ${whatsappTestNumber.trim()} dalam ±10 detik.`, detail: JSON.stringify(result.body) });
      } else {
        setWhatsappTestResult({ success: false, message: result.error || result.body?.message || result.body?.data?.error || 'Aplikasi Monitoring menolak permintaan.', detail: JSON.stringify(result.body || result) });
      }
      loadWhatsappLogs();
    } catch (err) {
      setWhatsappTestResult({ success: false, message: 'Gagal menghubungi server: ' + err.message });
    }
    setIsTestingWhatsapp(false);
  };

  // Uji Simulasi Webhook Lokal (Auto-payment test langsung dari localhost tanpa tunnel)
  const handleSimulateWebhook = async () => {
    const targetPhone = simCustomerPhone.trim();
    if (!targetPhone) {
      setSimResult({ success: false, message: 'Pilih pelanggan atau masukkan nomor WhatsApp terlebih dahulu.' });
      return;
    }
    setIsSimulating(true);
    setSimResult(null);
    try {
      const payload = {
        action: 'simulate-inbound',
        phone: targetPhone,
        message: simType === 'photo' 
          ? 'Halo admin, saya sudah transfer pembayaran internet bulanan. Mohon dicek ya 🙏' 
          : 'Halo admin kasir, tagihan internet saya sudah lunas dibayar via transfer',
        media_url: simType === 'photo' ? (simProofFile || null) : null,
        type: simType === 'photo' ? 'image' : 'text',
      };

      const response = await fetch('/api/whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
        body: JSON.stringify(payload),
      });

      const result = await response.json();
      if (response.ok && result.ok) {
        if (result.status !== 'auto_payment_success') {
          const skipText = {
            ignored_not_proof: 'Pesan tanpa foto/dokumen bukti diabaikan (percakapan dijawab bot Hermes). Tidak ada pembayaran dicatat.',
            ignored_unregistered: `Nomor ${targetPhone} bukan pelanggan terdaftar, pesan diabaikan.`,
            already_paid_this_month: `${result.transaction?.customer_name || 'Pelanggan'} sudah LUNAS bulan ini. Tidak dibuat transaksi baru; ditandai cek manual di log.`,
            manual_review_required: 'Pengirim hanya cocok lewat nama, pembayaran tidak diproses otomatis; ditandai cek manual di log.',
          };
          setSimResult({
            success: true,
            status: result.status,
            isProofRequired: true,
            message: skipText[result.status] || result.message || result.status,
            transaction: null,
            replySent: false,
          });
        } else {
          setSimResult({
            success: true,
            status: result.status,
            isProofRequired: false,
            message: `Simulasi Auto-Payment Berhasil: Bukti foto struk diverifikasi, transaksi LUNAS dicatat untuk ${result.customer || targetPhone}, status pelanggan AKTIF, dan pesan konfirmasi WhatsApp terkirim!`,
            transaction: result.transaction,
            replySent: result.replySent,
          });

          // Beritahu App.jsx agar daftar transaksi & status pelanggan langsung ter-update di UI tanpa perlu refresh
          if (result.transaction) {
            window.dispatchEvent(new CustomEvent('kasir:auto-payment-success', {
              detail: { transaction: result.transaction, customerName: result.customer }
            }));
          }
        }
      } else {
        setSimResult({
          success: false,
          message: result.error || 'Simulasi ditolak server lokal.',
          detail: typeof result === 'object' ? JSON.stringify(result) : String(result),
        });
      }
      loadWhatsappLogs();
    } catch (err) {
      setSimResult({ success: false, message: 'Gagal menghubungi server lokal: ' + err.message });
    } finally {
      setIsSimulating(false);
    }
  };


  // Sinkronkan salinan lokal saat companyInfo berubah (dan saat pertama render), pastikan API Key
  // terbaca dari localStorage; disesuaikan saat render, bukan di effect
  const [syncedCompanyInfo, setSyncedCompanyInfo] = useState(null);
  if (companyInfo !== syncedCompanyInfo) {
    setSyncedCompanyInfo(companyInfo);
    setLocalCompany({
      ...companyInfo,
      apiMonitoringKey: companyInfo.apiMonitoringKey || localStorage.getItem('api_monitoring_key') || '',
    });
    setEbillingLogs(getEbillingLogs());
  }

  // Periodic Live Ping Heartbeat (Menjalankan tes ping tiap 10 detik saat API Key ada)
  useEffect(() => {
    const activeKey = localCompany.apiMonitoringKey || localStorage.getItem('api_monitoring_key') || '';
    if (!activeKey) return;

    const runPing = async () => {
      const res = { success: true, message: 'Konfigurasi NOC terpasang. Tekan Tes Ping untuk uji server aktif.', status: 'TERPASANG' };
      setLivePingStatus(res);
      setEbillingLogs(getEbillingLogs());
    };

    runPing();
    const intervalId = setInterval(runPing, 10000);
    return () => clearInterval(intervalId);
  }, [localCompany.apiMonitoringKey]);

  const handleTestApi = async () => {
    if (!localCompany.apiMonitoringKey) {
      setTestApiResult({ 
        success: false, 
        message: 'Harap isi API Key Aplikasi Monitoring terlebih dahulu.' 
      });
      return;
    }
    setIsTestingApi(true);
    setTestApiResult(null);
    try {
      const { data: { session: authSession } } = await supabase.auth.getSession();
      const response = await fetch('/api/whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authSession?.access_token}` },
        body: JSON.stringify({ action: 'noc-ping' }),
      });
      const result = await response.json();
      setTestApiResult(response.ok && result.success
        ? { success: true, message: result.message, status: result.server || 'OK' }
        : { success: false, message: result.error || result.message || 'Tes ping gagal. Login ulang bila token tidak valid.' });
    } catch (err) {
      setTestApiResult({ success: false, message: 'Gagal menghubungi server Kasir: ' + err.message });
    }
    setIsTestingApi(false);
  };

  const handleLogout = async () => {
    if (window.confirm('Yakin ingin keluar dari aplikasi? Anda harus login kembali saat masuk.')) {
      localStorage.removeItem('device_unlocked');
      localStorage.removeItem('kasir_user');
      try {
        await supabase.auth.signOut();
      } catch (e) {
        console.warn('Signout note:', e);
      }
      window.location.reload();
    }
  };

  const handleLocalChange = (e) => {
    const { name, value } = e.target;
    setLocalCompany({ ...localCompany, [name]: value });
  };

  // URL & API key NOC disimpan dari lembar "Koneksi NOC" (dipakai WhatsApp, E-Billing, sinkron pelanggan).
  const saveNocConnection = (apiMonitoringUrl, apiMonitoringKey) => {
    const updated = { ...localCompany, apiMonitoringUrl, apiMonitoringKey };
    setLocalCompany(updated);
    setCompanyInfo(updated);
    localStorage.setItem('api_monitoring_key', apiMonitoringKey);
  };

  const handleBlur = () => {
    // Only update if there's a difference
    if (JSON.stringify(localCompany) !== JSON.stringify(companyInfo)) {
      setCompanyInfo(localCompany);
    }
  };

  const handleLogoUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const logo = await resizeImageFile(file);
      const updated = { ...localCompany, logo };
      setLocalCompany(updated);
      setCompanyInfo(updated);
    } catch (err) {
      alert('Gagal memproses logo: ' + err.message);
    }
  };

  const handleAddPkg = () => {
    if(newPkgName && newPkgPrice) {
      onAddPackage(newPkgName, newPkgPrice);
      setNewPkgName('');
      setNewPkgPrice('');
    }
  };

  const isConnected = btDevice && btDevice.gatt.connected;

  return (
    <div className="pb-32 bg-gray-50 min-h-screen animate-in fade-in duration-300 web:p-6 web:pb-8 web:grid web:grid-cols-[220px_minmax(0,1fr)] web:gap-6 web:items-start">
      {/* New Gradient Header (web: judul sudah ada di header aplikasi) */}
      <div className="px-5 pt-6 pb-5 bg-gradient-to-br from-blue-600 to-blue-800 text-white rounded-b-[1.75rem] shadow-lg mb-4 web:hidden">
        <div className="flex items-center gap-3">
          {TABS.length > 1 ? (
            <button
              type="button"
              onClick={() => setShowTabMenu(true)}
              aria-label="Buka menu pengaturan"
              className="w-11 h-11 bg-white/20 hover:bg-white/30 active:scale-95 rounded-xl flex items-center justify-center border border-white/30 shrink-0 transition"
            >
              <Menu size={22} />
            </button>
          ) : (
            <div className="w-11 h-11 bg-white/20 rounded-xl flex items-center justify-center border border-white/30 shrink-0">
              <SlidersHorizontal size={22} />
            </div>
          )}
          <div className="min-w-0">
            <h1 className="text-lg font-extrabold leading-tight">Pengaturan{activeTabInfo && TABS.length > 1 ? <span className="font-semibold text-blue-100"> · {activeTabInfo.label}</span> : null}</h1>
            <p className="text-blue-100 text-[11px] font-medium truncate">{isSuper ? 'Super Admin' : 'Admin'} · {currentUser?.email || 'KAsir'}</p>
          </div>
        </div>
      </div>

      {/* HP: daftar kategori dibuka dari tombol garis tiga di banner (halaman lebih lega) */}
      {showTabMenu && (
        <SheetModal title="Menu Pengaturan" onClose={() => setShowTabMenu(false)}>
          <div className="grid grid-cols-3 gap-1.5">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => { setActiveTab(tab.key); setShowTabMenu(false); }}
                  className={`flex flex-col items-center justify-center gap-1 py-3 rounded-xl text-[11px] font-bold text-center leading-tight border transition ${active ? 'bg-blue-50 border-blue-200 text-blue-600' : 'bg-white border-gray-100 text-gray-600 hover:bg-gray-50'}`}
                >
                  <Icon size={18} strokeWidth={active ? 2.5 : 2} />
                  {tab.label}
                </button>
              );
            })}
          </div>
        </SheetModal>
      )}

      {/* Web: kategori pengaturan sebagai menu samping */}
      {TABS.length > 1 && (
        <div className="hidden web:block web:sticky web:top-4 web:space-y-3">
          <div className="hidden web:flex items-center gap-3 p-3 bg-white border border-gray-200 rounded-2xl shadow-xs">
            <div className="w-10 h-10 bg-blue-50 text-blue-600 rounded-xl flex items-center justify-center shrink-0">
              <SlidersHorizontal size={20} />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-extrabold text-gray-800 leading-tight">{isSuper ? 'Super Admin' : 'Admin'}</p>
              <p className="text-xs text-gray-500 truncate">{currentUser?.email || 'KAsir'}</p>
            </div>
          </div>
          <div className="grid gap-1 p-1 bg-gray-100 rounded-2xl web:flex web:flex-col web:p-2 web:bg-white web:border web:border-gray-200 web:shadow-xs" style={{ gridTemplateColumns: `repeat(${TABS.length}, minmax(0, 1fr))` }}>
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  className={`flex flex-col items-center justify-center gap-1 py-2 rounded-xl text-[10px] font-bold text-center leading-tight transition-all web:flex-row web:justify-start web:gap-3 web:px-3 web:py-2.5 web:text-sm web:text-left ${active ? 'bg-white text-blue-600 shadow-sm web:bg-blue-50 web:shadow-none' : 'text-gray-500 web:hover:bg-gray-50 web:hover:text-gray-800'}`}
                >
                  <Icon size={17} strokeWidth={active ? 2.5 : 2} />
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="px-4 space-y-6 web:px-0 web:col-start-2 web:min-w-0 web:[&>div>h2]:text-[13px] web:[&>div>div.p-5]:p-6 web:[&>div>div.p-5]:rounded-2xl">
        {activeTab === 'umum' && (
        <>
        {/* Section: Koneksi Hardware */}
        {can('settings.printer') && (
        <div>
          <h2 className="text-xs font-black text-gray-400 uppercase tracking-[0.2em] mb-3 ml-1">Koneksi Hardware</h2>
          <div className="bg-white p-5 rounded-xl border border-gray-100 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${isConnected ? 'bg-green-50 text-green-600' : 'bg-gray-50 text-gray-400'}`}>
                  <Printer size={24} />
                </div>
                <div>
                  <p className="text-sm font-bold text-gray-800">Printer Bluetooth</p>
                  <p className={`text-[10px] font-bold uppercase ${isConnected ? 'text-green-500' : 'text-gray-400'}`}>
                    {isConnected ? `Terhubung: ${btDevice.name}` : (savedDeviceName ? 'Tersimpan (Terputus)' : 'Belum Dipasangkan')}
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                {!isConnected && savedDeviceName && (
                  <button onClick={reconnectBluetooth} disabled={isConnecting} className="text-[10px] font-bold text-blue-600 bg-blue-50 px-3 py-2 rounded-lg active:scale-95 transition-all">Sambung</button>
                )}
                <button onClick={isConnected ? disconnectBluetooth : connectBluetooth} disabled={isConnecting} className={`text-[10px] font-bold px-3 py-2 rounded-lg active:scale-95 transition-all ${isConnected ? 'text-red-600 bg-red-50' : 'text-blue-600 bg-blue-50'}`}>
                  {isConnecting ? '...' : (isConnected ? 'Putus' : 'Cari')}
                </button>
              </div>
            </div>
          </div>
        </div>

        )}

        {/* Section: PWA Install (Conditional) */}
        {deferredPrompt && (
          <div className="bg-gradient-to-br from-indigo-600 to-purple-700 p-6 rounded-xl shadow-lg text-white relative overflow-hidden">
            <div className="relative z-10">
              <h3 className="font-bold text-lg flex items-center gap-2 mb-2">
                <Printer size={22}/> Instal Aplikasi KAsir
              </h3>
              <p className="text-xs opacity-90 mb-5 leading-relaxed">Instal aplikasi untuk akses instan dan fitur printer yang lebih stabil.</p>
              <button onClick={onInstall} className="w-full bg-white text-indigo-600 font-black py-3 rounded-lg shadow-md active:scale-95 transition-all">Pasang Sekarang</button>
            </div>
            <div className="absolute -right-4 -bottom-4 w-24 h-24 bg-white/10 rounded-full blur-2xl"></div>
          </div>
        )}

        {/* Section: Profil Admin */}
        <div>
          <h2 className="text-xs font-black text-gray-400 uppercase tracking-[0.2em] mb-3 ml-1">Profil & Akun Pengguna</h2>
          <div className="bg-white p-5 rounded-xl border border-gray-100 shadow-sm space-y-4">
            
            {/* Akun Yang Sedang Login */}
            <div className="p-3.5 bg-slate-50 border border-slate-100 rounded-xl flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center text-white ${isSuper ? 'bg-gradient-to-tr from-purple-600 to-indigo-600 shadow-sm' : 'bg-blue-600 shadow-sm'}`}>
                  {isSuper ? <Crown size={18} /> : <ShieldCheck size={18} />}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-gray-800">{myFullName || (isSuper ? 'Super Administrator' : 'Admin Kasir')}</span>
                    <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${isSuper ? 'bg-purple-100 text-purple-700' : 'bg-blue-100 text-blue-700'}`}>
                      {isSuper ? 'Super Admin' : 'Admin'}
                    </span>
                  </div>
                  <p className="text-[11px] text-gray-500 font-mono mt-0.5">{currentUser?.email || 'admin@kasir.com'}</p>
                </div>
              </div>
              <button 
                type="button" 
                onClick={handleLogout} 
                className="text-[11px] font-bold text-red-600 bg-red-50 hover:bg-red-100 px-3 py-1.5 rounded-lg transition-colors"
              >
                Ganti Akun
              </button>
            </div>

            {/* Nama akun ini SENDIRI — tiap admin/superadmin punya namanya masing-masing, bukan satu nama bersama.
                Ini yang tampil di header di atas dan sebagai nama kasir di struk transaksi akun ini. */}
            <div className="flex items-center gap-4 pt-1">
              <div className="w-12 h-12 bg-blue-50 text-blue-600 rounded-xl flex items-center justify-center shrink-0">
                <User size={24} />
              </div>
              <div className="flex-1">
                <label className="block text-[10px] font-bold text-gray-400 uppercase">Nama Saya (tampil di header & struk)</label>
                <input
                  name="myName"
                  value={myName}
                  onChange={(e) => setMyName(e.target.value)}
                  onBlur={saveMyName}
                  disabled={savingMyName}
                  type="text"
                  placeholder="Nama Anda"
                  className="font-bold text-gray-800 bg-transparent border-none p-0 w-full outline-none text-base disabled:opacity-60"
                />
                {myNameError && <p className="text-[10px] text-red-600 font-semibold mt-0.5">{myNameError}</p>}
              </div>
            </div>

            {/* Custom Icon & Marker Peta Saya (Live Preview) */}
            <div className="pt-4 border-t border-gray-100 space-y-3.5">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Icon & Marker Peta Saya</p>
                  <p className="text-[11px] text-gray-500">Tampilan pin unik akun Anda di peta rute kunjungan</p>
                </div>
                {myIconSaved && (
                  <span className="text-[10px] font-black text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full flex items-center gap-1">
                    <CheckCircle2 size={12} /> Tersimpan
                  </span>
                )}
              </div>

              {/* Live Preview Card */}
              <div className="p-4 bg-gradient-to-b from-slate-50 to-slate-100/60 border border-slate-200/80 rounded-2xl flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="flex flex-col items-center">
                  <div className="relative flex flex-col items-center" style={{ filter: 'drop-shadow(0 4px 6px rgba(0,0,0,0.35))' }}>
                    <div style={{ position: 'relative', width: 44, height: 44, borderRadius: '9999px', background: myIconColor, border: '3px solid #ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ffffff', boxShadow: '0 2px 5px rgba(0,0,0,0.25)' }}>
                      <span dangerouslySetInnerHTML={{ __html: (MAP_ICON_TYPES.find(t => t.id === myIconType) || MAP_ICON_TYPES[0]).svg.replace('width="18"', 'width="22"').replace('height="18"', 'height="22"') }} />
                      <div style={{ position: 'absolute', top: -5, right: -5, background: '#ffffff', color: myIconColor, fontSize: 10, fontWeight: 900, padding: '1px 3.5px', borderRadius: '9999px', border: `1.5px solid ${myIconColor}`, lineHeight: 1 }}>
                        {myIconLabel || getInitials(myName || 'Saya')}
                      </div>
                    </div>
                    <div style={{ width: 0, height: 0, borderLeft: '5px solid transparent', borderRight: '5px solid transparent', borderTop: `6px solid ${myIconColor}`, marginTop: -1.5 }} />
                    <div className="mt-1 bg-slate-900/85 text-white text-[9px] font-extrabold px-2 py-0.5 rounded-md whitespace-nowrap shadow-xs">
                      {myName || 'Saya'}
                    </div>
                  </div>
                  <span className="text-[9px] text-gray-400 mt-1 italic">Pratinjau Marker di Peta</span>
                </div>

                <div className="flex-1 w-full space-y-2.5">
                  {/* Pilihan Jenis */}
                  <div>
                    <span className="text-[9px] font-black text-gray-400 uppercase">Jenis Icon:</span>
                    <div className="grid grid-cols-4 sm:grid-cols-7 gap-1 mt-1">
                      {MAP_ICON_TYPES.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setMyIconType(t.id)}
                          className={`flex flex-col items-center gap-0.5 p-1.5 rounded-xl border text-[9px] font-bold transition-all ${myIconType === t.id ? 'border-blue-500 bg-blue-50 text-blue-700 shadow-xs' : 'border-gray-200 text-gray-500 hover:bg-white'}`}
                        >
                          <span className="text-base">{t.iconText}</span>
                          <span className="text-[8px] truncate">{t.label.split(' ')[0]}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Pilihan Warna */}
                  <div>
                    <span className="text-[9px] font-black text-gray-400 uppercase">Warna Tema:</span>
                    <div className="flex gap-1.5 mt-1 flex-wrap">
                      {MAP_ICON_COLORS.map((c) => (
                        <button
                          key={c.value}
                          type="button"
                          onClick={() => setMyIconColor(c.value)}
                          className={`w-7 h-7 rounded-lg border-2 transition-all ${myIconColor === c.value ? 'border-gray-900 scale-110 ring-2 ring-offset-1 ring-gray-300' : 'border-transparent hover:scale-105'}`}
                          style={{ background: c.value }}
                          title={c.name}
                        />
                      ))}
                    </div>
                  </div>

                  {/* Inisial & Tombol Simpan */}
                  <div className="flex items-center gap-2 pt-1">
                    <div className="w-20">
                      <input
                        type="text"
                        maxLength={3}
                        value={myIconLabel}
                        onChange={(e) => setMyIconLabel(e.target.value.toUpperCase())}
                        placeholder="Inisial"
                        className="w-full p-2 bg-white border border-gray-200 rounded-xl outline-none text-xs font-black text-center uppercase"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={saveMyMapIcon}
                      disabled={savingMyIcon}
                      className="flex-1 py-2 px-3 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 transition-all active:scale-95 disabled:opacity-60 shadow-sm"
                    >
                      {savingMyIcon ? <Loader2 size={13} className="animate-spin" /> : myIconSaved ? <CheckCircle2 size={13} /> : null}
                      {savingMyIcon ? 'Menyimpan...' : myIconSaved ? 'Tersimpan!' : 'Simpan Icon Peta'}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {!isSuper && (() => {
              // Ringkasan akses akun admin ini (diatur superadmin di Pengaturan > Admin); hanya dibaca.
              const access = normalizeAdminAccess(session?.profile?.allowed_paths);
              const menus = visibleMenusForRole(session?.profile?.role, session?.profile?.allowed_paths);
              const modules = PERMISSION_MODULES
                .map((m) => ({ ...m, granted: m.permissions.filter((p) => access.permissions.includes(p.id)) }))
                .filter((m) => m.granted.length);
              const wr = access.work_range;
              return (
                <div className="pt-3 border-t border-gray-100 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[10px] font-bold text-gray-400 uppercase flex items-center gap-1.5"><ShieldCheck size={13} className="text-blue-500" /> Akses Saya</p>
                    <button type="button" onClick={() => setShowMyAccess(true)} className="text-[11px] font-bold text-blue-600 bg-blue-50 hover:bg-blue-100 px-2.5 py-1 rounded-lg">
                      Lihat detail ({access.permissions.length} izin)
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {menus.map((m) => <span key={m.path} className="text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-100 px-2 py-0.5 rounded-full">{m.label}</span>)}
                    {access.permissions.includes('rute.view') && <span className="text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-100 px-2 py-0.5 rounded-full">Rute</span>}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                    <div className="bg-gray-50 rounded-lg p-2">
                      <p className="text-gray-400 font-bold uppercase">Jam kerja</p>
                      <p className="font-bold text-gray-700">{wr?.start && wr?.end ? `${wr.start}–${wr.end}` : 'Bebas'}{wr?.from || wr?.to ? ` · ${wr.from || '…'} s/d ${wr.to || '…'}` : ''}</p>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-2">
                      <p className="text-gray-400 font-bold uppercase">Lokasi di peta</p>
                      <p className="font-bold text-gray-700">{access.hide_location ? 'Disembunyikan' : 'Dibagikan'}</p>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-2">
                      <p className="text-gray-400 font-bold uppercase">Komisi</p>
                      <p className="font-bold text-gray-700">{access.no_commission ? 'Tidak dapat' : 'Dapat'}</p>
                    </div>
                    <div className="bg-gray-50 rounded-lg p-2">
                      <p className="text-gray-400 font-bold uppercase">WA pengingat isolir</p>
                      <p className="font-bold text-gray-700 truncate">{access.wa_phone ? `${access.wa_phone}${access.isolir_reminder ? ' · otomatis' : ''}` : 'Belum diatur'}</p>
                    </div>
                  </div>
                  <p className="text-[10px] text-gray-400">Akses diatur Super Admin. Hubungi Super Admin bila perlu diubah.</p>
                  {showMyAccess && (
                    <SheetModal title="Akses Saya" onClose={() => setShowMyAccess(false)}>
                      <div className="space-y-2.5">
                        {modules.map((m) => (
                          <div key={m.id}>
                            <p className="text-[11px] font-black text-gray-700">{m.label}</p>
                            <ul className="mt-0.5 space-y-0.5">
                              {m.granted.map((p) => <li key={p.id} className="text-[11px] text-gray-600 flex items-center gap-1.5"><CheckCircle2 size={11} className="text-emerald-500 shrink-0" /> {p.label}</li>)}
                            </ul>
                          </div>
                        ))}
                        {!modules.length && <p className="text-xs text-gray-400">Belum ada izin.</p>}
                      </div>
                    </SheetModal>
                  )}
                </div>
              );
            })()}

            {isSuper && (
              <div className="flex items-center gap-4 pt-1">
                <div className="w-12 h-12 bg-gray-50 text-gray-400 rounded-xl flex items-center justify-center shrink-0">
                  <Users size={20} />
                </div>
                <div className="flex-1">
                  <label className="block text-[10px] font-bold text-gray-400 uppercase">Nama Kasir Default (Toko)</label>
                  <input
                    name="adminName"
                    value={localCompany.adminName || ''}
                    onChange={handleLocalChange}
                    onBlur={handleBlur}
                    type="text"
                    placeholder="Nama Admin / Kasir"
                    className="font-bold text-gray-800 bg-transparent border-none p-0 w-full outline-none text-sm"
                  />
                  <p className="text-[10px] text-gray-400 mt-0.5">Dipakai hanya kalau seorang admin belum mengatur namanya sendiri di atas.</p>
                </div>
              </div>
            )}
            <div className="pt-4 border-t border-gray-50 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-bold text-gray-400 uppercase">Fee per Transaksi</p>
                <div className="flex items-center gap-1">
                  <span className="font-black text-emerald-600">Rp</span>
                  <MoneyInput
                    name="adminFee"
                    readOnly={!can('settings.company')}
                    value={localCompany.adminFee || ''}
                    onValueChange={(next) => setLocalCompany((prev) => ({ ...prev, adminFee: next }))}
                    onBlur={handleBlur}
                    aria-label="Tarif komisi per transaksi"
                    className="font-black text-emerald-600 bg-transparent border-none p-0 w-24 outline-none"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
        </>
        )}

        {/* Tab: Toko & Paket (superadmin, atau admin dengan hak akses settings.company / settings.packages) */}
        {canToko && activeTab === 'toko' && (
        <>
        {can('settings.company') && (
        <div>
          <h2 className="text-xs font-black text-gray-400 uppercase tracking-[0.2em] mb-3 ml-1">Identitas Toko</h2>
          <div className="bg-white p-5 rounded-xl border border-gray-100 shadow-sm space-y-4 web:grid web:grid-cols-2 web:gap-4 web:space-y-0 web:[&>*:nth-child(2)]:col-span-2 web:[&>*:nth-child(2)]:row-start-2 web:[&>*:last-child]:col-span-2">
            <div>
              <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Nama Usaha</label>
              <input 
                name="name" 
                value={localCompany.name || ''} 
                onChange={handleLocalChange} 
                onBlur={handleBlur} 
                type="text" 
                className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-sm font-medium focus:border-blue-500 transition-colors"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">Alamat Lengkap</label>
              <textarea 
                name="address" 
                value={localCompany.address || ''} 
                onChange={handleLocalChange} 
                onBlur={handleBlur} 
                rows="2"
                className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-sm font-medium focus:border-blue-500 transition-colors"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">No. Telepon / WA</label>
              <input 
                name="phone" 
                value={localCompany.phone || ''} 
                onChange={handleLocalChange} 
                onBlur={handleBlur} 
                type="text" 
                className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-sm font-medium focus:border-blue-500 transition-colors"
              />
            </div>
            <div className="flex items-center gap-3 pt-2">
              <div className="w-12 h-12 bg-gray-50 rounded-xl flex items-center justify-center border border-dashed border-gray-200 overflow-hidden">
                {companyInfo.logo ? (
                   <img src={companyInfo.logo} alt="Logo" className="w-full h-full object-contain" />
                ) : (
                   <Image size={20} className="text-gray-400" />
                )}
              </div>
              <div className="relative">
                <input 
                  type="file" 
                  accept="image/*" 
                  onChange={handleLogoUpload} 
                  className="absolute inset-0 opacity-0 cursor-pointer" 
                />
                <button className="text-xs font-bold text-blue-600 bg-blue-50 px-4 py-2 rounded-lg">Ganti Logo Toko</button>
              </div>
            </div>
          </div>
        </div>
        )}

        {/* Section: Manajemen Paket */}
        {can('settings.packages') && (
        <div>
          <h2 className="text-xs font-black text-gray-400 uppercase tracking-[0.2em] mb-3 ml-1">Paket Internet</h2>
          <div className="bg-white p-5 rounded-xl border border-gray-100 shadow-sm space-y-4">
            <div className="space-y-3 web:grid web:grid-cols-2 web:gap-3 web:space-y-0">
              {packages.map(pkg => (
                <div key={pkg.id} className="flex justify-between items-center p-3 bg-gray-50 rounded-xl border border-gray-100">
                  <div>
                    <p className="font-bold text-sm text-gray-800">{pkg.name}</p>
                    <p className="text-xs text-blue-600 font-bold">{formatRupiah(pkg.price)}</p>
                  </div>
                  <button onClick={() => onDeletePackage(pkg.id)} className="p-2 text-red-500 hover:bg-red-50 rounded-lg transition-colors"><Trash2 size={16}/></button>
                </div>
              ))}
            </div>

            <div className="bg-blue-50 p-4 rounded-xl border border-blue-100 space-y-3 web:grid web:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] web:items-center web:gap-3 web:space-y-0 web:[&>button]:px-6">
              <h4 className="text-[10px] font-black text-blue-800 uppercase tracking-wider web:col-span-3">Tambah Paket Baru</h4>
              <input value={newPkgName} onChange={(e)=>setNewPkgName(e.target.value)} type="text" placeholder="Nama Paket" className="w-full p-2.5 bg-white border border-gray-200 rounded-lg outline-none text-sm font-medium"/>
              <MoneyInput value={newPkgPrice} onValueChange={setNewPkgPrice} prefix="Rp" placeholder="Harga Paket" aria-label="Harga paket" className="w-full p-2.5 bg-white border border-gray-200 rounded-lg outline-none text-sm font-medium" />
              <button onClick={handleAddPkg} className="w-full bg-blue-600 text-white font-bold py-3 rounded-lg text-sm shadow-md shadow-blue-200 active:scale-95 transition-all">Simpan Paket</button>
            </div>
          </div>
        </div>
        )}

        {/* Section: Keamanan (khusus superadmin) */}
        {isSuper && (
        <div>
          <h2 className="text-xs font-black text-gray-400 uppercase tracking-[0.2em] mb-3 ml-1">Keamanan</h2>
          <div className="bg-white p-5 rounded-xl border border-gray-100 shadow-sm">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-bold text-gray-800">Kunci Otomatis 15 Menit — Kecualikan Superadmin</p>
                <p className="text-xs text-gray-400 mt-0.5">Aktifkan sementara saat sedang develop/testing supaya akun superadmin tidak ikut terkunci. Akun admin tetap terkunci seperti biasa.</p>
              </div>
              <ToggleSwitch
                label="Kecualikan superadmin dari kunci otomatis"
                checked={localCompany.idleLockExemptSuperadmin || false}
                onChange={(checked) => {
                  const updated = { ...localCompany, idleLockExemptSuperadmin: checked };
                  setLocalCompany(updated);
                  setCompanyInfo(updated);
                }}
              />
            </div>
          </div>
        </div>
        )}
        </>
        )}

        {/* Tab: E-Billing (khusus superadmin) */}
        {isSuper && activeTab === 'ebilling' && (
        <>
        <div>
          <h2 className="text-xs font-black text-gray-400 uppercase tracking-[0.2em] mb-3 ml-1 flex items-center gap-1.5">
            <Activity size={14} className="text-blue-600" /> Integrasi E-Billing Monitoring System
          </h2>
          <div className="bg-white p-5 rounded-xl border border-gray-100 shadow-sm space-y-4">

            {/* Live Ping Heartbeat Status */}
            <div className="bg-gradient-to-r from-slate-900 to-blue-950 p-4 rounded-xl text-white shadow-md flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="relative flex h-3.5 w-3.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-emerald-500"></span>
                </div>
                <div>
                  <p className="text-xs font-bold flex items-center gap-1.5">
                    <Zap size={14} className="text-amber-400 fill-amber-400" /> Status Ping Live E-Billing
                  </p>
                  <p className="text-[11px] text-blue-200">
                    {livePingStatus ? livePingStatus.message : 'Memulai pengujian ping otomatis...'}
                  </p>
                </div>
              </div>
              {livePingStatus?.latencyMs && (
                <div className="text-right shrink-0">
                  <span className="bg-emerald-500/20 text-emerald-300 text-[10px] font-mono font-bold px-2 py-1 rounded-md border border-emerald-500/30">
                    {livePingStatus.latencyMs}ms
                  </span>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between pb-3 border-b border-gray-100">
              <div>
                <p className="text-sm font-bold text-gray-800">Automasi Pengiriman Data</p>
                <p className="text-xs text-gray-400">Kirim data pembayaran lunas secara otomatis ke E-Billing</p>
              </div>
              <ToggleSwitch
                label="Automasi pengiriman data E-Billing"
                checked={localCompany.apiMonitoringEnabled || false}
                onChange={(checked) => {
                  const updated = { ...localCompany, apiMonitoringEnabled: checked };
                  setLocalCompany(updated);
                  setCompanyInfo(updated);
                  localStorage.setItem('api_monitoring_enabled', checked ? 'true' : 'false');
                }}
              />
            </div>

            <NocConnectionCard url={localCompany.apiMonitoringUrl} apiKey={localCompany.apiMonitoringKey} onSave={saveNocConnection} />

            <div className="grid grid-cols-2 gap-2 web:gap-3 [&>div]:col-span-2 [&>p]:col-span-2">
              <button 
                type="button"
                onClick={handleTestApi} 
                disabled={isTestingApi}
                className="w-full py-2.5 px-2 bg-blue-50 text-blue-600 hover:bg-blue-100 font-bold text-[11px] rounded-xl flex flex-col web:flex-row items-center justify-center gap-1 web:gap-2 transition-all active:scale-95 disabled:opacity-50 border border-blue-100"
              >
                {isTestingApi ? (
                  <>
                    <span className="w-4 h-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></span>
                    Menguji...
                  </>
                ) : (
                  <>
                    <Send size={16} /> Tes Ping
                  </>
                )}
              </button>

              {onSyncNoc && (
                <button 
                  type="button"
                  onClick={async () => {
                    setIsSyncingCust(true);
                    setSyncCustResult(null);
                    setPickedNoc([]);
                    const res = await onSyncNoc();
                    setSyncCustResult(res);
                    setEbillingLogs(getEbillingLogs());
                    setIsSyncingCust(false);
                  }} 
                  disabled={isSyncingCust}
                  className="w-full py-2.5 px-2 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-bold text-[11px] rounded-xl flex flex-col web:flex-row items-center justify-center gap-1 web:gap-2 transition-all active:scale-95 disabled:opacity-50 border border-indigo-100"
                >
                  <RefreshCw size={16} className={isSyncingCust ? "animate-spin text-indigo-600" : "text-indigo-600"} />
                  {isSyncingCust ? 'Sinkron...' : 'Sinkron NOC'}
                </button>
              )}
              {onSyncNoc && (
                <p className="text-[10px] text-gray-400">
                  Otomatis tiap 5 menit selama aplikasi terbuka. Titik, alamat, ODP, status online & isolir diambil dari NOC, kecuali titik/alamat/ODP yang baru diedit di Kasir: editan itu dipertahankan dan titik/alamatnya ikut mengubah NOC. Semua pelanggan Kasir dikirim ke menu "Pelanggan dari Kasir" di NOC.
                </p>
              )}

              {syncCustResult && (
                <div className={`p-3.5 rounded-xl text-xs font-medium space-y-1.5 ${syncCustResult.success ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-red-50 text-red-800 border border-red-200'}`}>
                  <div className="flex items-center gap-2 font-bold">
                    {syncCustResult.success ? <CheckCircle2 size={16} className="shrink-0 text-emerald-600" /> : <XCircle size={16} className="shrink-0 text-red-600" />}
                    <span>{syncCustResult.message}</span>
                  </div>
                </div>
              )}

              {syncCustResult?.missing?.length > 0 && (
                <div className="p-3 rounded-xl border border-gray-200 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-gray-700">Pelanggan NOC belum ada di Kasir ({syncCustResult.missing.length})</span>
                    {onImportNoc && (
                      <button
                        type="button"
                        disabled={!pickedNoc.length || isImportingNoc}
                        onClick={async () => {
                          setIsImportingNoc(true);
                          const res = await onImportNoc(pickedNoc);
                          setIsImportingNoc(false);
                          if (res.success) {
                            setSyncCustResult((prev) => ({ ...prev, missing: prev.missing.filter((m) => !pickedNoc.includes(m.id)) }));
                            setPickedNoc([]);
                          }
                        }}
                        className="px-3 py-1.5 bg-indigo-600 text-white text-[11px] font-bold rounded-lg disabled:opacity-40"
                      >
                        {isImportingNoc ? 'Mengimpor...' : `Impor ${pickedNoc.length || ''} ke Kasir`}
                      </button>
                    )}
                  </div>
                  <div className="max-h-64 overflow-y-auto divide-y divide-gray-100">
                    {syncCustResult.missing.map((m) => (
                      <label key={m.id} className="flex items-start gap-2 py-1.5 text-[11px] cursor-pointer">
                        {onImportNoc && (
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={pickedNoc.includes(m.id)}
                            onChange={(e) => setPickedNoc((prev) => (e.target.checked ? [...prev, m.id] : prev.filter((id) => id !== m.id)))}
                          />
                        )}
                        <span className="flex-1 min-w-0">
                          <span className="font-bold text-gray-800">{m.name}</span>
                          <span className="font-mono text-gray-500"> · {m.pppoeUsername || 'tanpa PPPoE'}</span>
                          <span className="block text-gray-400 truncate">
                            {[m.odpName && `ODP ${m.odpName}`, m.isOnline ? 'Online' : 'Offline', m.billingStatus === 'isolir' && 'Isolir', !m.hasPoint && 'belum ada titik', m.address].filter(Boolean).join(' · ')}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {testApiResult && (
                <div className={`p-3.5 rounded-xl text-xs font-medium space-y-1.5 ${testApiResult.success ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-red-50 text-red-800 border border-red-200'}`}>
                  <div className="flex items-center gap-2 font-bold">
                    {testApiResult.success ? <CheckCircle2 size={16} className="shrink-0 text-emerald-600" /> : <XCircle size={16} className="shrink-0 text-red-600" />}
                    <span>{testApiResult.message}</span>
                  </div>
                  {testApiResult.status && (
                    <div className="text-[11px] opacity-90 pl-6 flex flex-wrap gap-2">
                      <span className="bg-white/80 px-2 py-0.5 rounded font-mono font-bold">{testApiResult.status}</span>
                      {testApiResult.responseBody && <span className="italic truncate">{testApiResult.responseBody}</span>}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Riwayat Log Pengiriman E-Billing */}
            <div className="pt-4 border-t border-gray-100 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Server size={16} className="text-blue-600" />
                  <h4 className="text-xs font-black text-gray-700 uppercase tracking-wider">Log Pengiriman Kasir ke NOC</h4>
                </div>
                {ebillingLogs.length > 0 && (
                  <button 
                    type="button" 
                    onClick={() => {
                      if (window.confirm('Bersihkan semua riwayat log pengiriman ke NOC?')) {
                        clearEbillingLogs();
                        setEbillingLogs([]);
                      }
                    }} 
                    className="text-[10px] font-bold text-red-500 hover:bg-red-50 px-2 py-1 rounded-md transition-colors"
                  >
                    Hapus Log
                  </button>
                )}
              </div>

              {ebillingLogs.length > 0 ? (
                <div className="space-y-2 max-h-60 overflow-y-auto pr-1 web:max-h-96 web:grid web:grid-cols-2 web:gap-2 web:space-y-0 web:content-start">
                  {ebillingLogs.map(log => (
                    <div key={log.id} className="p-3 bg-gray-50 border border-gray-100 rounded-xl space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-bold text-blue-700">{log.customer_name}</span>
                        <span className="font-mono text-gray-400 text-[10px]">{log.dateFormatted}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-gray-600 font-medium">{log.kind === 'sync' ? 'Pelanggan Kasir ⇄ NOC' : <>Kasir: <strong className="text-gray-800">{log.cashier_name}</strong> ({formatRupiah(log.price)})</>}</span>
                        <span className={`${log.status === 'FAILED' ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'} font-black text-[10px] px-2 py-0.5 rounded-full flex items-center gap-1 shrink-0`}>
                          {log.status === 'FAILED' ? <XCircle size={10} /> : <CheckCircle2 size={10} />} {log.response_code}
                        </span>
                      </div>
                      {log.message && (
                        <p className={`text-[10px] ${log.status === 'FAILED' ? 'text-red-600' : 'text-gray-500'} border-t border-gray-100/60 pt-1 mt-1 ${log.kind === 'sync' ? '' : 'italic truncate'}`}>
                          {log.message}{log.kind === 'sync' ? '' : ` • Token: ${log.api_key_used}`}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-4 bg-gray-50 rounded-xl text-center text-xs text-gray-400 italic">
                  Belum ada log. Tercatat otomatis setiap sinkron pelanggan NOC, dan setiap transaksi lunas dikirim (jika Automasi aktif).
                </div>
              )}
            </div>

          </div>
        </div>
        </>
        )}

        {(isSuper || can('whatsapp.logs')) && activeTab === 'whatsapp' && (
        <div>
          <h2 className="text-xs font-black text-gray-400 uppercase tracking-[0.2em] mb-3 ml-1 flex items-center gap-1.5">
            <MessageCircle size={14} className="text-emerald-600" /> Integrasi WhatsApp (via Aplikasi Monitoring)
          </h2>
          <div className="bg-white p-5 rounded-xl border border-gray-100 shadow-sm space-y-4">
            {isSuper && (<>
            <div className="flex items-center justify-between pb-3 border-b border-gray-100">
              <div>
                <p className="text-sm font-bold text-gray-800">Aktifkan Integrasi WhatsApp</p>
                <p className="text-xs text-gray-400">Kirim reminder tagihan / invoice lewat gateway WhatsApp di aplikasi Monitoring (NOC)</p>
              </div>
              <ToggleSwitch
                label="Integrasi WhatsApp"
                checked={localCompany.whatsappEnabled || false}
                onChange={(checked) => {
                  const updated = { ...localCompany, whatsappEnabled: checked };
                  setLocalCompany(updated);
                  setCompanyInfo(updated);
                }}
              />
            </div>

            <NocConnectionCard url={localCompany.apiMonitoringUrl} apiKey={localCompany.apiMonitoringKey} onSave={saveNocConnection} />

            <div>
              {showWaTest && (
                <SheetModal title="Kirim Pesan Tes WhatsApp" onClose={() => setShowWaTest(false)}>
                  <div>
                    <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1.5 ml-1">Nomor WhatsApp Tujuan Tes</label>
                    <input
                      value={whatsappTestNumber}
                      onChange={(e) => setWhatsappTestNumber(e.target.value)}
                      type="tel"
                      autoFocus
                      placeholder="Contoh: 628123456789 (nomor Anda sendiri)"
                      className="w-full px-3.5 py-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-sm font-medium focus:border-emerald-500"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={!whatsappTestNumber.trim()}
                    onClick={() => { setShowWaTest(false); handleTestWhatsapp(); }}
                    className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-40"
                  >
                    <Send size={14} /> Kirim Pesan Tes
                  </button>
                </SheetModal>
              )}
              <button
                type="button"
                onClick={() => setShowWaTest(true)}
                disabled={isTestingWhatsapp}
                className="w-full py-3 px-4 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 font-bold text-xs rounded-xl flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-50 border border-emerald-100"
              >
                {isTestingWhatsapp ? (
                  <>
                    <span className="w-4 h-4 border-2 border-emerald-600 border-t-transparent rounded-full animate-spin"></span>
                    Mengirim Pesan Tes...
                  </>
                ) : (
                  <>
                    <Send size={16} /> Test Ping — Kirim Pesan Tes
                  </>
                )}
              </button>

              {whatsappTestResult && (
                <div className={`mt-3 p-3.5 rounded-xl text-xs font-medium space-y-1.5 ${whatsappTestResult.success ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-red-50 text-red-800 border border-red-200'}`}>
                  <div className="flex items-center gap-2 font-bold">
                    {whatsappTestResult.success ? <CheckCircle2 size={16} className="shrink-0 text-emerald-600" /> : <XCircle size={16} className="shrink-0 text-red-600" />}
                    <span>{whatsappTestResult.message}</span>
                  </div>
                  {whatsappTestResult.detail && <p className="text-[10px] opacity-70 pl-6 truncate">{whatsappTestResult.detail}</p>}
                </div>
              )}
            </div>

            {/* Pesan masuk: ditarik dari inbox Hermes di aplikasi Monitoring */}
            <div className="pt-3 border-t border-gray-100 space-y-2">
              <label className="block text-[10px] font-bold text-gray-500 uppercase flex items-center gap-1.5">
                <Webhook size={13} className="text-emerald-600" />
                <span>Pesan Masuk (Auto-Payment & Auto-Konfirmasi)</span>
              </label>

              {/* Penjelasan & simulator dibuka lewat tombol supaya halaman tetap lega */}
              <div className="grid grid-cols-2 gap-1.5">
                <button type="button" onClick={() => setShowWaInbound('info')} className="flex items-center justify-center gap-1.5 border border-gray-200 hover:bg-gray-50 text-gray-700 font-bold text-[11px] rounded-lg py-2">
                  <FileText size={13} /> Cara Kerja
                </button>
                <button type="button" onClick={() => setShowWaInbound('sim')} className="flex items-center justify-center gap-1.5 bg-amber-50 border border-amber-200 hover:bg-amber-100 text-amber-800 font-bold text-[11px] rounded-lg py-2">
                  <Zap size={13} /> Uji Simulasi Webhook
                </button>
              </div>

              {showWaInbound === 'sim' && (
              <SheetModal title="Uji Simulasi Webhook" onClose={() => setShowWaInbound(null)}>
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 font-bold text-xs text-slate-800">
                    <Zap size={14} className="text-amber-500 fill-amber-500" />
                    <span>🧪 Uji Simulasi Webhook Lokal (Auto-Payment)</span>
                  </div>
                  <span className="text-[9px] font-bold text-slate-600 bg-slate-200 px-2 py-0.5 rounded-full">
                    {isLocalhost ? 'Mode Lokal Tanpa Tunnel' : 'Uji Langsung Server'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  Coba alur pesan masuk WhatsApp dari pelanggan langsung di server kasir: sistem akan mendeteksi nomor pelanggan, mencatat transaksi lunas, membuka isolir (update status ke aktif), dan mengirim balasan bukti bayar.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                      Pilih Pelanggan Uji Coba:
                    </label>
                    <select
                      value={simCustomerPhone}
                      onChange={(e) => setSimCustomerPhone(e.target.value)}
                      className="w-full px-2.5 py-2 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-800 outline-none focus:border-emerald-500"
                    >
                      <option value="">-- Pilih dari database ({customers?.length || 0} pelanggan) --</option>
                      {customers?.filter(c => c.phone)?.slice(0, 50)?.map(c => (
                        <option key={c.id} value={c.phone}>
                          {c.name} ({c.phone}) - {c.status || 'aktif'}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                      Atau Ketik Nomor WhatsApp:
                    </label>
                    <input
                      type="text"
                      value={simCustomerPhone}
                      onChange={(e) => setSimCustomerPhone(e.target.value)}
                      placeholder="Contoh: 628123456789"
                      className="w-full px-2.5 py-2 bg-white border border-slate-200 rounded-lg text-xs font-mono text-slate-800 outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-xs font-medium text-slate-700 pt-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase">Skenario Masuk:</span>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="simType"
                      value="photo"
                      checked={simType === 'photo'}
                      onChange={() => setSimType('photo')}
                      className="accent-emerald-600"
                    />
                    <span>📸 Foto Bukti Struk Transfer</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="simType"
                      value="text"
                      checked={simType === 'text'}
                      onChange={() => setSimType('text')}
                      className="accent-emerald-600"
                    />
                    <span>💬 Pesan Teks ("Sudah bayar kak")</span>
                  </label>
                </div>

                {simType === 'photo' && (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-slate-700">Lampirkan File Foto Struk Asli (Opsional untuk Pengujian):</span>
                      {simProofPreview && (
                        <button
                          type="button"
                          onClick={() => { setSimProofFile(null); setSimProofPreview(null); }}
                          className="text-[10px] text-red-600 hover:underline font-bold"
                        >
                          Hapus Foto
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      {simProofPreview ? (
                        <img src={simProofPreview} alt="Preview Foto Struk" className="w-14 h-14 object-cover rounded-lg border border-emerald-300 shadow-xs" />
                      ) : (
                        <div className="w-14 h-14 rounded-lg border border-dashed border-slate-300 bg-white flex items-center justify-center text-slate-400 text-[10px] text-center font-bold p-1">
                          Foto Struk
                        </div>
                      )}
                      <label className="px-3 py-1.5 bg-white hover:bg-slate-100 text-slate-700 font-bold text-xs rounded-lg border border-slate-300 cursor-pointer shadow-xs transition-colors flex items-center gap-1.5">
                        <ImagePlus size={13} className="text-emerald-600" />
                        <span>{simProofPreview ? 'Ganti Foto Struk Asli' : 'Pilih Foto Struk Asli'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            e.target.value = '';
                            if (f) {
                              const res = await resizeImageFile(f, 1000, { type: 'image/jpeg', quality: 0.85 });
                              setSimProofFile(res);
                              setSimProofPreview(res);
                            }
                          }}
                          className="sr-only"
                        />
                      </label>
                    </div>
                    <p className="text-[10px] text-slate-500">
                      Jika file foto struk dipilih, foto asli ini akan langsung dikirimkan ke webhook dan tersimpan permanen di database.
                    </p>
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleSimulateWebhook}
                  disabled={isSimulating}
                  className="w-full py-2.5 px-3 bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs rounded-xl flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-50 shadow-sm"
                >
                  {isSimulating ? (
                    <>
                      <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                      <span>Menjalankan Simulasi Webhook Lokal...</span>
                    </>
                  ) : (
                    <>
                      <Zap size={14} />
                      <span>Jalankan Simulasi Webhook Lokal</span>
                    </>
                  )}
                </button>

                {simResult && (
                  <div className={`p-3 rounded-xl text-xs font-medium space-y-1.5 ${
                    !simResult.success
                      ? 'bg-red-50 text-red-800 border border-red-200'
                      : simResult.isProofRequired
                        ? 'bg-amber-50 text-amber-900 border border-amber-300'
                        : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  }`}>
                    <div className="flex items-center gap-2 font-bold">
                      {!simResult.success ? (
                        <XCircle size={16} className="shrink-0 text-red-600" />
                      ) : simResult.isProofRequired ? (
                        <AlertTriangle size={16} className="shrink-0 text-amber-600" />
                      ) : (
                        <CheckCircle2 size={16} className="shrink-0 text-emerald-600" />
                      )}
                      <span>{simResult.message}</span>
                    </div>
                    {simResult.transaction && (
                      <p className="text-[10px] text-emerald-700 pl-6 font-mono">
                        ✓ Transaksi ID: {simResult.transaction.id} | Jumlah: {formatRupiah(simResult.transaction.price || simResult.transaction.amount_paid)} | Status: {simResult.transaction.status}
                      </p>
                    )}
                    {simResult.isProofRequired && (
                      <p className="text-[10px] text-amber-800 pl-6 font-medium">
                        🛡️ Pengamanan Aktif: Pembayaran tidak akan diproses tanpa foto struk asli dari pelanggan. Bot membalas meminta foto bukti transfer.
                      </p>
                    )}
                    {simResult.detail && typeof simResult.detail === 'string' && (
                      <p className="text-[10px] opacity-75 pl-6 truncate font-mono">{simResult.detail}</p>
                    )}
                  </div>
                )}

              </div>
              </SheetModal>
              )}

              {showWaInbound === 'info' && (
              <SheetModal title="Pesan Masuk & Otomasi" onClose={() => setShowWaInbound(null)}>
              <p className="text-[10px] text-gray-500 leading-relaxed">
                Pesan pelanggan ke nomor WhatsApp Hermes ditarik otomatis tiap 30 detik selama aplikasi KAsir terbuka.
                Hanya <strong>foto/PDF bukti bayar dari pelanggan terdaftar</strong> yang diproses dan dicatat LUNAS; pesan teks dan
                nomor tak dikenal diabaikan (dijawab bot Hermes). Pelanggan yang sudah LUNAS bulan ini ditandai cek manual, bukan transaksi baru.
                Di Hermes wajib <code>NOC_KASIR=on</code>.
              </p>
              <div className="bg-emerald-50/70 border border-emerald-100 rounded-xl p-3 text-[11px] text-emerald-900 space-y-1.5">
                <p className="font-bold flex items-center gap-1 text-emerald-950">
                  <span>💡 Otomasi Webhook Aktif:</span>
                </p>
                <p className="leading-relaxed text-emerald-800 text-[11px]">
                  Setelah URL di atas dipasang sebagai <code>WHATSAPP_FORWARD_URL</code> di aplikasi Monitoring:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[10px] text-emerald-900 pt-1">
                  <div className="bg-white/80 p-2 rounded-lg border border-emerald-100">
                    <span className="font-bold text-emerald-800 block">📸 Foto Bukti Transfer</span>
                    Pelanggan kirim foto transfer ➔ Sistem otomatis memproses LUNAS tanpa menunggu admin.
                  </div>
                  <div className="bg-white/80 p-2 rounded-lg border border-emerald-100">
                    <span className="font-bold text-emerald-800 block">💬 Konfirmasi Teks</span>
                    Pelanggan ketik <em>"sudah bayar / lunas"</em> ➔ Bot otomatis verifikasi & kirim bukti.
                  </div>
                  <div className="bg-white/80 p-2 rounded-lg border border-emerald-100">
                    <span className="font-bold text-emerald-800 block">⚡ Sinkron Runsnet</span>
                    Otomatis sinkron ke server Runsnet sehingga isolir terbuka langsung.
                  </div>
                  <div className="bg-white/80 p-2 rounded-lg border border-emerald-100">
                    <span className="font-bold text-emerald-800 block">⏰ Pengingat Isolir H-2 / H-1</span>
                    Tagihan mendekati jatuh tempo otomatis diingatkan dengan peringatan isolir resmi.
                  </div>
                </div>
              </div>
              </SheetModal>
              )}
            </div>

            </>)}
            {/* Riwayat & Log WhatsApp Gateway (Lengkap dengan Foto Bukti Klien & Detail Transaksi) */}
            <div className="pt-5 border-t border-gray-100 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                    <Server size={16} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h4 className="text-xs font-black text-gray-800 uppercase tracking-wider">
                        Log & Riwayat WhatsApp Gateway
                      </h4>
                      <span className="flex items-center gap-1 text-[9px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                        Realtime Live
                      </span>
                    </div>
                    <p className="text-[10px] text-gray-500">
                      Seluruh pesan, foto bukti pembayaran dari klien, dan auto-payment tercatat transparan.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => loadWhatsappLogs(true)}
                    disabled={isLoadingLogs}
                    className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold rounded-lg flex items-center gap-1.5 transition-colors disabled:opacity-50"
                    title="Segarkan data log WhatsApp"
                  >
                    <RefreshCw size={12} className={isLoadingLogs ? 'animate-spin text-emerald-600' : ''} />
                    <span>Segarkan</span>
                  </button>

                  {isSuper && whatsappLogs.length > 0 && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (!window.confirm('Bersihkan semua riwayat pesan & log WhatsApp?')) return;
                        await supabase.from('whatsapp_logs').delete().neq('id', 0);
                        loadWhatsappLogs(true);
                      }}
                      className="px-2.5 py-1.5 text-[11px] font-bold text-red-600 hover:bg-red-50 rounded-lg transition-colors flex items-center gap-1"
                    >
                      <Trash2 size={12} />
                      <span>Hapus Log</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Filter Tabs Log */}
              {whatsappLogs.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs pt-1">
                  <button
                    type="button"
                    onClick={() => setLogFilter('all')}
                    className={`px-2.5 py-1 rounded-lg font-bold text-[11px] transition-colors ${
                      logFilter === 'all'
                        ? 'bg-slate-900 text-white shadow-xs'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    Semua ({whatsappLogs.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogFilter('proof')}
                    className={`px-2.5 py-1 rounded-lg font-bold text-[11px] flex items-center gap-1 transition-colors ${
                      logFilter === 'proof'
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200'
                    }`}
                  >
                    <span>📸 Foto Bukti ({whatsappLogs.filter((l) => l.kind === 'inbound_proof' || Boolean(parseLogDetail(l.response_detail).mediaUrl)).length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogFilter('auto_payment')}
                    className={`px-2.5 py-1 rounded-lg font-bold text-[11px] flex items-center gap-1 transition-colors ${
                      logFilter === 'auto_payment'
                        ? 'bg-purple-600 text-white shadow-xs'
                        : 'bg-purple-50 text-purple-700 hover:bg-purple-100 border border-purple-200'
                    }`}
                  >
                    <span>⚡ Auto-Payment ({whatsappLogs.filter((l) => l.kind === 'auto_payment').length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogFilter('invoice')}
                    className={`px-2.5 py-1 rounded-lg font-bold text-[11px] flex items-center gap-1 transition-colors ${
                      logFilter === 'invoice'
                        ? 'bg-blue-600 text-white shadow-xs'
                        : 'bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200'
                    }`}
                  >
                    <span>🧾 Struk Transaksi ({whatsappLogs.filter((l) => l.kind === 'invoice').length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogFilter('request')}
                    className={`px-2.5 py-1 rounded-lg font-bold text-[11px] flex items-center gap-1 transition-colors ${
                      logFilter === 'request'
                        ? 'bg-amber-600 text-white shadow-xs'
                        : 'bg-amber-50 text-amber-700 hover:bg-amber-100 border border-amber-200'
                    }`}
                  >
                    <span>🛡️ Minta Foto ({whatsappLogs.filter((l) => l.kind === 'inbound_request_proof').length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogFilter('manual_review')}
                    className={`px-2.5 py-1 rounded-lg font-bold text-[11px] flex items-center gap-1 transition-colors ${
                      logFilter === 'manual_review'
                        ? 'bg-orange-600 text-white shadow-xs'
                        : 'bg-orange-50 text-orange-700 hover:bg-orange-100 border border-orange-200'
                    }`}
                  >
                    <span>⚠️ Perlu Verifikasi ({whatsappLogs.filter((l) => l.kind === 'inbound_manual_review').length})</span>
                  </button>
                </div>
              )}

              {/* Daftar Log WhatsApp */}
              {whatsappLogs.length > 0 ? (
                <div className="space-y-3 max-h-[550px] overflow-y-auto pr-1">
                  {whatsappLogs
                    .filter((log) => {
                      const detail = parseLogDetail(log.response_detail);
                      const hasMedia = log.kind === 'inbound_proof' || Boolean(detail.mediaUrl);
                      if (logFilter === 'proof') return hasMedia;
                      if (logFilter === 'auto_payment') return log.kind === 'auto_payment';
                      if (logFilter === 'invoice') return log.kind === 'invoice';
                      if (logFilter === 'request') return log.kind === 'inbound_request_proof';
                      if (logFilter === 'manual_review') return log.kind === 'inbound_manual_review';
                      return true;
                    })
                    .map((log) => {
                      const detail = parseLogDetail(log.response_detail);
                      const mediaUrl = detail.mediaUrl || detail.image || detail.imageUrl || (
                        typeof log.message === 'string' && log.message.includes('http') && (log.message.includes('.jpg') || log.message.includes('.png') || log.message.includes('.jpeg'))
                          ? log.message.match(/https?:\/\/[^\s]+/)?.[0]
                          : null
                      );
                      const isExpanded = expandedLogId === log.id;

                      const kindBadge = {
                        inbound_proof: { text: '📸 Foto Bukti Masuk', bg: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
                        auto_payment: { text: '⚡ Auto-Payment Bot', bg: 'bg-purple-100 text-purple-800 border-purple-200' },
                        invoice: { text: '🧾 Bukti Transaksi', bg: 'bg-blue-100 text-blue-800 border-blue-200' },
                        reminder: { text: '⏰ Pengingat Tagihan', bg: 'bg-amber-100 text-amber-800 border-amber-200' },
                        admin_reminder: { text: '🔔 Pengingat Isolir Admin', bg: 'bg-rose-100 text-rose-800 border-rose-200' },
                        inbound_request_proof: { text: '🛡️ Minta Foto Struk', bg: 'bg-amber-100 text-amber-800 border-amber-200' },
                        inbound_manual_review: { text: '⚠️ Perlu Verifikasi Manual', bg: 'bg-orange-100 text-orange-800 border-orange-200' },
                        inbound: { text: '💬 Pesan Masuk WA', bg: 'bg-cyan-100 text-cyan-800 border-cyan-200' },
                        test: { text: '🧪 Tes Koneksi', bg: 'bg-gray-100 text-gray-700 border-gray-200' }
                      }[log.kind] || { text: log.kind || 'WA', bg: 'bg-gray-100 text-gray-700 border-gray-200' };

                      return (
                        <div
                          key={log.id}
                          className={`p-3.5 bg-white border rounded-2xl shadow-xs transition-all space-y-2.5 ${
                            log.kind === 'inbound_proof' || mediaUrl
                              ? 'border-emerald-200 hover:border-emerald-300 ring-1 ring-emerald-50'
                              : log.kind === 'auto_payment'
                                ? 'border-purple-200 hover:border-purple-300 ring-1 ring-purple-50'
                                : log.kind === 'inbound_manual_review'
                                  ? 'border-orange-300 hover:border-orange-400 ring-1 ring-orange-100'
                                  : 'border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          {/* Header Bar Log */}
                          <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-mono font-bold text-slate-800 text-[11px] bg-slate-50 px-2 py-0.5 rounded-md border border-slate-200">
                                {log.phone_number}
                              </span>
                              {(detail.customerName || log.sender_name) && (
                                <span className="text-[11px] font-bold text-slate-700">
                                  👤 {detail.customerName || log.sender_name}
                                </span>
                              )}
                              {log.kind === 'inbound_manual_review' && detail.senderName && (
                                <span className="text-[10px] font-semibold text-orange-700">
                                  dikirim oleh “{detail.senderName}” (cocok lewat nama)
                                </span>
                              )}
                              <span className={`text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full border ${kindBadge.bg}`}>
                                {kindBadge.text}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 text-[10px] text-slate-400">
                              <span className="font-mono">
                                {new Date(log.sent_at || log.created_at).toLocaleString('id-ID', {
                                  day: '2-digit', month: 'short', year: 'numeric',
                                  hour: '2-digit', minute: '2-digit', second: '2-digit'
                                })} WIB
                              </span>
                              <span className={`font-bold px-2 py-0.5 rounded-full flex items-center gap-1 ${
                                log.status === 'success' || log.status === 'received'
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : log.status === 'payment_saved_wa_pending'
                                    ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                    : 'bg-red-50 text-red-700 border border-red-200'
                              }`}>
                                {log.status === 'success' || log.status === 'received' ? <CheckCircle2 size={10} /> : <XCircle size={10} />}
                                {log.status === 'received' ? 'Diterima' : log.status === 'success' ? 'Sukses' : log.status === 'payment_saved_wa_pending' ? 'Lunas (WA Pending)' : 'Gagal'}
                              </span>
                            </div>
                          </div>

                          {/* Isi Pesan WhatsApp */}
                          <div className="bg-slate-50/80 p-2.5 rounded-xl border border-slate-100 text-xs text-slate-700 leading-relaxed font-sans whitespace-pre-wrap">
                            {log.message}
                          </div>

                          {/* TAMPILAN FOTO / GAMBAR BUKTI PEMBAYARAN DARI KLIEN */}
                          {mediaUrl ? (
                            <div className="p-3 bg-emerald-50/60 border border-emerald-200 rounded-xl flex items-start gap-3">
                              <div
                                onClick={() => setPreviewImageModal({
                                  url: mediaUrl,
                                  title: `Foto Bukti Transfer: ${detail.customerName || log.phone_number}`,
                                  phone: log.phone_number,
                                  time: log.sent_at || log.created_at
                                })}
                                className="relative group cursor-pointer shrink-0 rounded-xl overflow-hidden border border-emerald-300 bg-white shadow-xs hover:shadow-md transition-all w-20 h-20 sm:w-24 sm:h-24 flex items-center justify-center"
                                title="Klik untuk memperbesar foto bukti"
                              >
                                <img
                                  src={mediaUrl}
                                  alt="Foto Bukti Pembayaran"
                                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                                  onError={(e) => {
                                    e.target.style.display = 'none';
                                    if (e.target.parentElement) {
                                      e.target.parentElement.innerHTML = '<div class="text-[9px] text-slate-400 p-2 text-center font-bold">Foto Bukti WhatsApp</div>';
                                    }
                                  }}
                                />
                                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity text-white text-[10px] font-bold gap-1">
                                  <ZoomIn size={13} />
                                  <span>Perbesar</span>
                                </div>
                              </div>

                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-1.5 text-emerald-950 font-bold text-xs">
                                  <Image size={14} className="text-emerald-700 shrink-0" />
                                  <span>Foto Bukti Asli Pembayaran</span>
                                </div>
                                <p className="text-[11px] text-emerald-800 leading-snug">
                                  Foto fisik bukti transfer tersimpan permanen di database dan terhubung ke riwayat transaksi.
                                </p>
                                <div className="flex flex-wrap items-center gap-2 pt-1">
                                  <button
                                    type="button"
                                    onClick={() => setPreviewImageModal({
                                      url: mediaUrl,
                                      title: `Foto Bukti Transfer: ${detail.customerName || log.phone_number}`,
                                      phone: log.phone_number,
                                      time: log.sent_at || log.created_at
                                    })}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[10px] rounded-lg shadow-xs transition-colors"
                                  >
                                    <ZoomIn size={11} />
                                    <span>Lihat Foto Penuh</span>
                                  </button>
                                  <a
                                    href={mediaUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 px-2 py-1 bg-white hover:bg-slate-100 text-slate-700 font-bold text-[10px] rounded-lg border border-slate-200 transition-colors"
                                  >
                                    <ExternalLink size={11} />
                                    <span>Buka di Tab Baru</span>
                                  </a>
                                  <label className="inline-flex items-center gap-1 px-2 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-[10px] rounded-lg border border-indigo-200 cursor-pointer transition-colors">
                                    <ImagePlus size={11} />
                                    <span>Ganti Foto Asli</span>
                                    <input
                                      type="file"
                                      accept="image/*"
                                      onChange={(e) => handleUploadRealProof(e, log)}
                                      className="sr-only"
                                    />
                                  </label>
                                </div>
                              </div>
                            </div>
                          ) : (log.kind === 'inbound_proof' || detail.isImage) && (
                            <div className="p-3 bg-amber-50/70 border border-amber-200 rounded-xl space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 text-amber-950 font-bold text-xs">
                                  <Image size={14} className="text-amber-700 shrink-0" />
                                  <span>Foto Bukti Diterima di WhatsApp</span>
                                  {detail.whatsappMessageId && (
                                    <span className="font-mono text-[10px] text-amber-600 font-normal">
                                      (ID: {detail.whatsappMessageId.slice(0, 16)}...)
                                    </span>
                                  )}
                                </div>
                                <label className="inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs cursor-pointer active:scale-95 transition-all">
                                  <ImagePlus size={13} />
                                  <span>📎 Unggah Foto Asli dari WA</span>
                                  <input
                                    type="file"
                                    accept="image/*"
                                    onChange={(e) => handleUploadRealProof(e, log)}
                                    className="sr-only"
                                  />
                                </label>
                              </div>
                              <p className="text-[11px] text-amber-800 leading-snug">
                                Pelanggan telah mengirim foto bukti pembayaran ke nomor WhatsApp Anda. Bila gateway WhatsApp hanya mengirimkan notifikasi tanpa file gambar fisik, silakan klik <strong>Unggah Foto Asli dari WA</strong> untuk melampirkan file foto yang Anda terima di WhatsApp agar tersimpan permanen di database transaksi.
                              </p>
                            </div>
                          )}

                          {/* Rincian Transaksi jika Auto-Payment */}
                          {(detail.transactionId || detail.invoice || detail.nominal) && (
                            <div className="bg-purple-50/70 border border-purple-200 rounded-xl p-2.5 text-[11px] text-purple-950 flex flex-wrap items-center justify-between gap-2 font-mono">
                              <div>
                                <span className="font-bold text-purple-900 font-sans">No. Invoice: </span>
                                <span>{detail.invoice || detail.transactionId}</span>
                              </div>
                              {detail.nominal && (
                                <div className="font-bold text-emerald-700 font-sans">
                                  Total: {formatRupiah(detail.nominal)}
                                </div>
                              )}
                            </div>
                          )}

                          {/* Footer & Detail Teknis Payload JSON */}
                          <div className="flex items-center justify-between pt-1 border-t border-slate-100 text-[10px] text-slate-400">
                            <div>
                              {log.sender_name && (
                                <span>Pengirim/Kasir: <strong className="text-slate-600">{log.sender_name}</strong></span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                              className="text-slate-500 hover:text-slate-800 font-medium flex items-center gap-1 hover:underline"
                            >
                              <span>Detail Teknis Payload JSON</span>
                              {isExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                            </button>
                          </div>

                          {isExpanded && (
                            <div className="mt-2 bg-slate-900 text-emerald-400 p-2.5 rounded-xl font-mono text-[10px] overflow-x-auto max-h-48 border border-slate-800">
                              <pre>{JSON.stringify(detail, null, 2)}</pre>
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              ) : (
                <div className="p-6 bg-gray-50 rounded-2xl text-center text-xs text-gray-400 italic space-y-1">
                  <p className="font-bold text-gray-600">Belum ada riwayat pesan WhatsApp.</p>
                  <p>Log akan otomatis tercatat saat webhook menerima foto bukti transfer atau pesan dari klien.</p>
                </div>
              )}
            </div>
          </div>
        </div>
        )}

        {/* Modal Lightbox Foto Bukti Pembayaran */}
        {previewImageModal && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in"
            onClick={() => setPreviewImageModal(null)}
          >
            <div
              className="relative max-w-2xl w-full bg-white rounded-2xl shadow-2xl overflow-hidden p-4 space-y-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <Image size={18} className="text-emerald-600" />
                  <div>
                    <h4 className="text-xs font-black text-slate-800 uppercase tracking-wider">{previewImageModal.title}</h4>
                    <p className="text-[10px] text-slate-400 font-mono">
                      {new Date(previewImageModal.time).toLocaleString('id-ID')}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewImageModal(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="bg-slate-950 rounded-xl overflow-hidden max-h-[70vh] flex items-center justify-center p-2">
                <img
                  src={previewImageModal.url}
                  alt="Bukti Transfer Penuh"
                  className="max-h-[68vh] w-auto max-w-full object-contain rounded-lg"
                />
              </div>
              <div className="flex items-center justify-between pt-1 text-xs">
                <span className="text-[11px] text-slate-500">Foto bukti tersimpan di database sistem kasir</span>
                <div className="flex gap-2">
                  <a
                    href={previewImageModal.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl flex items-center gap-1.5 transition-colors"
                  >
                    <ExternalLink size={13} />
                    <span>Buka Tab Baru</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => setPreviewImageModal(null)}
                    className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl transition-colors"
                  >
                    Tutup
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Tab: Akun Admin (khusus superadmin) */}
        {isSuper && activeTab === 'admin' && <AdminAccountsPanel transactions={transactions} companyInfo={localCompany} session={session} />}
        {isSuper && activeTab === 'pengingat-admin' && <AdminIsolirReminderPanel customers={customers} transactions={transactions} companyInfo={localCompany} session={session} />}

        {/* Tab: Invoice Instansi (superadmin & admin) */}
        {can('settings.company') && activeTab === 'invoice-instansi' && <InstansiInvoiceSettingsPanel />}

        {/* Tab: Runsnet (khusus superadmin) */}
        {isSuper && activeTab === 'runsnet' && <RunsnetSyncPanel session={session} />}

        {/* Versi aplikasi + perbarui manual (kalau banner "Versi baru tersedia" tidak muncul) — di tab Umum */}
        {activeTab === 'umum' && (
        <div className="pt-4 flex items-center gap-2 web:justify-end">
          <p className="flex-1 web:flex-none text-[10px] text-gray-400 leading-tight">
            Versi {BUILD_TIME ? new Date(BUILD_TIME).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'dev'}
          </p>
          <button
            type="button"
            onClick={handleForceUpdate}
            disabled={isUpdatingApp}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-indigo-100 bg-indigo-50 text-indigo-700 text-xs font-black hover:bg-indigo-100 disabled:opacity-60 transition-colors"
          >
            <RefreshCw size={14} className={isUpdatingApp ? 'animate-spin' : ''} /> {isUpdatingApp ? 'Memperbarui…' : 'Perbarui Versi'}
          </button>
        </div>
        )}

        {/* Danger Zone */}
        <div className="pt-2 web:flex web:justify-end">
          <button onClick={handleLogout} className="w-full p-4 rounded-xl border border-red-100 text-red-500 text-xs font-black flex items-center justify-center gap-2 hover:bg-red-50 transition-colors web:w-auto web:px-6 web:py-3">
            <LogOut size={16} /> KELUAR DARI APLIKASI
          </button>
        </div>
      </div>
    </div>
  );
};

export default Settings;
