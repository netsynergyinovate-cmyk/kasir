import { X } from 'lucide-react';

// Lembar bawah sederhana (di HP muncul dari bawah, di layar lebar di tengah).
export default function SheetModal({ title, onClose, children }) {
  return (
    <div className="fixed inset-0 z-[80] bg-black/50 flex items-end web:items-center justify-center p-0 web:p-4 animate-in fade-in duration-150" onClick={onClose}>
      <div
        role="dialog"
        aria-label={title}
        className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-white rounded-t-3xl web:rounded-3xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] space-y-4 shadow-2xl animate-in slide-in-from-bottom-4 duration-200"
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
