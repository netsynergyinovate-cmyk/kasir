// Pengganti teks "Memuat...": rangka halaman abu dengan kilau menyapu (efek mengisi) selama halaman lazy dimuat.
const Bar = ({ className = '' }) => <div className={`skeleton ${className}`} />;

export default function PageSkeleton() {
  return (
    <div className="w-full p-4 space-y-3 animate-in fade-in duration-200" aria-busy="true" aria-label="Memuat">
      <Bar className="h-10 w-full" />
      <div className="grid grid-cols-2 gap-2">
        <Bar className="h-20" />
        <Bar className="h-20" />
        <Bar className="h-20" />
        <Bar className="h-20" />
      </div>
      <Bar className="h-28 w-full" />
      <Bar className="h-5 w-32" />
      <div className="space-y-2">
        <Bar className="h-14 w-full" />
        <Bar className="h-14 w-full" />
        <Bar className="h-14 w-full" />
      </div>
    </div>
  );
}
