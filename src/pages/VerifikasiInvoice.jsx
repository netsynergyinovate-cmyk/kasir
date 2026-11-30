import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ShieldCheck, ShieldX, Loader2, AlertTriangle } from 'lucide-react';
import { formatDateIndo, formatNumber } from '../utils/instansiInvoice';
import { isValidVerificationToken } from '../utils/invoiceVerification';

// Halaman PUBLIK (tanpa login) yang dibuka saat QR tanda tangan di invoice/faktur instansi dipindai.
// Data diambil langsung dari server (api/instansi/verify) berdasarkan token acak di QR, jadi yang
// tampil di sini selalu data asli — penerima dokumen tinggal mencocokkan dengan kertas di tangannya.

const formatDateTime = (iso) => {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta',
  }).format(d) + ' WIB';
};

const Row = ({ label, children, strong }) => (
  <div className="flex justify-between gap-4 py-2.5 border-b border-slate-100 last:border-0">
    <span className="text-xs text-slate-500 shrink-0">{label}</span>
    <span className={`text-sm text-right break-words min-w-0 ${strong ? 'font-black text-slate-900' : 'font-semibold text-slate-800'}`}>{children}</span>
  </div>
);

const VerifikasiInvoice = () => {
  const { token } = useParams();
  const tokenOk = isValidVerificationToken(token);
  const [state, setState] = useState(() => (tokenOk ? { status: 'loading' } : { status: 'invalid' }));

  useEffect(() => {
    document.title = 'Verifikasi Dokumen — Net.SI';
    if (!tokenOk) return undefined;
    let cancelled = false;
    fetch(`/api/instansi/verify?token=${encodeURIComponent(token)}`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.ok && body.valid) setState({ status: 'valid', doc: body.document });
        else if (res.status === 404) setState({ status: 'invalid' });
        else setState({ status: 'error', message: body.error || 'Verifikasi gagal diproses.' });
      })
      .catch(() => { if (!cancelled) setState({ status: 'error', message: 'Tidak dapat terhubung ke server verifikasi.' }); });
    return () => { cancelled = true; };
  }, [token, tokenOk]);

  const host = typeof window !== 'undefined' ? window.location.host : '';

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col items-center px-4 py-8">
      <div className="w-full max-w-md">
        {state.status === 'loading' && (
          <div className="bg-white rounded-3xl shadow-xl p-10 flex flex-col items-center text-slate-500">
            <Loader2 className="animate-spin mb-3" size={28} />
            <p className="text-sm font-semibold">Memeriksa keaslian dokumen…</p>
          </div>
        )}

        {state.status === 'valid' && (() => {
          const { doc } = state;
          const docLabel = doc.kind === 'faktur' ? 'Faktur' : 'Invoice';
          return (
            <div className="bg-white rounded-3xl shadow-xl overflow-hidden">
              <div className="bg-emerald-600 text-white px-6 pt-7 pb-6 text-center">
                <div className="w-16 h-16 mx-auto rounded-full bg-white/15 flex items-center justify-center mb-3">
                  <ShieldCheck size={36} />
                </div>
                <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-emerald-100">Dokumen Terverifikasi</p>
                <h1 className="text-xl font-black mt-1">Tanda Tangan Elektronik Sah</h1>
                <p className="text-[13px] text-emerald-50 mt-2 leading-snug">
                  {docLabel} ini telah ditandatangani secara elektronik oleh <b>Customer Service Net.SI</b>
                  {doc.signerName ? <> ({doc.signerName})</> : null} atas nama {doc.companyName}, dan tercatat resmi di sistem kami.
                </p>
              </div>

              <div className="px-6 py-5">
                <div className="flex items-center gap-3 mb-4">
                  {doc.logoUrl && <img src={doc.logoUrl} alt="" className="w-10 h-10 object-contain" />}
                  <div>
                    <p className="text-sm font-black text-slate-900 uppercase leading-tight">{doc.companyName}</p>
                    <p className="text-[11px] text-slate-500">Penerbit dokumen</p>
                  </div>
                </div>

                <Row label="Jenis dokumen">{docLabel} {doc.kind === 'faktur' ? '(bukti pembayaran)' : '(tagihan)'}</Row>
                <Row label="Nomor dokumen" strong>{doc.invoiceNumber}</Row>
                <Row label="Ditujukan kepada">{doc.institutionName || '-'}{doc.clientCode ? ` (${doc.clientCode})` : ''}</Row>
                <Row label="Tanggal terbit">{formatDateIndo(doc.issuedDate)}</Row>
                {doc.dueDate && <Row label="Jatuh tempo">{formatDateIndo(doc.dueDate)}</Row>}
                <Row label="Total" strong>Rp {formatNumber(doc.amount)}</Row>
                <Row label="Status pembayaran">
                  <span className={doc.status === 'paid' ? 'text-emerald-600' : 'text-amber-600'}>{doc.status === 'paid' ? 'LUNAS' : 'BELUM LUNAS'}</span>
                </Row>
                <Row label="Ditandatangani">{formatDateTime(doc.signedAt)}</Row>
              </div>

              <div className="mx-6 mb-6 p-3.5 rounded-2xl bg-amber-50 border border-amber-200 flex gap-2.5">
                <AlertTriangle size={18} className="text-amber-500 shrink-0 mt-0.5" />
                <p className="text-[12px] text-amber-800 leading-snug">
                  Cocokkan nomor, instansi, tanggal, dan total di atas dengan dokumen yang Anda terima. Jika ada yang berbeda,
                  dokumen tersebut <b>bukan</b> dokumen asli dari {doc.companyName}.
                </p>
              </div>
            </div>
          );
        })()}

        {state.status === 'invalid' && (
          <div className="bg-white rounded-3xl shadow-xl overflow-hidden">
            <div className="bg-red-600 text-white px-6 pt-7 pb-6 text-center">
              <div className="w-16 h-16 mx-auto rounded-full bg-white/15 flex items-center justify-center mb-3">
                <ShieldX size={36} />
              </div>
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-red-100">Tidak Terverifikasi</p>
              <h1 className="text-xl font-black mt-1">Dokumen Tidak Ditemukan</h1>
            </div>
            <p className="px-6 py-5 text-sm text-slate-700 leading-relaxed">
              Kode verifikasi ini tidak terdaftar di sistem Net.SI. Dokumen yang memuat QR ini <b>tidak dapat dipastikan keasliannya</b>
              {' '}— mungkin palsu, sudah dibatalkan, atau QR-nya rusak. Silakan hubungi Customer Service Net.SI untuk konfirmasi.
            </p>
          </div>
        )}

        {state.status === 'error' && (
          <div className="bg-white rounded-3xl shadow-xl p-8 text-center">
            <AlertTriangle size={32} className="text-amber-500 mx-auto mb-3" />
            <p className="text-sm font-bold text-slate-800">{state.message}</p>
            <button type="button" onClick={() => window.location.reload()} className="mt-4 px-4 py-2 rounded-full bg-slate-900 text-white text-xs font-bold">
              Coba lagi
            </button>
          </div>
        )}

        <p className="text-center text-[11px] text-slate-400 mt-5 leading-snug">
          Halaman verifikasi resmi Net.SI · <span className="font-mono">{host}</span>
          <br />Pastikan alamat di atas adalah domain resmi kami.
        </p>
      </div>
    </div>
  );
};

export default VerifikasiInvoice;
