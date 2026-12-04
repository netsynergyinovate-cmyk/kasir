import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import EditCustomerModal from '../EditCustomerModal';

// Peta diganti tombol: "klik peta" memberi titik koordinat.
vi.mock('../LocationPicker', () => ({
  default: ({ onChange }) => <button type="button" data-testid="pick" onClick={() => onChange({ lat: -0.95, lng: 100.36 })}>pick</button>,
}));

describe('EditCustomerModal', () => {
  it('menyimpan titik koordinat dan kolom tambahan, walau alamat & jatuh tempo kosong', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onSave = vi.fn();
    const customer = { id: 'c1', custid: '1706', name: 'Budi', package: 'HOME 15', price: 150000, status: 'aktif', due_date: null, address: '' };

    await act(async () => {
      root.render(<EditCustomerModal customer={customer} packages={[{ id: 1, name: 'HOME 15', price: 150000 }]} onClose={() => {}} onSave={onSave} />);
    });
    await act(async () => { container.querySelector('[data-testid="pick"]').click(); });
    // Nomor tempelan "+62 822-1493-0622" dirapikan jadi angka saja.
    const phone = container.querySelector('input[name="phone"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(phone, '+62 822-1493-0622');
      phone.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { container.querySelector('form').requestSubmit(); });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 'c1', custid: '1706', lat: -0.95, lng: 100.36, status: 'aktif', price: 150000, phone: '6282214930622' });
    act(() => root.unmount());
    container.remove();
  });
});
