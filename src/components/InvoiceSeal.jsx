import { useId, useMemo } from 'react';
import qrcode from 'qrcode-generator';
import { buildVerificationUrl } from '../utils/invoiceVerification';

// Cap perusahaan + QR tanda tangan elektronik untuk invoice/faktur instansi.
// Semuanya SVG inline (bukan gambar luar) supaya ikut terekam utuh saat dokumen dirasterisasi ke PDF
// lewat html-to-image, dan tetap tajam saat dicetak.

const INK = '#23308f'; // biru-ungu tinta stempel
const INK_RGB = [0x23 / 255, 0x30 / 255, 0x8f / 255];

const safeId = (raw) => raw.replace(/[^a-zA-Z0-9_-]/g, '');

// Cap bundar: dua lingkar luar, teks melingkar (nama perusahaan di atas, "CUSTOMER SERVICE" di
// bawah), bintang di kiri-kanan, dan logo perusahaan di tengah yang diwarnai tinta. Tekstur tinta
// (bintik kosong + tepi sedikit bergelombang) dibuat dengan filter SVG feTurbulence, jadi tidak
// tampak seperti grafis vektor yang rata.
export function CompanyStamp({ companyName, logoUrl, size = 128, rotate = -9, className = '' }) {
  const id = safeId(useId());
  const topText = (companyName || 'PT NET SYNERGY INOVATE').toUpperCase();
  // Teks atas dipadatkan kalau nama perusahaan panjang supaya tetap muat di setengah lingkaran.
  const topFont = topText.length > 24 ? 11 : 13;

  return (
    <svg
      viewBox="0 0 200 200"
      width={size}
      height={size}
      className={className}
      style={{ transform: `rotate(${rotate}deg)`, mixBlendMode: 'multiply', overflow: 'visible' }}
      role="img"
      aria-label={`Cap ${topText}`}
    >
      <defs>
        <filter id={`${id}-ink`} x="-5%" y="-5%" width="110%" height="110%" colorInterpolationFilters="sRGB">
          {/* Bintik-bintik tinta tidak menempel (seperti cap karet di kertas). */}
          <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="11" result="grain" />
          <feColorMatrix in="grain" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -2.6 0 0 0 2.25" result="speckle" />
          <feComposite in="SourceGraphic" in2="speckle" operator="in" result="inked" />
          {/* Tekanan tidak merata: sebagian area lebih pudar. */}
          <feTurbulence type="fractalNoise" baseFrequency="0.018" numOctaves="2" seed="4" result="pressure" />
          <feColorMatrix in="pressure" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1.5 0 0 0 0.3" result="pressureAlpha" />
          <feComposite in="inked" in2="pressureAlpha" operator="in" result="pressed" />
          {/* Tepi garis sedikit bergelombang. */}
          <feTurbulence type="turbulence" baseFrequency="0.06" numOctaves="1" seed="2" result="warp" />
          <feDisplacementMap in="pressed" in2="warp" scale="2.2" xChannelSelector="R" yChannelSelector="G" />
        </filter>
        {/* Logo berwarna -> satu warna tinta: bagian gelap jadi tinta, bagian terang/putih jadi kosong. */}
        <filter id={`${id}-logo`} colorInterpolationFilters="sRGB">
          <feColorMatrix
            type="matrix"
            values={`0 0 0 0 ${INK_RGB[0]}  0 0 0 0 ${INK_RGB[1]}  0 0 0 0 ${INK_RGB[2]}  -0.2125 -0.7154 -0.0721 1 0`}
          />
        </filter>
        <path id={`${id}-top`} d="M 30,100 A 70,70 0 0 1 170,100" />
        <path id={`${id}-bottom`} d="M 22,100 A 78,78 0 0 0 178,100" />
        <clipPath id={`${id}-center`}><circle cx="100" cy="100" r="44" /></clipPath>
      </defs>

      <g filter={`url(#${id}-ink)`} fill={INK} stroke={INK} opacity="0.9">
        <circle cx="100" cy="100" r="95" fill="none" strokeWidth="5" />
        <circle cx="100" cy="100" r="87" fill="none" strokeWidth="1.6" />
        <circle cx="100" cy="100" r="54" fill="none" strokeWidth="2" />
        <circle cx="100" cy="100" r="50" fill="none" strokeWidth="0.9" />

        <text fontFamily="Arial, Helvetica, sans-serif" fontWeight="800" fontSize={topFont} letterSpacing="1.2" stroke="none">
          <textPath href={`#${id}-top`} startOffset="50%" textAnchor="middle">{topText}</textPath>
        </text>
        <text fontFamily="Arial, Helvetica, sans-serif" fontWeight="800" fontSize="12" letterSpacing="2.4" stroke="none">
          <textPath href={`#${id}-bottom`} startOffset="50%" textAnchor="middle" dominantBaseline="hanging">CUSTOMER SERVICE</textPath>
        </text>
        <text x="24" y="104.5" fontSize="14" textAnchor="middle" stroke="none">★</text>
        <text x="176" y="104.5" fontSize="14" textAnchor="middle" stroke="none">★</text>

        {logoUrl ? (
          <image
            href={logoUrl}
            x="62"
            y="62"
            width="76"
            height="76"
            preserveAspectRatio="xMidYMid meet"
            clipPath={`url(#${id}-center)`}
            filter={`url(#${id}-logo)`}
          />
        ) : (
          <g stroke="none">
            <text x="100" y="98" fontFamily="Arial Black, Arial, sans-serif" fontWeight="900" fontSize="22" textAnchor="middle">Net.SI</text>
            <text x="100" y="116" fontFamily="Arial, sans-serif" fontWeight="700" fontSize="8" letterSpacing="1.5" textAnchor="middle">RESMI</text>
          </g>
        )}
      </g>
    </svg>
  );
}

// QR tanda tangan elektronik: berisi URL halaman verifikasi publik + token acak dokumen.
// Kalau dokumen belum tersimpan (draft) atau token belum ada (migrasi belum dijalankan), tampil
// kotak penanda alih-alih QR palsu.
export function SignatureQr({ token, size = 92 }) {
  const url = buildVerificationUrl(token);

  const path = useMemo(() => {
    if (!url) return null;
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    const count = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
      }
    }
    return { d, count };
  }, [url]);

  if (!path) {
    return (
      <div
        className="flex items-center justify-center text-center border border-dashed border-slate-300 rounded-md text-[7px] leading-tight text-slate-400 font-semibold uppercase p-1.5"
        style={{ width: size, height: size }}
      >
        QR tanda tangan muncul setelah dokumen disimpan
      </div>
    );
  }

  const margin = 2;
  const box = path.count + margin * 2;
  return (
    <svg
      viewBox={`${-margin} ${-margin} ${box} ${box}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      role="img"
      aria-label="Kode QR verifikasi tanda tangan elektronik"
      data-verification-url={url}
    >
      <rect x={-margin} y={-margin} width={box} height={box} fill="#ffffff" />
      <path d={path.d} fill="#0b1c30" />
    </svg>
  );
}

// Blok lengkap area tanda tangan pihak Net.SI: QR + cap yang menimpa sebagian sisi kiri (hanya di
// zona kosong/quiet zone QR, supaya QR tetap terbaca) + keterangan penandatangan.
export function ElectronicSignature({ token, companyName, logoUrl, qrSize = 92, stampSize = 122 }) {
  return (
    <div className="flex flex-col items-center">
      <div className="relative flex items-center justify-center" style={{ width: qrSize + stampSize * 0.94, height: Math.max(qrSize, stampSize * 0.82) }}>
        <div className="absolute pointer-events-none" style={{ left: 0, top: '50%', marginTop: -stampSize / 2, width: stampSize, height: stampSize }}>
          <CompanyStamp companyName={companyName} logoUrl={logoUrl} size={stampSize} />
        </div>
        <div className="absolute" style={{ right: 0, top: '50%', marginTop: -qrSize / 2 }}>
          <SignatureQr token={token} size={qrSize} />
        </div>
      </div>
      <p className="text-[7.5px] text-slate-500 font-semibold mt-1 leading-tight text-center">
        Ditandatangani secara elektronik oleh CS Net.SI
        <br />Pindai QR untuk verifikasi keaslian dokumen
      </p>
    </div>
  );
}
