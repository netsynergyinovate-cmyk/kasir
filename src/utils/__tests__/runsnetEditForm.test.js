import { describe, it, expect } from 'vitest';
import { parsePelangganRow, parseRunsnetEditForm, applyKasirEdit } from '../runsnetCustomers';

// Meniru markup form Edit Pelanggan Runsnet asli (2026-12): kutip ganda/tunggal, readonly, select tanpa opsi,
// opsi "selected" tanpa nilai, textarea, input file & tombol submit.
const html = `<html><head><meta name="csrf-token" content="tok"></head><body>
<form method="post" enctype="multipart/form-data" id="dataForm" onsubmit="return confirmSubmit();">
<input type="text" class="form-control" name="pac_code" id="pac_code" value="17060001943" readonly onkeyup="checkcustid(this.value)">
<input type="text" class="form-control" name="pac_nama" id="pac_nama" value="BUDI &amp; SITI" required>
<input type="text" class="form-control" name="pac_kontak" id="pac_kontak" value="6282210903393" required>
<input type="email" class="form-control" name="pac_kota" id="pac_kota" value="1706" readonly>
<select id="pac_cluster" name="pac_cluster" class="form-control multiselect4-filter"></select>
<textarea class="form-control" name="pac_alamat" id="pac_alamat">Jl. Mawar</textarea>
<input type="text" class="form-control" name="pac_maps" id="pac_maps" value="">
<select id="pac_agent" name="pac_agent" class="form-control"><option value="">-- Pilih --</option></select>
<select id="pac_type" name="pac_type" class="form-control" required onchange="typechange(this.value, '2027-01-01')"><option value="">Pilih</option><option selected value="Prepaid">Prepaid</option><option value='Postpaid'>Postpaid</option></select>
<input type="text" class="form-control masking3 text-right" name="pac_biaya" id="pac_biaya" value="200000">
<input type="date" class="form-control" name="pac_expired" id="pac_expired" value="2027-01-01" readonly>
<input type="file" class="dropify" name="pac_formorder[]" id="pac_formorder" multiple>
<button type="submit" name="simpan" id="simpan" class="btn btn-success">Simpan</button>
</form></body></html>`;

describe('form Edit Pelanggan Runsnet', () => {
  it('membaca isi form seperti FormData browser', () => {
    expect(parseRunsnetEditForm(html)).toEqual({
      pac_code: '17060001943', pac_nama: 'BUDI & SITI', pac_kontak: '6282210903393', pac_kota: '1706',
      pac_alamat: 'Jl. Mawar', pac_maps: '', pac_agent: '', pac_type: 'Prepaid', pac_biaya: '200000', pac_expired: '2027-01-01',
    });
    expect(parseRunsnetEditForm('<form action="login"><input name="username"></form>')).toBeNull();
  });

  it('hanya nama, no HP & titik yang diganti; kosong tidak menghapus; tanpa perubahan -> tidak dikirim', () => {
    const fields = parseRunsnetEditForm(html);
    const { changed, fields: next } = applyKasirEdit(fields, { name: ' Budi Santoso ', phone: '0822-1493-0622', lat: -0.95, lng: 100.36 });
    expect(changed).toBe(true);
    expect(next).toEqual({ ...fields, pac_nama: 'Budi Santoso', pac_kontak: '6282214930622', pac_maps: '-0.950000, 100.360000' });
    expect(applyKasirEdit(fields, { name: 'BUDI & SITI', phone: '', lat: null, lng: null }).changed).toBe(false);
  });

  it('mengambil tautan Edit dari baris daftar pelanggan', () => {
    const row = ["<input type='checkbox' value='170'>", '', 'A', '', '', '', '', '', '', '', 'Active',
      '<a href="?K=V1&amp;D=Enc%3D" class="btn btn-sm btn-warning"><i class="fa fa-pencil-square"></i> Edit</a>'];
    expect(parsePelangganRow(row).editHref).toBe('?K=V1&D=Enc%3D');
  });
});
