// Panduan input PPPoE per merek ONT (Tahap 4 Ringkasan Tambah Pelanggan).
// Hanya username/password login ONT default pabrik publik. VLAN ID wajib sesuai VLAN internet
// NET.SI (tidak dikarang di sini). Screenshot langkah yang belum ketemu tidak diisi gambar merek
// lain; label langkah menyebut apa adanya bila model/varian belum persis.

import { ONT_ASSETS } from './ontAssets';

const asset = (path) => ONT_ASSETS[path] || path;

export const ONT_OPTIONS = [
  { value: 'cdata-fd511gw', label: 'C-Data FD511GW', logo: asset('/ont/logo/cdata.png') },
  { value: 'zimmlink-zl2113x', label: 'Zimm Link ZL-2113X', logo: asset('/ont/logo/zimmlink.png') },
  { value: 'zte-gm220s', label: 'ZTE GM220-S', logo: asset('/ont/logo/zte.png') },
  { value: 'zte-f609', label: 'ZTE F609', logo: asset('/ont/logo/zte.png') },
  { value: 'huawei-hg8245h', label: 'Huawei HG8245H', logo: asset('/ont/logo/huawei.png') },
  { value: 'hsgq-x130w', label: 'HSGQ X130W', logo: asset('/ont/logo/hsgq.png') },
  { value: 'lainnya', label: 'Lainnya (isi manual)', logo: null },
];

export const ontLabel = (form) => {
  if (!form?.merekOnt) return '';
  if (form.merekOnt === 'lainnya') return (form.merekOntLainnya || '').trim();
  return ONT_OPTIONS.find((o) => o.value === form.merekOnt)?.label || form.merekOnt;
};

const S = (judul, teks, img, klik) => ({ judul, teks, img: img ? asset(`/ont/langkah/${img}.jpg`) : null, klik: klik || null });

export const ONT_GUIDES = {
  'cdata-fd511gw': {
    ip: '192.168.101.1',
    login: 'adminisp / adminisp (superadmin; sebagian unit admin / admin)',
    youtube: 'https://youtube.com/shorts/PpX9EJ0pYoA',
    steps: [
      S('1. Login web instalasi', 'Sambungkan HP/laptop ke WiFi/LAN ONT, buka link IP ONT. Halaman "Welcome FD511GW", isi account + password login ONT, tekan Login ungu.', 'cdata-1-login', { kotak: { x: 7.0, y: 51.4, w: 86.1, h: 5.8 }, label: 'Klik Login' }),
      S('2. Menu Settings', 'Sesudah login tampil menu Settings: PON, WAN, LAN, Wi-Fi, TR-069, Access Control, Account. Ketuk WAN.', 'cdata-2-settings', { kotak: { x: 3.0, y: 15.5, w: 94.0, h: 7.0 }, label: 'Klik WAN' }),
      S('3. Add WAN', 'WAN basic configuration: Service type INTERNET, Connection type PPPOE, IP Protocol IPV4, Enable VLAN dinyalakan (toggle ungu).', 'cdata-3-add-wan', { kotak: { x: 52.5, y: 90.5, w: 44.0, h: 5.7 }, label: 'Klik Apply' }),
      S('4. VLAN + PPP configuration', 'Isi VLAN ID sesuai VLAN internet NET.SI, Priority 0. Buka PPP configuration, isi Username + Password PPPoE dari RunsNet (tampil di layar sukses/Riwayat sesudah terkirim).', 'cdata-4-ppp', { kotak: { x: 3.0, y: 54.0, w: 94.0, h: 30.2 }, label: 'Isi PPP Username/Password' }),
      S('5. Port binding + Apply', 'Buka Port binding, centang LAN1, LAN2, SSID5(5G), SSID1(2.4G), lalu tekan Apply ungu.', 'cdata-5-binding', { kotak: { x: 52.5, y: 90.5, w: 44.0, h: 5.7 }, label: 'Klik Apply' }),
      S('6. Status connected', 'Tampil "Configured successfully", Service type PPPOE. Pastikan IPV4 Status Connected dan dapat IP; PPPoE aktif di MikroTik membuat WO RunsNet diselesaikan otomatis.', 'cdata-6-sukses', { kotak: { x: 3.7, y: 90.5, w: 92.7, h: 5.5 }, label: 'Klik Back' }),
    ],
  },
  'zimmlink-zl2113x': {
    ip: '192.168.1.1',
    login: 'superadmin / superoem (WAN lengkap; admin / admin terbatas tanpa WAN)',
    youtube: 'https://www.youtube.com/watch?v=Pp8swZJHAj8',
    steps: [
      S('1. Login', 'Buka link IP ONT, login superadmin supaya menu WAN lengkap tampil.', 'zl-1-login', { kotak: { x: 40.2, y: 67.7, w: 8.2, h: 6.6 }, label: 'Klik Login' }),
      S('2. Beranda / menu utama', 'Di beranda web UI ZL-2113X, masuk menu WAN.', 'zl-2-beranda', { kotak: { x: 9.8, y: 7.3, w: 5.4, h: 3.7 }, label: 'Klik WAN' }),
      S('3. WAN → PON WAN → form PPPoE', 'Buat new link: Enable VLAN + VLAN ID NET.SI, Channel Mode PPPoE, Connection Type INTERNET, isi UserName + Password PPPoE dari RunsNet, Port Mapping LAN1-4 + SSID1.', 'zl-3-wan', { kotak: { x: 27.2, y: 94.8, w: 11.2, h: 2.8 }, label: 'Klik Apply Changes' }),
      S('4. Simpan', 'Tekan Apply Changes, lalu Commit/Reboot bila diminta halaman simpan.', 'zl-5-simpan', { kotak: { x: 50.3, y: 35.0, w: 14.8, h: 3.6 }, label: 'Klik Commit/Simpan' }),
      S('5. Status connected', 'Menu Status: Device WAN up dan dapat IP. PPPoE aktif di MikroTik membuat WO RunsNet diselesaikan otomatis.', 'zl-6-status', { kotak: { x: 26.5, y: 84.0, w: 72.5, h: 8.5 }, label: 'Cek WAN up + IP' }),
    ],
  },
  'zte-gm220s': {
    ip: '192.168.1.1',
    login: 'admin / admin (sebagian listing menyebut superadmin, verifikasi label unit)',
    youtube: 'https://www.youtube.com/watch?v=jlYsdmsSork',
    steps: [
      S('1. Login', 'Buka link IP ONT, login admin / admin. Cek label bawah ONT bila ditolak.', 'gm-1-login', { kotak: { x: 55.0, y: 75.5, w: 9.5, h: 6.5 }, label: 'Klik Login' }),
      S('2. Network → WAN → WAN Connection', 'Klik Create: Route, PPPoE, INTERNET, Enable VLAN + VLAN ID NET.SI. (Screenshot beranda langkah ini belum ketemu; jangan pakai gambar merek lain.)', null),
      S('3. Form PPPoE', 'Isi Username + Password PPPoE dari RunsNet, Auto, Always On, NAT, binding LAN1-4 + SSID1.', 'gm-3-wan', { kotak: { x: 80.0, y: 92.1, w: 9.1, h: 3.1 }, label: 'Klik Modify/Create' }),
      S('4. Simpan', 'Tekan Create/Submit (tombol Modify pada form yang sudah ada).', 'gm-3-wan', { kotak: { x: 80.0, y: 92.1, w: 9.1, h: 3.1 }, label: 'Klik Modify/Create' }),
      S('5. Status connected', 'Cek WAN Connection berstatus Connected dan dapat IP. (Screenshot status persis GM220-S belum ketemu.)', null),
    ],
  },
  'zte-f609': {
    ip: '192.168.1.1',
    login: 'admin / admin atau user / user (bekas IndiHome sering admin / Telkomdso123, bukan kepastian)',
    youtube: 'https://www.youtube.com/watch?v=ZRulhW_9S0Y',
    steps: [
      S('1. Login', 'Buka link IP ONT, login sesuai label unit.', 'f609-1-login', { kotak: { x: 59.3, y: 47.2, w: 9.0, h: 4.4 }, label: 'Klik Login' }),
      S('2. Network → WAN → WAN Connection', 'Klik Create WAN Connection. (Screenshot beranda langkah ini belum ketemu.)', null),
      S('3. Form PPPoE', 'Enable VLAN + VLAN ID NET.SI, 802.1p 0, Route, INTERNET, Link Type PPP, PPP TransType PPPoE, isi Username + Password PPPoE dari RunsNet, Auto, Always On, IPv4, NAT.', 'f609-3-form', { kotak: { x: 48.8, y: 58.8, w: 18.0, h: 7.4 }, label: 'Isi PPPoE lalu Create' }),
      S('4. Port Binding + Submit', 'Centang LAN1-4 + SSID1, lalu Submit.', null),
      S('5. Status Connected', 'WAN PPPoE berstatus Connected dan dapat IP.', 'f609-6-status', { kotak: { x: 43.8, y: 83.8, w: 32.0, h: 3.0 }, label: 'Cek Connected' }),
    ],
  },
  'huawei-hg8245h': {
    ip: '192.168.100.1',
    ipAlt: '192.168.1.1',
    login: 'root / admin; telecomadmin / admintelecom (cek label unit)',
    youtube: 'https://www.youtube.com/watch?v=mrjRdKgDoN4',
    steps: [
      S('1. Login', 'IP pabrik 192.168.100.1; unit NET.SI ada yang 192.168.1.1 dari ACS. Cek label/IP yang terbuka. Screenshot login ini varian H5, bentuknya mirip; login H persis belum ketemu.', 'huawei-1-login', { kotak: { x: 35.5, y: 57.2, w: 24.0, h: 6.0 }, label: 'Klik Login' }),
      S('2. Advanced → WAN', 'Buka WAN / WAN Configuration, klik New. (Screenshot beranda langkah ini belum ketemu.)', null),
      S('3. Form WAN PPPoE', 'Enable WAN, IPv4, Route WAN, INTERNET, Enable VLAN + VLAN ID NET.SI, pilih PPPoE, isi User Name + Password PPPoE dari RunsNet, binding LAN + SSID1, NAT.', 'huawei-3-wan', { kotak: { x: 31.0, y: 91.0, w: 5.2, h: 2.0 }, label: 'Klik Apply' }),
      S('4. Simpan', 'Tekan Apply pada form WAN.', 'huawei-3-wan', { kotak: { x: 31.0, y: 91.0, w: 5.2, h: 2.0 }, label: 'Klik Apply' }),
      S('5. Status connected', 'Cek WAN berstatus Connected dan dapat IP. (Screenshot status persis HG8245H belum ketemu.)', null),
    ],
  },
  'hsgq-x130w': {
    ip: '192.168.1.1',
    login: 'admin / admin (label unit)',
    youtube: 'https://www.youtube.com/watch?v=Of2nRMmnl5c',
    steps: [
      S('1. Login', 'Buka link IP ONT, login admin / admin sesuai label unit.', 'hsgq-1-login', { kotak: { x: 66.5, y: 75.7, w: 5.1, h: 6.3 }, label: 'Klik Login' }),
      S('2. WAN / Network WAN', 'Nama menu persis X130W belum terverifikasi; masuk menu WAN dari web UI unit. (Screenshot beranda belum ketemu.)', null),
      S('3. Form PON WAN', 'Route + PPPoE, Enable VLAN + VLAN ID NET.SI, isi Username + Password PPPoE dari RunsNet, binding LAN + SSID1. Screenshot ini form PON WAN HSGQ contoh Static, bukan PPPoE; form PPPoE persis X130W belum ketemu.', 'hsgq-3-wan', { kotak: { x: 38.0, y: 36.0, w: 17.0, h: 3.5 }, label: 'Pilih PPPoE di Channel Mode' }),
      S('4. Simpan', 'Tekan Apply/Save.', null),
      S('5. Status connected', 'Cek WAN connected dan dapat IP. (Screenshot status persis X130W belum ketemu.)', null),
    ],
  },
  lainnya: {
    ip: null,
    login: 'Sesuai label bawah ONT',
    youtube: null,
    steps: [
      S('1. Login', 'Sambungkan HP/laptop ke WiFi/LAN ONT, buka IP login dari label bawah ONT, login sesuai label. Jangan Reset ONT.', null),
      S('2. Menu WAN', 'Masuk menu Network/WAN, buat WAN Connection baru.', null),
      S('3. Form PPPoE', 'Route, INTERNET, PPPoE, Enable VLAN + VLAN ID NET.SI, isi Username + Password PPPoE dari RunsNet.', null),
      S('4. Simpan', 'Binding LAN + SSID1, lalu Apply/Create/Submit.', null),
      S('5. Status connected', 'Pastikan WAN Connected dan dapat IP.', null),
    ],
  },
};
