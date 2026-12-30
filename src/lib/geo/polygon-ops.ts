/**
 * Pure TypeScript 2D geospatial polygon operations (no external GIS/@turf deps).
 *
 * Client-safe: relies only on `@/lib/map/measurement` and the client-safe
 * geometry schema types. Used both on the server for deriving site boundaries
 * and on the client for computing camera bounds.
 */
import { haversineDistance, polygonArea } from "@/lib/map/measurement";
import type { InterventionGeometry } from "@/lib/geo/intervention-geometry-schema";

export type LngLat = [number, number];

const EARTH_RADIUS_METERS = 6_371_000;
const SQUARE_METERS_PER_ACRE = 4_046.856_422_4;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EPSILON = 1e-12;

function clampLon(lon: number): number {
  if (!Number.isFinite(lon)) return 0;
  let wrapped = lon;
  while (wrapped > 180) wrapped -= 360;
  while (wrapped < -180) wrapped += 360;
  return wrapped;
}

function clampLat(lat: number): number {
  if (!Number.isFinite(lat)) return 0;
  return Math.max(-89.999999, Math.min(89.999999, lat));
}

function samePoint(a: LngLat, b: LngLat): boolean {
  return Math.abs(a[0] - b[0]) <= EPSILON && Math.abs(a[1] - b[1]) <= EPSILON;
}

/** Strips Z/M dimensions, drops non-finite points and consecutive duplicates, and closes the ring. */
export function normalizeClosed2DRing(rawRing: readonly (readonly number[])[]): LngLat[] | null {
  const open: LngLat[] = [];
  for (const position of rawRing) {
    if (!Array.isArray(position) || position.length < 2) continue;
    const lon = position[0];
    const lat = position[1];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const point: LngLat = [clampLon(lon), clampLat(lat)];
    if (open.length > 0 && samePoint(open[open.length - 1], point)) continue;
    open.push(point);
  }
  while (open.length > 1 && samePoint(open[0], open[open.length - 1])) {
    open.pop();
  }
  if (open.length < 3) return null;
  return [...open, [open[0][0], open[0][1]]];
}

/** Signed planar area in square degrees (positive = counter-clockwise). */
export function signedRingArea(ring: readonly LngLat[]): number {
  if (ring.length < 3) return 0;
  const openLen = samePoint(ring[0], ring[ring.length - 1]) ? ring.length - 1 : ring.length;
  if (openLen < 3) return 0;
  let sum = 0;
  for (let i = 0; i < openLen; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % openLen];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

/** Area of a closed 2D ring in acres using spherical excess (`polygonArea`). */
export function ringAreaAcres(ring: readonly LngLat[]): number {
  if (ring.length < 4) return 0;
  return polygonArea(ring as LngLat[]) / SQUARE_METERS_PER_ACRE;
}

/**
 * Maximum geodesic circle radius (meters) whose enclosed polygon stays strictly
 * under `capAcres`. `safetyFactor` defaults to `0.95` (~90.25% of cap area).
 */
export function maxRadiusMetersForAreaCap(
  capAcres: number,
  safetyFactor = 0.95
): number {
  if (!Number.isFinite(capAcres) || capAcres <= 0) return 0;
  const boundedSafety = Math.min(Math.max(safetyFactor, 0.1), 0.99);
  const capSqMeters = capAcres * SQUARE_METERS_PER_ACRE;
  return Math.sqrt(capSqMeters / Math.PI) * boundedSafety;
}

/**
 * Generates a closed counter-clockwise 2D geodesic circle ring around `(lon, lat)`.
 */
export function geodesicCircleRing(
  lon: number,
  lat: number,
  radiusMeters: number,
  steps = 48
): LngLat[] {
  const count = Math.max(3, Math.floor(steps));
  const safeRadius = Math.max(1, Number.isFinite(radiusMeters) ? radiusMeters : 100);
  const angularDistance = safeRadius / EARTH_RADIUS_METERS;
  const lat1 = clampLat(lat) * DEG_TO_RAD;
  const lon1 = clampLon(lon) * DEG_TO_RAD;
  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinD = Math.sin(angularDistance);
  const cosD = Math.cos(angularDistance);

  const ring: LngLat[] = [];
  for (let i = 0; i < count; i += 1) {
    // Counter-clockwise in (lon, lat): bearing goes 90° (East) -> 0° (North) -> 270° (West) -> 180° (South)
    const angle = (2 * Math.PI * i) / count;
    const bearing = Math.PI / 2 - angle;
    const lat2 = Math.asin(sinLat1 * cosD + cosLat1 * sinD * Math.cos(bearing));
    const lon2 =
      lon1 +
      Math.atan2(
        Math.sin(bearing) * sinD * cosLat1,
        cosD - sinLat1 * Math.sin(lat2)
      );
    ring.push([clampLon(lon2 * RAD_TO_DEG), clampLat(lat2 * RAD_TO_DEG)]);
  }
  ring.push([ring[0][0], ring[0][1]]);
  return ring;
}

/** Ray-casting point-in-polygon check on a 2D ring (closed or open). */
export function pointInRing(lon: number, lat: number, ring: readonly LngLat[]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  const openLen = samePoint(ring[0], ring[n - 1]) ? n - 1 : n;
  let inside = false;
  for (let i = 0, j = openLen - 1; i < openLen; j = i, i += 1) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Minimum distance in meters from `(lon, lat)` to any edge of `ring`. */
function distancePointToRingMeters(lon: number, lat: number, ring: readonly LngLat[]): number {
  const cosLat = Math.max(0.01, Math.cos(lat * DEG_TO_RAD));
  let bestMeters = Number.POSITIVE_INFINITY;
  for (let i = 0; i < ring.length - 1; i += 1) {
    const a = ring[i];
    const b = ring[i + 1];
    const ax = (a[0] - lon) * cosLat;
    const ay = a[1] - lat;
    const bx = (b[0] - lon) * cosLat;
    const by = b[1] - lat;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > EPSILON ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq)) : 0;
    const projLon = a[0] + t * (b[0] - a[0]);
    const projLat = a[1] + t * (b[1] - a[1]);
    const d = haversineDistance([lon, lat], [projLon, projLat]);
    if (d < bestMeters) bestMeters = d;
  }
  return bestMeters;
}

/**
 * Extracts a single 2D closed exterior ring from a Polygon or MultiPolygon:
 * prefers the smallest-area outer ring containing `(lon, lat)`, otherwise
 * falls back to the nearest outer ring.
 */
export function extractContainingOrNearestOuterRing(
  geometry:
    | { type: "Polygon"; coordinates: readonly (readonly (readonly number[])[])[] }
    | { type: "MultiPolygon"; coordinates: readonly (readonly (readonly (readonly number[])[])[])[] },
  lon: number,
  lat: number
): LngLat[] | null {
  const rawPolygons =
    geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;

  const rings: LngLat[][] = [];
  for (const polygon of rawPolygons) {
    const rawOuter = polygon[0];
    if (!rawOuter) continue;
    const normalized = normalizeClosed2DRing(rawOuter);
    if (normalized) rings.push(normalized);
  }
  if (rings.length === 0) return null;

  let bestContaining: LngLat[] | null = null;
  let bestContainingArea = Number.POSITIVE_INFINITY;
  for (const ring of rings) {
    if (!pointInRing(lon, lat, ring)) continue;
    const area = Math.abs(signedRingArea(ring));
    if (area < bestContainingArea) {
      bestContainingArea = area;
      bestContaining = ring;
    }
  }
  if (bestContaining) return bestContaining;

  let nearest: LngLat[] | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const ring of rings) {
    const distance = distancePointToRingMeters(lon, lat, ring);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = ring;
    }
  }
  return nearest;
}

function openVertices(ring: readonly LngLat[]): LngLat[] {
  const normalized = normalizeClosed2DRing(ring);
  if (!normalized) return [];
  return normalized.slice(0, -1);
}

/**
 * Sutherland–Hodgman polygon clipping of `subjectRing` against a convex `clipRing`.
 * Accepts either winding order for `clipRing`; returns a closed 2D ring or `null` if disjoint.
 */
export function clipRingToConvexPolygon(
  subjectRing: readonly LngLat[],
  clipRing: readonly LngLat[]
): LngLat[] | null {
  let output = openVertices(subjectRing);
  let clip = openVertices(clipRing);
  if (output.length < 3 || clip.length < 3) return null;

  // Orient clip polygon counter-clockwise so the interior lies on the left of every directed edge.
  if (signedRingArea(clip) < 0) {
    clip = [...clip].reverse();
  }

  const isInside = (point: LngLat, edgeStart: LngLat, edgeEnd: LngLat): boolean =>
    (edgeEnd[0] - edgeStart[0]) * (point[1] - edgeStart[1]) -
      (edgeEnd[1] - edgeStart[1]) * (point[0] - edgeStart[0]) >=
    -EPSILON;

  const intersect = (
    p1: LngLat,
    p2: LngLat,
    edgeStart: LngLat,
    edgeEnd: LngLat
  ): LngLat => {
    const dcX = edgeStart[0] - edgeEnd[0];
    const dcY = edgeStart[1] - edgeEnd[1];
    const dpX = p1[0] - p2[0];
    const dpY = p1[1] - p2[1];
    const n1 = edgeStart[0] * edgeEnd[1] - edgeStart[1] * edgeEnd[0];
    const n2 = p1[0] * p2[1] - p1[1] * p2[0];
    const denom = dcX * dpY - dcY * dpX;
    if (Math.abs(denom) <= EPSILON) return p2;
    return [(n1 * dpX - n2 * dcX) / denom, (n1 * dpY - n2 * dcY) / denom];
  };

  for (let i = 0; i < clip.length; i += 1) {
    const edgeStart = clip[i];
    const edgeEnd = clip[(i + 1) % clip.length];
    const input = output;
    output = [];
    if (input.length === 0) return null;

    let prev = input[input.length - 1];
    let prevInside = isInside(prev, edgeStart, edgeEnd);

    for (let j = 0; j < input.length; j += 1) {
      const curr = input[j];
      const currInside = isInside(curr, edgeStart, edgeEnd);
      if (currInside) {
        if (!prevInside) {
          output.push(intersect(prev, curr, edgeStart, edgeEnd));
        }
        output.push(curr);
      } else if (prevInside) {
        output.push(intersect(prev, curr, edgeStart, edgeEnd));
      }
      prev = curr;
      prevInside = currInside;
    }
  }

  return normalizeClosed2DRing(output);
}

function perpendicularDistanceSquared(point: LngLat, start: LngLat, end: LngLat): number {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= EPSILON) {
    const px = point[0] - start[0];
    const py = point[1] - start[1];
    return px * px + py * py;
  }
  const t = Math.max(
    0,
    Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lenSq)
  );
  const projX = start[0] + t * dx;
  const projY = start[1] + t * dy;
  const ex = point[0] - projX;
  const ey = point[1] - projY;
  return ex * ex + ey * ey;
}

/** Iterative Ramer–Douglas–Peucker simplification on an open polyline. */
function rdpOpen(points: readonly LngLat[], epsilonSq: number): LngLat[] {
  if (points.length <= 2) return [...points];
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];

  while (stack.length > 0) {
    const [startIdx, endIdx] = stack.pop()!;
    let maxDistSq = -1;
    let maxIdx = -1;
    for (let i = startIdx + 1; i < endIdx; i += 1) {
      const distSq = perpendicularDistanceSquared(points[i], points[startIdx], points[endIdx]);
      if (distSq > maxDistSq) {
        maxDistSq = distSq;
        maxIdx = i;
      }
    }
    if (maxDistSq > epsilonSq && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([startIdx, maxIdx], [maxIdx, endIdx]);
    }
  }

  const out: LngLat[] = [];
  for (let i = 0; i < points.length; i += 1) {
    if (keep[i]) out.push(points[i]);
  }
  return out;
}

function simplifyRingAtEpsilon(open: readonly LngLat[], epsilon: number): LngLat[] {
  // Split at vertex 0 and its farthest vertex so RDP preserves overall extent without collapsing.
  let farthestIdx = 1;
  let maxDistSq = -1;
  for (let i = 1; i < open.length; i += 1) {
    const dx = open[i][0] - open[0][0];
    const dy = open[i][1] - open[0][1];
    const d = dx * dx + dy * dy;
    if (d > maxDistSq) {
      maxDistSq = d;
      farthestIdx = i;
    }
  }
  const firstHalf = open.slice(0, farthestIdx + 1);
  const secondHalf = [...open.slice(farthestIdx), open[0]];
  const epsSq = epsilon * epsilon;
  const s1 = rdpOpen(firstHalf, epsSq);
  const s2 = rdpOpen(secondHalf, epsSq);
  const combined = [...s1.slice(0, -1), ...s2.slice(0, -1)];
  if (combined.length < 3) {
    // Preserve at least a non-degenerate triangle
    const thirdIdx = Math.floor(open.length / 2);
    return [
      open[0],
      open[farthestIdx],
      open[thirdIdx === farthestIdx ? (farthestIdx + 1) % open.length : thirdIdx],
      [open[0][0], open[0][1]],
    ];
  }
  return [...combined, [combined[0][0], combined[0][1]]];
}

/**
 * Simplifies a closed 2D ring via Ramer–Douglas–Peucker so its closed position count
 * (including the closing vertex) is `<= maxPositions` (minimum 4).
 */
export function simplifyClosedRing(
  ring: readonly LngLat[],
  maxPositions = 256
): LngLat[] {
  const cap = Math.max(4, Math.floor(maxPositions));
  const normalized = normalizeClosed2DRing(ring);
  if (!normalized) {
    return ring.map((p) => [p[0], p[1]] as LngLat);
  }
  if (normalized.length <= cap) return normalized;

  const open = normalized.slice(0, -1);
  let minLon = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  for (const [lon, lat] of open) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  const diag = Math.hypot(maxLon - minLon, maxLat - minLat);
  if (diag <= EPSILON) {
    const fallback = open.slice(0, Math.min(open.length, cap - 1));
    return [...fallback, [fallback[0][0], fallback[0][1]]];
  }

  let low = 0;
  let high = diag;
  let best = simplifyRingAtEpsilon(open, high);

  for (let iter = 0; iter < 28; iter += 1) {
    const mid = (low + high) / 2;
    const candidate = simplifyRingAtEpsilon(open, mid);
    if (candidate.length <= cap) {
      best = candidate;
      high = mid;
    } else {
      low = mid;
    }
  }

  if (best.length > cap) {
    // Hard stride safety net for pathological collinear inputs
    const stride = Math.ceil(open.length / (cap - 1));
    const sampled: LngLat[] = [];
    for (let i = 0; i < open.length && sampled.length < cap - 1; i += stride) {
      sampled.push(open[i]);
    }
    return [...sampled, [sampled[0][0], sampled[0][1]]];
  }

  return best;
}

/** Computes `[[minLon, minLat], [maxLon, maxLat]]` bounds for any `InterventionGeometry`. */
export function geometryBounds(
  geometry: InterventionGeometry
): [LngLat, LngLat] | null {
  let minLon = Number.POSITIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;

  const visit = (pos: readonly number[]) => {
    if (pos.length < 2) return;
    const lon = pos[0];
    const lat = pos[1];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  };

  if (geometry.type === "Point") {
    visit(geometry.coordinates);
  } else if (geometry.type === "Polygon") {
    for (const ring of geometry.coordinates) {
      for (const pos of ring) visit(pos);
    }
  } else {
    for (const polygon of geometry.coordinates) {
      for (const ring of polygon) {
        for (const pos of ring) visit(pos);
      }
    }
  }

  if (!Number.isFinite(minLon) || !Number.isFinite(minLat)) return null;
  return [
    [minLon, minLat],
    [maxLon, maxLat],
  ];
}
