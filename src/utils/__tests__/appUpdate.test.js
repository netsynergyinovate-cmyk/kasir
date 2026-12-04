import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { forceUpdate, setApplyUpdate } from '../appUpdate';

describe('forceUpdate', () => {
  const reload = vi.fn();
  const original = window.location;

  beforeEach(() => {
    reload.mockReset();
    Object.defineProperty(window, 'location', { configurable: true, value: { reload } });
  });
  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: original });
    vi.unstubAllGlobals();
    setApplyUpdate(null);
  });

  it('memasang versi baru lewat jalur banner bila service worker menunggu', async () => {
    const apply = vi.fn();
    setApplyUpdate(apply);
    const reg = { update: vi.fn().mockResolvedValue(), waiting: {}, installing: null };
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: vi.fn().mockResolvedValue(reg) } });
    await forceUpdate();
    expect(reg.update).toHaveBeenCalled();
    expect(apply).toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('tanpa versi menunggu: hapus cache lalu muat ulang', async () => {
    const del = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('caches', { keys: vi.fn().mockResolvedValue(['a', 'b']), delete: del });
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: vi.fn().mockResolvedValue({ update: vi.fn().mockResolvedValue(), waiting: null }) } });
    await forceUpdate();
    expect(del).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalled();
  });
});
