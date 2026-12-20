import { useState, useEffect, useMemo, useRef, lazy, Suspense } from 'react';
import { Routes, Route, useNavigate, useLocation } from 'react-router-dom';
import { Menu, Building2, Search, LogOut, Lock } from 'lucide-react';
import { supabase, testConnection } from './lib/supabase';
import { askWaPhone, isWaPhone } from './utils/askWaPhone';
import { formatRupiah } from './utils/format';
import { sendPaymentToBillingSystem, logNocSync } from './utils/billingApi';
import { isPathAllowedForRole, hasPermission, ADMIN_DEFAULT_PATH } from './utils/permissions';
import { readWork, isPaymentLocked, finishWorkPayment } from './utils/startOnWork';
import PageSkeleton from './components/PageSkeleton';
import AuthSplash from './components/AuthSplash';
import { subscribePush } from './utils/pushSubscription';
import { saveLastPath, getLastPath } from './utils/lastPage';
import { loadVerifiedProfile, clearLoginRecorded, updateMyName } from './utils/authProfile';

import Navigation from './components/Navigation';
import Sidebar from './components/Sidebar';
import AddCustomerModal from './components/AddCustomerModal';
import ReceiptThermal from './components/ReceiptThermal';
import ReceiptA4 from './components/ReceiptA4';
import GlobalSearch from './components/GlobalSearch';

import Login from './pages/Login';
// Halaman dimuat saat dibuka (code-splitting) supaya pembukaan awal aplikasi ringan di HP lemah:
// peta Leaflet, PDF, OCR, dll. tidak ikut diunduh & di-parse sebelum dibutuhkan.
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Pelanggan = lazy(() => import('./pages/Pelanggan'));
const Transaksi = lazy(() => import('./pages/Transaksi'));
const Settings = lazy(() => import('./pages/Settings'));
const Instansi = lazy(() => import('./pages/Instansi'));
const History = lazy(() => import('./pages/History'));
const Aktivitas = lazy(() => import('./pages/Aktivitas'));
const TambahPelangganRunsnet = lazy(() => import('./pages/TambahPelangganRunsnet'));
const DashboardSuperadmin = lazy(() => import('./pages/DashboardSuperadmin'));
const Rute = lazy(() => import('./pages/Rute'));
const StartOnWork = lazy(() => import('./pages/StartOnWork'));
import RunsnetSyncToast from './components/RunsnetSyncToast';
import SavedToast from './components/SavedToast';
import { notifySaved } from './utils/savedToast';
import { buildEditChanges } from './utils/customerEditLog';
import { customerVisitStatus } from './utils/visits';
import { describeRouteError } from './utils/dbErrors';
import { useShareLocation } from './hooks/useShareLocation';
import { useAdminLocations } from './hooks/useAdminLocations';
import DeviceLock from './components/DeviceLock';
import { useIdleLock } from './hooks/useIdleLock';
import { formatCountdown, countdownTone, markActivity } from './utils/idleLock';

const INIT_COMPANY = {
  name: 'PT Net Synergy Inovate',
  address: 'Loading...',
  phone: '',
  logo: null,
  adminName: 'Admin',
  adminFee: 10000,
  apiMonitoringUrl: '',
  apiMonitoringKey: localStorage.getItem('api_monitoring_key') || '',
  apiMonitoringEnabled: localStorage.getItem('api_monitoring_enabled') === 'true',
  whatsappEnabled: localStorage.getItem('whatsapp_enabled') !== 'false',
  idleLockExemptSuperadmin: false
};

// Judul header di tampilan web superadmin (sidebar sudah memuat logo & nama perusahaan).
const WEB_PAGE_TITLES = {
  '/': 'Beranda', '/customers': 'Pelanggan', '/pos': 'Transaksi', '/history': 'Riwayat Transaksi',
  '/rute': 'Rute', '/settings': 'Pengaturan', '/aktivitas': 'Aktivitas Kasir', '/start-on-work': 'Start On Work',
  '/instansi': 'Invoice Instansi', '/pelanggan-runsnet-baru': 'Tambah Pelanggan',
};

export default function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const [session, setSession] = useState(null);
  const [authError, setAuthError] = useState(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [previewAsAdmin, setPreviewAsAdmin] = useState(false);

  // Superadmin bisa "Lihat sebagai Admin" buat cek tampilan admin tanpa akun/logout terpisah.
  // Hanya mengubah TAMPILAN (session efektif yang dikirim ke halaman & navigasi); sesi login
  // Supabase yang asli (dan RLS di database) tetap sebagai superadmin sesungguhnya.
  const actualRole = session?.profile?.role;
  const can = (perm) => hasPermission(actualRole, perm, session?.profile?.allowed_paths);
  const effectiveSession = useMemo(() => (
    (actualRole === 'superadmin' && previewAsAdmin)
      ? { ...session, profile: { ...session.profile, role: 'admin', allowed_paths: null } }
      : session
  ), [session, actualRole, previewAsAdmin]);
  // Tampilan web (sidebar menempel, lebar penuh) hanya superadmin di layar lg; "Lihat sebagai Admin" tetap tampilan ponsel.
  const [mobileView, setMobileView] = useState(() => { try { return localStorage.getItem('superadmin_view') === 'mobile'; } catch { return false; } });
  const toggleMobileView = () => setMobileView((v) => {
    try { localStorage.setItem('superadmin_view', v ? 'web' : 'mobile'); } catch { /* storage diblokir: cukup state */ }
    return !v;
  });
  const isWebView = effectiveSession?.profile?.role === 'superadmin' && !mobileView;

  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  
  const [customers, setCustomers] = useState([]);
  const [visits, setVisits] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [packages, setPackages] = useState([]);
  // hidden = dihapus permanen (tetap ada agar sinkron Runsnet tidak menambahnya lagi): disembunyikan dari daftar/pilihan,
  // tapi Dashboard tetap memakai semua paket untuk mencari harga pelanggan lama.
  const visiblePackages = packages.filter((p) => !p.hidden);

  // Admin membagikan posisinya ke superadmin selama aplikasi terbuka; superadmin memantau posisi semua admin.
  const shareLocation = useShareLocation({
    enabled: session?.profile?.role === 'admin',
    userId: session?.user?.id,
    share: !session?.profile?.allowed_paths?.hide_location,
  });
  const adminLocations = useAdminLocations({ enabled: session?.profile?.role === 'superadmin' });

  // Label kunjungan untuk daftar Pelanggan: hanya yang sudah didatangi dan masih menunggu / perlu didatangi lagi.
  const visitStatusById = useMemo(() => {
    const map = {};
    if (visits.length === 0) return map;
    const paidCheck = transactions.map(t => ({ ...t, customerName: t.customer_name }));
    customers.forEach(c => {
      const status = customerVisitStatus(c, visits, paidCheck);
      if (status.key === 'menunggu' || status.key === 'perlu_didatangi') map[c.id] = status;
    });
    return map;
  }, [customers, visits, transactions]);
  const [companyInfo, setCompanyInfo] = useState(INIT_COMPANY);
  
  const [showAddCustomer, setShowAddCustomer] = useState(false);
  const [receiptToView, setReceiptToView] = useState(null);
  const [runsnetResult, setRunsnetResult] = useState(null);
  const [draftReceiptId, setDraftReceiptId] = useState(null);
  const [instansiReceiptToView, setInstansiReceiptToView] = useState(null);

  const [btDevice, setBtDevice] = useState(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [, setBtTick] = useState(0);
  const [savedDeviceName, setSavedDeviceName] = useState(localStorage.getItem('last_printer_name') || '');
  const [deferredPrompt, setDeferredPrompt] = useState(null);

  // Tarik pesan WhatsApp masuk (inbox Hermes di aplikasi Monitoring) selama aplikasi terbuka: bukti transfer -> LUNAS otomatis.
  const accessToken = session?.access_token;
  const waInboxOn = Boolean(companyInfo.whatsappEnabled && companyInfo.apiMonitoringKey);
  useEffect(() => {
    if (!accessToken || !waInboxOn) return undefined;
    const poll = () => {
      if (document.hidden) return;
      fetch('/api/whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ action: 'poll-inbox' }),
      }).catch(() => { /* dicoba lagi di putaran berikutnya */ });
    };
    poll();
    const timer = setInterval(poll, 30000);
    return () => clearInterval(timer);
  }, [accessToken, waInboxOn]);

  // Sinkron pelanggan dengan NOC tiap 5 menit selama aplikasi terbuka (tombol manual di Pengaturan/Pelanggan).
  const nocOn = Boolean(companyInfo.apiMonitoringUrl && companyInfo.apiMonitoringKey);
  useEffect(() => {
    if (!accessToken || !nocOn) return undefined;
    const run = () => {
      if (document.hidden) return;
      fetch('/api/whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ action: 'noc-sync' }),
      })
        .then(async (r) => {
          const body = await r.json().catch(() => ({}));
          logNocSync({ success: r.ok && body.success !== false, message: body.message || body.error || `HTTP ${r.status}` }, 'otomatis');
        })
        .catch(() => { /* jaringan putus: dicoba lagi di putaran berikutnya */ });
    };
    run();
    const timer = setInterval(run, 5 * 60 * 1000);
    return () => clearInterval(timer);
  }, [accessToken, nocOn]);

  useEffect(() => {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      setDeferredPrompt(e);
      console.log('PWA Install prompt tersedia.');
    });
  }, []);

  const installApp = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setDeferredPrompt(null);
    }
  };

  const requestNotificationPermission = async () => {
    if (!("Notification" in window)) {
      console.log("Browser ini tidak mendukung notifikasi.");
      return;
    }
    if (Notification.permission !== "granted" && Notification.permission !== "denied") {
      await Notification.requestPermission();
    }
  };

  const showNotification = async (title, body) => {
    if (!("Notification" in window)) return;
    if (Notification.permission === "granted") {
      new Notification(title, { body });
    }
  };

  const requestLocationPermission = async () => {
    // Pada Android Chrome, izin Lokasi wajib agar Bluetooth bisa memindai & menyimpan perangkat
    if ("geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition(
        () => console.log("Izin lokasi diberikan."),
        () => console.warn("Izin lokasi ditolak, fitur simpan printer mungkin terbatas."),
        { enableHighAccuracy: false, timeout: 5000 }
      );
    }
  };

  useEffect(() => {
    let isMounted = true;

    const loadProfile = async (authSession) => {
      if (!authSession) {
        if (isMounted) { setSession(null); setPreviewAsAdmin(false); }
        return;
      }
      const result = await loadVerifiedProfile(supabase, authSession);
      if (!isMounted) return;

      if (result.error) {
        setAuthError(result.error);
        setSession(null);
        await supabase.auth.signOut();
        return;
      }

      setAuthError(null);
      setSession({ ...authSession, profile: result.profile });
    };

    supabase.auth.getSession().then(async ({ data }) => {
      if (data?.session) {
        await loadProfile(data.session);
      } else if (isMounted) {
        setSession(null);
      }
      if (isMounted) setAuthChecked(true);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, authSession) => {
      if (event === 'SIGNED_OUT') {
        clearLoginRecorded();
        if (isMounted) { setSession(null); setPreviewAsAdmin(false); }
        return;
      }
      loadProfile(authSession);
    });

    return () => {
      isMounted = false;
      subscription?.unsubscribe();
    };
  }, []);

  // Hak akses admin bisa diubah superadmin kapan saja: ambil ulang tiap aplikasi kembali dibuka/difokuskan,
  // supaya admin tidak perlu logout-login dulu agar hak barunya berlaku.
  const userId = session?.user?.id;
  useEffect(() => {
    if (!userId) return;
    const refresh = async () => {
      if (document.visibilityState === 'hidden') return;
      const { data } = await supabase.from('admin_profiles').select('role, allowed_paths').eq('id', userId).maybeSingle();
      if (!data) return;
      setSession((prev) => {
        if (!prev || (prev.profile?.role === data.role && JSON.stringify(prev.profile?.allowed_paths) === JSON.stringify(data.allowed_paths))) return prev;
        return { ...prev, profile: { ...prev.profile, role: data.role, allowed_paths: data.allowed_paths } };
      });
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [userId]);

  const handleUnlock = () => {
    markActivity(); // hitungan 15 menit mulai dari nol setelah kode benar
    setIsLocked(false);
  };

  // Nama tampilan akun yang sedang login (dipakai di header, struk, dsb) — tiap admin/superadmin
  // mengubah namanya sendiri, bukan satu nama bersama untuk semua akun.
  const handleUpdateMyName = async (fullName) => {
    const { error } = await updateMyName(supabase, fullName);
    if (!error) {
      setSession((prev) => (prev ? { ...prev, profile: { ...prev.profile, full_name: fullName } } : prev));
      notifySaved('Nama berhasil tersimpan');
    }
    return error;
  };

  // Kunci otomatis: setelah 15 menit tanpa disentuh (atau tombol Kunci), minta kunci layar perangkat lagi.
  const lockApp = () => {
    localStorage.removeItem('device_unlocked');
    setIsLocked(true);
  };
  const isSuperExemptFromIdleLock = session?.profile?.role === 'superadmin' && companyInfo.idleLockExemptSuperadmin;
  const idleLockEnabled = Boolean(session) && !isLoading && !isLocked && !isSuperExemptFromIdleLock;
  const idleRemaining = useIdleLock({ enabled: idleLockEnabled, onLock: lockApp });

  // Tentukan status kunci dari sesi dan flag buka-kunci lokal (di-set saat login, dihapus saat terkunci).
  // Dihitung ulang saat masukan berubah; disesuaikan saat render, bukan di effect.
  const [lockInputs, setLockInputs] = useState({ session: null, isLoading: true });
  if (lockInputs.session !== session || lockInputs.isLoading !== isLoading) {
    setLockInputs({ session, isLoading });
    if (session && !isLoading) {
      setIsLocked(localStorage.getItem('device_unlocked') !== 'true');
    }
  }

  useEffect(() => {
    if (effectiveSession?.profile?.role === 'admin' && !isPathAllowedForRole('admin', location.pathname, effectiveSession.profile?.allowed_paths)) {
      navigate(ADMIN_DEFAULT_PATH, { replace: true });
    } else if (location.pathname === '/pos' && isPaymentLocked(readWork(session?.user?.id))) {
      // Start On Work: sudah tiba di rumah pelanggan tapi belum melapor -> transaksi lain dikunci.
      navigate('/start-on-work', { replace: true });
    } else if (location.pathname === '/' && readWork(session?.user?.id)) {
      // Kerja lapangan belum diselesaikan: Beranda langsung membuka penunjuk arah Start On Work.
      navigate('/start-on-work', { replace: true });
    }
  }, [effectiveSession, session?.user?.id, location.pathname, navigate]);

  const restoredPathRef = useRef(false);

  // Ingat halaman & rute query yang sedang dibuka, supaya saat aplikasi di-refresh atau dibuka
  // ulang, pengguna kembali ke posisi & tab yang sama persis.
  useEffect(() => {
    if (!session || !authChecked || isLoading || isLocked) return;

    // Pemulihan rute terakhir HANYA saat aplikasi pertama kali selesai loading dan berada di '/'
    // (misal saat PWA baru dibuka dari start_url '/')
    if (!restoredPathRef.current) {
      restoredPathRef.current = true;
      const last = getLastPath();
      if (location.pathname === '/' && last && last !== '/' && !readWork(session.user?.id) && isPathAllowedForRole(session.profile?.role, last, session.profile?.allowed_paths)) {
        navigate(last, { replace: true });
        return;
      }
    }

    // Simpan rute lengkap (termasuk query tab, misal: /customers?tab=isolir)
    const fullPath = `${location.pathname}${location.search}${location.hash}`;
    saveLastPath(fullPath);
  }, [session, authChecked, isLoading, isLocked, location.pathname, location.search, location.hash, navigate]);

  // Tanpa sesi tidak ada data yang perlu dimuat
  if (!session && isLoading) setIsLoading(false);

  useEffect(() => {
    if (!session) return;
    const fetchData = async () => {
      console.log('Mulai mengambil data dari Supabase...');
      try {
        const [
          { data: custData, error: custErr }, 
          { data: transData, error: transErr }, 
          { data: pkgData, error: pkgErr },
          { data: settingsData, error: setErr },
          { data: visitData, error: visitErr }
        ] = await Promise.all([
          supabase.from('customers').select('*').order('created_at', { ascending: false }),
          supabase.from('transactions').select('*').order('date', { ascending: false }),
          supabase.from('packages').select('*').order('name'),
          supabase.from('company_settings').select('*').eq('id', 1).maybeSingle(),
          supabase.from('customer_visits').select('*')
            .gte('visited_at', new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString())
            .order('visited_at', { ascending: false })
        ]);

        if (custErr) console.error('Error Customers:', custErr.message);
        if (transErr) console.error('Error Transactions:', transErr.message);
        if (pkgErr) console.error('Error Packages:', pkgErr.message);
        if (setErr) console.error('Error Settings:', setErr.message);
        if (visitErr) console.warn('Catatan kunjungan belum tersedia:', visitErr.message);
        if (visitData) setVisits(visitData);

        if (custData) setCustomers(custData);
        if (transData) {
          const localTrx = JSON.parse(localStorage.getItem('kasir_local_transactions') || '[]');
          const trxMap = new Map();
          transData.forEach(t => trxMap.set(t.id, t));
          localTrx.forEach(t => {
            if (!trxMap.has(t.id)) trxMap.set(t.id, t);
          });
          setTransactions(Array.from(trxMap.values()));
        } else {
          const localTrx = JSON.parse(localStorage.getItem('kasir_local_transactions') || '[]');
          if (localTrx.length > 0) setTransactions(localTrx);
        }
        if (pkgData) setPackages(pkgData);
        if (settingsData) {
          const storedKey = localStorage.getItem('api_monitoring_key') || '';

          const finalKey = (settingsData.api_monitoring_key && settingsData.api_monitoring_key.trim()) ? settingsData.api_monitoring_key : storedKey;

          if (finalKey) {
            localStorage.setItem('api_monitoring_key', finalKey);
          }

          setCompanyInfo({
            name: settingsData.name,
            address: settingsData.address,
            phone: settingsData.phone,
            logo: settingsData.logo_url,
            adminName: settingsData.admin_name || 'Admin',
            adminFee: settingsData.admin_fee || 10000,
            apiMonitoringUrl: settingsData.api_monitoring_url || '',
            apiMonitoringKey: finalKey,
            whatsappEnabled: settingsData.whatsapp_enabled ?? (localStorage.getItem('whatsapp_enabled') !== 'false'),
            idleLockExemptSuperadmin: settingsData.idle_lock_exempt_superadmin || false
          });
        }
        console.log('Data berhasil dimuat.');
      } catch (error) {
        console.error('Koneksi Gagal:', error);
      } finally {
        setIsLoading(false);
      }
    };

    // Tarik pelanggan, paket & harga terbaru dari Runsnet di latar belakang; muat ulang hanya kalau ada yang berubah.
    const autoSyncRunsnet = async () => {
      try {
        const response = await fetch('/api/runsnet/customers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ mode: 'auto' }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        if (!result.customerUpdates && !result.customerInserts && !result.packageUpdates && !result.packageInserts) return;
        const [{ data: custData }, { data: pkgData }] = await Promise.all([
          supabase.from('customers').select('*').order('created_at', { ascending: false }),
          supabase.from('packages').select('*').order('name'),
        ]);
        if (custData) setCustomers(custData);
        if (pkgData) setPackages(pkgData);
      } catch (e) {
        console.warn('Sinkron otomatis Runsnet gagal:', e.message);
      }
    };

    fetchData().then(autoSyncRunsnet);
    testConnection();
    requestNotificationPermission().then(() => subscribePush(session.user?.id));
    requestLocationPermission();
  }, [session]);

  // Realtime subscription untuk transaksi dan pelanggan baru (termasuk auto-payment dari WhatsApp bot)
  useEffect(() => {
    if (!session) return;
    const channel = supabase
      .channel('kasir-realtime-transactions')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'transactions' }, (payload) => {
        if (payload.eventType === 'INSERT') {
          const newTrx = payload.new;
          setTransactions((prev) => {
            if (prev.some((t) => t.id === newTrx.id)) return prev;
            return [newTrx, ...prev];
          });
          const customerTitle = newTrx.customer_name || 'Pelanggan';
          const nominal = formatRupiah(newTrx.price || newTrx.amount_paid);
          showNotification('Pembayaran Diterima', `${customerTitle} - ${nominal} (LUNAS)`);
        } else if (payload.eventType === 'UPDATE') {
          setTransactions((prev) => prev.map((t) => (t.id === payload.new.id ? payload.new : t)));
        } else if (payload.eventType === 'DELETE') {
          setTransactions((prev) => prev.filter((t) => t.id !== payload.old.id));
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'customers' }, (payload) => {
        if (payload.eventType === 'UPDATE') {
          setCustomers((prev) => prev.map((c) => (c.id === payload.new.id ? { ...c, ...payload.new } : c)));
        } else if (payload.eventType === 'INSERT') {
          setCustomers((prev) => {
            if (prev.some((c) => c.id === payload.new.id)) return prev;
            return [payload.new, ...prev];
          });
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [session]);

  // Listener event lokal saat simulasi auto-payment dijalankan dari tab Settings
  useEffect(() => {
    const handleLocalAutoPayment = (e) => {
      const { transaction, customerName } = e.detail || {};
      if (transaction) {
        setTransactions((prev) => {
          if (prev.some((t) => t.id === transaction.id)) return prev;
          return [transaction, ...prev];
        });
      }
      if (customerName) {
        setCustomers((prev) =>
          prev.map((c) =>
            c.name?.toLowerCase() === customerName.toLowerCase()
              ? { ...c, status: 'aktif', last_payment_date: new Date().toISOString() }
              : c
          )
        );
      }
    };
    window.addEventListener('kasir:auto-payment-success', handleLocalAutoPayment);
    return () => window.removeEventListener('kasir:auto-payment-success', handleLocalAutoPayment);
  }, []);

  const PRINTER_SERVICES = [
    '000018f0-0000-1000-8000-00805f9b34fb',
    '0000ff00-0000-1000-8000-00805f9b34fb',
    '00001101-0000-1000-8000-00805f9b34fb',
  ];

  // Printer thermal sering memutus GATT sendiri saat menganggur. Yang diingat adalah PERANGKAT-nya (sudah
  // dipasangkan), bukan status sambungannya: kalau terputus, printer tetap dianggap siap dan disambung
  // ulang otomatis saat mencetak (lihat ReceiptThermal.printViaBluetooth).
  const attachPrinter = (device) => {
    setBtDevice(device);
    const name = device.name || 'Printer Terhubung';
    setSavedDeviceName(name);
    localStorage.setItem('last_printer_name', name);
    if (!device.__kasirBound) {
      device.__kasirBound = true;
      device.addEventListener('gattserverdisconnected', () => {
        setBtTick((t) => t + 1); // segarkan status di Pengaturan; perangkat tetap diingat
        console.log('Printer terputus (akan disambung ulang saat mencetak).');
      });
    }
  };

  // Muat ulang printer yang pernah dipasangkan begitu aplikasi dibuka (tanpa menyambung dulu; sambungan
  // baru dibuat saat mencetak). Diam-diam gagal kalau browser tidak mendukung getDevices.
  useEffect(() => {
    if (!session || btDevice) return;
    const remembered = localStorage.getItem('last_printer_name');
    if (!remembered || !navigator.bluetooth?.getDevices) return;
    navigator.bluetooth.getDevices()
      .then((devices) => {
        const device = devices.find((d) => d.name === remembered);
        if (device) attachPrinter(device);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  const connectBluetooth = async () => {
    setIsConnecting(true);
    try {
      if (!navigator.bluetooth) throw new Error('Browser tidak mendukung Bluetooth. Pastikan menggunakan Chrome/Edge di Android atau HTTPS.');

      const device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: PRINTER_SERVICES,
      });
      attachPrinter(device);
      try {
        await device.gatt.connect();
      } catch (connectError) {
        console.warn('Printer dipasangkan, tapi belum tersambung:', connectError);
      }
      setBtTick((t) => t + 1);
    } catch (e) {
      console.error(e);
      if (e.name !== 'NotFoundError') {
        alert(e.message || 'Gagal menghubungkan printer.');
      }
    } finally {
      setIsConnecting(false);
    }
  };

  const disconnectBluetooth = () => {
    if (btDevice && btDevice.gatt.connected) {
      btDevice.gatt.disconnect();
    }
    setBtDevice(null);
    setSavedDeviceName('');
    localStorage.removeItem('last_printer_name');
  };

  // Mencari printer yang pernah dipasangkan dari daftar izin browser (butuh dukungan getDevices).
  const findRememberedPrinter = async () => {
    const remembered = localStorage.getItem('last_printer_name');
    if (!remembered || !navigator.bluetooth?.getDevices) return null;
    const devices = await navigator.bluetooth.getDevices();
    return devices.find((d) => d.name === remembered) || null;
  };

  const reconnectBluetooth = async () => {
    setIsConnecting(true);
    try {
      if (!navigator.bluetooth) throw new Error('Browser tidak mendukung Bluetooth.');
      const device = btDevice || await findRememberedPrinter();
      if (!device) throw new Error('Printer tidak ditemukan dalam daftar sistem browser. Silakan hubungkan ulang secara manual.');
      attachPrinter(device);
      await device.gatt.connect();
      setBtTick((t) => t + 1);
    } catch (e) {
      console.error(e);
      alert(e.message || 'Gagal menyambung ulang otomatis.');
    } finally {
      setIsConnecting(false);
    }
  };

  // Dipanggil dari struk saat kasir menekan tombol simpan/cetak dan printer sudah pernah dipasangkan tapi
  // belum dimuat di sesi ini (mis. setelah aplikasi dibuka ulang). Mengembalikan perangkat atau null.
  // Harus dipanggil langsung dari sentuhan pengguna karena bisa memunculkan dialog pilih perangkat.
  const ensurePrinter = async () => {
    if (btDevice) return btDevice;
    try {
      const remembered = await findRememberedPrinter();
      if (remembered) {
        attachPrinter(remembered);
        return remembered;
      }
      const name = localStorage.getItem('last_printer_name');
      if (!name || !navigator.bluetooth) return null;
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ name }],
        optionalServices: PRINTER_SERVICES,
      });
      attachPrinter(device);
      return device;
    } catch (e) {
      console.warn('Printer tidak dipilih/ditemukan:', e);
      return null;
    }
  };

  // Form Transaksi hanya menyiapkan struk (draf) — belum ada yang tersimpan. Baru saat kasir menekan
  // Simpan/Cetak di struk, commitTransaction dijalankan.
  const handleTransactionComplete = (newTrx) => {
    setReceiptToView(newTrx);
    setDraftReceiptId(newTrx.id);
  };

  // Meminta server mengirim pembayaran transaksi ini ke Runsnet dan membuktikan statusnya PAID. Berjalan di latar
  // belakang (hasilnya muncul di notifikasi kecil dan di log Runsnet); kegagalan jaringan tidak mengganggu kasir.
  const triggerRunsnetSync = (transactionId) => {
    if (!session?.access_token) return;
    fetch('/api/runsnet/sync-payment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ transactionId }),
    })
      .then((response) => response.json().then((result) => ({ ok: response.ok, result })))
      .then(({ ok, result }) => {
        // Hasil ditampilkan langsung dari jawaban server (sama untuk admin dan superadmin).
        if (!ok) setRunsnetResult({ status: 'failed', message: result.error || 'Server menolak permintaan sinkron.' });
        else if (result.status) setRunsnetResult({ status: result.status, message: result.message });
      })
      .catch((e) => {
        console.warn('Sinkron Runsnet tidak terkirim:', e.message);
        setRunsnetResult({ status: 'failed', message: 'Tidak bisa menghubungi server sinkron Runsnet: ' + e.message });
      });
  };

  // skipWa: pemanggil mengirim invoice WA sendiri (tombol Kirim WA di struk draf).
  const commitTransaction = async (newTrx, { skipWa = false } = {}) => {
    try {
      console.log('Menyimpan Transaksi Retail...');
      
      // 1. Simpan ke database Supabase dengan kolom yang valid sesuai skema
      const payload = {
        id: newTrx.id,
        date: newTrx.date,
        customer_name: newTrx.customerName || newTrx.customer_name,
        package_name: newTrx.packageName || newTrx.package_name,
        price: Number(newTrx.price) || 0,
        status: newTrx.status || 'LUNAS',
        payment_method: newTrx.paymentMethod || newTrx.payment_method || 'Cash',
        amount_paid: Number(newTrx.amountPaid) || Number(newTrx.price) || 0,
        cashier_name: newTrx.cashierName || newTrx.cashier_name || 'Admin',
        cashier_id: newTrx.cashierId || newTrx.cashier_id || null,
        invoice_number: newTrx.invoiceNumber || newTrx.invoice_number || null,
        type: 'retail'
      };

      const { error } = await supabase.from('transactions').insert([payload]);

      if (error) {
        console.warn('DB Insert Note:', error.message);
      } else {
        console.log('✅ Transaksi berhasil tersimpan permanen ke Supabase.');
      }

      // 2. Simpan backup lokal agar transaksi dijamin tidak pernah hilang
      const existingLocal = JSON.parse(localStorage.getItem('kasir_local_transactions') || '[]');
      const filteredExisting = existingLocal.filter(t => t.id !== newTrx.id);
      localStorage.setItem('kasir_local_transactions', JSON.stringify([newTrx, ...filteredExisting]));

      // 3. Perbarui status pembayaran pelanggan di database & state lokal
      const custId = newTrx.customerId || newTrx.custid;
      if (custId) {
        try {
          await supabase.from('customers').update({
            status: 'aktif',
            last_payment_date: newTrx.date
          }).eq('id', custId);
        } catch (custErr) {
          console.warn('Customer status update note:', custErr);
        }

        setCustomers(prev => prev.map(c => (c.id === custId || c.custid === custId) ? { ...c, status: 'aktif', last_payment_date: newTrx.date } : c));
      }

      setTransactions(prev => [newTrx, ...prev.filter(t => t.id !== newTrx.id)]);
      if (!error) triggerRunsnetSync(newTrx.id);
      showNotification('Transaksi Berhasil', `${newTrx.customerName} - ${formatRupiah(newTrx.price)}`);

      // Automasi pengiriman data ke Billing Monitoring System
      sendPaymentToBillingSystem(newTrx, companyInfo);

      // Automasi pengiriman Invoice WhatsApp ke Pelanggan via aplikasi Monitoring (NOC)
      if (!skipWa && companyInfo.whatsappEnabled && can('whatsapp.invoice')) { // key WA dibaca server dari company_settings; key localStorage kosong tidak boleh membatalkan kirim bukti lunas
        const targetCust = customers.find(c => 
          (custId && (c.id === custId || c.custid === custId)) || 
          (c.name && newTrx.customerName && c.name.trim().toLowerCase() === newTrx.customerName.trim().toLowerCase())
        );
        let custPhone = targetCust?.phone || newTrx.customerPhone || newTrx.phone;
        // Nomor kosong dulu dilewati diam-diam (bukti bayar tidak terkirim): kini kasir diminta mengetik nomornya.
        if (!isWaPhone(custPhone)) {
          custPhone = await askWaPhone(targetCust, targetCust?.name || newTrx.customerName);
          if (custPhone && targetCust?.id) setCustomers(prev => prev.map(c => c.id === targetCust.id ? { ...c, phone: custPhone } : c));
        }
        if (custPhone) {
          fetch('/api/whatsapp', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${session?.access_token || ''}`
            },
            body: JSON.stringify({
              action: 'send-invoice',
              transaction: newTrx,
              customer: { ...(targetCust || { name: newTrx.customerName }), phone: custPhone },
              companyInfo,
              senderName: session?.profile?.full_name || 'Admin Kasir'
            })
          })
          .then(async (res) => {
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.ok) {
              console.log('✅ Invoice WhatsApp terkirim ke', custPhone);
              showNotification('Invoice WA Terkirim', `Invoice terkirim ke ${targetCust?.name || newTrx.customerName}`);
            } else {
              alert(`Bukti pembayaran ${targetCust?.name || newTrx.customerName} GAGAL dikirim lewat WhatsApp: ${data.error || data.body?.error || `HTTP ${res.status}`}. Kirim ulang dari struk (tombol WA).`);
            }
          })
          .catch((err) => {
            alert(`Bukti pembayaran ${targetCust?.name || newTrx.customerName} GAGAL dikirim lewat WhatsApp: ${err.message}. Kirim ulang dari struk (tombol WA).`);
          });
        }
      }
    } catch (e) {
      console.error('DB Insert Error:', e.message);
      const existingLocal = JSON.parse(localStorage.getItem('kasir_local_transactions') || '[]');
      const filteredExisting = existingLocal.filter(t => t.id !== newTrx.id);
      localStorage.setItem('kasir_local_transactions', JSON.stringify([newTrx, ...filteredExisting]));
      setTransactions(prev => [newTrx, ...prev.filter(t => t.id !== newTrx.id)]);
      showNotification('Transaksi Berhasil', `${newTrx.customerName} - ${formatRupiah(newTrx.price)}`);
    }
    return true;
  };

  const handleAddCustomer = async (newCust) => {
    try {
      const { error } = await supabase.from('customers').insert([{
        id: newCust.id,
        custid: newCust.custid || newCust.customer_id || null,
        customer_id: newCust.customer_id || newCust.custid || null,
        pppoe_id: newCust.pppoe_id || newCust.pppoeId || null,
        name: newCust.name,
        nickname: newCust.nickname,
        address: newCust.address,
        package: newCust.package,
        phone: newCust.phone || null,
        ip_address: newCust.ip_address || newCust.ipAddress || null,
        mac_address: newCust.mac_address || newCust.macAddress || null,
        serial_number: newCust.serial_number || newCust.serialNumber || null,
        router_name: newCust.router_name || newCust.routerName || null,
        price: newCust.price ? Number(newCust.price) : null,
        odp_name: newCust.odp_name || null,
        lat: newCust.lat ?? null,
        lng: newCust.lng ?? null,
        source: newCust.source || 'kasir',
        last_synced: newCust.last_synced || null,
        last_payment_date: newCust.last_payment_date || null,
        due_date: newCust.dueDate || newCust.due_date,
        status: newCust.status || 'aktif'
      }]);

      // Dulu error hanya di-console.warn dan pelanggan tetap tampil: kelihatan tersimpan padahal tidak.
      if (error) throw error;
      setCustomers([{ ...newCust, due_date: newCust.dueDate }, ...customers]);
      setShowAddCustomer(false);
      notifySaved('Pelanggan berhasil ditambahkan');
      return true;
    } catch (e) {
      alert('Gagal menambah pelanggan: ' + e.message);
      return false;
    }
  };

  const handleAddVisit = async ({ customer_id, outcome, available_on }) => {
    const { data, error } = await supabase
      .from('customer_visits')
      .insert({ customer_id, outcome, available_on, visited_by_name: session?.profile?.full_name || null })
      .select()
      .single();

    if (error) {
      alert('Gagal menyimpan kunjungan: ' + describeRouteError(error));
      return false;
    }
    setVisits(prev => [data, ...prev]);
    notifySaved('Kunjungan berhasil tersimpan');
    return true;
  };

  // Koordinat dan urutan rute hanya boleh diubah superadmin (dijaga RLS di database).
  const handleUpdateCustomerRoute = async (id, patch) => {
    const { error } = await supabase.from('customers').update(patch).eq('id', id);
    if (error) {
      alert('Gagal menyimpan rute: ' + describeRouteError(error));
      return false;
    }
    const before = customers.find((c) => c.id === id);
    setCustomers(prev => prev.map(c => (c.id === id ? { ...c, ...patch } : c)));
    notifySaved();
    logCustomerEdit(before, patch);
    return true;
  };

  // Simpan urutan rute secara batch (banyak pelanggan sekaligus)
  const handleBatchUpdateCustomerRoutes = async (updates) => {
    const patchMap = new Map();
    updates.forEach(u => {
      const patch = u.patch || { route_order: u.route_order };
      patchMap.set(u.id, patch);
    });

    setCustomers(prev => prev.map(c => {
      if (patchMap.has(c.id)) {
        return { ...c, ...patchMap.get(c.id) };
      }
      return c;
    }));

    try {
      const promises = updates.map(u => {
        const patch = u.patch || { route_order: u.route_order };
        return supabase.from('customers').update(patch).eq('id', u.id);
      });
      const results = await Promise.all(promises);
      if (results.every((r) => !r.error)) notifySaved('Urutan rute berhasil tersimpan');
      return true;
    } catch (err) {
      console.error('Batch route update error:', err);
      return false;
    }
  };

  // Memuat ulang daftar pelanggan dari Supabase — dipanggil setelah impor pelanggan terpilih dari
  // Runsnet, supaya yang baru masuk langsung terlihat tanpa perlu refresh halaman.
  const refetchCustomers = async () => {
    const { data, error } = await supabase.from('customers').select('*').order('created_at', { ascending: false });
    if (!error && data) setCustomers(data);
  };

  // Catat editan nama/no HP/titik (customer_edit_logs) untuk tombol "Push Runsnet" di halaman Pelanggan.
  // Gagal mencatat (mis. tabel belum dibuat) tidak menggagalkan simpan.
  const logCustomerEdit = async (before, after) => {
    const changes = before && buildEditChanges(before, after);
    if (!changes) return;
    const { error } = await supabase.from('customer_edit_logs').insert({
      customer_id: String(before.id),
      custid: after.custid || before.custid || before.customer_id || null,
      customer_name: after.name || before.name || null,
      changes,
      edited_by: session?.profile?.full_name || null,
    });
    if (error) console.warn('Log editan pelanggan belum tercatat (jalankan supabase_customer_edit_logs.sql):', error.message);
  };

  const handleUpdateCustomerDB = async (updatedCustomer) => {
    try {
      // Titik/alamat/ODP diubah di Kasir pada pelanggan yang tersambung NOC: noc_synced_at dikosongkan = "editan Kasir
      // belum terkirim", sinkron NOC berikutnya mengirimnya (menimpa NOC) dan tidak menimpanya balik (api/_lib/nocSync.js).
      const before = customers.find((c) => c.id === updatedCustomer.id);
      const nocEdited = before?.noc_customer_id && ['lat', 'lng', 'address', 'odp_name']
        .some((k) => k in updatedCustomer && String(updatedCustomer[k] ?? '') !== String(before[k] ?? ''));
      const { error } = await supabase
        .from('customers')
        .update({
          custid: updatedCustomer.custid || updatedCustomer.customer_id || null,
          customer_id: updatedCustomer.customer_id || updatedCustomer.custid || null,
          pppoe_id: updatedCustomer.pppoe_id || updatedCustomer.pppoeId || null,
          name: updatedCustomer.name,
          nickname: updatedCustomer.nickname,
          address: updatedCustomer.address,
          package: updatedCustomer.package,
          phone: updatedCustomer.phone || null,
          ip_address: updatedCustomer.ip_address || updatedCustomer.ipAddress || null,
          mac_address: updatedCustomer.mac_address || updatedCustomer.macAddress || null,
          serial_number: updatedCustomer.serial_number || updatedCustomer.serialNumber || null,
          router_name: updatedCustomer.router_name || updatedCustomer.routerName || null,
          price: updatedCustomer.price ? Number(updatedCustomer.price) : null,
          due_date: Number(updatedCustomer.dueDate ?? updatedCustomer.due_date) || null,
          ...(updatedCustomer.status ? { status: updatedCustomer.status } : {}),
          ...('odp_name' in updatedCustomer ? { odp_name: updatedCustomer.odp_name || null } : {}),
          // Titik dari form edit (peta / link Google Maps / GPS); null = titik dihapus.
          ...('lat' in updatedCustomer ? { lat: updatedCustomer.lat ?? null, lng: updatedCustomer.lng ?? null } : {}),
          ...(nocEdited ? { noc_synced_at: null } : {}),
        })
        .eq('id', updatedCustomer.id);

      if (error) {
        alert('Gagal menyimpan data pelanggan: ' + error.message);
        return;
      }

      // Update local state
      const dueDate = Number(updatedCustomer.dueDate ?? updatedCustomer.due_date) || null;
      setCustomers(prev => prev.map(c => c.id === updatedCustomer.id ? { ...c, ...updatedCustomer, due_date: dueDate, ...(nocEdited ? { noc_synced_at: null } : {}) } : c));
      notifySaved('Data pelanggan berhasil tersimpan');
      logCustomerEdit(before, updatedCustomer);
    } catch (e) {
      console.error('Error updating customer:', e);
      alert('Gagal memperbarui data pelanggan!');
    }
  };

  // Sinkron dua arah dengan NOC (api/_lib/nocSync.js): data NOC masuk lewat realtime customers, hasilnya untuk tombol/daftar impor.
  const callNoc = async (payload) => {
    try {
      const response = await fetch('/api/whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({}));
      return { ...result, success: response.ok && result.success !== false, message: result.message || result.error || `HTTP ${response.status}` };
    } catch (err) {
      return { success: false, message: `Gagal menghubungi server: ${err.message}` };
    }
  };

  const handleSyncNoc = async () => {
    const result = await callNoc({ action: 'noc-sync' });
    logNocSync(result, 'manual');
    showNotification('Sinkron NOC', result.message);
    return result;
  };

  const handleImportNoc = async (ids) => {
    const result = await callNoc({ action: 'noc-import', ids });
    showNotification('Impor dari NOC', result.message);
    return result;
  };

  const handleUpdateSettings = async (newSettings) => {
    const keyToSave = newSettings.apiMonitoringKey || localStorage.getItem('api_monitoring_key') || '';
    if (keyToSave) {
      localStorage.setItem('api_monitoring_key', keyToSave);
    }
    if (newSettings.apiMonitoringEnabled !== undefined) {
      localStorage.setItem('api_monitoring_enabled', newSettings.apiMonitoringEnabled ? 'true' : 'false');
    }

    const mergedSettings = {
      ...newSettings,
      apiMonitoringKey: keyToSave
    };

    setCompanyInfo(mergedSettings);

    try {
      const payload = {
        id: 1,
        name: mergedSettings.name,
        address: mergedSettings.address,
        phone: mergedSettings.phone,
        logo_url: mergedSettings.logo,
        admin_name: mergedSettings.adminName,
        admin_fee: mergedSettings.adminFee,
        api_monitoring_url: mergedSettings.apiMonitoringUrl || '',
        api_monitoring_key: keyToSave,
        api_monitoring_enabled: mergedSettings.apiMonitoringEnabled ?? false,
        whatsapp_enabled: mergedSettings.whatsappEnabled ?? false,
        idle_lock_exempt_superadmin: mergedSettings.idleLockExemptSuperadmin ?? false
      };
      if (mergedSettings.whatsappEnabled !== undefined) {
        localStorage.setItem('whatsapp_enabled', mergedSettings.whatsappEnabled ? 'true' : 'false');
      }
      const { error } = await supabase.from('company_settings').upsert(payload);
      if (error) throw error;
      notifySaved('Pengaturan berhasil tersimpan');
    } catch (e) {
      console.warn('Supabase settings upsert note:', e);
      alert('Pengaturan (termasuk logo) belum tersimpan ke database: ' + (e.message || e));
    }
  };

  const handleAddPackageDB = async (pkgName, pkgPrice) => {
    try {
      let { data, error } = await supabase
        .from('packages')
        .insert([{ name: pkgName, price: Number(pkgPrice) }])
        .select();

      // Nama sudah ada tapi pernah dihapus (hidden): tampilkan lagi dengan harga baru.
      if (error?.code === '23505') {
        const key = pkgName.trim().toUpperCase();
        const { data: hiddenRows } = await supabase.from('packages').select('id, name').eq('hidden', true);
        const row = hiddenRows?.find((p) => p.name.trim().toUpperCase() === key);
        if (row) ({ data, error } = await supabase.from('packages').update({ hidden: false, price: Number(pkgPrice) }).eq('id', row.id).select());
      }

      if (error) throw error;
      if (data) setPackages([...packages.filter((p) => !data.some((d) => d.id === p.id)), ...data]);
      notifySaved('Paket berhasil ditambahkan');
    } catch (e) {
      alert(e.code === '23505' ? 'Paket dengan nama itu sudah ada.' : 'Gagal menambah paket: ' + e.message);
    }
  };

  const handleDeletePackageDB = async (id) => {
    try {
      // Disembunyikan, bukan dihapus: baris tetap ada supaya sinkron Runsnet (cocok per nama) tidak menambahnya lagi.
      const { error } = await supabase
        .from('packages')
        .update({ hidden: true })
        .eq('id', id);

      if (error) throw error.code === 'PGRST204' ? new Error('jalankan supabase_packages_hidden.sql di Supabase SQL Editor dulu.') : error;
      setPackages(packages.map((p) => (p.id === id ? { ...p, hidden: true } : p)));
      notifySaved('Paket berhasil dihapus');
    } catch (e) {
      alert('Gagal menghapus paket: ' + e.message);
    }
  };

  const handleDeleteTransactionDB = async (id) => {
    try {
      const { error } = await supabase
        .from('transactions')
        .delete()
        .eq('id', id);

      if (error) console.warn('Delete DB note:', error.message);
      
      const localTrx = JSON.parse(localStorage.getItem('kasir_local_transactions') || '[]');
      localStorage.setItem('kasir_local_transactions', JSON.stringify(localTrx.filter(t => t.id !== id)));
      
      setTransactions(transactions.filter(t => t.id !== id));
      if (!error) notifySaved('Transaksi berhasil dihapus');
    } catch (e) {
      alert('Gagal menghapus transaksi: ' + e.message);
    }
  };

  const handleUpdateTransactionInvoice = (id, newInvoiceNumber) => {
    setTransactions((prev) => prev.map((t) => (t.id === id ? { ...t, invoiceNumber: newInvoiceNumber, invoice_number: newInvoiceNumber } : t)));
  };

  const handleDeleteCustomerDB = async (id) => {
    try {
      const { error } = await supabase
        .from('customers')
        .delete()
        .eq('id', id);

      if (error) throw error;
      setCustomers(customers.filter(c => c.id !== id));
      notifySaved('Pelanggan berhasil dihapus');
    } catch (e) {
      alert('Gagal menghapus pelanggan: ' + e.message);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  if (!authChecked || isLoading) {
    return (
      <AuthSplash />
    );
  }

  if (!session) {
    return <Login externalError={authError} />;
  }

  if (session && !isLoading && isLocked) {
    return <DeviceLock userId={session.user.id} email={session.user.email} accountName={session.profile?.full_name} onUnlock={handleUnlock} />;
  }

  return (
    <div className={`min-h-screen font-sans ${receiptToView || instansiReceiptToView ? 'print-container' : ''} ${isWebView ? 'web-view lg:h-screen lg:overflow-hidden lg:flex lg:flex-col' : ''}`}>
      
      <div className={`flex-1 relative flex flex-col print:hidden ${isWebView ? 'lg:pl-[21.5rem] lg:min-h-0' : ''}`}>
        
        <div className="sticky top-0 z-10 shrink-0">
        {previewAsAdmin && (
          <div className="flex items-center justify-center gap-2 px-3 py-1 text-[11px] font-bold text-white bg-purple-700">
            <span>Pratinjau: tampilan Admin</span>
            <button type="button" onClick={() => setPreviewAsAdmin(false)} className="ml-1 px-2 py-0.5 rounded-md bg-white/15 hover:bg-white/25 active:scale-95 transition-all">Kembali ke Super Admin</button>
          </div>
        )}
        {idleLockEnabled && (
          <div className={`flex items-center justify-center gap-2 px-3 py-1 text-[11px] font-bold text-white transition-colors ${countdownTone(idleRemaining) === 'critical' ? 'bg-red-600 animate-pulse' : countdownTone(idleRemaining) === 'warning' ? 'bg-amber-500' : 'bg-slate-800'}`}>
            <Lock size={12} className="shrink-0" />
            <span>Terkunci otomatis dalam <span className="font-mono tabular-nums">{formatCountdown(idleRemaining)}</span></span>
            <button type="button" onClick={lockApp} className="ml-1 px-2 py-0.5 rounded-md bg-white/15 hover:bg-white/25 active:scale-95 transition-all">Kunci sekarang</button>
          </div>
        )}
        <header className="bg-white px-4 py-3.5 web:px-8 web:py-4 border-b border-gray-100 flex items-center gap-3 shadow-sm">
          <button onClick={() => setIsSidebarOpen(true)} className={`${isWebView ? 'lg:hidden' : ''} p-2 -ml-1 text-gray-700 bg-gray-50 rounded-xl hover:bg-gray-100 active:scale-95 transition-all`}>
            <Menu size={22} />
          </button>

          {companyInfo.logo ? (
            <img src={companyInfo.logo} alt="Logo" className="web:hidden w-9 h-9 rounded-xl object-contain shadow-sm border border-gray-100 shrink-0 bg-white p-0.5" />
          ) : (
            <div className="web:hidden w-9 h-9 bg-blue-600 rounded-xl flex items-center justify-center text-white shadow-md shadow-blue-200 shrink-0">
              <Building2 size={18} />
            </div>
          )}
          <div className="overflow-hidden web:hidden">
            <h1 className="font-bold text-gray-900 text-[15px] leading-tight truncate">{companyInfo.name}</h1>
            <p className="text-[11px] text-gray-500 font-medium">ISP Billing POS</p>
          </div>
          {/* Tampilan web: logo & nama sudah di sidebar, header jadi judul halaman + kotak cari lebar. */}
          <div className="hidden web:block overflow-hidden">
            <h1 className="font-bold text-gray-900 text-lg leading-tight truncate">{WEB_PAGE_TITLES[location.pathname] || companyInfo.name}</h1>
            <p className="text-xs text-gray-500 font-medium">{companyInfo.name}</p>
          </div>
          <button type="button" onClick={() => setIsSearchOpen(true)} className="hidden web:flex items-center gap-2 ml-auto w-80 px-3 py-2 text-sm text-gray-400 bg-gray-50 border border-gray-200 rounded-xl hover:bg-gray-100 transition-all">
            <Search size={16} /> Cari pelanggan atau transaksi…
          </button>

          <div className="ml-auto web:ml-0 flex items-center gap-1.5 shrink-0">
            <button onClick={() => setIsSearchOpen(true)} className="web:hidden p-2 text-gray-700 bg-gray-50 rounded-xl hover:bg-gray-100 active:scale-95 transition-all">
              <Search size={18} />
            </button>
            <button 
              onClick={async () => {
                if (window.confirm('Keluar dari akun dan kembali ke halaman login?')) {
                  localStorage.removeItem('device_unlocked');
                  localStorage.removeItem('kasir_user');
                  try {
                    await supabase.auth.signOut();
                  } catch { /* diabaikan: best-effort */ }
                  setSession(null);
                  setPreviewAsAdmin(false);
                }
              }}
              title="Keluar / Ganti Akun"
              className="p-2 text-red-500 bg-red-50 hover:bg-red-100 rounded-xl active:scale-95 transition-all"
            >
              <LogOut size={18} />
            </button>
          </div>
        </header>
        </div>

        <Sidebar
          isOpen={isSidebarOpen}
          setIsOpen={setIsSidebarOpen}
          companyInfo={companyInfo}
          session={effectiveSession}
          actualRole={actualRole}
          previewAsAdmin={previewAsAdmin}
          onTogglePreview={() => setPreviewAsAdmin((v) => !v)}
          docked={isWebView}
          mobileView={mobileView}
          onToggleView={toggleMobileView}
        />

        <main className={`flex-1 overflow-y-auto relative ${isWebView ? 'lg:w-full lg:min-h-0' : ''}`}>
          <Suspense fallback={<PageSkeleton />}>
          <Routes>
            <Route path="/" element={
              effectiveSession?.profile?.role === 'superadmin' ? (
                <DashboardSuperadmin
                  session={effectiveSession}
                  visits={visits}
                  onAddVisit={can('rute.visit') ? handleAddVisit : undefined}
                  adminLocations={adminLocations}
                  transactions={transactions.map(t => ({...t, customerName: t.customer_name, instansiName: t.instansi_name}))} 
                  customers={customers} 
                  packages={packages}
                  companyInfo={companyInfo}
                  setReceiptToView={setReceiptToView} 
                  setInstansiReceiptToView={setInstansiReceiptToView} 
                />
              ) : (
                <Dashboard
                  session={effectiveSession}
                  visits={visits}
                  onAddVisit={can('rute.visit') ? handleAddVisit : undefined}
                  origin={shareLocation.routeOrigin}
                  myPosition={shareLocation.position}
                  locationStatus={shareLocation.status}
                  onRetryLocation={shareLocation.retry}
                  transactions={transactions.map(t => ({...t, customerName: t.customer_name, instansiName: t.instansi_name, cashierId: t.cashier_id}))}
                  customers={customers}
                  packages={packages}
                  companyInfo={companyInfo}
                  setReceiptToView={setReceiptToView}
                  setInstansiReceiptToView={setInstansiReceiptToView}
                />
              )
            } />
            <Route path="/history" element={
              <History
                role={effectiveSession?.profile?.role}
                session={effectiveSession}
                transactions={transactions.map(t => ({...t, customerName: t.customer_name, instansiName: t.instansi_name, packageName: t.package_name, serviceName: t.service_name, amountPaid: t.amount_paid, cashierName: t.cashier_name, paymentMethod: t.payment_method}))} 
                setReceiptToView={setReceiptToView} 
                setInstansiReceiptToView={setInstansiReceiptToView} 
                onDeleteTransaction={handleDeleteTransactionDB}
                onUpdateTransactionInvoice={handleUpdateTransactionInvoice}
              />
            } />

            <Route path="/customers" element={
              <Pelanggan
                customers={customers}
                packages={visiblePackages}
                transactions={transactions.map(t => ({...t, customerName: t.customer_name, instansiName: t.instansi_name, packageName: t.package_name, serviceName: t.service_name, amountPaid: t.amount_paid, cashierName: t.cashier_name}))}
                companyInfo={companyInfo}
                setReceiptToView={setReceiptToView}
                role={effectiveSession?.profile?.role}
                session={effectiveSession}
                webView={isWebView}
                onRunsnetImported={refetchCustomers}
                visitStatusById={visitStatusById}
                setShowAddCustomer={setShowAddCustomer}
                onDeleteCustomer={handleDeleteCustomerDB}
                onUpdateCustomer={handleUpdateCustomerDB}
                onSyncNoc={handleSyncNoc}
              />
            } />
            <Route path="/rute" element={
              <Rute
                customers={customers}
                transactions={transactions.map(t => ({...t, customerName: t.customer_name}))}
                visits={visits}
                role={effectiveSession?.profile?.role}
                allowedPaths={effectiveSession?.profile?.allowed_paths}
                onAddVisit={can('rute.visit') ? handleAddVisit : undefined}
                adminLocations={adminLocations}
                onUpdateCustomerRoute={handleUpdateCustomerRoute}
                onBatchUpdateCustomerRoutes={handleBatchUpdateCustomerRoutes}
              />
            } />
            <Route path="/start-on-work" element={
              <StartOnWork
                session={effectiveSession}
                customers={customers}
                transactions={transactions.map(t => ({...t, customerName: t.customer_name}))}
                visits={visits}
                position={shareLocation.position}
                routeOrigin={shareLocation.routeOrigin}
                locationStatus={shareLocation.status}
                onRetryLocation={shareLocation.retry}
                onAddVisit={handleAddVisit}
                adminFee={companyInfo.adminFee}
                canPayDirect={can('work.pay_direct') && isPathAllowedForRole(effectiveSession?.profile?.role, '/pos', effectiveSession?.profile?.allowed_paths)}
              />
            } />
            <Route path="/settings" element={
              <Settings
                session={effectiveSession}
                customers={customers}
                packages={visiblePackages} 
                onAddPackage={handleAddPackageDB}
                onDeletePackage={handleDeletePackageDB}
                companyInfo={companyInfo}
                setCompanyInfo={handleUpdateSettings}
                btDevice={btDevice}
                isConnecting={isConnecting}
                connectBluetooth={connectBluetooth}
                disconnectBluetooth={disconnectBluetooth}
                reconnectBluetooth={reconnectBluetooth}
                savedDeviceName={savedDeviceName}
                deferredPrompt={deferredPrompt}
                onInstall={installApp}
                onSyncNoc={handleSyncNoc}
                onImportNoc={can('customers.create') ? handleImportNoc : undefined}
                onUpdateMyName={handleUpdateMyName}
                transactions={transactions}
                />
            } />
            <Route path="/pos" element={
              <Transaksi
                customers={customers}
                packages={visiblePackages}
                companyInfo={companyInfo}
                session={effectiveSession}
                transactions={transactions}
                onComplete={handleTransactionComplete} 
              />
            } />
            <Route path="/instansi" element={
               <Instansi session={effectiveSession} />
            } />
            <Route path="/pelanggan-runsnet-baru" element={
              <TambahPelangganRunsnet session={session} onSaved={refetchCustomers} />
            } />
            <Route path="/aktivitas" element={
              <Aktivitas
                session={effectiveSession}
                transactions={transactions.map(t => ({ ...t, customerName: t.customer_name, instansiName: t.instansi_name, cashierName: t.cashier_name }))}
              />
            } />
          </Routes>
          </Suspense>
        </main>

        {/* /instansi punya bottom nav sendiri (menu fitur instansi) */}
        {!['/pelanggan-runsnet-baru', '/instansi'].includes(location.pathname) && (
          <div className={isWebView ? 'lg:hidden' : ''}>
            <Navigation role={effectiveSession?.profile?.role} allowedPaths={effectiveSession?.profile?.allowed_paths} />
          </div>
        )}
      </div>

      <RunsnetSyncToast result={runsnetResult} onDone={() => setRunsnetResult(null)} />
      <SavedToast />

      <AddCustomerModal
        show={showAddCustomer}
        packages={visiblePackages}
        companyInfo={companyInfo}
        onClose={() => setShowAddCustomer(false)}
        onAdd={handleAddCustomer}
      />


      <GlobalSearch
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        customers={customers}
        transactions={transactions.map(t => ({ ...t, customerName: t.customer_name, instansiName: t.instansi_name }))}
        setReceiptToView={setReceiptToView}
        setInstansiReceiptToView={setInstansiReceiptToView}
      />
      
      <ReceiptThermal 
        key={receiptToView?.id}
        transaction={receiptToView} 
        customer={customers.find(c => 
          (receiptToView?.customerId && (c.id === receiptToView.customerId || c.custid === receiptToView.customerId)) || 
          (receiptToView?.customerName && c.name?.trim().toLowerCase() === receiptToView.customerName?.trim().toLowerCase())
        )}
        session={session}
        isDraft={Boolean(receiptToView) && receiptToView.id === draftReceiptId}
        onCommit={async (opts) => {
          const ok = await commitTransaction(receiptToView, opts);
          setDraftReceiptId(null);
          // Start On Work: pembayaran di rumah pelanggan selesai -> kembali otomatis ke penunjuk arah.
          if (ok && finishWorkPayment(session?.user?.id, receiptToView.customerName)) navigate('/start-on-work');
          return ok;
        }}
        companyInfo={companyInfo}
        onClose={() => { setReceiptToView(null); setDraftReceiptId(null); }} 
        onPrint={handlePrint} 
        btDevice={btDevice}
        savedDeviceName={savedDeviceName}
        ensurePrinter={ensurePrinter}
      />

      <ReceiptA4
        transaction={instansiReceiptToView}
        companyInfo={companyInfo}
        onClose={() => setInstansiReceiptToView(null)}
        onPrint={handlePrint}
      />
    </div>
  );
}
