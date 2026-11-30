import { lazy, Suspense } from 'react';
import { Routes, Route } from 'react-router-dom';
import App from './App.jsx';

// Halaman publik verifikasi QR tanda tangan invoice instansi: di luar App supaya bisa dibuka tanpa
// login (App langsung menampilkan Login / kunci perangkat untuk pengunjung tanpa sesi).
const VerifikasiInvoice = lazy(() => import('./pages/VerifikasiInvoice.jsx'));

export default function RootRoutes() {
  return (
    <Routes>
      <Route path="/verifikasi/:token" element={<Suspense fallback={null}><VerifikasiInvoice /></Suspense>} />
      <Route path="*" element={<App />} />
    </Routes>
  );
}
