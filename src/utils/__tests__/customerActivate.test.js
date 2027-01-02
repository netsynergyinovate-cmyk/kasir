import { describe, it, expect } from 'vitest';
import { planCustomerActivation } from '../customerActivate.js';

const kasir = { id: '1', custid: '17060001959', name: 'SUCI ROHANI', status: 'nonaktif', isolir_since: null, noc_isolir: false, last_synced: null };
const runsnet = { custid: '17060001959', name: 'SUCI ROHANI', status: 'aktif', runsnetStatus: 'Active', connection: 'Terhubung' };
const now = new Date('2027-01-02T04:30:00.000Z');

describe('planCustomerActivation', () => {
  it('nonaktif + Runsnet Active -> patch aktif saja', () => {
    const plan = planCustomerActivation({ kasir, runsnet, expectedName: 'SUCI ROHANI', now });
    expect(plan.ok).toBe(true);
    expect(plan.patch).toEqual({ status: 'aktif', isolir_since: null, noc_isolir: false, last_synced: now.toISOString() });
  });
  it('terminate Kasir ditolak walau Runsnet Active', () => {
    const plan = planCustomerActivation({ kasir: { ...kasir, status: 'terminate' }, runsnet, expectedName: 'SUCI ROHANI', now });
    expect(plan.ok).toBe(false);
    expect(plan.code).toBe(409);
  });
  it('Runsnet bukan Active ditolak (anti tertimpa sinkron)', () => {
    const plan = planCustomerActivation({ kasir, runsnet: { ...runsnet, status: 'nonaktif', runsnetStatus: 'Isolir' }, expectedName: 'SUCI ROHANI', now });
    expect(plan.ok).toBe(false);
  });
  it('custid/nama beda ditolak', () => {
    expect(planCustomerActivation({ kasir, runsnet: { ...runsnet, custid: '999' }, expectedName: 'SUCI ROHANI', now }).ok).toBe(false);
    expect(planCustomerActivation({ kasir, runsnet, expectedName: 'ORANG LAIN', now }).ok).toBe(false);
  });
  it('sudah aktif -> alreadyActive tanpa patch', () => {
    const plan = planCustomerActivation({ kasir: { ...kasir, status: 'aktif' }, runsnet, expectedName: 'SUCI ROHANI', now });
    expect(plan).toEqual({ ok: true, alreadyActive: true, patch: null });
  });
});
