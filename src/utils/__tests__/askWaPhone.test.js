import { describe, it, expect, vi, beforeEach } from 'vitest';

const update = vi.fn();
vi.mock('../../lib/supabase', () => ({
  supabase: { from: () => ({ update: (row) => ({ eq: (col, id) => update(row, col, id) }) }) },
}));
const { askWaPhone, isWaPhone } = await import('../askWaPhone');

describe('askWaPhone: nomor WA kosong saat kirim bukti bayar', () => {
  beforeEach(() => {
    update.mockReset().mockResolvedValue({ error: null });
    window.alert = vi.fn();
  });

  it('nomor diketik kasir dipakai dan disimpan ke pelanggan', async () => {
    window.prompt = vi.fn(() => ' 0812-0000-2288 ');
    expect(await askWaPhone({ id: 'k1' }, 'Murniati')).toBe('0812-0000-2288');
    expect(update).toHaveBeenCalledWith({ phone: '0812-0000-2288' }, 'id', 'k1');
    expect(window.prompt.mock.calls[0][0]).toMatch(/Murniati/);
  });

  it('batal / tidak valid: tidak dikirim, tidak disimpan, kasir diberi tahu', async () => {
    window.prompt = vi.fn(() => null);
    expect(await askWaPhone({ id: 'k1' }, 'A')).toBeNull();
    window.prompt = vi.fn(() => '123');
    expect(await askWaPhone({ id: 'k1' }, 'A')).toBeNull();
    expect(update).not.toHaveBeenCalled();
    expect(window.alert).toHaveBeenCalledTimes(2);
  });

  it('gagal simpan tetap memakai nomor untuk kiriman ini', async () => {
    window.prompt = vi.fn(() => '6281200002288');
    update.mockResolvedValue({ error: { message: 'RLS' } });
    expect(await askWaPhone({ id: 'k1' }, 'A')).toBe('6281200002288');
    expect(window.alert.mock.calls[0][0]).toMatch(/belum tersimpan.*RLS/);
  });

  it('isWaPhone', () => {
    expect([isWaPhone(''), isWaPhone(null), isWaPhone('0812'), isWaPhone('081200002288'), isWaPhone('+62 812-0000-2288')])
      .toEqual([false, false, false, true, true]);
  });
});
