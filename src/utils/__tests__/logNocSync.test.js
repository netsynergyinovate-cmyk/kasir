import { describe, it, expect, beforeEach } from 'vitest';
import { getEbillingLogs, logNocSync } from '../billingApi';

describe('logNocSync', () => {
  beforeEach(() => localStorage.clear());

  it('mencatat hasil sinkron dan tidak mengulang hasil yang sama persis', () => {
    logNocSync({ success: false, message: 'HTTP 404' }, 'otomatis');
    logNocSync({ success: false, message: 'HTTP 404' }, 'otomatis');
    logNocSync({ success: true, message: '3 tersambung' }, 'manual');
    const logs = getEbillingLogs();
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({ kind: 'sync', status: 'SUCCESS', message: '3 tersambung' });
    expect(logs[1]).toMatchObject({ kind: 'sync', status: 'FAILED', response_code: 'GAGAL' });
  });
});
