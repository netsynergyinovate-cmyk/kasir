import { describe, it, expect } from 'vitest';
import {
  sanitizePhoneForRunsnet, parseOptionListHtml, buildCustomerPayload, validateCustomerForm, validateStepFields, buildKasirCustomer,
} from '../runsnetCustomerForm';

describe('sanitizePhoneForRunsnet', () => {
  it('converts a leading 0 to 62', () => {
    expect(sanitizePhoneForRunsnet('081234567890')).toBe('6281234567890');
  });

  it('strips dashes, spaces and plus signs', () => {
    expect(sanitizePhoneForRunsnet('+62 812-3456-7890')).toBe('6281234567890');
  });

  it('adds 62 when the number has neither 0 nor 62 prefix', () => {
    expect(sanitizePhoneForRunsnet('81234567890')).toBe('6281234567890');
  });

  it('leaves an already-62 number untouched (aside from cleanup)', () => {
    expect(sanitizePhoneForRunsnet('6281234567890')).toBe('6281234567890');
  });

  it('returns an empty string for empty input', () => {
    expect(sanitizePhoneForRunsnet('')).toBe('');
    expect(sanitizePhoneForRunsnet(null)).toBe('');
  });
});

describe('parseOptionListHtml', () => {
  it('extracts value/label pairs from a Runsnet <option> fragment', () => {
    const html = "<option value=''>Pilih Profile</option><option value='SRID1'>NET.SI 10 Mbps</option><option value='SRID2'>NET.SI 15 Mbps</option>";
    expect(parseOptionListHtml(html)).toEqual([
      { value: 'SRID1', label: 'NET.SI 10 Mbps' },
      { value: 'SRID2', label: 'NET.SI 15 Mbps' },
    ]);
  });

  it('drops the empty placeholder option', () => {
    const html = "<option value=''>Pilih Cluster</option>";
    expect(parseOptionListHtml(html)).toEqual([]);
  });

  it('returns an empty array for empty/missing input', () => {
    expect(parseOptionListHtml('')).toEqual([]);
    expect(parseOptionListHtml(null)).toEqual([]);
  });
});

describe('buildCustomerPayload', () => {
  it('maps KAsir form fields to the real Runsnet pac_* field names', () => {
    const payload = buildCustomerPayload({
      nama: 'Budi Santoso',
      kontak: '081234567890',
      branchCode: '1706',
      clusterValue: '',
      alamat: 'Jl. Merdeka No.1',
      agent: 'Ahmad',
      jenisTagihan: 'Prepaid', username: 'diisi-manual', secret: 'rahasia', merekOnt: 'cdata-fd511gw',
      profileValue: 'SRID000000000240005',
      biayaBulanan: 200000,
      biayaInstalasi: 300000,
      tanggalSpk: '2026-09-22',
    });
    expect(payload).toMatchObject({
      pac_code: '',
      pac_jenis: 'pppoe',
      pac_nama: 'Budi Santoso',
      pac_kontak: '6281234567890',
      pac_kota: '1706',
      pac_alamat: 'Jl. Merdeka No.1',
      pac_agent: 'Ahmad',
      pac_type: 'Postpaid',
      pac_user: '',
      pac_secr: '',
      pac_service: 'SRID000000000240005',
      pac_biaya: '200000',
      pac_installasi: '300000',
      pac_spk: '2026-09-22',
    });
  });

  it('tanggal isolir otomatis sama dengan tanggal SPK, pilihan 1-31', () => {
    expect(buildCustomerPayload({ tanggalSpk: '2026-12-28' }).pac_expired).toBe('28');
    expect(buildCustomerPayload({ tanggalSpk: '2026-12-31', tanggalIsolir: '31' }).pac_expired).toBe('31');
    expect(buildCustomerPayload({ tanggalSpk: '2026-12-28', tanggalIsolir: '99' }).pac_expired).toBe('28');
  });
});

describe('validateCustomerForm', () => {
  it('lists every missing required field', () => {
    expect(validateCustomerForm({})).toEqual([
      'Nama pelanggan wajib diisi.',
      'Nomor kontak wajib diisi.',
      'Cabang (Branch) wajib dipilih.',
      'Alamat wajib diisi.',
      'Paket (Profile) wajib dipilih.',
      'Biaya Bulanan wajib lebih dari Rp 0 (cek harga paket, jangan kirim dengan Rp 0).',
      'Merek ONT yang digunakan wajib dipilih.',
    ]);
  });

  it('returns no errors when all required fields are filled', () => {
    expect(validateCustomerForm({
      nama: 'Budi', kontak: '0812', branchCode: '1706', alamat: 'Jl. A', profileValue: 'SRID1', biayaBulanan: 200000, merekOnt: 'zte-f609',
    })).toEqual([]);
  });

  it('rejects a Biaya Bulanan of 0 even when every other field is filled', () => {
    expect(validateCustomerForm({
      nama: 'Budi', kontak: '0812', branchCode: '1706', alamat: 'Jl. A', profileValue: 'SRID1', biayaBulanan: 0, merekOnt: 'zte-f609',
    })).toEqual(['Biaya Bulanan wajib lebih dari Rp 0 (cek harga paket, jangan kirim dengan Rp 0).']);
  });
});

describe('validateStepFields', () => {
  it('step 1 requires nama and kontak', () => {
    expect(validateStepFields(1, {})).toEqual([
      'Nama pelanggan wajib diisi.',
      'Nomor kontak wajib diisi.',
    ]);
    expect(validateStepFields(1, { nama: 'Budi', kontak: '0812' })).toEqual([]);
  });

  it('step 1 rejects a nik that is present but not exactly 16 digits, and accepts one that is', () => {
    expect(validateStepFields(1, { nama: 'Budi', kontak: '0812', nik: '12345' })).toEqual([
      'NIK harus 16 digit kalau diisi (cek hasil scan KTP, sering salah baca).',
    ]);
    expect(validateStepFields(1, { nama: 'Budi', kontak: '0812', nik: '1234567890123456' })).toEqual([]);
    expect(validateStepFields(1, { nama: 'Budi', kontak: '0812' })).toEqual([]); // nik optional, absent is fine
  });

  it('step 2 requires branchCode and alamat', () => {
    expect(validateStepFields(2, {})).toEqual([
      'Cabang (Branch) wajib dipilih.',
      'Alamat wajib diisi.',
    ]);
    expect(validateStepFields(2, { branchCode: '1706', alamat: 'Jl. A' })).toEqual([]);
  });

  it('step 3 requires profileValue and a positive biayaBulanan', () => {
    expect(validateStepFields(3, {})).toEqual([
      'Paket (Profile) wajib dipilih.',
      'Biaya Bulanan wajib lebih dari Rp 0 (cek harga paket, jangan kirim dengan Rp 0).',
      'Merek ONT yang digunakan wajib dipilih.',
    ]);
    expect(validateStepFields(3, { profileValue: 'SRID1', biayaBulanan: 0, merekOnt: 'hsgq-x130w' })).toEqual([
      'Biaya Bulanan wajib lebih dari Rp 0 (cek harga paket, jangan kirim dengan Rp 0).',
    ]);
    expect(validateStepFields(3, { profileValue: 'SRID1', biayaBulanan: 200000, merekOnt: 'lainnya' })).toEqual([
      'Merek ONT lainnya wajib diisi manual.',
    ]);
    expect(validateStepFields(3, { profileValue: 'SRID1', biayaBulanan: 200000, merekOnt: 'cdata-fd511gw' })).toEqual([]);
  });

  it('step 4 has no extra required fields (Username/Secret are optional)', () => {
    expect(validateStepFields(4, {})).toEqual([]);
  });
});

describe('buildKasirCustomer', () => {
  it('membawa isian form lengkap ke baris customers Kasir', () => {
    const form = { nama: ' Budi ', kontak: '0812-3456', alamat: 'Jl. A', biayaBulanan: 150000, tanggalSpk: '2026-12-15', tanggalIsolir: '15' };
    expect(buildKasirCustomer(form, { custId: '1706001', packageName: 'HOME 15', coord: { lat: -2.5, lng: 101.1 }, pppoeUsername: '1706001@runsnet.id' })).toMatchObject({
      id: '1706001', custid: '1706001', customer_id: '1706001', pppoe_id: '1706001@runsnet.id', name: 'Budi', phone: '628123456',
      address: 'Jl. A', lat: -2.5, lng: 101.1, package: 'HOME 15', price: 150000, due_date: 15, status: 'aktif', source: 'Runsnet',
    });
  });

  it('tanpa Customer ID: id sementara, custid kosong; postpaid jatuh tempo = tanggal', () => {
    const row = buildKasirCustomer({ nama: 'A', kontak: '08', tanggalSpk: '2026-12-20', tanggalIsolir: '20', biayaBulanan: 0 }, { custId: '1706002' });
    expect(row.id).toBe('1706002');
    expect(row).toMatchObject({ custid: '1706002', pppoe_id: null, lat: null, due_date: 20, price: null }); // PPPoE belum terbaca = kosong, tidak ditebak
  });
});

const { normalizeKontakInput } = await import('../runsnetCustomerForm');
describe('normalizeKontakInput (+62 tetap di field)', () => {
  it('812, 0812, 62812, +62812 semua jadi 62812 tanpa dobel', () => {
    for (const input of ['81234567890', '081234567890', '6281234567890', '+6281234567890', '+62 812-3456-7890']) {
      expect(normalizeKontakInput(input)).toBe('6281234567890');
    }
    expect(normalizeKontakInput('')).toBe('');
  });
});
