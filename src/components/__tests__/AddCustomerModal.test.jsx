import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import AddCustomerModal from '../AddCustomerModal';

vi.mock('../LocationPicker', () => ({
  default: ({ onChange }) => <button type="button" data-testid="pick" onClick={() => onChange({ lat: -2.5, lng: 101.1 })}>pick</button>,
}));

const type = async (el, value) => {
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
};

describe('AddCustomerModal', () => {
  it('mengirim isian lengkap dan tidak mengosongkan form kalau gagal tersimpan', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onAdd = vi.fn().mockResolvedValue(false);
    await act(async () => {
      root.render(<AddCustomerModal show packages={[{ id: 1, name: 'HOME 15', price: 150000 }]} onClose={() => {}} onAdd={onAdd} />);
    });
    const inputs = [...container.querySelectorAll('input')];
    const byPlaceholder = (p) => inputs.find((i) => i.placeholder?.startsWith(p));
    await type(byPlaceholder('17060001234'), '1706001');
    await type(byPlaceholder('Contoh: Budi Santoso'), 'Budi');
    await type(byPlaceholder('081234567890'), '+62 812-3456');
    await type(byPlaceholder('Blok'), 'Jl. A');
    await type(container.querySelector('select'), 'HOME 15');
    await type(byPlaceholder('ODP'), 'ODP-01');
    await type(byPlaceholder('Tgl'), '10');
    await act(async () => { container.querySelector('[data-testid="pick"]').click(); });
    await act(async () => { container.querySelector('form').requestSubmit(); });

    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0][0]).toMatchObject({
      id: '1706001', custid: '1706001', name: 'Budi', phone: '628123456', address: 'Jl. A', package: 'HOME 15',
      price: 150000, odp_name: 'ODP-01', lat: -2.5, lng: 101.1, dueDate: 10,
    });
    expect(byPlaceholder('Contoh: Budi Santoso').value).toBe('Budi'); // gagal -> isian tetap
    act(() => root.unmount());
    container.remove();
  });
});
