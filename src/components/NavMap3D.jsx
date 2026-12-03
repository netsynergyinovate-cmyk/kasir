import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { LocateFixed } from 'lucide-react';
import { TILE_LAYERS } from '../utils/mapConfig';
import { bearingDegrees, distanceMeters } from '../utils/geo';

// Peta navigasi miring (3D) ala Google Maps untuk admin di Start on Work: satelit, peta ikut arah gerak,
// posisi admin di bagian bawah layar, jalur ke rumah tujuan. Leaflet tidak bisa miring, jadi pakai MapLibre.
const hybrid = TILE_LAYERS.googleHybrid;
const STYLE = {
  version: 8,
  sources: {
    satellite: {
      type: 'raster',
      tiles: hybrid.subdomains.map((s) => hybrid.url.replace('{s}', s)),
      tileSize: 256,
      maxzoom: 20,
      attribution: hybrid.attribution,
    },
  },
  layers: [{ id: 'satellite', type: 'raster', source: 'satellite' }],
};
const PITCH = 60;
const ZOOM = 18;
const GLIDE_MS = 900;
const MIN_MOVE_FOR_HEADING = 5; // meter; di bawah ini arah dari selisih posisi hanya getaran GPS

const lngLat = (p) => [p.lng, p.lat];
const lineData = (coords) => ({
  type: 'Feature',
  properties: {},
  geometry: { type: 'LineString', coordinates: (coords || []).map(([lat, lng]) => [lng, lat]) },
});

const arrowElement = () => {
  const el = document.createElement('div');
  el.innerHTML = `<svg width="44" height="44" viewBox="0 0 44 44" style="filter:drop-shadow(0 2px 4px rgba(0,0,0,.45))">
    <circle cx="22" cy="22" r="20" fill="#2563eb" stroke="#fff" stroke-width="3"/>
    <path d="M22 9 L32 32 L22 26 L12 32 Z" fill="#fff"/></svg>`;
  return el;
};

const pinElement = () => {
  const el = document.createElement('div');
  el.innerHTML = `<svg width="34" height="44" viewBox="0 0 32 40" style="filter:drop-shadow(0 3px 5px rgba(0,0,0,.4))">
    <path d="M16 1C7.716 1 1 7.716 1 16c0 10.8 15 23 15 23s15-12.2 15-23c0-8.284-6.716-15-15-15z" fill="#dc2626" stroke="#fff" stroke-width="1.5"/>
    <circle cx="16" cy="15" r="6" fill="#fff"/></svg>`;
  return el;
};

const NavMap3D = ({ position, target, routeLine }) => {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const meRef = useRef(null);
  const targetRef = useRef(null);
  const headingRef = useRef({ value: null, from: null });
  const glideRef = useRef(0);
  const [ready, setReady] = useState(false);
  const [follow, setFollow] = useState(true);

  useEffect(() => {
    const start = position || target;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: STYLE,
      center: start ? lngLat(start) : [118, -2.5],
      zoom: start ? ZOOM : 4,
      pitch: PITCH,
      maxPitch: 70,
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    map.on('load', () => {
      map.addSource('route', { type: 'geojson', data: lineData(null) });
      map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#1e1b4b', 'line-width': 11 } });
      map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#3b3bff', 'line-width': 7 } });
      setReady(true);
    });
    // Digeser/diputar tangan: berhenti mengikuti sampai "Tengahkan" diketuk.
    map.on('dragstart', () => setFollow(false));
    map.on('rotatestart', (e) => { if (e.originalEvent) setFollow(false); });
    return () => {
      cancelAnimationFrame(glideRef.current);
      map.remove();
      mapRef.current = null;
      meRef.current = null;
      targetRef.current = null;
    };
    // Peta dibuat sekali; posisi awal saja yang dipakai di sini.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (ready) mapRef.current.getSource('route').setData(lineData(routeLine));
  }, [ready, routeLine]);

  useEffect(() => {
    const map = mapRef.current;
    if (!target) {
      targetRef.current?.remove();
      targetRef.current = null;
      return;
    }
    if (!targetRef.current) targetRef.current = new maplibregl.Marker({ element: pinElement(), anchor: 'bottom' }).setLngLat(lngLat(target)).addTo(map);
    else targetRef.current.setLngLat(lngLat(target));
  }, [target]);

  useEffect(() => {
    const map = mapRef.current;
    if (!position) return;

    // Arah: kompas GPS saat bergerak, lalu arah dari posisi sebelumnya, lalu arah ke rumah tujuan.
    const h = headingRef.current;
    if (position.heading !== null && position.heading !== undefined) h.value = position.heading;
    else if (h.from && distanceMeters(h.from, position) >= MIN_MOVE_FOR_HEADING) h.value = bearingDegrees(h.from, position);
    else if (h.value === null && target) h.value = bearingDegrees(position, target);
    if (!h.from || distanceMeters(h.from, position) >= MIN_MOVE_FOR_HEADING) h.from = position;
    const bearing = h.value ?? 0;

    if (!meRef.current) {
      meRef.current = new maplibregl.Marker({ element: arrowElement(), rotationAlignment: 'map', pitchAlignment: 'map' })
        .setLngLat(lngLat(position)).addTo(map);
    }
    meRef.current.setRotation(bearing);
    // Geser panah mulus ke titik baru selama kamera bergerak, supaya tidak melompat-lompat.
    cancelAnimationFrame(glideRef.current);
    const from = meRef.current.getLngLat();
    const to = lngLat(position);
    const startedAt = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - startedAt) / GLIDE_MS);
      const eased = t * (2 - t);
      meRef.current?.setLngLat([from.lng + (to[0] - from.lng) * eased, from.lat + (to[1] - from.lat) * eased]);
      if (t < 1) glideRef.current = requestAnimationFrame(step);
    };
    glideRef.current = requestAnimationFrame(step);

    if (follow) {
      const height = containerRef.current?.clientHeight || 400;
      map.easeTo({
        center: lngLat(position),
        bearing,
        pitch: PITCH,
        zoom: Math.max(map.getZoom(), 16),
        padding: { top: height * 0.45, bottom: 0, left: 0, right: 0 }, // posisi admin di sepertiga bawah layar
        duration: GLIDE_MS,
      });
    }
  }, [position, target, follow]);

  return (
    <div className="relative h-[60vh] min-h-[320px] rounded-2xl overflow-hidden border border-gray-100">
      <div ref={containerRef} className="w-full h-full" />
      {!follow && (
        <button
          type="button"
          onClick={() => setFollow(true)}
          className="absolute left-3 bottom-3 z-10 flex items-center gap-1.5 px-4 py-2.5 rounded-full bg-gray-900 text-white text-xs font-bold shadow-lg"
        >
          <LocateFixed size={15} /> Tengahkan
        </button>
      )}
    </div>
  );
};

export default NavMap3D;
