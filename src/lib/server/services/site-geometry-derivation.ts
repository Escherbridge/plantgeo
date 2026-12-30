/**
 * Server-side data- & CV-derived intervention site geometry service.
 *
 * Derives normalized single-ring 2D closed Polygons (<= 256 positions, strictly
 * under category area caps) from real governed Parquet readers, AWS Terrarium
 * elevation tiles, or an optional configured CV segmentation endpoint.
 */
import { z } from "zod";
import type {
  InterventionCategory,
  InterventionType,
} from "@/lib/environmental/intervention";
import type { InterventionStrategy } from "@/lib/regional-intelligence";
import { buildIsobands } from "@/lib/geo/isobands";
import {
  clipRingToConvexPolygon,
  extractContainingOrNearestOuterRing,
  geodesicCircleRing,
  maxRadiusMetersForAreaCap,
  pointInRing,
  ringAreaAcres,
  simplifyClosedRing,
  type LngLat,
} from "@/lib/geo/polygon-ops";
import {
  DerivedSiteGeometrySchema,
  MAX_DERIVED_GEOMETRY_POSITIONS,
  type DerivationMode,
  type DerivedSiteGeometry,
} from "@/lib/geo/site-geometry-derivation-contract";
import {
  fetchBounded,
  fetchBoundedJson,
  UpstreamAbortedError,
  UpstreamHttpError,
  UpstreamPayloadError,
  UpstreamTimeoutError,
} from "@/lib/server/http/bounded-upstream";
import {
  AIR_INTERVENTION_AREA_CAP_ACRES,
  LAND_INTERVENTION_AREA_CAP_ACRES,
} from "@/lib/server/services/intervention-geometry";
import {
  getParquetBurnSeverity,
  getParquetFirePerimeters,
  getParquetSoilSurvey,
  getParquetWatersheds,
  type ParquetBurnScar,
  type ParquetFirePerimeter,
  type ParquetSoilSurveyCollection,
  type ParquetWatershed,
  type ParquetReaderResult,
} from "@/lib/server/services/parquet-trpc-readers";
import {
  isSoilSurveyOverviewFeature,
  type SoilSurveyOverviewFeature,
} from "@/lib/server/services/parquet-trpc-readers/soil-survey";
import {
  decodePngRgb,
  lngLatToTileCoords,
  sampleTerrariumSubgrid,
} from "@/lib/server/services/terrarium-png";

const DEFAULT_TERRAIN_URL =
  "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";

const DEFAULT_RADIUS_METERS = 400;
const MIN_RADIUS_METERS = 50;
const MAX_RADIUS_METERS = 15_000;
const METERS_PER_DEGREE_LAT = 111_320;
const DEFAULT_RECOMMENDATION_TIMEOUT_MS = 2_500;

export type GeometryDerivationRefusalReason =
  | "no_covering_feature"
  | "source_unavailable"
  | "cv_provider_not_configured"
  | "cv_provider_error"
  | "invalid_parameters";

export class GeometryDerivationRefusalError extends Error {
  constructor(
    public readonly reason: GeometryDerivationRefusalReason,
    message: string
  ) {
    super(message);
    this.name = "GeometryDerivationRefusalError";
  }
}

export interface CvSegmentationRequest {
  lat: number;
  lon: number;
  radiusMeters: number;
  category: InterventionCategory;
  interventionType?: InterventionType;
  signal?: AbortSignal;
}

export interface CvSegmentationResult {
  geometry:
    | { type: "Polygon"; coordinates: number[][][] }
    | { type: "MultiPolygon"; coordinates: number[][][][] };
  modelId: string;
  featureId?: string | null;
  featureLabel?: string | null;
  observedDay?: string | null;
  confidence?: number | null;
}

export interface CvSegmentationProvider {
  segment(request: CvSegmentationRequest): Promise<CvSegmentationResult>;
}

const cvPositionSchema = z.array(z.number().finite()).min(2).max(4);
const cvPolygonCoordinatesSchema = z.array(z.array(cvPositionSchema).min(4)).min(1);
const cvResponseSchema = z.object({
  geometry: z.discriminatedUnion("type", [
    z.object({ type: z.literal("Polygon"), coordinates: cvPolygonCoordinatesSchema }),
    z.object({
      type: z.literal("MultiPolygon"),
      coordinates: z.array(cvPolygonCoordinatesSchema).min(1),
    }),
  ]),
  modelId: z.string().trim().min(1).max(128).default("external-cv"),
  featureId: z.string().trim().min(1).max(256).nullable().optional(),
  featureLabel: z.string().trim().min(1).max(256).nullable().optional(),
  observedDay: z.string().trim().min(1).max(64).nullable().optional(),
  confidence: z.number().finite().min(0).max(1).nullable().optional(),
});

/**
 * HTTP CV segmentation provider backed by `PLANTGEO_CV_SEGMENTATION_URL`.
 * Refuses cleanly with `cv_provider_not_configured` whenever the env var is unset.
 */
export class HttpCvSegmentationProvider implements CvSegmentationProvider {
  constructor(private readonly configuredUrl?: string) {}

  async segment(request: CvSegmentationRequest): Promise<CvSegmentationResult> {
    const rawUrl = (this.configuredUrl ?? process.env.PLANTGEO_CV_SEGMENTATION_URL ?? "").trim();
    if (!rawUrl) {
      throw new GeometryDerivationRefusalError(
        "cv_provider_not_configured",
        "CV boundary segmentation is not configured in this environment."
      );
    }

    let endpoint: URL;
    try {
      endpoint = new URL(rawUrl);
    } catch {
      throw new GeometryDerivationRefusalError(
        "cv_provider_error",
        "PLANTGEO_CV_SEGMENTATION_URL is not a valid URL."
      );
    }
    if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") {
      throw new GeometryDerivationRefusalError(
        "cv_provider_error",
        "PLANTGEO_CV_SEGMENTATION_URL must use HTTP or HTTPS."
      );
    }

    let payload: unknown;
    try {
      payload = await fetchBoundedJson(
        endpoint,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            lat: request.lat,
            lon: request.lon,
            radiusMeters: request.radiusMeters,
            category: request.category,
            ...(request.interventionType ? { interventionType: request.interventionType } : {}),
          }),
        },
        {
          timeoutMs: 10_000,
          maxBytes: 2 * 1024 * 1024,
          ...(request.signal ? { signal: request.signal } : {}),
        }
      );
    } catch (error) {
      if (error instanceof UpstreamAbortedError) throw error;
      if (
        error instanceof UpstreamTimeoutError ||
        error instanceof UpstreamHttpError ||
        error instanceof UpstreamPayloadError
      ) {
        throw new GeometryDerivationRefusalError(
          "cv_provider_error",
          `CV boundary segmentation failed: ${error.message}`
        );
      }
      throw new GeometryDerivationRefusalError(
        "cv_provider_error",
        "CV boundary segmentation service could not be reached."
      );
    }

    const parsed = cvResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new GeometryDerivationRefusalError(
        "cv_provider_error",
        "CV boundary segmentation returned an invalid geometry payload."
      );
    }
    return parsed.data;
  }
}

export interface DeriveSiteGeometryInput {
  lat: number;
  lon: number;
  mode: DerivationMode;
  category?: InterventionCategory;
  interventionType?: InterventionType;
  radiusMeters?: number;
  date?: string;
  signal?: AbortSignal;
}

export interface SiteGeometryDerivationDeps {
  getSoilSurvey?: (input: {
    bbox: string;
    zoom?: number;
    signal?: AbortSignal;
  }) => Promise<ParquetSoilSurveyCollection>;
  getBurnSeverity?: (input: {
    bbox?: string;
    mapZoom?: number;
    date?: string;
    signal?: AbortSignal;
  }) => Promise<ParquetReaderResult<readonly ParquetBurnScar[]>>;
  getFirePerimeters?: (input: {
    bbox?: string;
    mapZoom?: number;
    date?: string;
    signal?: AbortSignal;
  }) => Promise<ParquetReaderResult<readonly ParquetFirePerimeter[]>>;
  getWatersheds?: (input: {
    bbox?: string;
    mapZoom?: number;
    date?: string;
    signal?: AbortSignal;
  }) => Promise<ParquetReaderResult<readonly ParquetWatershed[]>>;
  fetchTerrainTile?: (url: string, signal?: AbortSignal) => Promise<Uint8Array>;
  cvProvider?: CvSegmentationProvider;
  now?: () => Date;
}

function areaCapForCategory(category: InterventionCategory): number {
  return category === "air"
    ? AIR_INTERVENTION_AREA_CAP_ACRES
    : LAND_INTERVENTION_AREA_CAP_ACRES;
}

function buildBbox(lon: number, lat: number, radiusMeters: number): string {
  const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const dLat = radiusMeters / METERS_PER_DEGREE_LAT;
  const dLon = radiusMeters / (METERS_PER_DEGREE_LAT * cosLat);
  const west = Math.max(-180, lon - dLon);
  const east = Math.min(180, lon + dLon);
  const south = Math.max(-89.9, lat - dLat);
  const north = Math.min(89.9, lat + dLat);
  return `${west.toFixed(6)},${south.toFixed(6)},${east.toFixed(6)},${north.toFixed(6)}`;
}

function ringCentroid(ring: readonly LngLat[]): LngLat {
  const count = Math.max(1, ring.length - 1);
  let sumLon = 0;
  let sumLat = 0;
  for (let i = 0; i < count; i += 1) {
    sumLon += ring[i][0];
    sumLat += ring[i][1];
  }
  return [sumLon / count, sumLat / count];
}

function finalizeDerivedPolygon(params: {
  ring: LngLat[];
  anchorLon: number;
  anchorLat: number;
  capAcres: number;
  maxRadiusMeters?: number;
  mode: DerivationMode;
  source: string;
  featureId?: string | null;
  featureLabel?: string | null;
  observedDay?: string | null;
  notes?: string[];
  now: Date;
}): DerivedSiteGeometry {
  const {
    ring,
    anchorLon,
    anchorLat,
    capAcres,
    maxRadiusMeters,
    mode,
    source,
    featureId,
    featureLabel,
    observedDay,
    now,
  } = params;

  const notes = [...(params.notes ?? [])];
  const originalAreaAcres = ringAreaAcres(ring);
  const capRadius = maxRadiusMetersForAreaCap(capAcres, 0.95);
  let workingRing = ring;
  let clippedToAreaCap = false;

  const shouldClipToBuffer =
    maxRadiusMeters !== undefined || originalAreaAcres >= capAcres;

  if (shouldClipToBuffer) {
    let targetRadius =
      maxRadiusMeters !== undefined ? Math.min(maxRadiusMeters, capRadius) : capRadius;
    const clipCenter: LngLat = pointInRing(anchorLon, anchorLat, workingRing)
      ? [anchorLon, anchorLat]
      : ringCentroid(workingRing);

    if (originalAreaAcres >= capAcres) {
      clippedToAreaCap = true;
    }

    let clipped: LngLat[] | null = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const circle = geodesicCircleRing(clipCenter[0], clipCenter[1], targetRadius, 48);
      const candidate = clipRingToConvexPolygon(workingRing, circle);
      if (candidate) {
        const simplifiedCandidate = simplifyClosedRing(
          candidate,
          MAX_DERIVED_GEOMETRY_POSITIONS
        );
        if (ringAreaAcres(simplifiedCandidate) < capAcres) {
          clipped = simplifiedCandidate;
          break;
        }
      }
      targetRadius *= 0.85;
    }

    if (clipped) {
      workingRing = clipped;
      if (clippedToAreaCap) {
        notes.push(
          `Clipped from ${originalAreaAcres.toFixed(1)} ac to stay under the ${capAcres}-acre site cap.`
        );
      }
    } else if (originalAreaAcres >= capAcres) {
      // Fallback strictly bounded geodesic circle centered at anchor if clipping degenerated.
      workingRing = geodesicCircleRing(
        clipCenter[0],
        clipCenter[1],
        Math.min(targetRadius, capRadius * 0.9),
        48
      );
      clippedToAreaCap = true;
      notes.push(
        `Bounded to a local radius around the selected site to stay under the ${capAcres}-acre cap.`
      );
    }
  }

  let finalRing = simplifyClosedRing(workingRing, MAX_DERIVED_GEOMETRY_POSITIONS);
  let derivedAreaAcres = ringAreaAcres(finalRing);

  // Guard against RDP ever nudging area over cap on a near-cap polygon.
  if (derivedAreaAcres >= capAcres) {
    const safeCircle = geodesicCircleRing(
      anchorLon,
      anchorLat,
      maxRadiusMetersForAreaCap(capAcres, 0.9),
      48
    );
    const reclipped = clipRingToConvexPolygon(finalRing, safeCircle);
    finalRing = simplifyClosedRing(
      reclipped ?? safeCircle,
      MAX_DERIVED_GEOMETRY_POSITIONS
    );
    derivedAreaAcres = ringAreaAcres(finalRing);
    clippedToAreaCap = true;
  }

  return DerivedSiteGeometrySchema.parse({
    geometry: {
      type: "Polygon",
      coordinates: [finalRing],
    },
    provenance: {
      mode,
      source,
      featureId: featureId ?? null,
      featureLabel: featureLabel ?? null,
      observedDay: observedDay ?? null,
      derivedAt: now.toISOString(),
      clippedToAreaCap,
      originalAreaAcres: Number(originalAreaAcres.toFixed(2)),
      derivedAreaAcres: Number(derivedAreaAcres.toFixed(2)),
      vertexCount: finalRing.length,
      userRefined: false,
      ...(notes.length > 0 ? { notes } : {}),
    },
  });
}

async function defaultFetchTerrainTile(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  const result = await fetchBounded(
    url,
    { method: "GET", headers: { Accept: "image/png" } },
    {
      timeoutMs: 6_000,
      maxBytes: 2 * 1024 * 1024,
      ...(signal ? { signal } : {}),
    }
  );
  if (!result.ok || result.bodyError) {
    throw new GeometryDerivationRefusalError(
      "source_unavailable",
      `Terrain elevation tile unavailable (status ${result.status}).`
    );
  }
  return result.bytes;
}

function selectBestFeatureRing<T>(
  items: readonly T[],
  getGeometry: (
    item: T
  ) =>
    | { type: "Polygon"; coordinates: readonly (readonly (readonly number[])[])[] }
    | { type: "MultiPolygon"; coordinates: readonly (readonly (readonly (readonly number[])[])[])[] },
  lon: number,
  lat: number
): { item: T; ring: LngLat[]; containsPoint: boolean } | null {
  let containingBest: { item: T; ring: LngLat[]; area: number } | null = null;
  let fallbackBest: { item: T; ring: LngLat[]; area: number } | null = null;

  for (const item of items) {
    const ring = extractContainingOrNearestOuterRing(getGeometry(item), lon, lat);
    if (!ring) continue;
    const area = ringAreaAcres(ring);
    if (pointInRing(lon, lat, ring)) {
      if (!containingBest || area < containingBest.area) {
        containingBest = { item, ring, area };
      }
    } else if (!fallbackBest || area < fallbackBest.area) {
      fallbackBest = { item, ring, area };
    }
  }

  if (containingBest) {
    return { item: containingBest.item, ring: containingBest.ring, containsPoint: true };
  }
  if (fallbackBest) {
    return { item: fallbackBest.item, ring: fallbackBest.ring, containsPoint: false };
  }
  return null;
}

export async function deriveSiteGeometry(
  input: DeriveSiteGeometryInput,
  deps: SiteGeometryDerivationDeps = {}
): Promise<DerivedSiteGeometry> {
  if (
    !Number.isFinite(input.lat) ||
    !Number.isFinite(input.lon) ||
    input.lat < -90 ||
    input.lat > 90 ||
    input.lon < -180 ||
    input.lon > 180
  ) {
    throw new GeometryDerivationRefusalError(
      "invalid_parameters",
      "Coordinates must be finite WGS84 latitude/longitude values."
    );
  }

  const category: InterventionCategory = input.category ?? "land";
  const capAcres = areaCapForCategory(category);
  const radiusMeters = Math.min(
    MAX_RADIUS_METERS,
    Math.max(MIN_RADIUS_METERS, input.radiusMeters ?? DEFAULT_RADIUS_METERS)
  );
  const now = (deps.now ?? (() => new Date()))();

  const getSoilSurvey = deps.getSoilSurvey ?? getParquetSoilSurvey;
  const getBurnSeverity = deps.getBurnSeverity ?? getParquetBurnSeverity;
  const getFirePerimeters = deps.getFirePerimeters ?? getParquetFirePerimeters;
  const getWatersheds = deps.getWatersheds ?? getParquetWatersheds;
  const fetchTerrainTile = deps.fetchTerrainTile ?? defaultFetchTerrainTile;
  const cvProvider = deps.cvProvider ?? new HttpCvSegmentationProvider();

  switch (input.mode) {
    case "soil_unit": {
      const bbox = buildBbox(input.lon, input.lat, Math.max(radiusMeters, 500));
      let collection: ParquetSoilSurveyCollection;
      try {
        collection = await getSoilSurvey({
          bbox,
          zoom: 13,
          ...(input.signal ? { signal: input.signal } : {}),
        });
      } catch {
        throw new GeometryDerivationRefusalError(
          "source_unavailable",
          "SSURGO soil survey service is currently unavailable."
        );
      }

      if (collection.availability !== "published") {
        throw new GeometryDerivationRefusalError(
          "source_unavailable",
          "SSURGO soil survey data is not published for this region."
        );
      }

      type NativeSoilSurveyFeature = Exclude<
        ParquetSoilSurveyCollection["features"][number],
        SoilSurveyOverviewFeature
      >;
      const nativeUnits = collection.features.filter(
        (feature): feature is NativeSoilSurveyFeature =>
          !isSoilSurveyOverviewFeature(feature)
      );
      const selected = selectBestFeatureRing(
        nativeUnits,
        (feature) => feature.geometry,
        input.lon,
        input.lat
      );
      if (!selected) {
        throw new GeometryDerivationRefusalError(
          "no_covering_feature",
          "No SSURGO soil map unit covers this location."
        );
      }

      const props = selected.item.properties;
      return finalizeDerivedPolygon({
        ring: selected.ring,
        anchorLon: input.lon,
        anchorLat: input.lat,
        capAcres,
        mode: "soil_unit",
        source: "usda-ssurgo",
        featureId: props.mupolygonkey,
        featureLabel: props.muname ?? props.soilSeries ?? `Map unit ${props.mukey}`,
        observedDay: collection.releaseDay ?? null,
        notes: selected.containsPoint
          ? undefined
          : ["Selected the nearest SSURGO soil map unit within the local search box."],
        now,
      });
    }

    case "burn_perimeter": {
      const bbox = buildBbox(input.lon, input.lat, Math.max(radiusMeters, 1_500));
      const [burnResult, fireResult] = await Promise.allSettled([
        getBurnSeverity({
          bbox,
          mapZoom: 13,
          ...(input.date ? { date: input.date } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        }),
        getFirePerimeters({
          bbox,
          mapZoom: 13,
          ...(input.date ? { date: input.date } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        }),
      ]);

      let anySourceReady = false;

      if (burnResult.status === "fulfilled" && burnResult.value.state === "ready") {
        anySourceReady = true;
        const selectedBurn = selectBestFeatureRing(
          burnResult.value.data,
          (scar) => scar.geometry,
          input.lon,
          input.lat
        );
        if (selectedBurn) {
          const scar = selectedBurn.item;
          const label = [scar.fireName ?? scar.fireId, scar.fireYear ? String(scar.fireYear) : null]
            .filter(Boolean)
            .join(" ");
          return finalizeDerivedPolygon({
            ring: selectedBurn.ring,
            anchorLon: input.lon,
            anchorLat: input.lat,
            capAcres,
            mode: "burn_perimeter",
            source: "mtbs-burn-severity",
            featureId: scar.fireId,
            featureLabel: label || scar.fireId,
            observedDay: scar.observedDay,
            notes: selectedBurn.containsPoint
              ? undefined
              : ["Selected the nearest MTBS burn perimeter within the local search box."],
            now,
          });
        }
      }

      if (fireResult.status === "fulfilled" && fireResult.value.state === "ready") {
        anySourceReady = true;
        const selectedFire = selectBestFeatureRing(
          fireResult.value.data,
          (perimeter) => perimeter.geometry,
          input.lon,
          input.lat
        );
        if (selectedFire) {
          const perimeter = selectedFire.item;
          return finalizeDerivedPolygon({
            ring: selectedFire.ring,
            anchorLon: input.lon,
            anchorLat: input.lat,
            capAcres,
            mode: "burn_perimeter",
            source: "wfigs-fire-perimeters",
            featureId: perimeter.featureId,
            featureLabel: perimeter.uniqueFireIdentifier,
            observedDay: perimeter.observedDay ?? perimeter.snapshotDay,
            notes: selectedFire.containsPoint
              ? undefined
              : ["Selected the nearest WFIGS fire perimeter within the local search box."],
            now,
          });
        }
      }

      if (!anySourceReady) {
        throw new GeometryDerivationRefusalError(
          "source_unavailable",
          "Burn severity and fire perimeter datasets are currently unavailable."
        );
      }

      throw new GeometryDerivationRefusalError(
        "no_covering_feature",
        "No MTBS burn scar or WFIGS fire perimeter covers this location."
      );
    }

    case "watershed_buffer": {
      const bbox = buildBbox(input.lon, input.lat, Math.max(radiusMeters, 2_000));
      let result: ParquetReaderResult<readonly ParquetWatershed[]>;
      try {
        result = await getWatersheds({
          bbox,
          mapZoom: 13,
          ...(input.date ? { date: input.date } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        });
      } catch {
        throw new GeometryDerivationRefusalError(
          "source_unavailable",
          "USGS watershed boundary service is currently unavailable."
        );
      }

      if (result.state !== "ready") {
        throw new GeometryDerivationRefusalError(
          "source_unavailable",
          "USGS watershed boundary data is unavailable for this location."
        );
      }

      const selected = selectBestFeatureRing(
        result.data,
        (watershed) => watershed.geometry,
        input.lon,
        input.lat
      );
      if (!selected) {
        throw new GeometryDerivationRefusalError(
          "no_covering_feature",
          "No USGS watershed boundary covers this location."
        );
      }

      const ws = selected.item;
      const label = ws.name
        ? `${ws.name} (HUC${ws.hucLevel} ${ws.huc})`
        : `HUC${ws.hucLevel} ${ws.huc}`;
      return finalizeDerivedPolygon({
        ring: selected.ring,
        anchorLon: input.lon,
        anchorLat: input.lat,
        capAcres,
        maxRadiusMeters: radiusMeters,
        mode: "watershed_buffer",
        source: "usgs-wbd-watersheds",
        featureId: ws.huc,
        featureLabel: label,
        observedDay: ws.releaseDay,
        notes: [
          `Intersected watershed ${ws.huc} with a ${Math.round(radiusMeters)} m corridor buffer.`,
        ],
        now,
      });
    }

    case "terrain_contour": {
      const zoom = radiusMeters <= 1_200 ? 12 : 11;
      const tile = lngLatToTileCoords(input.lon, input.lat, zoom);
      const template = process.env.NEXT_PUBLIC_TERRAIN_URL?.trim() || DEFAULT_TERRAIN_URL;
      const tileUrl = template
        .replace("{z}", String(tile.z))
        .replace("{x}", String(tile.x))
        .replace("{y}", String(tile.y));

      let pngBytes: Uint8Array;
      try {
        pngBytes = await fetchTerrainTile(tileUrl, input.signal);
      } catch (error) {
        if (error instanceof GeometryDerivationRefusalError) throw error;
        throw new GeometryDerivationRefusalError(
          "source_unavailable",
          "Terrain elevation tile could not be loaded."
        );
      }

      let decoded;
      try {
        decoded = decodePngRgb(pngBytes);
      } catch {
        throw new GeometryDerivationRefusalError(
          "source_unavailable",
          "Terrain elevation tile could not be decoded."
        );
      }

      const subgrid = sampleTerrariumSubgrid(
        decoded,
        tile,
        input.lon,
        input.lat,
        radiusMeters,
        24
      );
      const spread = subgrid.maxElevationMeters - subgrid.minElevationMeters;
      const halfBand = spread < 1 ? 5 : Math.max(4, Math.min(35, spread * 0.25));
      const lowBreak = subgrid.centerElevationMeters - halfBand;
      const highBreak = subgrid.centerElevationMeters + halfBand;

      const bands = buildIsobands(subgrid.samples, subgrid.stepDegrees, [lowBreak, highBreak]);
      const middleBand = bands.find((band) => band.bandIndex === 1) ?? bands[0];
      const candidateRings: LngLat[][] = [];
      if (middleBand) {
        for (const poly of middleBand.polygons) {
          const outer = extractContainingOrNearestOuterRing(
            { type: "Polygon", coordinates: poly },
            input.lon,
            input.lat
          );
          if (outer) candidateRings.push(outer);
        }
      }

      let chosenRing: LngLat[] | null = null;
      if (candidateRings.length > 0) {
        chosenRing = extractContainingOrNearestOuterRing(
          {
            type: "MultiPolygon",
            coordinates: candidateRings.map((ring) => [ring]),
          },
          input.lon,
          input.lat
        );
      }

      if (!chosenRing) {
        throw new GeometryDerivationRefusalError(
          "no_covering_feature",
          "No terrain elevation band could be contoured at this location."
        );
      }

      return finalizeDerivedPolygon({
        ring: chosenRing,
        anchorLon: input.lon,
        anchorLat: input.lat,
        capAcres,
        maxRadiusMeters: radiusMeters,
        mode: "terrain_contour",
        source: "aws-terrarium-dem",
        featureId: `z${tile.z}/${tile.x}/${tile.y}`,
        featureLabel: `Elevation ${Math.round(lowBreak)}–${Math.round(highBreak)} m`,
        observedDay: null,
        notes: [
          `Contoured around ${Math.round(subgrid.centerElevationMeters)} m (±${Math.round(halfBand)} m) from Terrarium DEM.`,
        ],
        now,
      });
    }

    case "cv_boundary": {
      const segmented = await cvProvider.segment({
        lat: input.lat,
        lon: input.lon,
        radiusMeters,
        category,
        interventionType: input.interventionType,
        signal: input.signal,
      });

      const ring = extractContainingOrNearestOuterRing(
        segmented.geometry,
        input.lon,
        input.lat
      );
      if (!ring) {
        throw new GeometryDerivationRefusalError(
          "cv_provider_error",
          "CV boundary segmentation returned no valid polygon ring."
        );
      }

      return finalizeDerivedPolygon({
        ring,
        anchorLon: input.lon,
        anchorLat: input.lat,
        capAcres,
        mode: "cv_boundary",
        source: `cv:${segmented.modelId}`,
        featureId: segmented.featureId ?? null,
        featureLabel: segmented.featureLabel ?? "CV segmented site boundary",
        observedDay: segmented.observedDay ?? null,
        notes:
          segmented.confidence != null
            ? [`CV model confidence ${(segmented.confidence * 100).toFixed(0)}%.`]
            : undefined,
        now,
      });
    }
  }
}

const STRATEGY_TO_INTERVENTION_TYPE: Partial<Record<InterventionStrategy, InterventionType>> = {
  keyline: "keyline",
  silvopasture: "silvopasture",
  reforestation: "reforestation",
  biochar: "biochar",
  water_harvesting: "water_harvesting",
  cover_cropping: "cover_cropping",
  fuel_reduction: "reforestation",
  riparian_buffer: "water_harvesting",
  erosion_control: "keyline",
  managed_grazing: "silvopasture",
};

const STRATEGY_MODE_ORDER: Record<InterventionStrategy, readonly DerivationMode[]> = {
  keyline: ["terrain_contour", "soil_unit", "watershed_buffer"],
  water_harvesting: ["watershed_buffer", "terrain_contour", "soil_unit"],
  riparian_buffer: ["watershed_buffer", "soil_unit", "terrain_contour"],
  erosion_control: ["terrain_contour", "watershed_buffer", "soil_unit"],
  fuel_reduction: ["burn_perimeter", "terrain_contour", "soil_unit"],
  reforestation: ["burn_perimeter", "soil_unit", "watershed_buffer", "terrain_contour"],
  silvopasture: ["soil_unit", "watershed_buffer", "terrain_contour"],
  cover_cropping: ["soil_unit", "watershed_buffer", "terrain_contour"],
  biochar: ["soil_unit", "burn_perimeter", "terrain_contour"],
  managed_grazing: ["soil_unit", "watershed_buffer", "terrain_contour"],
  other: ["soil_unit", "watershed_buffer", "terrain_contour"],
};

export interface RecommendedSiteGeometryResult {
  suggestedGeometry?: DerivedSiteGeometry;
  suggestedInterventionType?: InterventionType;
}

/**
 * Bounded post-synthesis site geometry derivation for the AI regional-intelligence
 * route. Never throws and respects `timeoutMs` (default 2.5s) so agent streaming
 * is never blocked or failed by an unavailable geospatial source.
 */
export async function deriveRecommendedSiteGeometry(
  input: {
    lat: number;
    lon: number;
    strategies: readonly InterventionStrategy[];
    timeoutMs?: number;
    signal?: AbortSignal;
  },
  deps: SiteGeometryDerivationDeps = {}
): Promise<RecommendedSiteGeometryResult> {
  if (input.strategies.length === 0) return {};

  const primaryStrategy = input.strategies[0];
  const suggestedInterventionType = STRATEGY_TO_INTERVENTION_TYPE[primaryStrategy];
  const modes = STRATEGY_MODE_ORDER[primaryStrategy] ?? STRATEGY_MODE_ORDER.other;
  const timeoutMs = Math.max(100, input.timeoutMs ?? DEFAULT_RECOMMENDATION_TIMEOUT_MS);

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (input.signal?.aborted) {
    return suggestedInterventionType ? { suggestedInterventionType } : {};
  }
  input.signal?.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    for (const mode of modes) {
      if (controller.signal.aborted) break;
      try {
        const derived = await deriveSiteGeometry(
          {
            lat: input.lat,
            lon: input.lon,
            mode,
            category: "land",
            interventionType: suggestedInterventionType,
            radiusMeters: DEFAULT_RADIUS_METERS,
            signal: controller.signal,
          },
          deps
        );
        return {
          suggestedGeometry: derived,
          ...(suggestedInterventionType ? { suggestedInterventionType } : {}),
        };
      } catch {
        // Try the next preferred data source within the remaining budget.
      }
    }
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onParentAbort);
  }

  return suggestedInterventionType ? { suggestedInterventionType } : {};
}
