import { describe, it, expect, vi } from 'vitest';
import {
  fetchMikrotikActive,
  genieacsStep,
  oltStep,
  decideKasirEvidence,
  processRow,
} from '../../scripts/provisioning/check-provisioning.mjs';

const row = {
  id: 7,
  custid: 'CUST-CONTOH',
  customer_name: 'Contoh Pelanggan',
  phone_tail: '1234',
  pppoe_username: 'contoh@runsnet.id',
  wo_status: 'menunggu',
  provisioning: {},
  kasir_customer: {
    found: true,
    ambiguous: false,
    name: 'Contoh Pelanggan',
    phone_tail: '1234',
    lat: -2.52,
    lng: 101.24,
    noc_customer_id_present: true,
    noc_synced_at: '2026-12-28T08:00:00.000Z',
  },
};

const jsonRes = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });

describe('fetchMikrotikActive', () => {
  it('memetakan username persis + caller-id MAC, hitung dobel', async () => {
    const fetchImpl = vi.fn(async () => jsonRes([
      { name: 'contoh@runsnet.id', 'caller-id': 'AA:BB:CC:DD:EE:FF' },
      { name: 'lain@runsnet.id', 'caller-id': '11:22:33:44:55:66' },
      { name: 'lain@runsnet.id', 'caller-id': '11:22:33:44:55:66' },
    ]));
    const active = await fetchMikrotikActive(
      { MIKROTIK_URL: 'http://172.31.250.2', MIKROTIK_USERNAME: 'ro', MIKROTIK_PASSWORD: 'x' },
      fetchImpl,
    );
    expect(active.get('contoh@runsnet.id')).toEqual({ mac: 'AA:BB:CC:DD:EE:FF', count: 1 });
    expect(active.get('lain@runsnet.id').count).toBe(2);
    expect(fetchImpl.mock.calls[0][0]).toContain('/rest/ppp/active');
  });
});

describe('genieacsStep', () => {
  const device = (id, username) => ({
    _id: id,
    _tags: [],
    InternetGatewayDevice: {
      WANDevice: { 1: { WANConnectionDevice: { 1: { WANPPPConnection: { 1: { Username: { _value: username } } } } } } },
    },
  });

  it('tanpa env: menunggu, tidak memanggil apa pun', async () => {
    const fetchImpl = vi.fn();
    expect(await genieacsStep(row, {}, fetchImpl)).toEqual({
      status: 'menunggu',
      note: 'GENIEACS_NBI_URL belum dikonfigurasi di VPS.',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('tepat 1 device persis: PUT tag slug nama + net-si', async () => {
    const calls = [];
    const fetchImpl = vi.fn(async (url, opts = {}) => {
      calls.push({ url, method: opts.method || 'GET' });
      if (!opts.method) return jsonRes([device('dev-1', 'contoh@runsnet.id'), device('dev-2', 'orang-lain@runsnet.id')]);
      return jsonRes({}, true, 200);
    });
    const result = await genieacsStep(row, { GENIEACS_NBI_URL: 'http://127.0.0.1:7557' }, fetchImpl);
    expect(result.status).toBe('selesai');
    expect(result.note).toContain('contoh-pelanggan');
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.url)).toEqual([
      'http://127.0.0.1:7557/devices/dev-1/tags/contoh-pelanggan',
      'http://127.0.0.1:7557/devices/dev-1/tags/net-si',
    ]);
  });

  it('belum muncul: menunggu; ambigu: gagal dan tidak diubah', async () => {
    const kosong = vi.fn(async () => jsonRes([]));
    expect((await genieacsStep(row, { GENIEACS_NBI_URL: 'http://x' }, kosong)).status).toBe('menunggu');

    const calls = [];
    const ambigu = vi.fn(async (url, opts = {}) => {
      calls.push(opts.method || 'GET');
      return jsonRes([device('dev-1', 'contoh@runsnet.id'), device('dev-2', 'contoh@runsnet.id')]);
    });
    const result = await genieacsStep(row, { GENIEACS_NBI_URL: 'http://x' }, ambigu);
    expect(result.status).toBe('gagal');
    expect(result.note).toContain('ambigu');
    expect(calls).toEqual(['GET']);
  });
});

describe('oltStep', () => {
  it('tanpa adapter: menunggu dengan catatan persis, tidak mengarang endpoint', async () => {
    const fetchImpl = vi.fn();
    expect(await oltStep(row, {}, 'AA:BB:CC:DD:EE:FF', fetchImpl)).toEqual({
      status: 'menunggu',
      note: 'adapter OLT belum dikonfigurasi di VPS',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('adapter terkonfigurasi tetapi MAC belum ada: menunggu pemetaan persis', async () => {
    const fetchImpl = vi.fn();
    const result = await oltStep(row, { OLT_NAME_URL: 'http://adapter', OLT_NAME_TOKEN: 't' }, null, fetchImpl);
    expect(result.status).toBe('menunggu');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('adapter terkonfigurasi + MAC: POST nama+pppoe+mac', async () => {
    const fetchImpl = vi.fn(async () => jsonRes({ ok: true, message: 'Nama terpasang.' }));
    const result = await oltStep(row, { OLT_NAME_URL: 'http://adapter/olt-name', OLT_NAME_TOKEN: 't' }, 'AA:BB:CC:DD:EE:FF', fetchImpl);
    expect(result).toEqual({ status: 'selesai', note: 'Nama terpasang.' });
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body).toMatchObject({
      customer_name: 'Contoh Pelanggan',
      pppoe_username: 'contoh@runsnet.id',
      mac: 'AA:BB:CC:DD:EE:FF',
    });
  });
});

describe('decideKasirEvidence', () => {
  it('bukti lengkap: NOC/peta + bot WA selesai', () => {
    const result = decideKasirEvidence(row);
    expect(result.noc_peta.status).toBe('selesai');
    expect(result.bot_wa.status).toBe('selesai');
    expect(result.needsNocQueue).toBe(false);
  });

  it('koordinat ada, bukti sinkron belum: proses + antre sekali', () => {
    const belum = structuredClone(row);
    belum.kasir_customer.noc_customer_id_present = false;
    belum.kasir_customer.noc_synced_at = null;
    const first = decideKasirEvidence(belum);
    expect(first.noc_peta.status).toBe('proses');
    expect(first.needsNocQueue).toBe(true);
    belum.provisioning = { noc_peta: { status: 'proses', note: 'Sinkron NOC/peta terantre (relay #1); menunggu bukti.' } };
    const second = decideKasirEvidence(belum);
    expect(second.noc_peta.status).toBe('proses');
    expect(second.needsNocQueue).toBe(false);
  });

  it('nama Kasir beda: gagal, tidak ditimpa; nomor beda: bot menunggu', () => {
    const bedaNama = structuredClone(row);
    bedaNama.kasir_customer.name = 'Orang Lain';
    expect(decideKasirEvidence(bedaNama).noc_peta.status).toBe('gagal');
    expect(decideKasirEvidence(bedaNama).bot_wa.status).toBe('gagal');

    const bedaNomor = structuredClone(row);
    bedaNomor.kasir_customer.phone_tail = '9999';
    expect(decideKasirEvidence(bedaNomor).bot_wa.status).toBe('menunggu');
  });
});

describe('processRow', () => {
  it('satu batch provisioning-update berisi 7 sistem, WO menunggu', async () => {
    const calls = [];
    const fetchImpl = vi.fn(async (url, opts = {}) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      return jsonRes({ ok: true, done: 4, total: 6, woStatus: 'menunggu', complete: false });
    });
    const env = { KASIR_API_URL: 'https://kasir.example/api/whatsapp', KASIR_MUSE_SECRET: 's' };
    const mikrotikActive = new Map([['contoh@runsnet.id', { mac: 'AA:BB:CC:DD:EE:FF', count: 1 }]]);
    await processRow(row, { env, fetchImpl, mikrotikActive });
    expect(calls).toHaveLength(1);
    expect(calls[0].action).toBe('provisioning-update');
    const bySystem = Object.fromEntries(calls[0].updates.map((u) => [u.system, u]));
    expect(Object.keys(bySystem)).toHaveLength(7);
    expect(bySystem.runsnet.status).toBe('selesai');
    expect(bySystem.pppoe_mikrotik.note).toContain('AA:BB:CC:DD:EE:FF');
    expect(bySystem.olt_nama.note).toBe('adapter OLT belum dikonfigurasi di VPS');
    expect(bySystem.genieacs.status).toBe('menunggu');
    expect(bySystem.noc_peta.status).toBe('selesai');
    expect(bySystem.bot_wa.status).toBe('selesai');
    expect(bySystem.wo.status).toBe('menunggu');
    expect(JSON.stringify(calls)).not.toContain('pppoe_password');
  });
});
