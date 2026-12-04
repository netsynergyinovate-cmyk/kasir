import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import RunsnetPushModal from '../RunsnetPushModal';

afterEach(() => vi.unstubAllGlobals());

const render = async (customers) => {
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => { root.render(<RunsnetPushModal customers={customers} session={{ access_token: 't' }} onClose={() => {}} />); });
  return { container, root };
};
const json = (body) => ({ ok: true, status: 200, json: async () => body });

describe('RunsnetPushModal', () => {
  it('mengirim per 5 pelanggan ber-ID dan berhenti di error pertama', async () => {
    const customers = Array.from({ length: 7 }, (_, i) => ({ id: `k${i}`, custid: `C${i}`, name: `P${i}`, phone: '08', lat: 1, lng: 2 }))
      .concat({ id: 'x', name: 'Tanpa ID' });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ success: true, results: [{ custid: 'C0', status: 'updated', message: 'titik: "-" → "1, 2"' }, { custid: 'C1', status: 'unchanged' }] }))
      .mockResolvedValueOnce(json({ success: false, stopped: true, results: [{ custid: 'C5', status: 'error', message: 'isi pac_biaya berbeda' }] }));
    vi.stubGlobal('fetch', fetchMock);

    const { container, root } = await render(customers);
    expect(container.textContent).toContain('Push 7 Pelanggan ke Runsnet');
    await act(async () => { container.querySelectorAll('button')[1].click(); });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(first).toMatchObject({ action: 'update-customers' });
    expect(first.customers.map((c) => c.custid)).toEqual(['C0', 'C1', 'C2', 'C3', 'C4']);
    expect(container.textContent).toContain('P0');
    expect(container.textContent).toContain('isi pac_biaya berbeda');
    expect(container.textContent).toContain('Dihentikan');
    act(() => root.unmount());
  });
});
