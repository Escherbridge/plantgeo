import { z } from "zod";

export const MONITORING_PACKAGES = [
  {
    id: "site_foundation",
    label: "Site Foundation (Starter)",
    bestFor: "Backyard beds, tunnels, small homesteads",
    deliverables:
      "3D terrain & slope contours, seasonal sun-angle shading, frost-pocket & windbreak modeling, hose/pipe reach, bill-of-materials.",
  },
  {
    id: "regen_canopy_soil_watch",
    label: "Regen Canopy & Soil Watch",
    bestFor: "Market gardens, orchards, rotational grazing",
    deliverables:
      "Multi-spectral NDVI & live-root duration, bare-soil & cover-crop verification, microclimate history, paddock & alley-cropping timelines.",
  },
  {
    id: "closed_loop_telemetry",
    label: "Closed-Loop Telemetry",
    bestFor: "Hydroponic, aquaponic, & irrigated tunnel growers",
    deliverables:
      "Water-quality & root-zone sensor logs (EC, pH, dissolved oxygen, water temp, biofilter cycling alerts) paired with spatial tunnel layouts.",
  },
  {
    id: "verified_stewardship_dmrv",
    label: "Verified Stewardship (dMRV)",
    bestFor: "Commercial agroforestry, silvopasture, co-ops",
    deliverables:
      "Stratified soil-carbon sampling plans, perennial canopy & biomass tracking, biodiversity corridors, exportable audit reports.",
  },
] as const;

export type MonitoringPackageId = (typeof MONITORING_PACKAGES)[number]["id"];

export const MONITORING_PACKAGE_IDS = [
  "site_foundation",
  "regen_canopy_soil_watch",
  "closed_loop_telemetry",
  "verified_stewardship_dmrv",
] as const;

export const SiteDossierSchema = z.object({
  interventionTypes: z.array(z.string().trim().min(1).max(64)).max(16).default([]),
  researchNotes: z.string().max(4000).default(""),
  decisions: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  limitations: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  expectedOutcomes: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  dataToCollect: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  monitoringPackage: z.enum(MONITORING_PACKAGE_IDS).nullable().optional(),
});

export type SiteDossier = z.infer<typeof SiteDossierSchema>;

export const EMPTY_SITE_DOSSIER: SiteDossier = {
  interventionTypes: [],
  researchNotes: "",
  decisions: [],
  limitations: [],
  expectedOutcomes: [],
  dataToCollect: [],
  monitoringPackage: null,
};

export function parseSiteDossier(raw: unknown): SiteDossier {
  const parsed = SiteDossierSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  return { ...EMPTY_SITE_DOSSIER };
}
