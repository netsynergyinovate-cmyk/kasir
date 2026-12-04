// Jembatan antara registrasi service worker (main.jsx) dan banner "Versi baru tersedia" di App.
export const UPDATE_READY_EVENT = 'kasir:update-ready';

let applyUpdate = null;

export function setApplyUpdate(fn) {
  applyUpdate = fn;
}

// Memasang versi baru dan memuat ulang halaman. false kalau service worker belum siap.
export function applyPendingUpdate() {
  if (!applyUpdate) return false;
  applyUpdate();
  return true;
}

// Waktu build (diisi vite.config.js) untuk ditampilkan sebagai "versi" di Pengaturan.
export const BUILD_TIME = import.meta.env.VITE_BUILD_TIME || '';

// Tombol "Perbarui Versi" manual (bila banner tidak muncul): cek versi baru ke server; kalau ada, pasang lewat
// jalur yang sama dengan banner. Kalau tidak terdeteksi, buang cache aplikasi lalu muat ulang supaya file terbaru
// diambil dari server. Service worker tidak di-unregister supaya langganan notifikasi push tidak hilang.
export async function forceUpdate() {
  const reg = await navigator.serviceWorker?.getRegistration?.().catch(() => null);
  if (reg) {
    await reg.update().catch(() => {});
    if (reg.installing) {
      const sw = reg.installing;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 15000);
        sw.addEventListener('statechange', () => { if (sw.state !== 'installing') { clearTimeout(timer); resolve(); } });
      });
    }
    if (reg.waiting && applyPendingUpdate()) return;
  }
  if (typeof caches !== 'undefined') {
    const keys = await caches.keys().catch(() => []);
    await Promise.all(keys.map((k) => caches.delete(k)));
  }
  window.location.reload();
}
