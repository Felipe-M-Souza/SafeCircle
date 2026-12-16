/**
 * Distância geodésica (Locais Seguros v1, ADR 0017).
 *
 * Haversine sobre a esfera de raio médio da Terra (IUGG, 6 371 008,8 m). Para
 * raios de 50–1000 m o erro em relação ao elipsoide WGS-84 é < 0,5 % — muito
 * abaixo da precisão típica do GPS de um celular (5–30 m).
 *
 * Nunca logar as entradas desta função: são coordenadas.
 */
export const EARTH_MEAN_RADIUS_METERS = 6_371_008.8;

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRadians(b.latitude - a.latitude);
  const dLon = toRadians(b.longitude - a.longitude);
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  // min(1, …) protege contra arredondamento em pontos antipodais.
  return 2 * EARTH_MEAN_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Dentro da área: distância ≤ raio (a borda conta como dentro). */
export function isWithinRadius(point: GeoPoint, center: GeoPoint, radiusMeters: number): boolean {
  return haversineMeters(point, center) <= radiusMeters;
}
