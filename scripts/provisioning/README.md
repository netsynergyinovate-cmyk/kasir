# Checker Otomatisasi Pelanggan Baru (Provisioning)

Checker permanen di VPS selalu-on/NOC untuk pelanggan baru Kasir NET.SI.
Tiap siklus ia mengambil `provisioning-pending` dari Muse API Kasir,
membuktikan tiap sistem dengan pemetaan persis, lalu melapor satu batch
`provisioning-update` per pelanggan. Status tampil di Kasir: Tambah
Pelanggan → Riwayat Pelanggan Baru → klik nama → **Status Otomatisasi
Pelanggan Baru**.

Sistem: RunsNet, PPPoE MikroTik, Nama di OLT, GenieACS, NOC/Peta, Bot WA,
WO RunsNet. Status: menunggu / proses / selesai / gagal + catatan.

**WO tidak menghalangi otomatisasi lain.** Endpoint WO RunsNet belum
terpetakan, jadi `provisioning_done_at` terisi bila 6 sistem lain selesai;
status WO tetap ditampilkan apa adanya sampai penyelesaian RunsNet
terverifikasi.

## Syarat sebelum dinyalakan

1. Jalankan `supabase_customer_registrations.sql` terbaru di Supabase SQL
   Editor (kolom `provisioning`, `provisioning_attempts`,
   `provisioning_next_retry_at`, `provisioning_done_at`, `lat`, `lng`).
   Tanpa itu `provisioning-pending` menjawab 503 dan checker hanya mencatat
   error; aplikasi Kasir tetap jalan.
2. Repo ini ada di VPS (checker mengimpor `src/utils/provisioning.js`).
3. Env di bawah terisi di file env VPS. Secret hanya lewat env: jangan
   ditulis di kode, unit systemd, atau log.

## Env

Wajib:

| Env | Isi |
|---|---|
| `MIKROTIK_URL` | URL REST MikroTik lewat WireGuard internal, mis. `http://172.31.250.2` |
| `MIKROTIK_USERNAME` | user REST MikroTik read-only |
| `MIKROTIK_PASSWORD` | password user itu |
| `KASIR_API_URL` | mis. `https://kasirnetsi.vercel.app/api/whatsapp` |
| `KASIR_MUSE_SECRET` | secret Muse API Kasir (`x-muse-secret`) |

Opsional:

| Env | Efek bila kosong |
|---|---|
| `GENIEACS_NBI_URL` (+ `GENIEACS_NBI_USERNAME`/`GENIEACS_NBI_PASSWORD`) | GenieACS tetap `menunggu`: "GENIEACS_NBI_URL belum dikonfigurasi di VPS" |
| `OLT_NAME_URL` + `OLT_NAME_TOKEN` | Nama di OLT tetap `menunggu`: "adapter OLT belum dikonfigurasi di VPS" |
| `POLL_SECONDS` | default `60` (minimum 10) |
| `PROVISIONING_LIMIT` | default `50` pelanggan per siklus (maks 100) |
| `ONCE=1` | sekali jalan lalu keluar (uji/cron) |

Adapter OLT adalah layanan milik sendiri di VPS yang menerima
`POST` JSON `{ customer_name, custid, pppoe_username, mac }` dengan header
`Authorization: Bearer <OLT_NAME_TOKEN>` dan menjawab `{ ok: true }` hanya
sesudah nama benar-benar terpasang di OLT. Checker tidak mengarang endpoint
OLT HSGQ; tanpa adapter yang terbukti, statusnya menunggu.

GenieACS: checker mencari device lewat parameter PPPoE username yang umum
(TR-098 `WANPPPConnection.1.Username`, TR-181 `Device.PPP.Interface.1.Username`,
`VirtualParameters.pppoeUsername`). Hanya bila **tepat 1** device cocok
persis, tag slug nama pelanggan + tag `net-si` dipasang (`PUT .../tags/...`).
Belum muncul = menunggu retry; lebih dari 1 = gagal tercatat, tidak diubah.
Checker tidak reboot ONU dan tidak mengganggu inform/internet pelanggan.

NOC/Peta + Bot WA dibuktikan dari Kasir: baris `customers` dengan custid
persis dan nama cocok. Bot WA selesai bila ekor nomor cocok. NOC/Peta
selesai bila ada koordinat + bukti sinkron NOC; bila koordinat ada tetapi
bukti sinkron belum, checker mengantre `noc_sync_request` sekali
(`acc:true`) dan statusnya `proses` sampai bukti tampil. Nama/nomor
pelanggan lain tidak pernah ditimpa.

## Urutan retry

Checker jalan tiap `POLL_SECONDS`, tetapi tiap pelanggan hanya diambil lagi
sesudah `provisioning_next_retry_at` jatuh tempo. Backoff per pelanggan
berdasarkan `provisioning_attempts`: 1, 2, 5, 10, 15, 30, lalu mentok
60 menit. Status `selesai` tidak pernah turun (anti-turun di sisi Kasir),
dan update identik tidak mengarang kemajuan.

## Pasang permanen di VPS (systemd)

```ini
# /etc/systemd/system/kasir-provisioning.service
[Unit]
Description=Checker otomatisasi pelanggan baru Kasir NET.SI
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/kasir
EnvironmentFile=/etc/kasir-provisioning.env
ExecStart=/usr/bin/node scripts/provisioning/check-provisioning.mjs
Restart=always
RestartSec=15

[Install]
WantedBy=multi-user.target
```

```bash
# /etc/kasir-provisioning.env  (chmod 600, isi secret hanya di sini)
MIKROTIK_URL=http://172.31.250.2
MIKROTIK_USERNAME=
MIKROTIK_PASSWORD=
KASIR_API_URL=https://kasirnetsi.vercel.app/api/whatsapp
KASIR_MUSE_SECRET=
GENIEACS_NBI_URL=
OLT_NAME_URL=
OLT_NAME_TOKEN=
POLL_SECONDS=60
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now kasir-provisioning
sudo journalctl -u kasir-provisioning -f
```

Alternatif cron (sekali jalan tiap menit; backoff tetap di sisi Kasir):

```cron
* * * * * cd /opt/kasir && set -a && . /etc/kasir-provisioning.env && ONCE=1 /usr/bin/node scripts/provisioning/check-provisioning.mjs >> /var/log/kasir-provisioning.log 2>&1
```

Jangan jalankan checker ke pelanggan contoh di produksi. Uji dulu dengan
`ONCE=1` sesudah env terisi dan baca log per nama pelanggan.
