// Popup "Berhasil tersimpan" untuk semua aksi simpan: panggil notifySaved() setelah simpan sukses,
// <SavedToast /> (dipasang sekali di App) yang menampilkannya.
export const SAVED_EVENT = 'kasir:saved';
export const notifySaved = (text = 'Berhasil tersimpan') => window.dispatchEvent(new CustomEvent(SAVED_EVENT, { detail: text }));
