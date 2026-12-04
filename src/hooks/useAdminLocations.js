import { useState, useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { hasPermission } from '../utils/permissions';

const POLL_MS = 15_000;

const toLocation = (row, profile) => ({
  id: row.admin_id,
  name: profile?.name || 'Admin',
  role: profile?.role || 'admin',
  mapIcon: profile?.mapIcon || null,
  lat: row.lat,
  lng: row.lng,
  accuracy: row.accuracy,
  updatedAt: row.updated_at,
});

// Untuk superadmin: posisi terakhir semua admin. Perubahan dari Supabase Realtime langsung dipasang ke state
// (tanpa memuat ulang tabel) supaya ikon admin bergeser seketika; polling 15 detik sebagai cadangan
// (mis. bila Realtime belum diaktifkan di database). Admin yang lokasinya disembunyikan superadmin
// (allowed_paths.hide_location) atau yang akses Rute-nya (rute.view) dimatikan tidak ditampilkan. Mengembalikan [{ id, name, lat, lng, accuracy, updatedAt }].
export function useAdminLocations({ enabled }) {
  const [locations, setLocations] = useState([]);
  const profilesRef = useRef({});

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;

    const load = async () => {
      const [locationsRes, profilesRes] = await Promise.all([
        supabase.from('admin_locations').select('admin_id, lat, lng, accuracy, updated_at'),
        supabase.from('admin_profiles').select('id, full_name, role, allowed_paths'),
      ]);
      if (cancelled || locationsRes.error || !locationsRes.data) return;

      const profiles = {};
      (profilesRes.data || []).forEach((profile) => {
        profiles[profile.id] = {
          name: profile.full_name,
          role: profile.role,
          mapIcon: profile.allowed_paths?.map_icon || null,
          // Disembunyikan superadmin, atau akses Rute-nya dimatikan: tidak tampil di peta.
          hidden: Boolean(profile.allowed_paths?.hide_location) || !hasPermission(profile.role, 'rute.view', profile.allowed_paths),
        };
      });
      profilesRef.current = profiles;
      setLocations(locationsRes.data.filter((row) => !profiles[row.admin_id]?.hidden).map((row) => toLocation(row, profiles[row.admin_id])));
    };

    const applyChange = (payload) => {
      if (payload.eventType === 'DELETE') {
        setLocations((prev) => prev.filter((loc) => loc.id !== payload.old?.admin_id));
        return;
      }
      const row = payload.new;
      const profile = profilesRef.current[row.admin_id];
      if (!profile) { load(); return; } // admin baru: muat ulang supaya nama & ikonnya ikut
      if (profile.hidden) return;
      const next = toLocation(row, profile);
      setLocations((prev) => (prev.some((loc) => loc.id === next.id)
        ? prev.map((loc) => (loc.id === next.id ? next : loc))
        : [...prev, next]));
    };

    load();
    const timer = setInterval(load, POLL_MS);
    const channel = supabase
      .channel('admin-locations-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'admin_locations' }, applyChange)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'admin_profiles' }, () => load())
      .subscribe();

    return () => {
      cancelled = true;
      clearInterval(timer);
      supabase.removeChannel(channel);
    };
  }, [enabled]);

  return enabled ? locations : [];
}
