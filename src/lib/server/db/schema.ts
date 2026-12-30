import {
  pgTable,
  pgSchema,
  uuid,
  varchar,
  text,
  boolean,
  integer,
  bigint,
  jsonb,
  timestamp,
  doublePrecision,
  primaryKey,
  customType,
  unique,
  uniqueIndex,
  index,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export * from "./schema/land-context";

export const geoSchema = pgSchema("geo");
export const trackingSchema = pgSchema("tracking");
// No `agri` schema is declared here, deliberately. That schema is owned end to end by the
// agri-data-service's Alembic tree (see services/agri-data-service/db/AGENTS.md); a `pgSchema("agri")`
// with tables hanging off it is exactly what lets a Drizzle migration emit DDL against someone
// else's schema. Read agri.* through raw `sql` in a router instead -- the Next app's pool reaches
// the same database. 2026-08-14: an `agri.job_schedules` table was modelled here and created by
// drizzle/0026; both are deleted, and the job runner reads agri.job_definition/agri.job_run.

// Database triggers maintain spatial columns from validated application data.
const spatialGeometry = customType<{ data: string; driverData: string }>({
  dataType: () => "geometry(GEOMETRY,4326)",
});

const spatialPoint = customType<{ data: string; driverData: string }>({
  dataType: () => "geometry(POINT,4326)",
});

const spatialPolygon = customType<{ data: string; driverData: string }>({
  dataType: () => "geometry(POLYGON,4326)",
});

const spatialGeographyPoint = customType<{ data: string; driverData: string }>({
  dataType: () => "geography(POINT,4326)",
});

// ============================================
// Auth Tables (public schema)
// ============================================

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name"),
  email: text("email").unique().notNull(),
  emailVerified: timestamp("email_verified", { withTimezone: true }),
  image: text("image"),
  passwordHash: text("password_hash"),
  platformRole: varchar("platform_role", { length: 20 }).default("contributor"),
  verified: boolean("verified").default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  // No .references() here: teams is declared after users in this file, and a
  // forward reference would create a circular initializer between the two tables.
  activeTeamId: uuid("active_team_id"),
});

export const sessions = pgTable("sessions", {
  sessionToken: text("session_token").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { withTimezone: true }).notNull(),
});

export const accounts = pgTable("accounts", {
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  provider: text("provider").notNull(),
  providerAccountId: text("provider_account_id").notNull(),
  refresh_token: text("refresh_token"),
  access_token: text("access_token"),
  expires_at: integer("expires_at"),
  token_type: text("token_type"),
  scope: text("scope"),
  id_token: text("id_token"),
  session_state: text("session_state"),
}, (account) => ({
  pk: primaryKey({ columns: [account.provider, account.providerAccountId] }),
}));

export const verificationTokens = pgTable("verification_tokens", {
  identifier: text("identifier").notNull(),
  token: text("token").notNull(),
  expires: timestamp("expires", { withTimezone: true }).notNull(),
}, (vt) => ({
  pk: primaryKey({ columns: [vt.identifier, vt.token] }),
}));

// ============================================
// Teams Tables (public schema)
// ============================================

export const teams = pgTable("teams", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  // Plain unique constraint; app code always lowercases the slug before
  // insert/update, so this stays case-insensitive-safe without a functional index.
  slug: varchar("slug", { length: 100 }).unique(),
  description: text("description"),
  orgType: varchar("org_type", { length: 50 }),
  specialties: jsonb("specialties").$type<string[]>(),
  website: text("website"),
  serviceArea: jsonb("service_area").$type<Record<string, unknown>>(),
  isVerified: boolean("is_verified").default(false),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const teamMembers = pgTable("team_members", {
  teamId: uuid("team_id")
    .notNull()
    .references(() => teams.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  teamRole: varchar("team_role", { length: 20 }).default("member"),
  joinedAt: timestamp("joined_at", { withTimezone: true }).defaultNow(),
}, (tm) => ({
  pk: primaryKey({ columns: [tm.teamId, tm.userId] }),
}));

// ============================================
// API Keys Table (public schema)
// ============================================

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    keyHash: text("key_hash").notNull(),
    userId: uuid("user_id").references(() => users.id),
    teamId: uuid("team_id").references(() => teams.id),
    name: text("name"),
    permissions: jsonb("permissions").default([]),
    rateLimit: integer("rate_limit").default(1000),
    lastUsed: timestamp("last_used", { withTimezone: true }),
  },
  (table) => [uniqueIndex("api_keys_key_hash_unique").on(table.keyHash)]
);

// ============================================
// Geo Schema
// ============================================

export const layers = geoSchema.table("layers", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 100 }).notNull().unique(),
  type: varchar("type", { length: 50 }).notNull().default("vector"),
  description: text("description"),
  style: jsonb("style").default({}),
  isPublic: boolean("is_public").default(false),
  minZoom: integer("min_zoom").default(0),
  maxZoom: integer("max_zoom").default(22),
  teamId: uuid("team_id").references(() => teams.id),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
});

/** Type-2 conformed geometry dimension: one row per version of a place. See `src/lib/server/db/AGENTS.md` §geometry-dimension. */
export const geometry = geoSchema.table(
  "geometry",
  {
    geometryId: uuid("geometry_id").defaultRandom().primaryKey(),
    naturalKey: varchar("natural_key", { length: 255 }).notNull(),
    versionValidFrom: timestamp("version_valid_from", {
      withTimezone: true,
    }).notNull(),
    versionValidTo: timestamp("version_valid_to", { withTimezone: true }),
    geomKind: varchar("geom_kind", { length: 16 }).notNull(),
    geom: spatialGeometry("geom").notNull(),
    centroid: spatialPoint("centroid").notNull(),
    gridName: varchar("grid_name", { length: 100 }),
    cellKey: varchar("cell_key", { length: 180 }),
    resolutionMeters: integer("resolution_m"),
    producer: varchar("producer", { length: 100 }).notNull(),
    // No .references() here: a self-reference would create a circular initializer,
    // the same reason users.activeTeamId is a bare uuid. The FK is in the migration,
    // and it is DEFERRABLE; closing a version has exactly one legal statement order.
    supersededBy: uuid("superseded_by"),
    lastConfirmedAt: timestamp("last_confirmed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("uq_geometry_version").on(table.naturalKey, table.versionValidFrom),
    uniqueIndex("uq_geometry_current")
      .on(table.naturalKey)
      .where(sql`${table.versionValidTo} IS NULL`),
    uniqueIndex("uq_geometry_grid_cell")
      .on(table.gridName, table.cellKey)
      .where(sql`${table.versionValidTo} IS NULL`),
    index("ix_geometry_kind").on(table.geomKind, table.producer),
    index("ix_geometry_asof").on(
      table.naturalKey,
      sql`${table.versionValidFrom} DESC`
    ),
  ]
);

export const features = geoSchema.table(
  "features",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    layerId: uuid("layer_id")
      .notNull()
      .references(() => layers.id, { onDelete: "cascade" }),
    geom: spatialGeometry("geom"),
    properties: jsonb("properties").notNull().default({}),
    status: varchar("status", { length: 20 }).default("published"),
    reviewNote: text("review_note"),
    // Current version of this place, repointed whenever a version closes.
    geometryId: uuid("geometry_id").references(() => geometry.geometryId, {
      onDelete: "restrict",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
    // When this platform could have known the feature -- the ML leakage boundary, distinct from
    // observed_at (when it happened) and createdAt (last touched, never first seen). Nullable:
    // existing rows have no known publication date and none may be fabricated. See
    // src/lib/server/db/AGENTS.md §geometry-dimension.
    dataAvailableAt: timestamp("data_available_at", { withTimezone: true }),
  },
  (table) => [
    // Single-column to match production. The LIST-partition swap makes this
    // primaryKey({ columns: [table.id, table.layerId] }) -- PostgreSQL requires the partition key in
    // every unique index -- and that edit MUST land in the same commit as the swap, never before it.
    // See docs/pending-migrations/0033-features-partitioning.md and conductor/RUNBOOK.md §0.14.
    uniqueIndex("features_layer_external_id_unique")
      .on(table.layerId, sql`(${table.properties} ->> 'id')`)
      .where(sql`${table.properties} ? 'id'`),
    index("ix_features_geometry_id").on(table.geometryId),
    // "What landed in this layer, and when" for /ops/backfill; see drizzle/0022 for why the two
    // write-time columns get an index each rather than one composite.
    index("idx_features_layer_created_at").on(table.layerId, table.createdAt),
    index("idx_features_layer_updated_at").on(table.layerId, table.updatedAt),
  ]
);

// ============================================
// Feature Social Graph (geo schema)
// Likes and flat comments keyed on `geo.features.id`. See
// `src/lib/server/db/AGENTS.md` §feature-social.
// ============================================

/** One row per (feature, user) like; absence is "not liked". The count is always derived. */
export const featureLikes = geoSchema.table(
  "feature_likes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    featureId: uuid("feature_id")
      .notNull()
      .references(() => features.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("uq_feature_likes_feature_user").on(table.featureId, table.userId),
    index("ix_feature_likes_feature").on(table.featureId),
  ]
);

/** One flat, author-attributed comment. Soft-deleted so author-or-moderator removal keeps an audit trail. */
export const featureComments = geoSchema.table(
  "feature_comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    featureId: uuid("feature_id")
      .notNull()
      .references(() => features.id, { onDelete: "cascade" }),
    authorUserId: uuid("author_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // ON DELETE SET NULL, not cascade: erasing the moderator's account must not
    // erase the record that the comment was removed.
    deletedByUserId: uuid("deleted_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    index("ix_feature_comments_feature_created")
      .on(table.featureId, table.createdAt)
      .where(sql`${table.deletedAt} IS NULL`),
  ]
);

// ============================================
// Tracking Schema
// ============================================

export const assets = trackingSchema.table("assets", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 100 }).notNull(),
  type: varchar("type", { length: 50 }).default("vehicle"),
  status: varchar("status", { length: 20 }).default("offline"),
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const positions = trackingSchema.table(
  "positions",
  {
    time: timestamp("time", { withTimezone: true }).notNull(),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    geom: spatialGeographyPoint("geom"),
    heading: doublePrecision("heading"),
    speed: doublePrecision("speed"),
    altitude: doublePrecision("altitude"),
    metadata: jsonb("metadata").default({}),
  },
  (table) => [
    uniqueIndex("positions_asset_time_unique").on(table.assetId, table.time),
  ]
);

export const geofences = trackingSchema.table("geofences", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 100 }).notNull(),
  geometry: jsonb("geometry").notNull().default({}),
  alertOnEnter: boolean("alert_on_enter").default(true),
  alertOnExit: boolean("alert_on_exit").default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const alerts = trackingSchema.table("alerts", {
  id: uuid("id").defaultRandom().primaryKey(),
  assetId: uuid("asset_id"),
  geofenceId: uuid("geofence_id"),
  type: varchar("type", { length: 50 }).notNull(),
  message: text("message").notNull(),
  acknowledged: boolean("acknowledged").default(false),
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

// ============================================
// Community Strategy Requests (public schema)
// ============================================

// `strategy_requests` and `priority_zones` were dropped by
// `drizzle/0004_public_strategy_requests.sql` (track `public_strategy_requests_20260913`,
// Phase 3). A strategy request is now a published `geo.features` row carrying
// `properties.kind = 'request'`, written by `interventions.submitRequest` -- on the map, readable
// by everyone, and commentable/likeable through the same feature-social backend an intervention
// uses. The DBSCAN `priority_zones` rollup went with its only data source and is not rebuilt.

/**
 * A no-toggle-off "support" vote on a public strategy request.
 *
 * Phase 1 (OQ-C) deliberately kept this SEPARATE from `geo.feature_likes`: a like is a per-user
 * toggle whose count is always `count(*)`, a vote is a one-way signal. The foreign key moved from
 * the dropped `strategy_requests.id` to `geo.features.id` so the vote follows the request to its
 * new home.
 *
 * DORMANT as of Phase 3: `community.voteOnRequest`, its only writer, was deleted with the rest of
 * the retired private path and no replacement procedure is wired yet. The table is kept, empty,
 * because the product decision is that votes survive as a concept -- not because anything reads it
 * today. Wiring it is a future track's work.
 */
export const requestVotes = pgTable("request_votes", {
  featureId: uuid("feature_id").notNull().references(() => features.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
}, (rv) => ({
  pk: primaryKey({ columns: [rv.featureId, rv.userId] }),
}));

// ============================================
// Raster Publication Catalog (geo schema)
// ============================================

/**
 * One published first-party raster archive. Append-only: superseding a release stamps
 * `supersededAt` and inserts a new row. See `src/lib/server/db/AGENTS.md` §raster-release.
 */
export const rasterRelease = geoSchema.table(
  "raster_release",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    collection: text("collection").notNull(),
    property: text("property").notNull(),
    depth: text("depth").notNull(),
    statistic: text("statistic").notNull(),
    sourceName: text("source_name").notNull(),
    sourceRelease: text("source_release").notNull(),
    sourceUrl: text("source_url").notNull(),
    licenseName: text("license_name").notNull(),
    attribution: text("attribution").notNull(),
    unit: text("unit").notNull(),
    /** Divide a stored pixel by this to get `unit`; the raster holds pH*10, not pH. */
    scaleDivisor: integer("scale_divisor").notNull(),
    nodataValue: doublePrecision("nodata_value"),
    valueMin: doublePrecision("value_min"),
    valueMax: doublePrecision("value_max"),
    /** The exact ramp the tiles were painted with: `[{ value, color }]` in `unit`. */
    colorRamp: jsonb("color_ramp").notNull(),
    objectKey: text("object_key").notNull(),
    archiveFormat: text("archive_format").notNull(),
    checksumSha256: text("checksum_sha256").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    minZoom: integer("min_zoom").notNull(),
    maxZoom: integer("max_zoom").notNull(),
    bounds: spatialPolygon("bounds").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("ux_raster_release_live")
      .on(
        table.collection,
        table.property,
        table.depth,
        table.statistic,
        table.archiveFormat
      )
      .where(sql`${table.supersededAt} IS NULL`),
    index("ix_raster_release_live_collection")
      .on(table.collection, table.property)
      .where(sql`${table.supersededAt} IS NULL`),
  ]
);

// ============================================
// Environmental Alert System (public schema)
// ============================================

export const watchedLocations = pgTable("watched_locations", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  lat: doublePrecision("lat").notNull(),
  lon: doublePrecision("lon").notNull(),
  radiusKm: integer("radius_km").default(50),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const alertSubscriptions = pgTable("alert_subscriptions", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  watchedLocationId: uuid("watched_location_id").references(() => watchedLocations.id, { onDelete: "cascade" }),
  alertType: varchar("alert_type", { length: 50 }).notNull(), // 'fire_proximity'|'drought_escalation'|'streamflow_critical'|'priority_zone_created'
  threshold: jsonb("threshold"), // type-specific threshold config
  emailEnabled: boolean("email_enabled").default(true),
  inAppEnabled: boolean("in_app_enabled").default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const environmentalAlerts = pgTable("environmental_alerts", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  dedupeKey: varchar("dedupe_key", { length: 160 }).unique(),
  alertType: varchar("alert_type", { length: 50 }).notNull(),
  severity: varchar("severity", { length: 20 }).notNull(), // 'info'|'warning'|'critical'
  title: text("title").notNull(),
  body: text("body"),
  metadata: jsonb("metadata"), // extra data like location, fire name, watchedLocationId, etc.
  isRead: boolean("is_read").default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

// ============================================
// AI Regional Intelligence (public schema)
// ============================================

export const aiConversations = pgTable("ai_conversations", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  // 12 was sized for a real precision-12 geohash, but the producer stores a COORDINATE PAIR
  // (`regional-context.ts` -> `${lat.toFixed(2)}_${lon.toFixed(2)}`), which is 13 characters for any
  // 3-digit longitude and 14 with a negative latitude too. Every location in the Americas therefore
  // failed the insert with "value too long for type character varying(12)", which the route caught
  // and returned as 503 "Could not start the conversation" -- so this feature had never worked
  // outside Europe/Africa. 24 fits the widest pair (-45.67_-123.45) with room to spare.
  geohash: varchar("geohash", { length: 24 }).notNull(),
  lat: doublePrecision("lat").notNull(),
  lon: doublePrecision("lon").notNull(),
  siteFeatureId: uuid("site_feature_id").references(() => features.id, { onDelete: "set null" }),
  title: varchar("title", { length: 255 }).notNull().default("New Analysis"),
  messageCount: integer("message_count").default(0).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const aiMessages = pgTable("ai_messages", {
  id: uuid("id").defaultRandom().primaryKey(),
  conversationId: uuid("conversation_id")
    .notNull()
    .references(() => aiConversations.id, { onDelete: "cascade" }),
  role: varchar("role", { length: 10 }).notNull(),
  content: text("content").notNull(),
  structuredResponse: jsonb("structured_response"),
  tokenCount: integer("token_count"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Private helpfulness feedback; never a validated ecological outcome score. */
export const aiMessageFeedback = pgTable("ai_message_feedback", {
  messageId: uuid("message_id").notNull().references(() => aiMessages.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  rating: varchar("rating", { length: 16 }).$type<"helpful" | "not_helpful">().notNull(),
  reason: varchar("reason", { length: 1000 }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.messageId, table.userId] }),
  index("ai_message_feedback_user_idx").on(table.userId),
  check("ai_message_feedback_rating_check", sql`${table.rating} IN ('helpful', 'not_helpful')`),
]);

// ============================================
// Historical Data Service (geo schema) -- retired
// ============================================
// `geo.historical_fire_data`, `geo.historical_water_drought`, and `geo.historical_vegetation`
// had their Drizzle declarations removed here -- zero readers/writers left in src/, table rows
// still exist in Postgres pending a wave-D drop migration. Their last reader was the
// ingest.validation StreamDefinition scan (agri-data-service), which had already lost these
// three tables' StreamDefinitions on 2026-08-15 and has since been deleted itself. See
// conductor/tracks/environmental_postgres_retirement_20260904/.

// ============================================
// Agent Knowledge Bases (public schema)
// ============================================

export const agriculturalSolutions = pgTable("agricultural_solutions", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 100 }).notNull().unique(), // e.g., 'Hydroponics', 'Silvopasture'
  description: text("description"),
  suitability_rules: jsonb("suitability_rules").default({}), // Rules matching environment to this solution
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const openPlantData = pgTable("open_plant_data", {
  id: uuid("id").defaultRandom().primaryKey(),
  scientific_name: varchar("scientific_name", { length: 200 }).notNull(),
  common_name: varchar("common_name", { length: 200 }),
  solution_id: uuid("solution_id").references(() => agriculturalSolutions.id),
  climate_requirements: jsonb("climate_requirements").default({}),
  water_requirements: jsonb("water_requirements").default({}),
  soil_requirements: jsonb("soil_requirements").default({}),
  metadata: jsonb("metadata").default({}), // Sourced from USDA etc.
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export const openToolingData = pgTable("open_tooling_data", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 200 }).notNull(),
  solution_id: uuid("solution_id").references(() => agriculturalSolutions.id),
  category: varchar("category", { length: 100 }), // e.g., 'Irrigation', 'Structures'
  specifications: jsonb("specifications").default({}),
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

// ============================================
// Organization Credential Lifecycle & Invitations (public schema)
// "Organizations" are the existing teams/team_members tables above; these
// tables add credential-lifecycle (verification/reset tokens) and
// team invitation/join-link flows on top of them.
// ============================================

export const emailVerificationTokens = pgTable(
  "email_verification_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    uniqueIndex("email_verification_tokens_token_hash_unique").on(t.tokenHash),
    index("email_verification_tokens_user_idx").on(t.userId),
  ]
);

export const passwordResetTokens = pgTable(
  "password_reset_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    uniqueIndex("password_reset_tokens_token_hash_unique").on(t.tokenHash),
    index("password_reset_tokens_user_idx").on(t.userId),
  ]
);

export const teamInvitations = pgTable(
  "team_invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    email: text("email").notNull(), // always stored lowercase by app code
    teamRole: varchar("team_role", { length: 20 }).notNull().default("member"),
    tokenHash: text("token_hash").notNull(),
    invitedBy: uuid("invited_by").references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: uuid("accepted_by").references(() => users.id),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    uniqueIndex("team_invitations_token_hash_unique").on(t.tokenHash),
    index("team_invitations_team_email_idx").on(t.teamId, t.email),
    index("team_invitations_email_idx").on(t.email),
  ]
);

export const teamJoinLinks = pgTable(
  "team_join_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    teamRole: varchar("team_role", { length: 20 }).notNull().default("viewer"),
    allowedEmailDomain: text("allowed_email_domain"),
    maxUses: integer("max_uses"),
    useCount: integer("use_count").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    uniqueIndex("team_join_links_code_hash_unique").on(t.codeHash),
    index("team_join_links_team_idx").on(t.teamId),
  ]
);

// ============================================
// Site plans and affiliate applications
// Additive planning records. Geometry stays on site_plans and is not written
// into geo.features. Guest edit tokens are stored only as SHA-256 hashes.
// ============================================

export type SitePlanBbox = {
  west: number;
  south: number;
  east: number;
  north: number;
};

export const sitePlans = pgTable(
  "site_plans",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    publicId: text("public_id").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    isSample: boolean("is_sample").notNull().default(false),
    sampleLabel: text("sample_label"),
    bbox: jsonb("bbox").$type<SitePlanBbox>().notNull(),
    viewport: jsonb("viewport").$type<Record<string, unknown>>(),
    geometry: jsonb("geometry").$type<Record<string, unknown>>(),
    siteFeatureId: uuid("site_feature_id").references(() => features.id, { onDelete: "set null" }),
    dossier: jsonb("dossier").$type<Record<string, unknown>>(),
    refCode: text("ref_code"),
    ownerUserId: uuid("owner_user_id").references(() => users.id),
    guestTokenHash: text("guest_token_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("site_plans_public_id_unique").on(table.publicId),
    unique("site_plans_guest_token_hash_unique").on(table.guestTokenHash),
    index("site_plans_ref_code_idx").on(table.refCode),
    index("site_plans_site_feature_idx").on(table.siteFeatureId),
    uniqueIndex("site_plans_one_sample")
      .on(sql`(true)`)
      .where(sql`${table.isSample} = true`),
  ]
);

export const sitePlanItems = pgTable(
  "site_plan_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    planId: uuid("plan_id")
      .notNull()
      .references(() => sitePlans.id, { onDelete: "cascade" }),
    aevaniProductId: text("aevani_product_id").notNull(),
    catalogSlug: text("catalog_slug"),
    title: text("title").notNull(),
    quantity: integer("quantity").notNull().default(1),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("site_plan_items_plan_product_unique").on(table.planId, table.aevaniProductId),
    check("site_plan_items_quantity_positive", sql`${table.quantity} >= 1`),
  ]
);

export const affiliateApplications = pgTable(
  "affiliate_applications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    organization: text("organization"),
    role: text("role"),
    website: text("website"),
    message: text("message"),
    status: text("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("affiliate_applications_email_idx").on(table.email),
    index("affiliate_applications_created_idx").on(table.createdAt),
  ]
);

/**
 * Issued when an admin approves an application. One active code per email.
 * No rate, payout, or payout date: a referral share has not been set.
 */
export const affiliates = pgTable(
  "affiliates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => affiliateApplications.id),
    email: text("email").notNull(),
    name: text("name").notNull(),
    organization: text("organization"),
    code: text("code").notNull(),
    status: text("status").notNull().default("active"),
    userId: uuid("user_id").references(() => users.id),
    approvedBy: uuid("approved_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("affiliates_application_id_unique").on(table.applicationId),
    unique("affiliates_code_unique").on(table.code),
    check(
      "affiliates_code_shape",
      sql`${table.code} ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$'`
    ),
    check("affiliates_status_known", sql`${table.status} IN ('active', 'inactive')`),
    uniqueIndex("affiliates_active_email_unique")
      .on(table.email)
      .where(sql`${table.status} = 'active'`),
  ]
);
