import { Building2 } from 'lucide-react';

// Layar awal saat memeriksa sesi login: logo sama dengan halaman Login + bilah yang mengisi.
export default function AuthSplash() {
  return (
    <div className="min-h-screen w-full bg-slate-50 flex flex-col justify-center items-center p-6 animate-in fade-in duration-300" aria-busy="true" aria-label="Memeriksa sesi login">
      <div className="w-16 h-16 bg-gradient-to-tr from-blue-600 to-indigo-600 rounded-2xl flex items-center justify-center text-white shadow-lg shadow-blue-200 mb-3 animate-pulse">
        <Building2 size={32} />
      </div>
      <h1 className="text-2xl font-black text-gray-900 tracking-tight">KAsir NetSI</h1>
      <p className="text-gray-500 text-xs font-medium mt-0.5">Sistem Kasir & Billing ISP POS</p>
      <div className="mt-6 w-48 h-1.5 rounded-full bg-gray-200 overflow-hidden">
        <div className="splash-fill h-full rounded-full bg-gradient-to-r from-blue-600 to-indigo-600" />
      </div>
      <p className="mt-2 text-[11px] font-semibold text-gray-400">Memeriksa sesi login...</p>
    </div>
  );
}
