import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decodePngRgb,
  lngLatToTileCoords,
  sampleTerrariumSubgrid,
  terrariumElevationMeters,
} from "@/lib/server/services/terrarium-png";
import {
  deriveRecommendedSiteGeometry,
  deriveSiteGeometry,
  GeometryDerivationRefusalError,
  HttpCvSegmentationProvider,
} from "@/lib/server/services/site-geometry-derivation";
import {
  AIR_INTERVENTION_AREA_CAP_ACRES,
  computeInterventionAreaAcres,
  LAND_INTERVENTION_AREA_CAP_ACRES,
} from "@/lib/server/services/intervention-geometry";
import { MAX_DERIVED_GEOMETRY_POSITIONS } from "@/lib/geo/site-geometry-derivation-contract";
import type { ParquetSoilSurveyCollection } from "@/lib/server/services/parquet-trpc-readers/soil-survey";
import type {
  ParquetBurnScar,
  ParquetFirePerimeter,
  ParquetReaderResult,
  ParquetWatershed,
} from "@/lib/server/services/parquet-trpc-readers";

/** Builds a valid 8-bit RGB/RGBA PNG buffer using Node's `zlib.deflateSync`. */
function encodeTestPng(
  width: number,
  height: number,
  channels: 3 | 4,
  pixels: Uint8Array,
  filterType: 0 | 1 | 2 | 3 | 4 = 0
): Uint8Array {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  function chunk(type: string, data: Buffer): Buffer {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4); // decoder checks chunk boundaries, not CRC
    return Buffer.concat([len, typeBuf, data, crc]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = channels === 3 ? 2 : 6; // RGB or RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * channels;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    const rowOut = y * (stride + 1);
    raw[rowOut] = filterType;
    const rowIn = y * stride;
    const prevIn = (y - 1) * stride;
    for (let i = 0; i < stride; i += 1) {
      const cur = pixels[rowIn + i];
      const a = i >= channels ? pixels[rowIn + i - channels] : 0;
      const b = y > 0 ? pixels[prevIn + i] : 0;
      const c = y > 0 && i >= channels ? pixels[prevIn + i - channels] : 0;
      let filtered = cur;
      if (filterType === 1) filtered = (cur - a) & 0xff;
      else if (filterType === 2) filtered = (cur - b) & 0xff;
      else if (filterType === 3) filtered = (cur - ((a + b) >>> 1)) & 0xff;
      else if (filterType === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        filtered = (cur - pred) & 0xff;
      }
      raw[rowOut + 1 + i] = filtered;
    }
  }

  const idat = deflateSync(raw);
  return new Uint8Array(
    Buffer.concat([
      signature,
      chunk("IHDR", ihdr),
      chunk("IDAT", idat),
      chunk("IEND", Buffer.alloc(0)),
    ])
  );
}

/** Encodes elevation in meters into Terrarium RGB bytes. */
function encodeTerrariumRgb(elevationMeters: number): [number, number, number] {
  const shifted = Math.max(0, Math.min(65535.99, elevationMeters + 32768));
  const r = Math.floor(shifted / 256);
  const rem = shifted - r * 256;
  const g = Math.floor(rem);
  const b = Math.floor((rem - g) * 256);
  return [r, g, b];
}

function squareAround(lon: number, lat: number, halfDeg: number): [number, number][] {
  return [
    [lon - halfDeg, lat - halfDeg],
    [lon + halfDeg, lat - halfDeg],
    [lon + halfDeg, lat + halfDeg],
    [lon - halfDeg, lat + halfDeg],
    [lon - halfDeg, lat - halfDeg],
  ];
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("terrarium-png decoder & subgrid sampler", () => {
  it.each([0, 1, 2, 3, 4] as const)(
    "decodes 8-bit RGB PNG with scanline filter type %d",
    (filterType) => {
      const width = 8;
      const height = 8;
      const pixels = new Uint8Array(width * height * 3);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const elev = 500 + x * 12 + y * 25;
          const [r, g, b] = encodeTerrariumRgb(elev);
          const idx = (y * width + x) * 3;
          pixels[idx] = r;
          pixels[idx + 1] = g;
          pixels[idx + 2] = b;
        }
      }
      const pngBytes = encodeTestPng(width, height, 3, pixels, filterType);
      const decoded = decodePngRgb(pngBytes);
      expect(decoded.width).toBe(width);
      expect(decoded.height).toBe(height);
      expect(decoded.channels).toBe(3);
      expect(decoded.data).toEqual(pixels);

      const idx = (3 * width + 4) * 3;
      const decodedElev = terrariumElevationMeters(
        decoded.data[idx],
        decoded.data[idx + 1],
        decoded.data[idx + 2]
      );
      expect(Math.abs(decodedElev - (500 + 4 * 12 + 3 * 25))).toBeLessThan(0.05);
    }
  );

  it("samples a regular elevation subgrid from a 32x32 Terrarium RGBA tile", () => {
    const size = 32;
    const pixels = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const dist = Math.hypot(x - size / 2, y - size / 2);
        const elev = 1200 - dist * 15;
        const [r, g, b] = encodeTerrariumRgb(elev);
        const idx = (y * size + x) * 4;
        pixels[idx] = r;
        pixels[idx + 1] = g;
        pixels[idx + 2] = b;
        pixels[idx + 3] = 255;
      }
    }
    const decoded = decodePngRgb(encodeTestPng(size, size, 4, pixels, 4));
    const tile = lngLatToTileCoords(-121.5, 44.2, 12, size);
    const grid = sampleTerrariumSubgrid(decoded, tile, -121.5, 44.2, 400, 12);
    expect(grid.samples.length).toBeGreaterThan(20);
    expect(grid.stepDegrees).toBeGreaterThan(0);
    expect(Number.isFinite(grid.centerElevationMeters)).toBe(true);
  });
});

describe("deriveSiteGeometry across all 5 modes", () => {
  const fixedNow = () => new Date("2026-10-15T12:00:00.000Z");

  it("derives and normalizes a soil_unit polygon from SSURGO while stripping 3D coords", async () => {
    const soilCollection: ParquetSoilSurveyCollection = {
      type: "FeatureCollection",
      availability: "published",
      reason: null,
      truncated: false,
      revision: "a".repeat(64),
      servedZoom: 13,
      requestedZoom: 13,
      temporalScope: { kind: "static_reference", selectedDaySupported: false },
      spatialCoverage: { viewportAreas: ["OR017"], declaredAreaCount: 1, pendingAreaCount: 0 },
      releaseDay: "2026-09-01",
      capturedAt: "2026-09-01T00:00:00Z",
      features: [
        {
          type: "Feature",
          id: "mu-1",
          geometry: {
            type: "Polygon",
            coordinates: [squareAround(-121.5, 44.2, 0.002).map(([x, y]) => [x, y, 420])],
          },
          properties: {
            mupolygonkey: "mupoly-123",
            mukey: "456",
            muname: "Deschutes sandy loam, 0 to 3 percent slopes",
            soilSeries: "Deschutes",
            drainageClass: "Well drained",
            hydric: false,
            landCapabilityClass: "3e",
            areaSymbol: "OR017",
            surveyAreaVintage: "2025",
            geometryQuality: "valid",
            geometryRepresentation: "native",
            source: "usda-sda",
            releaseSha256: "a".repeat(64),
          },
        },
      ],
    };

    const result = await deriveSiteGeometry(
      { lat: 44.2, lon: -121.5, mode: "soil_unit", category: "land" },
      { getSoilSurvey: async () => soilCollection, now: fixedNow }
    );

    expect(result.geometry.type).toBe("Polygon");
    if (result.geometry.type !== "Polygon") throw new Error("expected Polygon");
    expect(result.geometry.coordinates).toHaveLength(1);
    expect(result.geometry.coordinates[0].every((pos) => pos.length === 2)).toBe(true);
    expect(result.geometry.coordinates[0].length).toBeLessThanOrEqual(
      MAX_DERIVED_GEOMETRY_POSITIONS
    );
    expect(computeInterventionAreaAcres(result.geometry)).toBeLessThan(
      LAND_INTERVENTION_AREA_CAP_ACRES
    );
    expect(result.provenance).toMatchObject({
      mode: "soil_unit",
      source: "usda-ssurgo",
      featureId: "mupoly-123",
      featureLabel: "Deschutes sandy loam, 0 to 3 percent slopes",
      observedDay: "2026-09-01",
      clippedToAreaCap: false,
      userRefined: false,
    });
  });

  it("clips an oversized burn_perimeter strictly under the 500-acre land cap", async () => {
    const hugeBurn: ParquetReaderResult<readonly ParquetBurnScar[]> = {
      state: "ready",
      requestedDay: "2026-10-15",
      servedDay: "2026-10-01",
      truncated: false,
      data: [
        {
          fireId: "OR442001215002024",
          fireName: "Three Sisters Complex",
          fireYear: 2024,
          fireType: "Wildfire",
          assessmentType: "Extended",
          ignitionDate: "2024-08-05",
          observedDay: "2026-10-01",
          acres: 12000,
          severityClass: "high",
          dataAvailableAt: "2026-10-01T00:00:00Z",
          geometry: {
            type: "Polygon",
            coordinates: [squareAround(-121.5, 44.2, 0.05)], // ~20,000+ acres
          },
        },
      ],
    };

    const emptyFire: ParquetReaderResult<readonly ParquetFirePerimeter[]> = {
      state: "ready",
      requestedDay: "2026-10-15",
      servedDay: "2026-10-01",
      truncated: false,
      data: [],
    };

    const result = await deriveSiteGeometry(
      { lat: 44.2, lon: -121.5, mode: "burn_perimeter", category: "land" },
      {
        getBurnSeverity: async () => hugeBurn,
        getFirePerimeters: async () => emptyFire,
        now: fixedNow,
      }
    );

    expect(result.geometry.type).toBe("Polygon");
    expect(computeInterventionAreaAcres(result.geometry)).toBeLessThan(
      LAND_INTERVENTION_AREA_CAP_ACRES
    );
    expect(result.provenance.clippedToAreaCap).toBe(true);
    expect(result.provenance.source).toBe("mtbs-burn-severity");
    expect(result.provenance.featureLabel).toBe("Three Sisters Complex 2024");
  });

  it("intersects a large watershed_buffer with the requested buffer radius", async () => {
    const watersheds: ParquetReaderResult<readonly ParquetWatershed[]> = {
      state: "ready",
      requestedDay: "2026-10-15",
      servedDay: "2026-09-15",
      truncated: false,
      data: [
        {
          huc: "170703010402",
          hucLevel: 12,
          name: "Tumalo Creek",
          areaSquareKm: 85,
          toHuc: "170703010403",
          states: "OR",
          huType: "S",
          releaseDay: "2026-09-15",
          observedAt: null,
          geometry: {
            type: "MultiPolygon",
            coordinates: [[squareAround(-121.5, 44.2, 0.08)]],
          },
        },
      ],
    };

    const result = await deriveSiteGeometry(
      {
        lat: 44.2,
        lon: -121.5,
        mode: "watershed_buffer",
        category: "land",
        radiusMeters: 300,
      },
      { getWatersheds: async () => watersheds, now: fixedNow }
    );

    expect(result.geometry.type).toBe("Polygon");
    const acres = computeInterventionAreaAcres(result.geometry);
    expect(acres).toBeGreaterThan(40);
    expect(acres).toBeLessThan(100); // ~70 ac for 300m radius
    expect(result.provenance.source).toBe("usgs-wbd-watersheds");
    expect(result.provenance.featureId).toBe("170703010402");
  });

  it("derives a terrain_contour polygon by decoding a Terrarium PNG and running buildIsobands", async () => {
    const size = 64;
    const pixels = new Uint8Array(size * size * 3);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        // Smooth radial hill centered on tile
        const dx = x - size / 2;
        const dy = y - size / 2;
        const elev = 1000 + Math.max(0, 120 - Math.hypot(dx, dy) * 3.5);
        const [r, g, b] = encodeTerrariumRgb(elev);
        const idx = (y * size + x) * 3;
        pixels[idx] = r;
        pixels[idx + 1] = g;
        pixels[idx + 2] = b;
      }
    }
    const tilePng = encodeTestPng(size, size, 3, pixels, 1);

    const result = await deriveSiteGeometry(
      {
        lat: 44.2,
        lon: -121.5,
        mode: "terrain_contour",
        category: "land",
        radiusMeters: 400,
      },
      { fetchTerrainTile: async () => tilePng, now: fixedNow }
    );

    expect(result.geometry.type).toBe("Polygon");
    expect(computeInterventionAreaAcres(result.geometry)).toBeLessThan(
      LAND_INTERVENTION_AREA_CAP_ACRES
    );
    expect(result.provenance.mode).toBe("terrain_contour");
    expect(result.provenance.source).toBe("aws-terrarium-dem");
    expect(result.provenance.vertexCount).toBeLessThanOrEqual(
      MAX_DERIVED_GEOMETRY_POSITIONS
    );
  });

  it("refuses cv_boundary with cv_provider_not_configured when PLANTGEO_CV_SEGMENTATION_URL is unset", async () => {
    vi.stubEnv("PLANTGEO_CV_SEGMENTATION_URL", "");
    const provider = new HttpCvSegmentationProvider();

    let caught: unknown;
    try {
      await deriveSiteGeometry(
        { lat: 44.2, lon: -121.5, mode: "cv_boundary", category: "land" },
        { cvProvider: provider, now: fixedNow }
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(GeometryDerivationRefusalError);
    expect((caught as GeometryDerivationRefusalError).reason).toBe(
      "cv_provider_not_configured"
    );
  });

  it("normalizes a cv_boundary MultiPolygon into a single 2D Polygon under the air cap", async () => {
    const result = await deriveSiteGeometry(
      { lat: 44.2, lon: -121.5, mode: "cv_boundary", category: "air" },
      {
        cvProvider: {
          segment: async () => ({
            modelId: "sam2-geo-v1",
            featureId: "seg-42",
            featureLabel: "Detected canopy clearing",
            confidence: 0.91,
            geometry: {
              type: "MultiPolygon",
              coordinates: [[squareAround(-121.5, 44.2, 0.01)]],
            },
          }),
        },
        now: fixedNow,
      }
    );

    expect(result.geometry.type).toBe("Polygon");
    expect(computeInterventionAreaAcres(result.geometry)).toBeLessThan(
      AIR_INTERVENTION_AREA_CAP_ACRES
    );
    expect(result.provenance.source).toBe("cv:sam2-geo-v1");
    expect(result.provenance.featureLabel).toBe("Detected canopy clearing");
  });
});

describe("deriveRecommendedSiteGeometry", () => {
  it("returns empty immediately when no remediation strategies were synthesized", async () => {
    const soilSpy = vi.fn();
    const res = await deriveRecommendedSiteGeometry(
      { lat: 44.2, lon: -121.5, strategies: [] },
      { getSoilSurvey: soilSpy }
    );
    expect(res).toEqual({});
    expect(soilSpy).not.toHaveBeenCalled();
  });

  it("falls back to the next preferred source when the primary source is unavailable", async () => {
    const res = await deriveRecommendedSiteGeometry(
      { lat: 44.2, lon: -121.5, strategies: ["water_harvesting"] },
      {
        getWatersheds: async () => {
          throw new Error("watersheds offline");
        },
        fetchTerrainTile: async () => {
          throw new Error("terrain offline");
        },
        getSoilSurvey: async () => ({
          type: "FeatureCollection",
          availability: "published",
          reason: null,
          truncated: false,
          revision: "b".repeat(64),
          servedZoom: 13,
          requestedZoom: 13,
          temporalScope: { kind: "static_reference", selectedDaySupported: false },
          spatialCoverage: { viewportAreas: ["OR017"], declaredAreaCount: 1, pendingAreaCount: 0 },
          releaseDay: "2026-09-01",
          capturedAt: "2026-09-01T00:00:00Z",
          features: [
            {
              type: "Feature",
              id: "mu-fallback",
              geometry: { type: "Polygon", coordinates: [squareAround(-121.5, 44.2, 0.002)] },
              properties: {
                mupolygonkey: "mupoly-fallback",
                mukey: "789",
                muname: "Fallback loam",
                soilSeries: "Fallback",
                drainageClass: "Well drained",
                hydric: false,
                landCapabilityClass: "2e",
                areaSymbol: "OR017",
                surveyAreaVintage: "2025",
                geometryQuality: "valid",
                geometryRepresentation: "native",
                source: "usda-sda",
                releaseSha256: "b".repeat(64),
              },
            },
          ],
        }),
      }
    );

    expect(res.suggestedInterventionType).toBe("water_harvesting");
    expect(res.suggestedGeometry?.provenance.mode).toBe("soil_unit");
  });
});
