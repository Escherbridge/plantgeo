import type { InterventionType } from '@/lib/environmental/intervention';
import type { DerivedSiteGeometry } from '@/lib/geo/site-geometry-derivation-contract';

export interface ConversationTurn {
  role: "user" | "assistant";
  content: string;
}

/**
 * Warehouse layers the agent may be given as observed context. Membership here
 * means "the platform can persist and date-stamp this", not "the agent may only
 * speak about this" — see `src/lib/server/AGENTS.md` §regional-intelligence.
 */
export const REGIONAL_EVIDENCE_SOURCES = [
  "drought",
  "streamflow",
  "weatherObservations",
  "fireDetections",
  "firePerimeters",
  "strategyRecommendations",
  "soilProperties",
  "mtbsPerimeters",
  "carbonPotential",
] as const;

export type RegionalEvidenceSource =
  (typeof REGIONAL_EVIDENCE_SOURCES)[number];

/** Governed tool surfaces; see services/AGENTS.md for their separate freshness contract. */
export const REGIONAL_TOOL_EVIDENCE_SOURCES = [
  "crop-cover", "land-context-boundaries",
  "burn-severity", "evacuation-zones", "fire-detections", "fire-perimeters",
  "interventions", "sensors", "soil-survey", "vegetation", "watersheds",
  "water-gauges", "weather-observations", "climate-field-air-temperature",
  "climate-field-dew-point", "climate-field-precipitation",
  "climate-field-relative-humidity", "climate-field-shortwave-radiation",
  "climate-field-soil-wetness-profile", "climate-field-soil-wetness-root-zone",
  "climate-field-soil-wetness-surface", "climate-field-wind-speed", "drought-areas",
  "soil-field-moisture", "soil-field-temperature", "soil-field-vpd",
  "soil-phh2o", "soil-soc", "soil-nitrogen", "soil-bdod", "soil-cec", "soil-ocd",
  "demand-heatmap", "strategy-recommendations", "fire-risk", "weather-forecast", "groundwater", "land-context",
  "strategy-knowledge",
] as const;

/** Tool surfaces retired on 2026-10-03 (herbaria); claim-valid only so saved reports citing them still parse. */
export const RETIRED_REGIONAL_TOOL_EVIDENCE_SOURCES = [
  "botanical-occurrences", "botanical-richness", "botanical-collection-effort", "gbif-occurrences",
] as const;

export const REGIONAL_CLAIM_EVIDENCE_SOURCES = [
  ...REGIONAL_EVIDENCE_SOURCES,
  ...REGIONAL_TOOL_EVIDENCE_SOURCES,
  ...RETIRED_REGIONAL_TOOL_EVIDENCE_SOURCES,
] as const;

export type RegionalClaimEvidenceSource =
  (typeof REGIONAL_CLAIM_EVIDENCE_SOURCES)[number];

/** Provenance label attached to every claim the agent renders. */
export const EVIDENCE_ORIGINS = [
  "warehouse",
  "web",
  "literature",
  "model_inference",
] as const;

export type EvidenceOrigin = (typeof EVIDENCE_ORIGINS)[number];

/** Literature tools bridged from agri-data-service; never measured surfaces. See `src/lib/server/services/AGENTS.md` §strategy-knowledge. */
export const STRATEGY_KNOWLEDGE_TOOLS = [
  "search_environmental_strategies",
  "get_environmental_strategies",
  "search_strategy_research_findings",
] as const;

/** The one evidenceSource a literature-origin claim carries. */
export const STRATEGY_KNOWLEDGE_EVIDENCE_SOURCE = "strategy-knowledge";

/** `evidence_domain` stamped on every strategy-knowledge payload, answered or refused. */
export const LITERATURE_EVIDENCE_DOMAIN = "literature_reference";

export function isStrategyKnowledgeTool(tool: string): boolean {
  return (STRATEGY_KNOWLEDGE_TOOLS as readonly string[]).includes(tool);
}

/** Effect directions a strategy-knowledge finding reports (strategy-knowledge `vocabulary.Direction`). */
export const LITERATURE_DIRECTIONS = [
  "increase",
  "decrease",
  "no_effect",
  "mixed",
  "conditional",
  "not_applicable",
] as const;

export type LiteratureDirection = (typeof LITERATURE_DIRECTIONS)[number];

/**
 * One cited literature record, written by the SERVER from this turn's answered strategy-knowledge
 * results, never by the model. See `src/lib/server/services/AGENTS.md` §literature-grounding.
 */
export interface LiteratureCitation {
  recordId: string;
  kind: "finding" | "strategy";
  title: string;
  /** Verbatim as the record reports it (e.g. "−65%"); findings only. */
  magnitude?: string;
  direction?: LiteratureDirection;
  conditions?: string;
  /** https only. */
  sourceUrl?: string;
}

/** Literature provenance fields shared by observations and recommendations. */
export interface LiteratureClaimFields {
  /** Model-supplied finding/strategy ids; kept only on a grounded literature claim. */
  literatureRecordIds?: string[];
  /** Server-resolved records behind `literatureRecordIds`. */
  literatureCitations?: LiteratureCitation[];
  /** Why a literature claim was downgraded to model_inference; server-written. */
  groundingNote?: string;
}

/** Maximum accepted age for a published source before it is rendered as stale. */
export const REGIONAL_EVIDENCE_MAX_AGE_MS: Record<
  RegionalEvidenceSource,
  number
> = {
  drought: 14 * 24 * 60 * 60 * 1_000,
  streamflow: 6 * 60 * 60 * 1_000,
  weatherObservations: 6 * 60 * 60 * 1_000,
  fireDetections: 48 * 60 * 60 * 1_000,
  firePerimeters: 14 * 24 * 60 * 60 * 1_000,
  strategyRecommendations: 30 * 24 * 60 * 60 * 1_000,
  soilProperties: 180 * 24 * 60 * 60 * 1_000,
  mtbsPerimeters: 400 * 24 * 60 * 60 * 1_000,
  carbonPotential: 30 * 24 * 60 * 60 * 1_000,
};

export type RegionalEvidenceFreshnessState =
  | "available"
  | "pending"
  | "stale"
  | "unavailable";

export function isRegionalEvidenceSource(
  value: string
): value is RegionalEvidenceSource {
  return (REGIONAL_EVIDENCE_SOURCES as readonly string[]).includes(value);
}

/** Returns a validated capture day only for the fire-perimeter snapshot source. */
export function regionalEvidenceSnapshotDay(
  source: RegionalEvidenceSource,
  value: string | undefined
): string | null {
  if (source !== "firePerimeters" || !value) return null;
  const match = /^snapshot_captured_(\d{4}-\d{2}-\d{2})$/.exec(value);
  if (!match) return null;
  const day = match[1];
  const timestamp = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === day
    ? day
    : null;
}

/** Returns a validated MTBS publication day without relabeling it as capture time. */
export function regionalEvidencePublicationDay(
  source: RegionalEvidenceSource,
  value: string | undefined
): string | null {
  if (source !== "mtbsPerimeters" || !value) return null;
  const match = /^publication_available_(\d{4}-\d{2}-\d{2})$/.exec(value);
  if (!match) return null;
  const day = match[1];
  const timestamp = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === day
    ? day
    : null;
}

/** Classifies observation times and source-specific release markers without inventing dates. */
export function regionalEvidenceFreshnessState(
  source: RegionalEvidenceSource,
  value: string | undefined,
  now = Date.now()
): RegionalEvidenceFreshnessState {
  if (!value || value === "unavailable") return "unavailable";
  if (value === "published_revision_required") return "pending";
  if (value === "static_release_untimed") {
    return source === "soilProperties" ? "available" : "unavailable";
  }

  const releaseDay = regionalEvidenceSnapshotDay(source, value) ?? regionalEvidencePublicationDay(source, value);
  const observedAt = Date.parse(releaseDay === null ? value : `${releaseDay}T00:00:00Z`);
  if (!Number.isFinite(observedAt) || observedAt > now) {
    return "unavailable";
  }
  return now - observedAt <= REGIONAL_EVIDENCE_MAX_AGE_MS[source]
    ? "available"
    : "stale";
}

export const INTERVENTION_STRATEGIES = [
  "keyline",
  "silvopasture",
  "reforestation",
  "biochar",
  "water_harvesting",
  "cover_cropping",
  "fuel_reduction",
  "riparian_buffer",
  "erosion_control",
  "managed_grazing",
  "other",
] as const;

export type InterventionStrategy = (typeof INTERVENTION_STRATEGIES)[number];

/** Professions the agent may direct a user toward before they act on advice. */
export const PROFESSIONAL_DISCIPLINES = [
  "agronomist",
  "hydrologist",
  "forester",
  "soil_scientist",
  "wildfire_mitigation_specialist",
  "extension_service",
  "conservation_district",
  "ecologist",
  "land_use_planner",
] as const;

export type ProfessionalDiscipline = (typeof PROFESSIONAL_DISCIPLINES)[number];

/**
 * Shown verbatim wherever agent output is rendered. Both halves are product
 * requirements, not stylistic copy: the output must identify itself as
 * AI-generated and must route the reader to a qualified human.
 */
export const AI_GENERATED_LABEL = "AI-generated";

export const AI_GENERATED_DISCLAIMER =
  "This analysis is AI-generated and may be incomplete or wrong. It is not professional advice. Confirm any remediation plan with a qualified local practitioner before acting on it.";

export interface WebSourceCitation {
  title: string;
  url: string;
}

export interface RemediationRecommendation extends LiteratureClaimFields {
  strategy: InterventionStrategy;
  title: string;
  rationale: string;
  timeframe: "immediate" | "short_term" | "long_term";
  confidence: "low" | "moderate" | "high";
  /** Disciplines to consult before this recommendation is acted on. */
  consultProfessionals: ProfessionalDiscipline[];
  evidenceOrigin: EvidenceOrigin;
  evidenceSource?: RegionalClaimEvidenceSource;
  evidenceReadIds?: string[];
}

/** Server-recorded evidence work; this contains no model reasoning text. */
export interface RegionalAnalysisEvidence {
  version: 1;
  stages: {
    id: string;
    label: string;
    status: "completed" | "partial" | "unavailable";
  }[];
  toolCalls: {
    id: string;
    stage: string;
    tool: string;
    source?: string;
    sources?: string[];
    selectedDate?: string;
    rangeStart?: string;
    rangeEnd?: string;
    timeScale?: string;
    zoom?: number;
    validDates?: string[];
    observedDates?: string[];
    servedDates?: string[];
    location?: { lat: number; lon: number };
    /** The day actually read when the requested day had no data: closest published day wins. */
    resolvedDay?: string;
    /** `resolvedDay` minus the requested day, in days (negative = earlier). 0 or absent = exact. */
    dayOffset?: number;
    /** Distance to the nearest cell when no cell covers the point; 0 or absent = covering cell. */
    cellDistanceKm?: number;
    /** A layer with no date axis (e.g. SSURGO): read at its current release, never by date. */
    staticLayer?: boolean;
    /**
     * `answered`/`answered_no_records` are a strategy-knowledge literature lookup: cited
     * literature, never a measurement. `answered_no_records` is a real answer with zero matching
     * records -- not a failure -- but unlike `answered` it must never unlock the literature
     * evidence origin (see `strategyKnowledgeAnswered`): a lookup that found nothing is not
     * grounds to cite "published strategy literature".
     */
    status: "observed" | "answered" | "answered_no_records" | "unavailable" | "refused" | "error" | "not_queried" | "governed_absence";
    summary?: string;
    reason?: string;
  }[];
  limitations: string[];
}

export interface RegionalIntelligenceResponse {
  /** Structural marker so no renderer can present this as a validated product. */
  aiGenerated: true;
  riskSummary: {
    level: "low" | "moderate" | "high" | "critical";
    headline: string;
    factors: string[];
    evidenceOrigin: EvidenceOrigin;
    evidenceSources: RegionalClaimEvidenceSource[];
    evidenceReadIds?: string[];
  };
  observations: ({
    statement: string;
    evidenceOrigin: EvidenceOrigin;
    evidenceSource?: RegionalClaimEvidenceSource;
    evidenceReadIds?: string[];
  } & LiteratureClaimFields)[];
  remediation: RemediationRecommendation[];
  professionalConsultation: string;
  webSources: WebSourceCitation[];
  dataFreshness: Record<string, string>;
  analysisEvidence?: RegionalAnalysisEvidence;
  suggestedGeometry?: DerivedSiteGeometry;
  suggestedInterventionType?: InterventionType;
}
