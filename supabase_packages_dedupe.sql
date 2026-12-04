-- Hapus paket dobel (nama sama, abaikan besar-kecil huruf & spasi), sisakan yang paling lama (id terkecil),
-- lalu kunci dengan index unik supaya sinkron Runsnet dari beberapa HP tidak bisa menambah dobel lagi.
-- Pelanggan menyimpan nama paket (bukan id), jadi tidak ada data pelanggan yang terpengaruh.
delete from packages p
using packages k
where upper(trim(p.name)) = upper(trim(k.name))
  and p.id > k.id;

create unique index if not exists packages_name_unique on packages (upper(trim(name)));
