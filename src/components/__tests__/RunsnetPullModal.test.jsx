import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import RunsnetPullModal from '../RunsnetPullModal';

afterEach(() => vi.unstubAllGlobals());
const json = (body) => ({ ok: true, status: 200, json: async () => body });

describe('RunsnetPullModal', () => {
  it('hanya pelanggan ber-ID yang datanya kurang, per 5, berhenti di error', async () => {
    const full = { pppoe_id: 'p', phone: '1', address: 'a', lat: 1, lng: 2, price: 1, due_date: 1 };
    const customers = Array.from({ length: 7 }, (_, i) => ({ id: `k${i}`, custid: `C${i}`, name: `P${i}`, ...full, pppoe_id: null }))
      .concat({ id: 'lengkap', custid: 'CX', name: 'Lengkap', ...full }, { id: 'noid', name: 'Tanpa ID' });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ success: true, results: [{ custid: 'C0', status: 'filled', message: 'Dilengkapi: PPPoE' }] }))
      .mockResolvedValueOnce(json({ success: false, stopped: true, results: [{ custid: 'C5', status: 'error', message: 'sesi habis' }] }));
    vi.stubGlobal('fetch', fetchMock);
    const onDone = vi.fn();

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => { root.render(<RunsnetPullModal customers={customers} session={{ access_token: 't' }} onClose={() => {}} onDone={onDone} />); });
    expect(container.textContent).toContain('Lengkapi 7 Pelanggan');
    expect(container.textContent).not.toContain('Lengkap CX');
    await act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent.includes('Lengkapi 7')).click(); });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ action: 'pull-details', custids: ['C0', 'C1', 'C2', 'C3', 'C4'] });
    expect(container.textContent).toContain('Dilengkapi: PPPoE');
    expect(container.textContent).toContain('sesi habis');
    expect(onDone).toHaveBeenCalled();
    act(() => root.unmount());
  });
});
