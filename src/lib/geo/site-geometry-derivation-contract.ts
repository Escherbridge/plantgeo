/**
 * Client-safe contract for data- and CV-derived intervention site geometries.
 *
 * Shared by the server derivation service, tRPC router, regional-intelligence
 * response handoff, draft store, and client panels. Must never import from
 * `@/lib/server/**`.
 */
import { z } from "zod";
import { InterventionGeometrySchema } from "@/lib/geo/intervention-geometry-schema";

export const DERIVATION_MODES = [
  "soil_unit",
  "burn_perimeter",
  "watershed_buffer",
  "terrain_contour",
  "cv_boundary",
] as const;

export type DerivationMode = (typeof DERIVATION_MODES)[number];

export const DerivationModeSchema = z.enum(DERIVATION_MODES);

export const DERIVATION_MODE_LABELS: Record<DerivationMode, string> = {
  soil_unit: "SSURGO Soil Map Unit",
  burn_perimeter: "Burn / Fire Perimeter",
  watershed_buffer: "Watershed Corridor Buffer",
  terrain_contour: "Terrain Elevation Band",
  cv_boundary: "CV Boundary Segmentation",
};

/** Maximum coordinate positions allowed on a single derived exterior ring. */
export const MAX_DERIVED_GEOMETRY_POSITIONS = 256;

export const DerivedGeometryProvenanceSchema = z
  .object({
    mode: DerivationModeSchema,
    source: z.string().trim().min(1).max(128),
    featureId: z.string().trim().min(1).max(256).nullable().optional(),
    featureLabel: z.string().trim().min(1).max(256).nullable().optional(),
    observedDay: z.string().trim().min(1).max(64).nullable().optional(),
    derivedAt: z.string().datetime({ offset: true }),
    clippedToAreaCap: z.boolean(),
    originalAreaAcres: z.number().finite().nonnegative().optional(),
    derivedAreaAcres: z.number().finite().nonnegative(),
    vertexCount: z.number().int().min(1).max(MAX_DERIVED_GEOMETRY_POSITIONS),
    userRefined: z.boolean().default(false),
    notes: z.array(z.string().trim().min(1).max(512)).max(12).optional(),
  })
  .strict();

export type DerivedGeometryProvenance = z.infer<typeof DerivedGeometryProvenanceSchema>;

const DerivedGeometryShapeSchema = InterventionGeometrySchema.superRefine(
  (geometry, context) => {
    if (geometry.type === "MultiPolygon") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Derived site geometry must be a single Point or Polygon, never a MultiPolygon",
      });
      return;
    }
    if (geometry.type === "Polygon") {
      if (geometry.coordinates.length !== 1) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Derived site polygon must contain a single exterior linear ring",
        });
        return;
      }
      const ring = geometry.coordinates[0];
      if (ring.length > MAX_DERIVED_GEOMETRY_POSITIONS) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Derived site polygon must not exceed ${MAX_DERIVED_GEOMETRY_POSITIONS} coordinate positions`,
        });
        return;
      }
      for (let i = 0; i < ring.length; i += 1) {
        if (ring[i].length !== 2) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Derived site polygon positions must be 2D [lon, lat] pairs",
            path: ["coordinates", 0, i],
          });
          return;
        }
      }
    } else if (geometry.coordinates.length !== 2) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Derived site point position must be a 2D [lon, lat] pair",
        path: ["coordinates"],
      });
    }
  }
);

export const DerivedSiteGeometrySchema = z
  .object({
    geometry: DerivedGeometryShapeSchema,
    provenance: DerivedGeometryProvenanceSchema,
  })
  .strict();

export type DerivedSiteGeometry = z.infer<typeof DerivedSiteGeometrySchema>;
