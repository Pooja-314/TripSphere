/** Geocoding adapter. Default MOCK (deterministic city centroids). GEOCODER=nominatim uses the REAL
 *  OpenStreetMap Nominatim API (free, no key; policy: 1 req/s, identifying User-Agent). */
import { config } from '../config.js';
import { fetchJson } from '../lib/http.js';
import { logger } from '../lib/logger.js';

const CENTROIDS: Record<string, [number, number]> = {
  goa: [15.4909, 73.8278],
  jaipur: [26.9124, 75.7873],
  mumbai: [19.076, 72.8777],
  manali: [32.2432, 77.1892],
  udaipur: [24.5854, 73.7125],
  kochi: [9.9312, 76.2673],
  delhi: [28.6139, 77.209],
  bengaluru: [12.9716, 77.5946],
};

export type GeoPoint = { latitude: number; longitude: number; source: 'mock' | 'nominatim' };

export async function geocode(address: string, city: string, country: string): Promise<GeoPoint | null> {
  if (config.GEOCODER === 'nominatim') {
    try {
      const q = encodeURIComponent(`${address}, ${city}, ${country}`);
      const res = await fetchJson<{ lat: string; lon: string }[]>(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${q}`,
        { headers: { 'User-Agent': config.NOMINATIM_USER_AGENT }, timeoutMs: 4000, retries: 1 },
      );
      if (res[0]) return { latitude: Number(res[0].lat), longitude: Number(res[0].lon), source: 'nominatim' };
    } catch (err) {
      logger.warn({ err }, 'geocoding failed; property saved without coordinates');
    }
    return null;
  }
  const c = CENTROIDS[city.trim().toLowerCase()];
  if (!c) return null;
  // Small deterministic offset so properties in one city don't stack on one pin.
  const h = [...address].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 1000, 7);
  return {
    latitude: +(c[0] + (h - 500) / 50000).toFixed(6),
    longitude: +(c[1] + (500 - h) / 50000).toFixed(6),
    source: 'mock',
  };
}
