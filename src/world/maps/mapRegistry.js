/**
 * Central registry of playable maps.
 * Provides metadata for UI selectors and a unified buildMap(mapId, scene) entrypoint.
 */

import { buildCity } from '../cityBuilder.js';
import { buildGhisalba } from './ghisalbaBuilder.js';

export const DEFAULT_MAP_ID = 'neon_city';

const MAP_ENTRIES = new Map();

/**
 * Registers a playable map definition.
 * @param {{
 *   id: string,
 *   name: string,
 *   region: string,
 *   sizeLabel: string,
 *   description: string,
 *   isLargeMap?: boolean,
 *   builder: (scene: import('three').Scene) => object,
 * }} entry
 */
export function registerMap(entry) {
  if (!entry || typeof entry.id !== 'string' || typeof entry.builder !== 'function') {
    throw new TypeError('Map registry entry requires string id and builder function');
  }
  MAP_ENTRIES.set(entry.id, Object.freeze({ ...entry }));
}

registerMap({
  id: 'neon_city',
  name: 'NEON CITY',
  region: 'Cyberpunk Metropolis',
  sizeLabel: '380m GRID',
  description: '6x6 neon-drenched avenue grid built for high-speed cornering and tight drifts.',
  isLargeMap: false,
  builder: (scene) => {
    const city = buildCity(scene);
    return {
      ...city,
      id: 'neon_city',
      name: 'NEON CITY',
      isLargeMap: false,
    };
  },
});

registerMap({
  id: 'ghisalba',
  name: 'GHISALBA (BG)',
  region: 'Bergamo · Real OSM',
  sizeLabel: '2.6km TOWN',
  description:
    'Real road network of Ghisalba (BG): SS498, Centro Storico, Zona Industriale, and Fiume Serio.',
  isLargeMap: true,
  builder: (scene) => buildGhisalba(scene),
});

export function isRegisteredMapId(mapId) {
  return typeof mapId === 'string' && MAP_ENTRIES.has(mapId);
}

export function getMapMeta(mapId) {
  return MAP_ENTRIES.get(mapId) || MAP_ENTRIES.get(DEFAULT_MAP_ID);
}

export function getAvailableMaps() {
  return Array.from(MAP_ENTRIES.values()).map(({ builder: _builder, ...meta }) => meta);
}

/**
 * Builds the requested map into `scene`, falling back to DEFAULT_MAP_ID if unknown.
 * @param {string} mapId
 * @param {import('three').Scene} scene
 */
export function buildMap(mapId, scene) {
  const entry = getMapMeta(mapId);
  const city = entry.builder(scene);
  if (!city.id) city.id = entry.id;
  if (!city.name) city.name = entry.name;
  if (typeof city.isLargeMap !== 'boolean') city.isLargeMap = Boolean(entry.isLargeMap);
  return city;
}
