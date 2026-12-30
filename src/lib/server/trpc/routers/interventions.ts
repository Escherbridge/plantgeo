import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  contributorProcedure,
  expertProcedure,
  protectedProcedure,
  publicProcedure,
  router,
  type Context,
} from "@/lib/server/trpc/init";
import type { InterventionDetailRecord } from "@/lib/map/intervention-detail";
import {
  aiConversations,
  aiMessages,
  features,
  layers,
  sitePlans,
  teamMembers,
  users,
} from "@/lib/server/db/schema";
import { parseSiteDossier, SiteDossierSchema } from "@/lib/site-dossier";
import { isTeamEditorRole } from "@/lib/server/security/access-control";
import {
  AIR_INTERVENTION_TYPES,
  DATA_INTERVENTION_TYPES,
  InterventionCategorySchema,
  LAND_INTERVENTION_TYPES,
  type InterventionType,
} from "@/lib/environmental/intervention";
import {
  DataInterventionDetailsSchema,
  isDataInterventionType,
  readDataInterventionDetails,
  validateDataInterventionDetails,
  type DataInterventionDetails,
} from "@/lib/environmental/data-intervention";
import {
  countInterventionGeometryPositions,
  getInterventionAreaCapIssue,
  InterventionGeometrySchema,
  MAX_INTERVENTION_GEOMETRY_POSITIONS,
} from "@/lib/server/services/intervention-geometry";
import {
  DerivationModeSchema,
  DerivedGeometryProvenanceSchema,
} from "@/lib/geo/site-geometry-derivation-contract";
import {
  deriveSiteGeometry,
  GeometryDerivationRefusalError,
} from "@/lib/server/services/site-geometry-derivation";

/**
 * User-authored intervention recommendations.
 *
 * Why this router exists, and why it is separate from `wildfire`:
 * `geo.layers.name = 'interventions'` is a domain-generic "ecosystem
 * intervention sites" bucket, while `wildfire` is themed around fire risk and
 * detections. The retired `wildfire.createIntervention` conflated the two: it
 * wrote a fire-specific `strategyId`/`priority` vocabulary into the same layer
 * that `src/lib/environmental/intervention.ts` and the machine-ingress route at
 * `src/app/api/ingest/interventions/route.ts` describe with `InterventionType`,
 * it never set `status` (so rows took the column default `published` and
 * skipped review entirely), and it accepted unvalidated `z.record` geometry.
 *
 * Three writers are deliberately kept apart:
 *   - this router: interactive, NextAuth-session authored, always enters review;
 *   - `src/app/api/ingest/interventions/route.ts`: INGEST_SECRET bearer-token
 *     machine ingress for a future automated/partner feed, untouched here;
 *   - `contributions.publishContribution` / `rejectContribution`
 *     (expertProcedure): the only transitions out of review;
 *   - `listLifecycle` / `transitionLifecycleState` (expertProcedure): stage
 *     moves on an already-published row, never touching `features.status`.
 *
 * No row is ever authored by this module itself: the layer stays empty until a
 * signed-in contributor submits their own recommendation.
 */

/** The `geo.layers` row every intervention feature belongs to. */
const INTERVENTIONS_LAYER_NAME = "interventions";

/**
 * The status that distinguishes a recommendation from an approved
 * intervention. `geo.intervention_tiles` and `wildfire.getInterventions` both
 * filter on `status = 'published'`, so a recommendation is invisible on the map
 * until an expert publishes it through the existing contributions moderation
 * procedures.
 */
const RECOMMENDATION_STATUS = "pending_review";

/**
 * A public strategy request posts straight to the published-equivalent status,
 * skipping the review queue a drawn recommendation enters.
 *
 * This is the exact string `contributions.publishContribution` writes and
 * `geo.intervention_tiles` / `isFeatureVisibleTo` filter on -- deliberately the
 * same value and not a request-only synonym, so a request is visible to a
 * signed-out reader through the one published rule rather than a second one
 * (track `public_strategy_requests_20260913`, OQ-A sub-decision (a): a request
 * is a lighter-weight social ask, not a land-use claim whose accuracy the map's
 * factual record depends on).
 */
const REQUEST_STATUS = "published";

/**
 * The `properties.kind` discriminator separating the two things that now share
 * the `interventions` layer. Absent means `"intervention"`: every row written
 * before 2026-09-13 predates the field and is not backfilled, so readers treat
 * a missing `kind` as a recommendation rather than failing on it.
 */
const REQUEST_KIND = "request";

/** `features.status` of a row on the public map (`geo.intervention_tiles` serves only this). */
const PUBLISHED_STATUS = "published";

/**
 * Post-publication lifecycle stages, stored in `properties.lifecycleStage` (absent = `published`)
 * so `features.status` stays `published` and the row stays on the map.
 * See src/components/panels/AGENTS.md §moderation.
 */
export const INTERVENTION_LIFECYCLE_STAGES = ["published", "active", "monitored"] as const;
export type InterventionLifecycleStage = (typeof INTERVENTION_LIFECYCLE_STAGES)[number];
const InterventionLifecycleStageSchema = z.enum(INTERVENTION_LIFECYCLE_STAGES);

/** Finite state machine: the only legal lifecycle moves, forward-only. */
export const INTERVENTION_LIFECYCLE_TRANSITIONS: Readonly<
  Record<InterventionLifecycleStage, readonly InterventionLifecycleStage[]>
> = {
  published: ["active"],
  active: ["monitored"],
  monitored: [],
};

function isInterventionLifecycleStage(value: unknown): value is InterventionLifecycleStage {
  return (INTERVENTION_LIFECYCLE_STAGES as readonly unknown[]).includes(value);
}

/** A row's current lifecycle stage; a row never transitioned reads as `published`. */
const lifecycleStageExpression = sql<string>`coalesce(${features.properties} ->> 'lifecycleStage', 'published')`;

/** Strategy requests share the layer and the `published` status but have no lifecycle. */
const notStrategyRequest = sql`coalesce(${features.properties} ->> 'kind', 'intervention') <> ${REQUEST_KIND}`;

const MAX_SUBMISSION_DESCRIPTION_LENGTH = 2_000;

/**
 * The interactive geometry bound. `/api/trpc/[trpc]/route.ts` already caps a
 * request body at `MAX_INGRESS_BODY_BYTES` so Zod never walks an unbounded
 * array, exactly as `parseBoundedJson` does for the machine-ingress route; this
 * is the second, semantic half of that bound - a submitted site that needs more
 * than `MAX_INTERVENTION_GEOMETRY_POSITIONS` vertices is not a hand-drawn
 * recommendation, whatever its byte size.
 */
const BoundedInterventionGeometrySchema = InterventionGeometrySchema.superRefine(
  (geometry, context) => {
    if (
      countInterventionGeometryPositions(geometry) >
      MAX_INTERVENTION_GEOMETRY_POSITIONS
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Geometry must not exceed ${MAX_INTERVENTION_GEOMETRY_POSITIONS} coordinate positions`,
      });
    }
  }
);

/**
 * Derived from `src/lib/environmental/intervention.ts` rather than re-typed
 * here: a hand-mirrored copy is exactly how the retired `STRATEGY_TYPES` list
 * drifted out of step with `InterventionType` in the first place.
 */
const InterventionTypeSchema = z.enum([
  ...DATA_INTERVENTION_TYPES,
  ...LAND_INTERVENTION_TYPES,
  ...AIR_INTERVENTION_TYPES,
] as const);

/**
 * The request flow's narrower vocabulary (OQ-D): land types only. An
 * air-category type submitted as a request is a validation error, not a silently
 * re-categorised row.
 */
const LandInterventionTypeSchema = z.enum(
  LAND_INTERVENTION_TYPES as [InterventionType, ...InterventionType[]],
  {
    errorMap: () => ({
      message:
        "A strategy request must name a land-category intervention type; air-category types are not requestable",
    }),
  }
);

export type InterventionSubmissionType = z.infer<typeof InterventionTypeSchema>;

const submissionProjection = {
  id: features.id,
  properties: features.properties,
  status: features.status,
  reviewNote: features.reviewNote,
  createdAt: features.createdAt,
  updatedAt: features.updatedAt,
};

function currentUserId(session: { user?: unknown }): string {
  const userId = (session.user as { id?: string } | undefined)?.id;
  if (!userId) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "User ID required" });
  }
  return userId;
}

/** Re-reads workspace membership from the database inside the acting request. */
async function requireTeamAccess(
  ctx: Context,
  teamId: string,
  userId: string,
  requireEditor: boolean
): Promise<void> {
  const [membership] = await ctx.db
    .select({ teamRole: teamMembers.teamRole })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
    .limit(1);

  if (!membership || (requireEditor && !isTeamEditorRole(membership.teamRole))) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Partner workspace not found",
    });
  }
}

/** `NOT_FOUND`, never `FORBIDDEN`: an id the caller may not see must not be confirmed to exist. */
const interventionNotVisible = () =>
  new TRPCError({ code: "NOT_FOUND", message: "Intervention not found" });

/**
 * The visibility rule the by-id detail read applies, stated once.
 *
 * It is deliberately the same rule set `listMySubmissions` (own / workspace
 * rows), `listProposed` (the consenting `pending_review` queue) and
 * `interventionSocial.requireVisibleFeature` already enforce, rather than a
 * second one that could drift:
 *   - `published`   -> everyone, signed in or not (it is already on the map);
 *   - own row       -> its submitter, at any status, including `rejected`;
 *   - workspace row -> any member of the submitting team, re-read from the
 *                      database inside this request rather than trusted from
 *                      the session;
 *   - `pending_review` with `publicationConsent = true` -> every SIGNED-IN
 *                      reader, exactly the set `/feed` already shows it to.
 * A signed-out caller passes `userId = null` and so reaches only the first arm.
 */
async function isFeatureVisibleTo(
  ctx: Context,
  row: {
    /** Nullable in the schema; a row with no status is nobody's published row. */
    status: string | null;
    submittedByUserId: string | null;
    submittedByTeamId: string | null;
    publicationConsent: string | null;
  },
  userId: string | null
): Promise<boolean> {
  if (row.status === "published") return true;
  if (!userId) return false;
  if (row.submittedByUserId === userId) return true;
  if (row.submittedByTeamId) {
    const [membership] = await ctx.db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(
        and(
          eq(teamMembers.teamId, row.submittedByTeamId),
          eq(teamMembers.userId, userId)
        )
      )
      .limit(1);
    if (membership) return true;
  }
  return (
    row.status === RECOMMENDATION_STATUS && row.publicationConsent === "true"
  );
}

/**
 * Strips `dataUrl` from a data intervention's collection/submission details.
 *
 * `dataUrl` is the one field in `DataInterventionDetails` a contributor can
 * populate with an arbitrary link -- including a tokenized share link a
 * spammer or phisher would rather put in front of the whole signed-in
 * platform than in front of its actual reviewers. Every other field
 * (`lane`, `collectionMethod`, `observedOn`) is safe to show unconditionally.
 */
function omitDataUrl(
  details: DataInterventionDetails | null
): DataInterventionDetails | null {
  if (!details) return details;
  const { dataUrl: _dataUrl, ...rest } = details;
  return rest;
}

/**
 * Whether the evidence link in a still-pending data intervention's
 * `dataDetails` may be shown to this reader.
 *
 * A published row's link is already public (`omitDataUrl` is never applied to
 * one); this only gates the pending window. It reveals the link to the same
 * readers `isFeatureVisibleTo` already lets see the whole row for a reason
 * beyond consent -- the submitter and their team -- plus an expert, who
 * reviews unconsented submissions through `contributions.listPendingReview`
 * and should not be re-blocked here if a future caller reaches this path
 * with an expert session. It does NOT extend to a merely consenting
 * signed-in reader: that is exactly the audience DataInterventionFields.tsx
 * tells a submitter the link stays hidden from until publication.
 */
async function canRevealPendingDataUrl(
  ctx: Context,
  row: {
    status: string | null;
    submittedByUserId: string | null;
    submittedByTeamId: string | null;
  },
  userId: string | null,
  isExpertReader: boolean
): Promise<boolean> {
  if (row.status === "published") return true;
  if (isExpertReader) return true;
  if (!userId) return false;
  if (row.submittedByUserId === userId) return true;
  if (!row.submittedByTeamId) return false;
  const [membership] = await ctx.db
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(
      and(
        eq(teamMembers.teamId, row.submittedByTeamId),
        eq(teamMembers.userId, userId)
      )
    )
    .limit(1);
  return Boolean(membership);
}

/** Resolves the provisioned interventions layer; never creates one. */
async function resolveInterventionsLayerId(ctx: Context): Promise<string> {
  const [layer] = await ctx.db
    .select({ id: layers.id })
    .from(layers)
    .where(eq(layers.name, INTERVENTIONS_LAYER_NAME))
    .limit(1);

  if (!layer) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "The interventions layer is not provisioned in this environment; submissions are closed until it is migrated in",
    });
  }
  return layer.id;
}

export const interventionsRouter = router({
  /**
   * Derive a normalized single-ring 2D Polygon (<= 256 vertices, strictly under
   * the category area cap) from governed geospatial layers or a configured CV
   * segmentation provider.
   */
  deriveGeometry: contributorProcedure
    .input(
      z
        .object({
          lat: z.number().finite().min(-90).max(90),
          lon: z.number().finite().min(-180).max(180),
          mode: DerivationModeSchema,
          category: InterventionCategorySchema.default("land"),
          interventionType: InterventionTypeSchema.optional(),
          radiusMeters: z.number().finite().min(50).max(15_000).optional(),
          date: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
        })
        .strict()
    )
    .mutation(async ({ input }) => {
      try {
        return await deriveSiteGeometry(input);
      } catch (error) {
        if (error instanceof GeometryDerivationRefusalError) {
          const code =
            error.reason === "cv_provider_not_configured"
              ? "PRECONDITION_FAILED"
              : error.reason === "no_covering_feature"
                ? "NOT_FOUND"
                : error.reason === "invalid_parameters"
                  ? "BAD_REQUEST"
                  : "SERVICE_UNAVAILABLE";
          throw new TRPCError({ code, message: error.message });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Site geometry derivation failed unexpectedly",
        });
      }
    }),

  /**
   * Record one signed-in contributor's intervention recommendation as a feature
   * held for expert review.
   */
  submitIntervention: contributorProcedure
    .input(
      z
        .object({
          name: z.string().trim().min(3).max(256),
          type: InterventionTypeSchema,
          category: InterventionCategorySchema,
          dataDetails: DataInterventionDetailsSchema.optional(),
          description: z
            .string()
            .trim()
            .max(MAX_SUBMISSION_DESCRIPTION_LENGTH)
            .optional(),
          // Reuses the validator the machine-ingress route already relies on,
          // under an interactive vertex ceiling.
          geometry: BoundedInterventionGeometrySchema,
          geometryProvenance: DerivedGeometryProvenanceSchema.optional(),
          teamId: z.string().uuid().optional(),
          publicationConsent: z.literal(true),
        })
        .strict()
        .superRefine((value, context) => {
          const category = isDataInterventionType(value.type)
            ? "data"
            : AIR_INTERVENTION_TYPES.includes(value.type) ? "air" : "land";
          if (value.category !== category) {
            context.addIssue({
              code: z.ZodIssueCode.custom,
              message: `This intervention type requires the ${category} category`,
              path: ["category"],
            });
          }
          const dataIssue = validateDataInterventionDetails(value.type, value.dataDetails);
          if (dataIssue) {
            context.addIssue({
              code: z.ZodIssueCode.custom,
              message: dataIssue,
              path: ["dataDetails"],
            });
          }
          const issue = getInterventionAreaCapIssue(value.geometry, value.category);
          if (issue) {
            context.addIssue({
              code: z.ZodIssueCode.custom,
              message: issue,
              path: ["geometry"],
            });
          }
        })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = currentUserId(ctx.session);
      if (input.teamId) {
        await requireTeamAccess(ctx, input.teamId, userId, true);
      }
      const layerId = await resolveInterventionsLayerId(ctx);

      // `geo.features.geom` is populated by the `geo_features_sync_geom`
      // BEFORE trigger from `properties.geometry`; `geometry_id` stays NULL
      // because a one-off user submission never enters the Type-2 conformed
      // geometry dimension, which only the warehouse backfill governs.
      const [submitted] = await ctx.db
        .insert(features)
        .values({
          layerId,
          status: RECOMMENDATION_STATUS,
          properties: {
            name: input.name,
            type: input.type,
            category: input.category,
            ...(input.dataDetails ? { dataDetails: input.dataDetails } : {}),
            dataOrigin: "community",
            description: input.description ?? null,
            geometry: input.geometry,
            ...(input.geometryProvenance
              ? { geometryProvenance: input.geometryProvenance }
              : {}),
            submittedByUserId: userId,
            submittedByTeamId: input.teamId ?? null,
            // Persisted, not merely validated: `listProposed` filters on a
            // consent flag recorded against the row rather than inferring it
            // from which code path happened to create it. Rows written by the
            // machine-ingress route carry no flag and so stay out of the feed,
            // and any row predating this field fails closed for the same reason.
            publicationConsent: input.publicationConsent,
          },
        })
        .returning(submissionProjection);

      return submitted;
    }),

  /**
   * Record one signed-in contributor's PUBLIC strategy request -- "this area
   * could use X" -- as a feature that is on the map the moment it is written.
   *
   * It lives here, next to `submitIntervention`, because it is the same table,
   * the same layer, the same geometry validator and the same properties bag; the
   * only three differences are deliberate and each is load-bearing:
   *   - `status` is `REQUEST_STATUS` (`published`), not `RECOMMENDATION_STATUS`.
   *     An ask needs no expert adjudication before anyone may read it, the way a
   *     drawn site whose accuracy the map asserts does (OQ-A sub-decision (a)).
   *   - `properties.kind` is stamped `"request"`, which is what the merged map
   *     layer paints on and what the detail modal labels on.
   *   - the type vocabulary is the land-only subset (OQ-D).
   * `publicationConsent` is NOT one of the differences: a request is exactly as
   * public as a published intervention, so it takes the identical explicit
   * consent gate rather than a weaker one.
   *
   * It replaces `community.submitRequest`, which wrote a non-geospatial,
   * owner/team-private `strategy_requests` row that no map layer could ever
   * draw. `title` there is `name` here, matching `submitIntervention`'s field so
   * one properties bag describes both kinds.
   */
  submitRequest: contributorProcedure
    .input(
      z.object({
        name: z.string().trim().min(3).max(256),
        type: LandInterventionTypeSchema,
        description: z
          .string()
          .trim()
          .max(MAX_SUBMISSION_DESCRIPTION_LENGTH)
          .optional(),
        // The same validator and the same interactive vertex ceiling the drawn
        // submission takes. A request is a Point in practice (the submit form
        // only ever collects a pin), and a Point has no area, so the
        // land-category area cap `submitIntervention` refines on has nothing to
        // say here -- it is applied anyway, below, so an optional future drawn
        // request area cannot slip past it.
        geometry: BoundedInterventionGeometrySchema,
        publicationConsent: z.literal(true),
      }).strict().superRefine((value, context) => {
        const issue = getInterventionAreaCapIssue(value.geometry, "land");
        if (issue) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: issue,
            path: ["geometry"],
          });
        }
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = currentUserId(ctx.session);
      const layerId = await resolveInterventionsLayerId(ctx);

      const [submitted] = await ctx.db
        .insert(features)
        .values({
          layerId,
          status: REQUEST_STATUS,
          properties: {
            kind: REQUEST_KIND,
            name: input.name,
            type: input.type,
            // Requests are land-category-only, so the category is not asked for
            // and not inferred -- it is the one value it can be.
            category: "land",
            dataOrigin: "community",
            description: input.description ?? null,
            geometry: input.geometry,
            submittedByUserId: userId,
            // No team arm at all: the private/team-scoped visibility the old
            // `getRequests` enforced is the boundary this track removes, and a
            // `submittedByTeamId` written here would quietly re-create it
            // through `isFeatureVisibleTo`'s workspace clause.
            submittedByTeamId: null,
            publicationConsent: input.publicationConsent,
          },
        })
        .returning(submissionProjection);

      return submitted;
    }),

  /**
   * Read back the caller's own recommendations, including the ones still in
   * review that the public map deliberately does not show. Without `teamId`
   * this is what the caller authored; with one it is what the workspace shares,
   * which every member including a viewer may read.
   */
  listMySubmissions: protectedProcedure
    .input(
      z
        .object({
          teamId: z.string().uuid().optional(),
          limit: z.number().int().min(1).max(200).default(50),
        })
        .default({})
    )
    .query(async ({ ctx, input }) => {
      const userId = currentUserId(ctx.session);
      if (input.teamId) {
        await requireTeamAccess(ctx, input.teamId, userId, false);
      }
      const layerId = await resolveInterventionsLayerId(ctx);

      const ownership = input.teamId
        ? sql`${features.properties} ->> 'submittedByTeamId' = ${input.teamId}`
        : sql`${features.properties} ->> 'submittedByUserId' = ${userId}`;

      return ctx.db
        .select(submissionProjection)
        .from(features)
        .where(and(eq(features.layerId, layerId), ownership))
        .orderBy(desc(features.createdAt))
        .limit(input.limit);
    }),

  /**
   * The `/feed` read: every recommendation still awaiting an expert decision,
   * across all contributors.
   *
   * Three deliberate bounds, because this is the one procedure here that shows
   * one account's submission to another account:
   *   - `protectedProcedure`, not public. Consent covers publication to the
   *     platform, not publication to the open internet.
   *   - `publicationConsent` must be recorded true on the row itself.
   *   - only `pending_review`. Published rows are already on the map through
   *     `geo.intervention_tiles`, and rejected rows are nobody else's business.
   *
   * The centroid, rather than `properties.geometry`, is what a feed row needs:
   * it is enough to fly the camera to the site without shipping every parcel
   * outline to every signed-in reader.
   */
  listProposed: protectedProcedure
    .input(
      z
        .object({
          type: InterventionTypeSchema.optional(),
          limit: z.number().int().min(1).max(100).default(50),
        })
        .default({})
    )
    .query(async ({ ctx, input }) => {
      const layerId = await resolveInterventionsLayerId(ctx);

      const rows = await ctx.db
        .select({
          id: features.id,
          name: sql<string | null>`${features.properties} ->> 'name'`,
          type: sql<string | null>`${features.properties} ->> 'type'`,
          category: sql<string | null>`${features.properties} ->> 'category'`,
          dataDetails: sql<DataInterventionDetails | null>`${features.properties} -> 'dataDetails'`,
          dataOrigin: sql<string | null>`${features.properties} ->> 'dataOrigin'`,
          description: sql<
            string | null
          >`${features.properties} ->> 'description'`,
          // NULL when `geom` is NULL; the client renders those rows without a
          // map link rather than dropping them.
          longitude: sql<
            number | null
          >`ST_X(ST_Centroid(${features.geom}))`,
          latitude: sql<number | null>`ST_Y(ST_Centroid(${features.geom}))`,
          geojson: sql<string | null>`ST_AsGeoJSON(${features.geom})`,
          createdAt: features.createdAt,
        })
        .from(features)
        .where(
          and(
            eq(features.layerId, layerId),
            eq(features.status, RECOMMENDATION_STATUS),
            sql`${features.properties} ->> 'publicationConsent' = 'true'`,
            input.type
              ? sql`${features.properties} ->> 'type' = ${input.type}`
              : undefined
          )
        )
        .orderBy(desc(features.createdAt))
        .limit(input.limit);

      // Every row here is still `pending_review` (the WHERE clause above
      // admits nothing else): its evidence link, if any, is not public yet.
      // `getInterventionDetail` reveals it to the submitter, their team or an
      // expert; this bulk feed deliberately omits it for every reader
      // (experts included) and stays a flat "not here", consistent with
      // DataInterventionFields.tsx's "approved submissions make this link
      // public" promise to the submitter.
      return rows.map((row) => ({
        ...row,
        dataDetails: omitDataUrl(row.dataDetails),
      }));
    }),

  /**
   * Public, shareable site feed. Returns published sites and consenting proposals
   * for visual browsing. When signed out, coordinates are rounded to ~1 km (2 decimals)
   * and author identities/evidence links are omitted so items stay anonymized.
   */
  listPublicFeed: publicProcedure
    .input(
      z
        .object({
          type: InterventionTypeSchema.optional(),
          limit: z.number().int().min(1).max(100).default(50),
        })
        .default({})
    )
    .query(async ({ ctx, input }) => {
      const layerId = await resolveInterventionsLayerId(ctx);
      const isSignedIn = Boolean(ctx.session?.user?.id);

      const rows = await ctx.db
        .select({
          id: features.id,
          status: features.status,
          name: sql<string | null>`${features.properties} ->> 'name'`,
          type: sql<string | null>`${features.properties} ->> 'type'`,
          category: sql<string | null>`${features.properties} ->> 'category'`,
          dataDetails: sql<DataInterventionDetails | null>`${features.properties} -> 'dataDetails'`,
          dataOrigin: sql<string | null>`${features.properties} ->> 'dataOrigin'`,
          description: sql<string | null>`${features.properties} ->> 'description'`,
          longitude: sql<number | null>`ST_X(ST_Centroid(${features.geom}))`,
          latitude: sql<number | null>`ST_Y(ST_Centroid(${features.geom}))`,
          geojson: sql<string | null>`ST_AsGeoJSON(${features.geom})`,
          createdAt: features.createdAt,
        })
        .from(features)
        .where(
          and(
            eq(features.layerId, layerId),
            sql`(${features.status} = ${PUBLISHED_STATUS} OR (${features.status} = ${RECOMMENDATION_STATUS} AND ${features.properties} ->> 'publicationConsent' = 'true'))`,
            input.type
              ? sql`${features.properties} ->> 'type' = ${input.type}`
              : undefined
          )
        )
        .orderBy(desc(features.createdAt))
        .limit(input.limit);

      return rows.map((row) => ({
        ...row,
        longitude:
          row.longitude !== null && !isSignedIn
            ? Math.round(row.longitude * 100) / 100
            : row.longitude,
        latitude:
          row.latitude !== null && !isSignedIn
            ? Math.round(row.latitude * 100) / 100
            : row.latitude,
        dataDetails: omitDataUrl(row.dataDetails),
        anonymized: !isSignedIn,
      }));
    }),

  /**
   * One intervention's whole record, by id -- what the map's click-to-inspect
   * modal opens for a feature that arrived as a Martin tile.
   *
   * Why `publicProcedure` and not `protectedProcedure`: the published layer
   * (`geo.intervention_tiles`, `status = 'published'` only) is already drawn for
   * a signed-out reader, so requiring a session to read what that reader can
   * see on screen would break click-to-inspect for exactly the rows the map
   * publishes. The tier is therefore open and the *row* is gated, inside the
   * procedure, by `isFeatureVisibleTo` below -- which reproduces the visibility
   * `listMySubmissions` / `listProposed` / `interventionSocial`'s
   * `requireVisibleFeature` already enforce, with `userId = null` for a
   * signed-out caller so nothing but `published` is reachable without a session.
   *
   * Every miss is `NOT_FOUND`, never `FORBIDDEN`: a correctly guessed id for a
   * row the caller may not see must not be confirmed to exist (NFR-2).
   *
   * The projection carries `properties -> 'geometry'` in full, not
   * `ST_Centroid` the way `listProposed` does, because the whole point of this
   * read is that a vector tile's geometry is simplified and its column set is
   * whatever the tile function happened to select.
   */
  getInterventionDetail: publicProcedure
    .input(z.object({ featureId: z.string().uuid() }))
    .query(async ({ ctx, input }): Promise<InterventionDetailRecord> => {
      const layerId = await resolveInterventionsLayerId(ctx);
      const userId =
        (ctx.session?.user as { id?: string } | undefined)?.id ?? null;

      const [row] = await ctx.db
        .select({
          id: features.id,
          name: sql<string | null>`${features.properties} ->> 'name'`,
          type: sql<string | null>`${features.properties} ->> 'type'`,
          category: sql<string | null>`${features.properties} ->> 'category'`,
          dataDetails: sql<unknown>`${features.properties} -> 'dataDetails'`,
          dataOrigin: sql<string | null>`${features.properties} ->> 'dataOrigin'`,
          // NULL on every row written before 2026-09-13, which is read as
          // `"intervention"` below rather than backfilled.
          kind: sql<string | null>`${features.properties} ->> 'kind'`,
          description: sql<
            string | null
          >`${features.properties} ->> 'description'`,
          // The drawn shape as submitted. NULL for a row authored by a path that
          // records no geometry (the retired `proposeIntervention`); the client says so
          // rather than drawing something that was never submitted.
          geometry: sql<
            GeoJSON.Geometry | null
          >`${features.properties} -> 'geometry'`,
          status: features.status,
          reviewNote: features.reviewNote,
          submittedByUserId: sql<
            string | null
          >`${features.properties} ->> 'submittedByUserId'`,
          submittedByTeamId: sql<
            string | null
          >`${features.properties} ->> 'submittedByTeamId'`,
          publicationConsent: sql<
            string | null
          >`${features.properties} ->> 'publicationConsent'`,
          createdAt: features.createdAt,
          updatedAt: features.updatedAt,
        })
        .from(features)
        // `layer_id` first: it prunes the partition, and it also keeps this read
        // from answering for any non-intervention feature that shares the table.
        .where(and(eq(features.layerId, layerId), eq(features.id, input.featureId)))
        .limit(1);

      if (!row || !(await isFeatureVisibleTo(ctx, row, userId))) {
        throw interventionNotVisible();
      }

      const platformRole = (
        ctx.session?.user as { platformRole?: string } | undefined
      )?.platformRole;
      const isExpertReader = platformRole === "expert" || platformRole === "admin";
      const dataDetails = readDataInterventionDetails(row.dataDetails);
      const revealDataUrl = dataDetails
        ? await canRevealPendingDataUrl(ctx, row, userId, isExpertReader)
        : true;

      return {
        id: row.id,
        name: row.name,
        type: row.type,
        category: row.category,
        dataDetails: revealDataUrl ? dataDetails : omitDataUrl(dataDetails),
        dataOrigin: row.dataOrigin ?? null,
        kind: row.kind === REQUEST_KIND ? "request" : "intervention",
        // `unknown`, never a plausible-looking default: a NULL status is a data
        // fault, and naming it one is better than showing a reader a standing
        // the row does not actually have.
        status: row.status ?? "unknown",
        description: row.description,
        geometry: row.geometry ?? null,
        submittedByUserId: row.submittedByUserId,
        submittedByTeamId: row.submittedByTeamId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        // `reviewNote` is written by `contributions.rejectContribution` and is
        // only meaningful on a rejected row (the retired `castModerationVote`
        // also stamped vote strings into it; such notes are legacy, not review).
        reviewNote: row.status === "rejected" ? row.reviewNote : null,
        hasFullGeometry: Boolean(row.geometry),
      };
    }),

  /**
   * The post-publication lifecycle queue: every published drawn intervention
   * (never a strategy request) with its current stage and the stages it may move
   * to next. `nextStages` comes from `INTERVENTION_LIFECYCLE_TRANSITIONS`, so the
   * panel renders only what `transitionLifecycleState` will accept.
   * See src/components/panels/AGENTS.md §moderation.
   */
  listLifecycle: expertProcedure
    .input(
      z
        .object({
          limit: z.number().int().min(1).max(100).default(50),
          /**
           * Keyset cursor: the last row's `(updatedAt, id)` from the previous page, in the same
           * `updatedAt DESC, id DESC` order rows are returned in. A plain OFFSET loses or
           * repeats a row whenever a lifecycle move re-sorts the queue between pages; a keyset
           * boundary never does, because every page asks "strictly after the last row I saw"
           * instead of "skip N rows of whatever order holds right now".
           */
          cursor: z.object({ sortKey: z.string().regex(/^-?\d+$/), id: z.string().uuid() }).nullish(),
        })
        .default({})
    )
    .query(async ({ ctx, input }) => {
      const layerId = await resolveInterventionsLayerId(ctx);
      const cursor = input.cursor;
      // Null-safe `updated_at` as exact epoch microseconds: a JS Date would truncate to ms and skip
      // tied rows at a page edge, and a raw Date bound into `sql` bypasses drizzle's encoder.
      const sortKey = sql<string>`(extract(epoch from coalesce(${features.updatedAt}, 'epoch'::timestamptz)) * 1000000)::bigint`;
      const rows = await ctx.db
        .select({
          id: features.id,
          name: sql<string | null>`${features.properties} ->> 'name'`,
          type: sql<string | null>`${features.properties} ->> 'type'`,
          stage: sql<string>`${lifecycleStageExpression}`,
          longitude: sql<number | null>`ST_X(ST_Centroid(${features.geom}))`,
          latitude: sql<number | null>`ST_Y(ST_Centroid(${features.geom}))`,
          updatedAt: features.updatedAt,
          sortKey: sql<string>`${sortKey}::text`,
        })
        .from(features)
        .where(
          and(
            eq(features.layerId, layerId),
            eq(features.status, PUBLISHED_STATUS),
            notStrategyRequest,
            cursor
              ? sql`(${sortKey}, ${features.id}) < (${cursor.sortKey}::bigint, ${cursor.id}::uuid)`
              : undefined
          )
        )
        // Stable tie-break on `id`: without it, two rows sharing one `updatedAt` could both
        // straddle a page boundary, and the keyset condition above would drop or repeat one.
        .orderBy(desc(sortKey), desc(features.id))
        // One extra row beyond the page size is how `hasMore`/`nextCursor` are known without a
        // second COUNT query.
        .limit(input.limit + 1);

      const hasMore = rows.length > input.limit;
      const page = hasMore ? rows.slice(0, input.limit) : rows;
      const last = page[page.length - 1];

      // `fromStage` is null for a stage outside the vocabulary (e.g. a value a
      // machine-ingress upsert wrote): shown, but offered no transition.
      const items = page.map((row) => {
        const fromStage = isInterventionLifecycleStage(row.stage) ? row.stage : null;
        return {
          ...row,
          fromStage,
          nextStages: fromStage ? [...INTERVENTION_LIFECYCLE_TRANSITIONS[fromStage]] : [],
        };
      });

      return {
        items,
        nextCursor: hasMore && last ? { sortKey: last.sortKey, id: last.id } : null,
      };
    }),

  /**
   * Advance one published intervention's lifecycle stage.
   *
   * The caller names the stage it saw (`fromStage`) as well as the one it wants:
   * an illegal pair is refused before any query (BAD_REQUEST), and the UPDATE is
   * conditional on the row still being at `fromStage` (optimistic concurrency),
   * so two moderators racing on one row produce one transition and one CONFLICT.
   * `features.status` is never touched -- it stays `published`, which is what
   * keeps the row on `geo.intervention_tiles`.
   */
  transitionLifecycleState: expertProcedure
    .input(
      z.object({
        interventionId: z.string().uuid(),
        fromStage: InterventionLifecycleStageSchema,
        toStage: InterventionLifecycleStageSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const allowed: readonly InterventionLifecycleStage[] =
        INTERVENTION_LIFECYCLE_TRANSITIONS[input.fromStage];
      if (!allowed.includes(input.toStage)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `An intervention cannot move from ${input.fromStage} to ${input.toStage}`,
        });
      }

      const layerId = await resolveInterventionsLayerId(ctx);
      const identity = and(
        eq(features.id, input.interventionId),
        eq(features.layerId, layerId)
      );

      const [updated] = await ctx.db
        .update(features)
        .set({
          properties: sql`jsonb_set(${features.properties}, '{lifecycleStage}', to_jsonb(${input.toStage}::text))`,
          updatedAt: new Date(),
        })
        .where(
          and(
            identity,
            eq(features.status, PUBLISHED_STATUS),
            notStrategyRequest,
            sql`${lifecycleStageExpression} = ${input.fromStage}`
          )
        )
        .returning({ id: features.id, stage: sql<string>`${lifecycleStageExpression}` });
      if (updated) return updated;

      // Zero rows: tell a missing row apart from one whose state moved on.
      const [existing] = await ctx.db
        .select({ id: features.id })
        .from(features)
        .where(identity)
        .limit(1);
      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Intervention not found" });
      }
      throw new TRPCError({
        code: "CONFLICT",
        message: "This intervention is no longer at the stage you saw. Your change was not applied.",
      });
    }),

  /**
   * Full Site-as-a-Post view: site geometry & metadata, rich multi-intervention dossier,
   * attached AI analysis sessions (turns attributed to users), and attached site plans.
   * Published sites are public; pending_review sites require a signed-in session.
   */
  getSitePost: publicProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const layerId = await resolveInterventionsLayerId(ctx);
      const [row] = await ctx.db
        .select({
          id: features.id,
          status: features.status,
          reviewNote: features.reviewNote,
          properties: features.properties,
          createdAt: features.createdAt,
          updatedAt: features.updatedAt,
          geojson: sql<string | null>`ST_AsGeoJSON(${features.geom})`,
          longitude: sql<number | null>`ST_X(ST_Centroid(${features.geom}))`,
          latitude: sql<number | null>`ST_Y(ST_Centroid(${features.geom}))`,
        })
        .from(features)
        .where(and(eq(features.id, input.id), eq(features.layerId, layerId)))
        .limit(1);

      if (!row) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Site not found" });
      }

      const viewerUserId = ctx.session?.user?.id ?? null;
      const viewerRole = (ctx.session?.user as { platformRole?: string } | undefined)?.platformRole;
      const props = (row.properties ?? {}) as Record<string, unknown>;
      const submittedByUserId =
        typeof props.submittedByUserId === "string" ? props.submittedByUserId : null;
      const hasPublicationConsent = props.publicationConsent === true || props.publicationConsent === "true";

      if (row.status !== PUBLISHED_STATUS && !viewerUserId && !hasPublicationConsent) {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Sign in to view this private site",
        });
      }

      const anonymized = !viewerUserId;

      // Resolve submitter display name (anonymized when signed out)
      let submitterName: string | null = null;
      if (submittedByUserId) {
        if (anonymized) {
          submitterName = "PlantGeo contributor";
        } else {
          const [u] = await ctx.db
            .select({ name: users.name })
            .from(users)
            .where(eq(users.id, submittedByUserId))
            .limit(1);
          submitterName = u?.name ?? null;
        }
      }

      // Attached AI analysis sessions + turns (treated as user-attributed research threads)
      const attachedConvs = await ctx.db
        .select({
          id: aiConversations.id,
          userId: aiConversations.userId,
          title: aiConversations.title,
          lat: aiConversations.lat,
          lon: aiConversations.lon,
          createdAt: aiConversations.createdAt,
          updatedAt: aiConversations.updatedAt,
          authorName: users.name,
        })
        .from(aiConversations)
        .leftJoin(users, eq(aiConversations.userId, users.id))
        .where(eq(aiConversations.siteFeatureId, row.id))
        .orderBy(desc(aiConversations.updatedAt))
        .limit(20);

      const convIds = attachedConvs.map((c) => c.id);
      const rawMessages =
        convIds.length > 0
          ? await ctx.db
              .select({
                id: aiMessages.id,
                conversationId: aiMessages.conversationId,
                role: aiMessages.role,
                content: aiMessages.content,
                structuredResponse: aiMessages.structuredResponse,
                createdAt: aiMessages.createdAt,
              })
              .from(aiMessages)
              .where(inArray(aiMessages.conversationId, convIds))
              .orderBy(asc(aiMessages.createdAt))
          : [];

      const messagesByConv = new Map<string, typeof rawMessages>();
      for (const m of rawMessages) {
        const list = messagesByConv.get(m.conversationId) ?? [];
        list.push(m);
        messagesByConv.set(m.conversationId, list);
      }

      const aiSessions = attachedConvs.map((c) => ({
        id: c.id,
        title: c.title,
        authorName: anonymized ? "PlantGeo contributor" : (c.authorName ?? "PlantGeo member"),
        userId: anonymized ? null : c.userId,
        lat: anonymized ? Math.round(c.lat * 100) / 100 : c.lat,
        lon: anonymized ? Math.round(c.lon * 100) / 100 : c.lon,
        createdAt: c.createdAt.toISOString(),
        turns: (messagesByConv.get(c.id) ?? []).map((m) => ({
          id: m.id,
          role: m.role as "user" | "assistant",
          content: m.content,
          structuredResponse: m.structuredResponse ?? null,
          createdAt: m.createdAt.toISOString(),
        })),
      }));

      // Attached site plans (browsable by poster & reviewers)
      const attachedPlans = await ctx.db
        .select({
          publicId: sitePlans.publicId,
          title: sitePlans.title,
          description: sitePlans.description,
          updatedAt: sitePlans.updatedAt,
          ownerName: users.name,
        })
        .from(sitePlans)
        .leftJoin(users, eq(sitePlans.ownerUserId, users.id))
        .where(eq(sitePlans.siteFeatureId, row.id))
        .orderBy(desc(sitePlans.updatedAt))
        .limit(20);

      const canEditDossier =
        Boolean(viewerUserId) &&
        (viewerUserId === submittedByUserId ||
          viewerRole === "admin" ||
          viewerRole === "expert");

      return {
        id: row.id,
        name: typeof props.name === "string" ? props.name : "Untitled site",
        description: typeof props.description === "string" ? props.description : null,
        type: typeof props.type === "string" ? props.type : null,
        kind: props.kind === "strategy_request" ? "strategy_request" : "intervention",
        status: row.status ?? PUBLISHED_STATUS,
        reviewNote: row.reviewNote,
        lifecycleStage:
          typeof props.lifecycleStage === "string" ? props.lifecycleStage : "proposed",
        createdAt: row.createdAt?.toISOString() ?? null,
        updatedAt: row.updatedAt?.toISOString() ?? null,
        longitude:
          row.longitude !== null && anonymized
            ? Math.round(row.longitude * 100) / 100
            : row.longitude,
        latitude:
          row.latitude !== null && anonymized
            ? Math.round(row.latitude * 100) / 100
            : row.latitude,
        geojson: row.geojson,
        anonymized,
        submittedByUserId: anonymized ? null : submittedByUserId,
        submitterName,
        dataDetails: anonymized ? omitDataUrl(readDataInterventionDetails(props.dataDetails)) : readDataInterventionDetails(props.dataDetails),
        dataOrigin: typeof props.dataOrigin === "string" ? props.dataOrigin : null,
        dossier: parseSiteDossier(props.dossier),
        canEditDossier,
        aiSessions,
        sitePlans: attachedPlans.map((p) => ({
          publicId: p.publicId,
          title: p.title,
          description: p.description,
          ownerName: anonymized ? "PlantGeo planner" : (p.ownerName ?? "Guest planner"),
          updatedAt: p.updatedAt.toISOString(),
        })),
      };
    }),

  /** Attach a user's AI conversation session to a site post so its turns appear as research comments. */
  attachConversationToSite: protectedProcedure
    .input(
      z.object({
        conversationId: z.string().uuid(),
        siteFeatureId: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const [updated] = await ctx.db
        .update(aiConversations)
        .set({ siteFeatureId: input.siteFeatureId, updatedAt: new Date() })
        .where(and(eq(aiConversations.id, input.conversationId), eq(aiConversations.userId, userId)))
        .returning({ id: aiConversations.id, siteFeatureId: aiConversations.siteFeatureId });
      if (!updated) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Conversation not found" });
      }
      return updated;
    }),

  /** Update a site's rich multi-intervention dossier (poster or expert/admin). */
  updateSiteDossier: protectedProcedure
    .input(
      z.object({
        siteFeatureId: z.string().uuid(),
        dossier: SiteDossierSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const layerId = await resolveInterventionsLayerId(ctx);
      const [existing] = await ctx.db
        .select({ id: features.id, properties: features.properties })
        .from(features)
        .where(and(eq(features.id, input.siteFeatureId), eq(features.layerId, layerId)))
        .limit(1);
      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Site not found" });
      }

      const props = (existing.properties ?? {}) as Record<string, unknown>;
      const submittedByUserId =
        typeof props.submittedByUserId === "string" ? props.submittedByUserId : null;
      const viewerRole = (ctx.session.user as { platformRole?: string } | undefined)?.platformRole;
      const allowed =
        ctx.session.user.id === submittedByUserId ||
        viewerRole === "admin" ||
        viewerRole === "expert";
      if (!allowed) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Not permitted to edit this site dossier" });
      }

      const nextProps = { ...props, dossier: input.dossier };
      await ctx.db
        .update(features)
        .set({ properties: nextProps, updatedAt: new Date() })
        .where(eq(features.id, existing.id));

      return { id: existing.id, dossier: input.dossier };
    }),
});
