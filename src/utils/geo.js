const inRange = (lat, lng) => lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

const NUMBER = '(-?\\d+(?:\\.\\d+)?)';

// Membaca koordinat dari teks "lat, lng" atau link Google Maps panjang. Link pendek
// (maps.app.goo.gl) tidak bisa dibaca dari browser, jadi mengembalikan null.
export function parseCoordinates(text) {
  const input = String(text || '').trim();
  if (!input) return null;

  const patterns = [
    new RegExp(`!3d${NUMBER}!4d${NUMBER}`),
    new RegExp(`@${NUMBER},${NUMBER}`),
    new RegExp(`[?&](?:q|ll|query|center)=${NUMBER}(?:,|%2C)${NUMBER}`),
    new RegExp(`^${NUMBER}\\s*[,\\s]\\s*${NUMBER}$`),
  ];

  for (const pattern of patterns) {
    const match = input.match(pattern);
    if (match) {
      const lat = Number(match[1]);
      const lng = Number(match[2]);
      return inRange(lat, lng) ? { lat, lng } : null;
    }
  }
  return null;
}

// Membuka aplikasi Google Maps dengan petunjuk arah ke satu tujuan (gratis, tanpa API key).
export function googleMapsNavUrl({ lat, lng }) {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
}

// Petunjuk arah beberapa pemberhentian sekaligus; titik terakhir jadi tujuan, maksimal 9 titik singgah.
export function googleMapsRouteUrl(points) {
  if (points.length === 1) return googleMapsNavUrl(points[0]);

  const destination = points[points.length - 1];
  const waypoints = points
    .slice(0, -1)
    .slice(0, 9)
    .map((point) => `${point.lat},${point.lng}`)
    .join('%7C');

  return `https://www.google.com/maps/dir/?api=1&destination=${destination.lat},${destination.lng}&waypoints=${waypoints}&travelmode=driving`;
}

export function formatDistance(meters) {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1).replace('.', ',')} km`;
}

export function formatDuration(seconds) {
  if (seconds < 60) return 'kurang dari 1 menit';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} menit`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} jam ${rest} menit` : `${hours} jam`;
}

// Jarak garis lurus antar dua titik (meter), rumus haversine.
export function distanceMeters(a, b) {
  const toRad = (degrees) => (degrees * Math.PI) / 180;
  const earthRadius = 6371000;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.sqrt(h));
}

// Arah dari a ke b dalam derajat dari utara (0-360), untuk memutar peta navigasi searah gerak.
export function bearingDegrees(a, b) {
  const toRad = (degrees) => (degrees * Math.PI) / 180;
  const y = Math.sin(toRad(b.lng - a.lng)) * Math.cos(toRad(b.lat));
  const x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat))
    - Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lng - a.lng));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

// Tempelkan posisi GPS ke garis jalan rute (line = [[lat, lng], ...]) supaya penanda tidak melompat keluar jalan
// karena GPS meleset. Di luar maxMeters dari jalur posisi asli dipakai (admin memang keluar jalur).
// Hasil: { lat, lng, bearing } dengan bearing = arah ruas jalan, atau null bila tidak ditempel.
export function snapToRoute(position, line, maxMeters = 40) {
  if (!position || !line || line.length < 2) return null;
  // Proyeksi datar lokal (meter) di sekitar posisi; cukup akurat untuk jarak puluhan meter.
  const mPerLat = 111320;
  const mPerLng = 111320 * Math.cos((position.lat * Math.PI) / 180);
  const toXY = ([lat, lng]) => [(lng - position.lng) * mPerLng, (lat - position.lat) * mPerLat];
  let best = null;
  for (let i = 0; i < line.length - 1; i += 1) {
    const [ax, ay] = toXY(line[i]);
    const [bx, by] = toXY(line[i + 1]);
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const px = ax + t * dx;
    const py = ay + t * dy;
    const dist = Math.hypot(px, py);
    if (!best || dist < best.dist) best = { dist, px, py, i };
  }
  if (best.dist > maxMeters) return null;
  const [aLat, aLng] = line[best.i];
  const [bLat, bLng] = line[best.i + 1];
  return {
    lat: position.lat + best.py / mPerLat,
    lng: position.lng + best.px / mPerLng,
    bearing: bearingDegrees({ lat: aLat, lng: aLng }, { lat: bLat, lng: bLng }),
  };
}
