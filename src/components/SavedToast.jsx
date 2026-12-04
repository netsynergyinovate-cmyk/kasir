import { useEffect, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { SAVED_EVENT } from '../utils/savedToast';

const VISIBLE_MS = 2500;

// Popup kecil di atas layar, hilang sendiri. Dipicu notifySaved() dari mana saja.
export default function SavedToast() {
  const [toast, setToast] = useState(null);

  useEffect(() => {
    let timer;
    const onSaved = (e) => {
      clearTimeout(timer);
      setToast({ text: e.detail, key: Date.now() });
      timer = setTimeout(() => setToast(null), VISIBLE_MS);
    };
    window.addEventListener(SAVED_EVENT, onSaved);
    return () => { window.removeEventListener(SAVED_EVENT, onSaved); clearTimeout(timer); };
  }, []);

  if (!toast) return null;
  return (
    <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] w-[92vw] max-w-sm print:hidden pointer-events-none" role="status" aria-live="polite">
      <div key={toast.key} className="bg-emerald-600 text-white text-sm font-bold px-4 py-3 rounded-xl shadow-lg flex items-center gap-2 animate-in fade-in slide-in-from-top-2 duration-300">
        <CheckCircle2 size={18} className="shrink-0" />
        <span>{toast.text}</span>
      </div>
    </div>
  );
}
