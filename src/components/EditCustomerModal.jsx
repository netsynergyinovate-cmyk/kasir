import { useState } from 'react';
import { X, Key, Phone, Network, MapPin, Router, Trash2 } from 'lucide-react';
import LocationPicker from './LocationPicker';
import MoneyInput from './MoneyInput';

const inputClass = 'w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none text-sm font-medium focus:ring-2 focus:ring-blue-200';
const labelClass = 'block text-xs font-bold text-gray-500 uppercase mb-1 flex items-center gap-1';

const toForm = (c) => ({
  id: c.id,
  custid: c.custid || c.customer_id || '',
  pppoe_id: c.pppoe_id || c.pppoeId || '',
  name: c.name || '',
  nickname: c.nickname || '',
  address: c.address || '',
  phone: c.phone || '',
  ip_address: c.ip_address || c.ipAddress || '',
  package: c.package || '',
  price: c.price ?? '',
  dueDate: c.due_date || c.dueDate || '',
  status: c.status || 'aktif',
  odp_name: c.odp_name || '',
  mac_address: c.mac_address || c.macAddress || '',
  serial_number: c.serial_number || c.serialNumber || '',
  router_name: c.router_name || c.routerName || '',
  lat: c.lat ?? null,
  lng: c.lng ?? null,
});

const EditCustomerModal = ({ customer, packages = [], onClose, onSave }) => {
  const [formData, setFormData] = useState(() => (customer ? toForm(customer) : null));

  // Isi form mengikuti pelanggan yang sedang diedit; disesuaikan saat render, bukan di effect
  const [loadedCustomer, setLoadedCustomer] = useState(customer);
  if (customer !== loadedCustomer) {
    setLoadedCustomer(customer);
    if (customer) setFormData(toForm(customer));
  }

  const handleSubmit = (e) => {
    e.preventDefault();
    onSave(formData);
  };

  const handleChange = (e) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  // Pilih paket: harga ikut harga paket (masih bisa diubah manual sesudahnya).
  const handlePackage = (e) => {
    const pkg = packages.find((p) => p.name === e.target.value);
    setFormData({ ...formData, package: e.target.value, ...(pkg ? { price: pkg.price } : {}) });
  };

  if (!customer || !formData) return null;
  const hasPoint = formData.lat != null && formData.lng != null;

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
      <div className="bg-white rounded-3xl w-full max-w-md shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200 max-h-[90vh] flex flex-col">
        <div className="bg-blue-600 p-4 text-white flex justify-between items-center shrink-0">
          <h2 className="font-bold text-lg">Edit Data Pelanggan</h2>
          <button type="button" onClick={onClose} aria-label="Tutup" className="p-1 hover:bg-blue-700 rounded-lg transition-colors"><X size={20}/></button>
        </div>
        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-blue-900 uppercase mb-1 flex items-center gap-1">
                <Key size={14} className="text-blue-600"/> ID Pelanggan
              </label>
              <input name="custid" value={formData.custid} onChange={handleChange} type="text" placeholder="17060001234"
                className="w-full p-3 bg-blue-50/60 border border-blue-200 rounded-xl outline-none text-xs font-mono font-bold text-blue-900 focus:ring-2 focus:ring-blue-500" />
            </div>
            <div>
              <label className="block text-xs font-bold text-blue-900 uppercase mb-1 flex items-center gap-1">
                <Key size={14} className="text-blue-600"/> ID PPPoE
              </label>
              <input name="pppoe_id" value={formData.pppoe_id} onChange={handleChange} type="text" placeholder="budi_rt01@net"
                className="w-full p-3 bg-blue-50/60 border border-blue-200 rounded-xl outline-none text-xs font-mono font-bold text-blue-900 focus:ring-2 focus:ring-blue-500" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Nama Lengkap</label>
              <input required name="name" value={formData.name} onChange={handleChange} type="text" className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Nama Panggilan</label>
              <input name="nickname" value={formData.nickname} onChange={handleChange} type="text" className={inputClass} />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}><Phone size={12}/> No. WhatsApp / HP</label>
              <input name="phone" value={formData.phone} onChange={(e) => setFormData({ ...formData, phone: e.target.value.replace(/\D/g, '') })} type="tel" inputMode="numeric" placeholder="081234567890" className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Status</label>
              <select name="status" value={formData.status} onChange={handleChange} className={`${inputClass} font-bold text-gray-700`}>
                <option value="aktif">Aktif</option>
                <option value="nonaktif">Nonaktif / Isolir</option>
                <option value="terminate">Terminate</option>
              </select>
            </div>
          </div>

          <div>
            <label className={labelClass}>Alamat</label>
            <textarea name="address" value={formData.address} onChange={handleChange} rows="2" placeholder="Alamat pemasangan" className={inputClass}></textarea>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Pilih Paket</label>
              <select required name="package" value={formData.package} onChange={handlePackage} className={`${inputClass} font-bold text-gray-700`}>
                <option value="">Pilih Paket...</option>
                {packages.map(pkg => (
                  <option key={pkg.id} value={pkg.name}>{pkg.name}</option>
                ))}
                {/* Paket lama pelanggan yang sudah dihapus dari daftar tetap bisa dipertahankan */}
                {customer.package && !packages.some((p) => p.name === customer.package) && <option value={customer.package}>{customer.package}</option>}
              </select>
            </div>
            <div>
              <label className={labelClass}>Harga / Bulan</label>
              <MoneyInput name="price" value={formData.price} onValueChange={(v) => setFormData((f) => ({ ...f, price: v }))} prefix="Rp" className={inputClass} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Tgl Jatuh Tempo</label>
              <input name="dueDate" value={formData.dueDate} onChange={handleChange} type="number" min="1" max="31" placeholder="1–31" className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>ODP</label>
              <input name="odp_name" value={formData.odp_name} onChange={handleChange} type="text" placeholder="ODP-01" className={inputClass} />
            </div>
          </div>

          <details className="rounded-xl border border-gray-100 bg-gray-50/60 p-3 [&_input]:bg-white">
            <summary className="text-xs font-bold text-gray-600 cursor-pointer flex items-center gap-1"><Router size={13} /> Perangkat (opsional)</summary>
            <div className="grid grid-cols-2 gap-3 mt-3">
              <div>
                <label className={labelClass}><Network size={12}/> IP Address</label>
                <input name="ip_address" value={formData.ip_address} onChange={handleChange} type="text" placeholder="10.20.1.101" className={`${inputClass} font-mono`} />
              </div>
              <div>
                <label className={labelClass}>MAC Address</label>
                <input name="mac_address" value={formData.mac_address} onChange={handleChange} type="text" placeholder="AA:BB:CC:DD:EE:FF" className={`${inputClass} font-mono`} />
              </div>
              <div>
                <label className={labelClass}>Serial Number</label>
                <input name="serial_number" value={formData.serial_number} onChange={handleChange} type="text" className={`${inputClass} font-mono`} />
              </div>
              <div>
                <label className={labelClass}>Nama Router</label>
                <input name="router_name" value={formData.router_name} onChange={handleChange} type="text" className={inputClass} />
              </div>
            </div>
          </details>

          {/* Titik koordinat rumah pelanggan: pilih di peta, tempel link Google Maps, atau pakai GPS HP */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className={`${labelClass} mb-0`}><MapPin size={12}/> Titik Koordinat</label>
              {hasPoint && (
                <button type="button" onClick={() => setFormData({ ...formData, lat: null, lng: null })} className="text-[11px] font-bold text-red-600 flex items-center gap-1">
                  <Trash2 size={12} /> Hapus titik
                </button>
              )}
            </div>
            <p className="text-[11px] font-mono text-gray-600">{hasPoint ? `${formData.lat}, ${formData.lng}` : 'Belum ada titik'}</p>
            <LocationPicker
              value={hasPoint ? { lat: Number(formData.lat), lng: Number(formData.lng) } : null}
              onChange={(coord) => setFormData((f) => ({ ...f, lat: coord?.lat ?? null, lng: coord?.lng ?? null }))}
            />
            {customer.noc_customer_id && (
              <p className="text-[10px] text-amber-700 bg-amber-50 rounded-lg p-2">Pelanggan ini tersambung ke NOC. Titik &amp; alamat yang diubah di sini ikut dikirim ke NOC pada sinkron berikutnya (ODP tetap di Kasir).</p>
            )}
          </div>

          <button type="submit" className="w-full bg-blue-600 text-white font-bold py-3.5 rounded-xl mt-4 shadow-md hover:bg-blue-700 active:scale-95 transition-all">
            Simpan Perubahan
          </button>
        </form>
      </div>
    </div>
  );
};

export default EditCustomerModal;
