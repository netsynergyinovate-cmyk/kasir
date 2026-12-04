import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import SavedToast from '../SavedToast';
import { notifySaved } from '../../utils/savedToast';

describe('SavedToast', () => {
  it('muncul saat notifySaved dipanggil lalu hilang sendiri', async () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => { root.render(<SavedToast />); });
    expect(container.textContent).toBe('');

    await act(async () => { notifySaved('Data pelanggan berhasil tersimpan'); });
    expect(container.querySelector('[role="status"]').textContent).toContain('Data pelanggan berhasil tersimpan');

    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(container.textContent).toBe('');
    act(() => root.unmount());
    vi.useRealTimers();
  });
});
