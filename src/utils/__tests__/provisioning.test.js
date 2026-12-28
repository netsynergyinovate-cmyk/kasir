import { describe, it, expect } from 'vitest';
import {
  slugNamaPelanggan,
  normalizeProvisioning,
  initialProvisioning,
  provisioningRetryDelaySeconds,
  isProvisioningComplete,
  provisioningSummary,
  isProvisioningDue,
  validateProvisioningUpdates,
  mergeProvisioningUpdates,
  applyProvisioningUpdates,
} from '../provisioning';

const allSelesaiExceptWo = () => {
  const prov = normalizeProvisioning(null);
  for (const system of ['runsnet', 'pppoe_mikrotik', 'olt_nama', 'genieacs', 'noc_peta', 'bot_wa']) {
    prov[system] = { status: 'selesai', note: 'ok', updated_at: '2026-12-28T08:00:00.000Z' };
  }
  return prov;
};

describe('slugNamaPelanggan', () => {
  it('membuat slug tag GenieACS dari nama', () => {
    expect(slugNamaPelanggan('Siti Aminah')).toBe('siti-aminah');
    expect(slugNamaPelanggan('  Budi  Santoso, Jr. ')).toBe('budi-santoso-jr');
    expect(slugNamaPelanggan('André Wijaya')).toBe('andre-wijaya');
    expect(slugNamaPelanggan('')).toBe('pelanggan');
    expect(slugNamaPelanggan('!!!')).toBe('pelanggan');
  });
});

describe('normalizeProvisioning', () => {
  it('melengkapi 7 sistem dari null/rusak', () => {
    const prov = normalizeProvisioning(null);
    expect(Object.keys(prov)).toHaveLength(7);
    expect(prov.genieacs).toEqual({ status: 'menunggu', note: '', updated_at: null });
    expect(normalizeProvisioning('rusak').wo.status).toBe('menunggu');
    expect(normalizeProvisioning({ genieacs: { status: 'ngawur' } }).genieacs.status).toBe('menunggu');
  });

  it('fallback kolom legacy hanya menaikkan ke selesai', () => {
    const row = { runsnet_status: 'terdaftar', pppoe_mikrotik_status: 'aktif', wo_status: 'selesai' };
    const prov = normalizeProvisioning({ wo: { status: 'menunggu', note: 'lama' } }, row);
    expect(prov.runsnet.status).toBe('selesai');
    expect(prov.pppoe_mikrotik.status).toBe('selesai');
    expect(prov.wo.status).toBe('selesai');
    expect(prov.olt_nama.status).toBe('menunggu');
  });

  it('initialProvisioning menandai RunsNet dan WO menunggu endpoint', () => {
    const prov = initialProvisioning({ runsnetSelesai: true });
    expect(prov.runsnet.status).toBe('selesai');
    expect(prov.wo.note).toContain('tidak menghalangi');
    expect(provisioningSummary(prov)).toMatchObject({ done: 1, total: 6, complete: false, woStatus: 'menunggu' });
  });
});

describe('selesai + backoff + jatuh tempo', () => {
  it('WO menunggu tidak menghalangi tuntas', () => {
    expect(isProvisioningComplete(allSelesaiExceptWo())).toBe(true);
    const kurang = allSelesaiExceptWo();
    kurang.genieacs = { status: 'menunggu', note: '', updated_at: null };
    expect(isProvisioningComplete(kurang)).toBe(false);
  });

  it('backoff naik lalu mentok 60 menit', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 99].map(provisioningRetryDelaySeconds))
      .toEqual([60, 120, 300, 600, 900, 1800, 3600, 3600]);
  });

  it('due hanya bila belum tuntas dan retry jatuh tempo', () => {
    const now = new Date('2026-12-28T08:00:00.000Z');
    expect(isProvisioningDue({ provisioning: {}, provisioning_next_retry_at: null }, now)).toBe(true);
    expect(isProvisioningDue({ provisioning: {}, provisioning_next_retry_at: '2026-12-28T09:00:00.000Z' }, now)).toBe(false);
    expect(isProvisioningDue({ provisioning: {}, provisioning_next_retry_at: '2026-12-28T07:00:00.000Z' }, now)).toBe(true);
    expect(isProvisioningDue({ provisioning: allSelesaiExceptWo() }, now)).toBe(false);
    expect(isProvisioningDue({ provisioning: {}, provisioning_done_at: '2026-12-28T07:00:00.000Z' }, now)).toBe(false);
  });
});

describe('validate + merge anti-turun', () => {
  it('menolak sistem/status di luar enum dan sistem dobel', () => {
    expect(validateProvisioningUpdates([{ system: 'ngawur', status: 'selesai' }]).error).toContain('sistem tidak dikenal');
    expect(validateProvisioningUpdates([{ system: 'wo', status: 'aktif' }]).error).toContain('status tidak dikenal');
    expect(validateProvisioningUpdates([
      { system: 'wo', status: 'menunggu' },
      { system: 'wo', status: 'selesai' },
    ]).error).toContain('dobel');
    expect(validateProvisioningUpdates({ system: 'wo', status: 'menunggu', note: 'x' }).updates)
      .toEqual([{ system: 'wo', status: 'menunggu', note: 'x' }]);
  });

  it('selesai tidak ditimpa menunggu/gagal; identik tidak berubah', () => {
    const current = allSelesaiExceptWo();
    const now = new Date('2026-12-28T09:00:00.000Z');
    const merged = mergeProvisioningUpdates(current, [
      { system: 'genieacs', status: 'gagal', note: 'turun?' },
      { system: 'runsnet', status: 'selesai', note: 'ok' },
      { system: 'wo', status: 'proses', note: 'cek WO' },
    ], now);
    expect(merged.provisioning.genieacs.status).toBe('selesai');
    expect(merged.provisioning.runsnet.updated_at).toBe('2026-12-28T08:00:00.000Z');
    expect(merged.provisioning.wo).toEqual({ status: 'proses', note: 'cek WO', updated_at: now.toISOString() });
    expect(merged.applied).toEqual(['wo']);
    expect(merged.skipped.map((s) => s.reason)).toEqual(['sudah_selesai_anti_turun', 'identik']);
  });
});

describe('applyProvisioningUpdates', () => {
  const now = new Date('2026-12-28T08:00:00.000Z');

  it('batch belum tuntas: attempts +1 sekali, next_retry backoff, done null', () => {
    const row = { provisioning: {}, provisioning_attempts: 2, runsnet_status: 'terdaftar' };
    const result = applyProvisioningUpdates(row, [
      { system: 'runsnet', status: 'selesai', note: 'Terdaftar di RunsNet; PPPoE asli terbaca.' },
      { system: 'genieacs', status: 'menunggu', note: 'belum muncul' },
      { system: 'wo', status: 'menunggu', note: 'menunggu endpoint' },
    ], now);
    expect(result.complete).toBe(false);
    expect(result.patch.provisioning_attempts).toBe(3);
    expect(result.patch.provisioning_next_retry_at).toBe('2026-12-28T08:10:00.000Z');
    expect(result.patch.provisioning_done_at).toBeNull();
  });

  it('semua selain WO selesai: done_at terisi, next_retry null, legacy sinkron', () => {
    const row = { provisioning: {}, provisioning_attempts: 0, pppoe_mikrotik_status: 'menunggu' };
    const updates = ['runsnet', 'pppoe_mikrotik', 'olt_nama', 'genieacs', 'noc_peta', 'bot_wa']
      .map((system) => ({ system, status: 'selesai', note: 'ok' }));
    updates.push({ system: 'wo', status: 'menunggu', note: 'menunggu endpoint' });
    const result = applyProvisioningUpdates(row, updates, now);
    expect(result.complete).toBe(true);
    expect(result.patch.provisioning_done_at).toBe(now.toISOString());
    expect(result.patch.provisioning_next_retry_at).toBeNull();
    expect(result.patch.pppoe_mikrotik_status).toBe('aktif');
    expect(result.patch.pppoe_active_at).toBe(now.toISOString());
    expect(result.patch.wo_status).toBeUndefined();
  });

  it('pengulangan sesudah tuntas anti-dobel: attempts tidak naik', () => {
    const row = {
      provisioning: allSelesaiExceptWo(),
      provisioning_attempts: 4,
      provisioning_done_at: '2026-12-28T07:00:00.000Z',
    };
    const result = applyProvisioningUpdates(row, [
      { system: 'genieacs', status: 'selesai', note: 'ok' },
      { system: 'wo', status: 'menunggu', note: 'menunggu endpoint' },
    ], now);
    expect(result.alreadyDone).toBe(true);
    expect(result.patch.provisioning_attempts).toBe(4);
    expect(result.patch.provisioning_done_at).toBe('2026-12-28T07:00:00.000Z');
  });
});
