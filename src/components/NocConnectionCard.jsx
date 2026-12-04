import { useState } from 'react';
import { Key, Eye, EyeOff, Link2, ChevronRight, ShieldCheck, AlertTriangle, X } from 'lucide-react';

// Lembar bawah sederhana (di HP muncul dari bawah, di layar lebar di tengah).
export function SheetModal({ title, onClose, children }) {
  return (
    <div className="fixed inset-0 z-[80] bg-black/50 flex items-end web:items-center justify-center p-0 web:p-4 animate-in fade-in duration-150" onClick={onClose}>
      <div
        role="dialog"
        aria-label={title}
        className="w-full max-w-md bg-white rounded-t-3xl web:rounded-3xl p-5 space-y-4 shadow-2xl animate-in slide-in-from-bottom-4 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-black text-gray-800">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Tutup" className="p-1.5 text-gray-400 hover:bg-gray-100 rounded-full"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

const hostOf = (url) => {
  try { return new URL(url).host; } catch { return ''; }
};

// Tombol ringkas "Koneksi NOC": isian URL & API key baru muncul di lembar saat tombol ditekan.
export default function NocConnectionCard({ url, apiKey, onSave }) {
  const [open, setOpen] = useState(false);
  const [draftUrl, setDraftUrl] = useState('');
  const [draftKey, setDraftKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const host = hostOf(url);
  const ready = Boolean(host && apiKey);

  const openSheet = () => {
    setDraftUrl(url || '');
    setDraftKey(apiKey || '');
    setShowKey(false);
    setOpen(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={openSheet}
        className="w-full flex items-center gap-3 p-3.5 bg-gray-50 hover:bg-gray-100 border border-gray-200 rounded-xl text-left transition-colors active:scale-[0.99]"
      >
        <span className={`w-9 h-9 shrink-0 rounded-xl flex items-center justify-center ${ready ? 'bg-emerald-100 text-emerald-600' : 'bg-amber-100 text-amber-600'}`}>
          {ready ? <ShieldCheck size={18} /> : <AlertTriangle size={18} />}
        </span>
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-bold text-gray-800">Koneksi Aplikasi Monitoring (NOC)</span>
          <span className="block text-[11px] text-gray-500 truncate">
            {ready ? `${host} — terpasang` : 'Belum lengkap — atur URL & API key'}
          </span>
        </span>
        <ChevronRight size={18} className="text-gray-400 shrink-0" />
      </button>

      {open && (
        <SheetModal title="Koneksi Aplikasi Monitoring (NOC)" onClose={() => setOpen(false)}>
          <div>
            <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">URL Aplikasi Monitoring</label>
            <div className="relative">
              <Link2 size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                value={draftUrl}
                onChange={(e) => setDraftUrl(e.target.value)}
                type="url"
                placeholder="https://noc.domain-anda.id"
                className="w-full pl-9 pr-3 py-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-sm font-medium focus:border-blue-500"
              />
            </div>
          </div>
          <div>
            <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1 ml-1">API Key</label>
            <div className="relative">
              <Key size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                value={draftKey}
                onChange={(e) => setDraftKey(e.target.value)}
                type={showKey ? 'text' : 'password'}
                placeholder="noc_... (menu API Key di aplikasi Monitoring)"
                className="w-full pl-9 pr-10 py-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-sm font-medium focus:border-blue-500"
              />
              <button type="button" onClick={() => setShowKey(!showKey)} aria-label="Lihat API key" className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600">
                {showKey ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            <p className="text-[10px] text-gray-400 mt-1.5 ml-1">
              Key akses <strong>Baca + tulis</strong> dari akun ber-izin <code>billing:manage</code>. Dipakai bersama untuk WhatsApp, E-Billing, dan sinkron pelanggan.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setOpen(false)} className="py-3 rounded-xl bg-gray-100 text-gray-700 font-bold text-xs">Batal</button>
            <button
              type="button"
              onClick={() => { onSave(draftUrl.trim(), draftKey.trim()); setOpen(false); }}
              className="py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-1.5"
            >
              <Key size={14} /> Simpan
            </button>
          </div>
        </SheetModal>
      )}
    </>
  );
}
