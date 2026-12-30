import { describe, expect, it } from "vitest";
import { haversineDistance } from "@/lib/map/measurement";
import {
  clipRingToConvexPolygon,
  extractContainingOrNearestOuterRing,
  geodesicCircleRing,
  geometryBounds,
  maxRadiusMetersForAreaCap,
  pointInRing,
  ringAreaAcres,
  simplifyClosedRing,
  signedRingArea,
  type LngLat,
} from "@/lib/geo/polygon-ops";
import {
  AIR_INTERVENTION_AREA_CAP_ACRES,
  LAND_INTERVENTION_AREA_CAP_ACRES,
} from "@/lib/server/services/intervention-geometry";

describe("polygon-ops", () => {
  it("generates a closed counter-clockwise geodesic circle at the requested radius", () => {
    const lon = -122.6784;
    const lat = 45.5152;
    const radius = 500;
    const ring = geodesicCircleRing(lon, lat, radius, 48);

    expect(ring).toHaveLength(49);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    expect(signedRingArea(ring)).toBeGreaterThan(0);

    for (const vertex of ring.slice(0, -1)) {
      const dist = haversineDistance([lon, lat], vertex);
      expect(dist).toBeGreaterThan(radius * 0.99);
      expect(dist).toBeLessThan(radius * 1.01);
    }
    expect(pointInRing(lon, lat, ring)).toBe(true);
  });

  it("computes maxRadiusMetersForAreaCap strictly below land and air area caps", () => {
    const landRadius = maxRadiusMetersForAreaCap(LAND_INTERVENTION_AREA_CAP_ACRES);
    const landCircle = geodesicCircleRing(-116.2, 43.6, landRadius, 64);
    const landAcres = ringAreaAcres(landCircle);
    expect(landAcres).toBeGreaterThan(400);
    expect(landAcres).toBeLessThan(LAND_INTERVENTION_AREA_CAP_ACRES);

    const airRadius = maxRadiusMetersForAreaCap(AIR_INTERVENTION_AREA_CAP_ACRES);
    const airCircle = geodesicCircleRing(-116.2, 43.6, airRadius, 64);
    const airAcres = ringAreaAcres(airCircle);
    expect(airAcres).toBeGreaterThan(40_000);
    expect(airAcres).toBeLessThan(AIR_INTERVENTION_AREA_CAP_ACRES);
  });

  it("extracts the smallest containing 2D outer ring from a MultiPolygon and strips Z/M", () => {
    const outerBig = [
      [-120.5, 45.0, 100],
      [-119.5, 45.0, 100],
      [-119.5, 46.0, 100],
      [-120.5, 46.0, 100],
      [-120.5, 45.0, 100],
    ];
    const outerSmall = [
      [-120.1, 45.4, 250, 1],
      [-119.9, 45.4, 250, 1],
      [-119.9, 45.6, 250, 1],
      [-120.1, 45.6, 250, 1],
      [-120.1, 45.4, 250, 1],
    ];
    const ring = extractContainingOrNearestOuterRing(
      {
        type: "MultiPolygon",
        coordinates: [[outerBig], [outerSmall]],
      },
      -120.0,
      45.5
    );

    expect(ring).not.toBeNull();
    expect(ring!).toHaveLength(5);
    expect(ring!.every((pos) => pos.length === 2)).toBe(true);
    expect(ring![0]).toEqual([-120.1, 45.4]);
    expect(ring![0]).toEqual(ring![ring!.length - 1]);
  });

  it("falls back to the nearest outer ring when the anchor point is outside all rings", () => {
    const farRing = [
      [-121.0, 45.0],
      [-120.9, 45.0],
      [-120.9, 45.1],
      [-121.0, 45.1],
      [-121.0, 45.0],
    ];
    const nearRing = [
      [-120.05, 45.0],
      [-120.01, 45.0],
      [-120.01, 45.05],
      [-120.05, 45.05],
      [-120.05, 45.0],
    ];
    const ring = extractContainingOrNearestOuterRing(
      { type: "MultiPolygon", coordinates: [[farRing], [nearRing]] },
      -120.0,
      45.02
    );
    expect(ring).not.toBeNull();
    expect(ring![0]).toEqual([-120.05, 45.0]);
  });

  it("clips an oversized square to a convex geodesic circle regardless of clip winding", () => {
    const giantSquare: LngLat[] = [
      [-117.0, 43.0],
      [-115.0, 43.0],
      [-115.0, 45.0],
      [-117.0, 45.0],
      [-117.0, 43.0],
    ];
    const capRadius = maxRadiusMetersForAreaCap(LAND_INTERVENTION_AREA_CAP_ACRES);
    const ccwCircle = geodesicCircleRing(-116.0, 44.0, capRadius, 36);
    const cwCircle = [...ccwCircle].reverse();

    const clippedCcw = clipRingToConvexPolygon(giantSquare, ccwCircle);
    const clippedCw = clipRingToConvexPolygon(giantSquare, cwCircle);

    expect(clippedCcw).not.toBeNull();
    expect(clippedCw).not.toBeNull();
    expect(ringAreaAcres(clippedCcw!)).toBeLessThan(LAND_INTERVENTION_AREA_CAP_ACRES);
    expect(ringAreaAcres(clippedCw!)).toBeLessThan(LAND_INTERVENTION_AREA_CAP_ACRES);
    expect(Math.abs(ringAreaAcres(clippedCcw!) - ringAreaAcres(clippedCw!))).toBeLessThan(1);
    expect(clippedCcw![0]).toEqual(clippedCcw![clippedCcw!.length - 1]);
  });

  it("returns null when subject and clip rings are disjoint", () => {
    const a: LngLat[] = [
      [-120.0, 45.0],
      [-119.9, 45.0],
      [-119.9, 45.1],
      [-120.0, 45.1],
      [-120.0, 45.0],
    ];
    const b: LngLat[] = [
      [-110.0, 45.0],
      [-109.9, 45.0],
      [-109.9, 45.1],
      [-110.0, 45.1],
      [-110.0, 45.0],
    ];
    expect(clipRingToConvexPolygon(a, b)).toBeNull();
  });

  it("simplifies dense closed rings down to <= 256 positions while keeping them closed", () => {
    const dense = geodesicCircleRing(-122.0, 45.0, 600, 600);
    expect(dense.length).toBe(601);

    const simplified = simplifyClosedRing(dense, 256);
    expect(simplified.length).toBeLessThanOrEqual(256);
    expect(simplified.length).toBeGreaterThanOrEqual(4);
    expect(simplified[0]).toEqual(simplified[simplified.length - 1]);
    expect(Math.abs(ringAreaAcres(simplified) - ringAreaAcres(dense))).toBeLessThan(2);
  });

  it("computes geometry bounds for Point, Polygon, and MultiPolygon", () => {
    expect(geometryBounds({ type: "Point", coordinates: [-122.5, 45.5] })).toEqual([
      [-122.5, 45.5],
      [-122.5, 45.5],
    ]);
    expect(
      geometryBounds({
        type: "Polygon",
        coordinates: [
          [
            [-122.6, 45.4],
            [-122.4, 45.4],
            [-122.4, 45.6],
            [-122.6, 45.4],
          ],
        ],
      })
    ).toEqual([
      [-122.6, 45.4],
      [-122.4, 45.6],
    ]);
  });
});
