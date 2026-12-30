"use client";

import {
  Check,
  CheckCircle2,
  ClipboardList,
  Compass,
  FileText,
  Layers,
  Lock,
  MapPin,
  Plus,
  Share2,
  Sparkles,
  Wrench,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { DataInterventionSummary } from "@/components/intervention/DataInterventionSummary";
import { InterventionCommentThread } from "@/components/intervention/InterventionCommentThread";
import { InterventionLikeButton } from "@/components/intervention/InterventionLikeButton";
import { RegionalIntelligenceReport } from "@/components/panels/RegionalIntelligenceReport";
import {
  EditorialActionLink,
  EditorialContainer,
  EditorialNotice,
  EditorialSection,
  EditorialTag,
  editorialFocusRing,
  editorialFocusRingInverse,
} from "@/components/ui/editorial";
import { buildMapFocusHref } from "@/lib/map/focus-params";
import type { RegionalIntelligenceResponse } from "@/lib/regional-intelligence";
import {
  MONITORING_PACKAGES,
  type MonitoringPackageId,
  type SiteDossier,
} from "@/lib/site-dossier";
import { trpc } from "@/lib/trpc/client";
import { cn } from "@/lib/utils";

const INTERVENTION_OPTIONS = [
  "reforestation",
  "silvopasture",
  "agroforestry",
  "keyline",
  "water_harvesting",
  "biochar",
  "cover_cropping",
  "hydroponics",
  "aquaponics",
  "soil_monitoring",
  "fire_buffer",
] as const;

function parseLines(raw: string): string[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function geometrySummary(geojson: string | null): string {
  if (!geojson) return "Point / coordinates only";
  try {
    const parsed = JSON.parse(geojson) as { type?: string; coordinates?: unknown };
    return parsed.type ? `${parsed.type} geometry recorded` : "Geometry recorded";
  } catch {
    return "Geometry recorded";
  }
}

export function SitePostView({ siteId }: { siteId: string }) {
  const utils = trpc.useUtils();
  const query = trpc.interventions.getSitePost.useQuery({ id: siteId }, { retry: false });
  const updateDossier = trpc.interventions.updateSiteDossier.useMutation({
    onSuccess: () => {
      void utils.interventions.getSitePost.invalidate({ id: siteId });
      setEditingDossier(false);
    },
  });

  const [editingDossier, setEditingDossier] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);
  const [draftTypes, setDraftTypes] = useState<string[]>([]);
  const [draftResearch, setDraftResearch] = useState("");
  const [draftDecisions, setDraftDecisions] = useState("");
  const [draftLimitations, setDraftLimitations] = useState("");
  const [draftOutcomes, setDraftOutcomes] = useState("");
  const [draftDataToCollect, setDraftDataToCollect] = useState("");
  const [draftPackage, setDraftPackage] = useState<MonitoringPackageId | "">("");

  if (query.isPending) {
    return (
      <EditorialContainer>
        <div className="py-roomy font-editorial-label text-label text-ink-muted uppercase">
          Loading site post…
        </div>
      </EditorialContainer>
    );
  }

  if (query.error || !query.data) {
    return (
      <EditorialContainer>
        <div className="py-roomy">
          <EditorialNotice tone="signal" title="Site unavailable" role="alert">
            <p>{query.error?.message ?? "This site could not be loaded."}</p>
          </EditorialNotice>
          <div className="mt-comfortable">
            <EditorialActionLink href="/feed" tone="outline">
              Back to Feed
            </EditorialActionLink>
          </div>
        </div>
      </EditorialContainer>
    );
  }

  const site = query.data;
  const mapHref = buildMapFocusHref(site.longitude, site.latitude, 13, site.id);
  const planHref = `/plan/new?siteId=${encodeURIComponent(site.id)}&siteName=${encodeURIComponent(site.name)}`;
  const allTypes = Array.from(
    new Set([site.type, ...site.dossier.interventionTypes].filter((t): t is string => Boolean(t)))
  );
  const activePackage = MONITORING_PACKAGES.find((p) => p.id === site.dossier.monitoringPackage);

  function openEditor() {
    setDraftTypes(site.dossier.interventionTypes);
    setDraftResearch(site.dossier.researchNotes);
    setDraftDecisions(site.dossier.decisions.join("\n"));
    setDraftLimitations(site.dossier.limitations.join("\n"));
    setDraftOutcomes(site.dossier.expectedOutcomes.join("\n"));
    setDraftDataToCollect(site.dossier.dataToCollect.join("\n"));
    setDraftPackage(site.dossier.monitoringPackage ?? "");
    setEditingDossier(true);
  }

  function toggleType(t: string) {
    setDraftTypes((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  }

  function handleSaveDossier(e: React.FormEvent) {
    e.preventDefault();
    const dossier: SiteDossier = {
      interventionTypes: draftTypes,
      researchNotes: draftResearch.trim(),
      decisions: parseLines(draftDecisions),
      limitations: parseLines(draftLimitations),
      expectedOutcomes: parseLines(draftOutcomes),
      dataToCollect: parseLines(draftDataToCollect),
      monitoringPackage: draftPackage || null,
    };
    updateDossier.mutate({ siteFeatureId: site.id, dossier });
  }

  return (
    <EditorialContainer>
      {/* Header */}
      <header className="border-b border-rule pb-comfortable pt-roomy">
        <div className="flex flex-wrap items-center gap-2">
          <EditorialTag>
            {site.status === "published" ? "Published site" : "Awaiting review"}
          </EditorialTag>
          {allTypes.map((t) => (
            <span
              key={t}
              className="rounded border border-rule-faint px-2 py-0.5 font-editorial-label text-[11px] text-ink-muted uppercase"
            >
              {t.replace(/_/g, " ")}
            </span>
          ))}
        </div>

        <h1 className="mt-snug font-editorial-display text-3xl font-extrabold text-ink">
          {site.name}
        </h1>

        <div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-ink-muted">
          {site.submitterName && <span>Posted by {site.submitterName}</span>}
          {site.createdAt && (
            <span>{new Date(site.createdAt).toLocaleDateString()}</span>
          )}
          {site.latitude !== null && site.longitude !== null && (
            <span className="inline-flex items-center gap-1 font-mono">
              <MapPin className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              {site.latitude.toFixed(4)}°, {site.longitude.toFixed(4)}°
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <Layers className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            {geometrySummary(site.geojson)}
          </span>
        </div>

        {site.description && (
          <p className="mt-comfortable max-w-measure font-editorial-text text-body text-ink">
            {site.description}
          </p>
        )}

        <DataInterventionSummary
          type={site.type}
          dataDetails={site.dataDetails}
          dataOrigin={site.dataOrigin}
        />

        {site.reviewNote && (
          <div className="mt-comfortable rounded border border-accent/40 bg-accent/10 px-3.5 py-2.5 text-sm text-ink">
            <span className="font-semibold">Reviewer note: </span>
            {site.reviewNote}
          </div>
        )}

        <div className="mt-comfortable flex flex-wrap items-center gap-3">
          {mapHref && (
            <EditorialActionLink href={mapHref} tone="solid">
              <Compass className="mr-1.5 inline h-4 w-4" aria-hidden="true" />
              View labeled site on 3D map
            </EditorialActionLink>
          )}
          <EditorialActionLink href={planHref} tone="outline">
            <Plus className="mr-1.5 inline h-4 w-4" aria-hidden="true" />
            Create site plan for this site
          </EditorialActionLink>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(window.location.href).then(() => {
                setCopiedShare(true);
                window.setTimeout(() => setCopiedShare(false), 1800);
              });
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded border border-rule px-3 py-2 font-editorial-label text-xs text-ink uppercase hover:border-accent",
              editorialFocusRing
            )}
          >
            {copiedShare ? (
              <>
                <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                Link copied
              </>
            ) : (
              <>
                <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                Share site
              </>
            )}
          </button>
          <InterventionLikeButton featureId={site.id} />
        </div>

        {site.anonymized && (
          <p className="mt-3 inline-flex items-center gap-1.5 rounded border border-rule-faint bg-rule-faint/10 px-2.5 py-1 text-xs text-ink-muted">
            <Lock className="h-3 w-3" aria-hidden="true" />
            Public anonymized view (~1 km coordinates, contributor names hidden). Sign in for exact coordinates and full attribution.
          </p>
        )}
      </header>

      {/* Section 01: Rich Site Dossier */}
      <EditorialSection index="01" title="Site Dossier" id="dossier">
        <div className="flex items-center justify-between gap-2 pb-3">
          <p className="text-sm text-ink-muted">
            Research notes, decisions, limitations, expected outcomes, and monitoring data needed
            for this site.
          </p>
          {site.canEditDossier && !editingDossier && (
            <button
              type="button"
              onClick={openEditor}
              className={cn(
                "shrink-0 rounded border border-rule px-3 py-1.5 font-editorial-label text-xs text-ink uppercase hover:border-accent",
                editorialFocusRing
              )}
            >
              Edit dossier
            </button>
          )}
        </div>

        {editingDossier ? (
          <form onSubmit={handleSaveDossier} className="space-y-4 rounded-lg border border-rule p-4">
            <div>
              <p className="font-editorial-label text-xs text-ink-muted uppercase">
                Additional intervention types
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {INTERVENTION_OPTIONS.map((opt) => {
                  const selected = draftTypes.includes(opt);
                  return (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => toggleType(opt)}
                      className={cn(
                        "rounded border px-2.5 py-1 text-xs capitalize transition-colors",
                        selected
                          ? "border-accent bg-accent text-accent-ink font-medium"
                          : "border-rule-faint text-ink-muted hover:text-ink"
                      )}
                    >
                      {opt.replace(/_/g, " ")}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block font-editorial-label text-xs text-ink-muted uppercase" htmlFor="dossier-package">
                Monitoring &amp; Data Package
              </label>
              <select
                id="dossier-package"
                value={draftPackage}
                onChange={(e) => setDraftPackage(e.target.value as MonitoringPackageId | "")}
                className="mt-1 w-full rounded border border-rule bg-paper px-3 py-2 text-sm text-ink"
              >
                <option value="">None selected</option>
                {MONITORING_PACKAGES.map((pkg) => (
                  <option key={pkg.id} value={pkg.id}>
                    {pkg.label} — {pkg.bestFor}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-editorial-label text-xs text-ink-muted uppercase" htmlFor="dossier-research">
                Research &amp; Site Context Notes
              </label>
              <textarea
                id="dossier-research"
                rows={3}
                value={draftResearch}
                onChange={(e) => setDraftResearch(e.target.value)}
                className="mt-1 w-full rounded border border-rule bg-paper px-3 py-2 text-sm text-ink"
                placeholder="Observations, terrain/drainage notes, soil tests, or literature references..."
              />
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <label className="block font-editorial-label text-xs text-ink-muted uppercase" htmlFor="dossier-decisions">
                  Decisions &amp; Approvals (one per line)
                </label>
                <textarea
                  id="dossier-decisions"
                  rows={3}
                  value={draftDecisions}
                  onChange={(e) => setDraftDecisions(e.target.value)}
                  className="mt-1 w-full rounded border border-rule bg-paper px-3 py-2 text-sm text-ink"
                />
              </div>
              <div>
                <label className="block font-editorial-label text-xs text-ink-muted uppercase" htmlFor="dossier-limitations">
                  Limitations &amp; Constraints (one per line)
                </label>
                <textarea
                  id="dossier-limitations"
                  rows={3}
                  value={draftLimitations}
                  onChange={(e) => setDraftLimitations(e.target.value)}
                  className="mt-1 w-full rounded border border-rule bg-paper px-3 py-2 text-sm text-ink"
                />
              </div>
              <div>
                <label className="block font-editorial-label text-xs text-ink-muted uppercase" htmlFor="dossier-outcomes">
                  Expected Outcomes (one per line)
                </label>
                <textarea
                  id="dossier-outcomes"
                  rows={3}
                  value={draftOutcomes}
                  onChange={(e) => setDraftOutcomes(e.target.value)}
                  className="mt-1 w-full rounded border border-rule bg-paper px-3 py-2 text-sm text-ink"
                />
              </div>
              <div>
                <label className="block font-editorial-label text-xs text-ink-muted uppercase" htmlFor="dossier-data">
                  Data to Collect / Monitoring Tasks (one per line)
                </label>
                <textarea
                  id="dossier-data"
                  rows={3}
                  value={draftDataToCollect}
                  onChange={(e) => setDraftDataToCollect(e.target.value)}
                  className="mt-1 w-full rounded border border-rule bg-paper px-3 py-2 text-sm text-ink"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingDossier(false)}
                className={cn(
                  "rounded border border-rule px-3 py-1.5 font-editorial-label text-xs text-ink-muted uppercase hover:text-ink",
                  editorialFocusRing
                )}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={updateDossier.isPending}
                className={cn(
                  "rounded bg-accent px-4 py-1.5 font-editorial-label text-xs font-semibold text-accent-ink uppercase disabled:opacity-60",
                  editorialFocusRingInverse
                )}
              >
                {updateDossier.isPending ? "Saving…" : "Save dossier"}
              </button>
            </div>
          </form>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-lg border border-rule-faint p-4">
              <h3 className="flex items-center gap-1.5 font-editorial-label text-xs font-semibold text-ink uppercase">
                <FileText className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                Research &amp; Context
              </h3>
              <p className="mt-2 whitespace-pre-wrap text-sm text-ink-muted">
                {site.dossier.researchNotes || "No research notes recorded yet."}
              </p>
            </div>

            <div className="rounded-lg border border-rule-faint p-4">
              <h3 className="flex items-center gap-1.5 font-editorial-label text-xs font-semibold text-ink uppercase">
                <Wrench className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                Monitoring Package &amp; Data to Collect
              </h3>
              {activePackage && (
                <div className="mt-2 rounded border border-accent/30 bg-accent/10 p-2.5 text-xs">
                  <div className="font-semibold text-ink">{activePackage.label}</div>
                  <div className="mt-0.5 text-ink-muted">{activePackage.deliverables}</div>
                </div>
              )}
              {site.dossier.dataToCollect.length > 0 ? (
                <ul className="mt-2 list-disc space-y-1 pl-4 text-sm text-ink-muted">
                  {site.dossier.dataToCollect.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-ink-muted">
                  No field data collection tasks listed yet.
                </p>
              )}
            </div>

            <div className="rounded-lg border border-rule-faint p-4">
              <h3 className="flex items-center gap-1.5 font-editorial-label text-xs font-semibold text-ink uppercase">
                <CheckCircle2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                Decisions, Approvals &amp; Expected Outcomes
              </h3>
              <p className="mt-2 text-xs text-ink-muted">
                Stage: <span className="font-medium text-ink capitalize">{site.lifecycleStage.replace(/_/g, " ")}</span>
              </p>
              {site.dossier.decisions.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-4 text-sm text-ink-muted">
                  {site.dossier.decisions.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              )}
              {site.dossier.expectedOutcomes.length > 0 && (
                <>
                  <p className="mt-3 font-editorial-label text-[11px] text-ink uppercase">
                    Expected outcomes
                  </p>
                  <ul className="mt-1 list-disc space-y-1 pl-4 text-sm text-ink-muted">
                    {site.dossier.expectedOutcomes.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>

            <div className="rounded-lg border border-rule-faint p-4">
              <h3 className="flex items-center gap-1.5 font-editorial-label text-xs font-semibold text-ink uppercase">
                <ClipboardList className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                Limitations &amp; Constraints
              </h3>
              {site.dossier.limitations.length > 0 ? (
                <ul className="mt-2 list-disc space-y-1 pl-4 text-sm text-ink-muted">
                  {site.dossier.limitations.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-ink-muted">No limitations documented yet.</p>
              )}
            </div>
          </div>
        )}
      </EditorialSection>

      {/* Section 02: Attached Site Plans */}
      <EditorialSection index="02" title="Attached Site Plans" id="site-plans">
        {site.sitePlans.length === 0 ? (
          <div className="rounded-lg border border-rule-faint p-4 text-sm text-ink-muted">
            <p>No site plans have been created around this site yet.</p>
            <div className="mt-3">
              <EditorialActionLink href={planHref} tone="outline">
                Start the first site plan here
              </EditorialActionLink>
            </div>
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {site.sitePlans.map((plan) => (
              <Link
                key={plan.publicId}
                href={`/plan/${plan.publicId}`}
                className={cn(
                  "block rounded-lg border border-rule-faint p-4 transition-colors hover:border-accent",
                  editorialFocusRing
                )}
              >
                <div className="font-editorial-display text-base font-bold text-ink">
                  {plan.title}
                </div>
                {plan.description && (
                  <p className="mt-1 line-clamp-2 text-xs text-ink-muted">{plan.description}</p>
                )}
                <div className="mt-2 flex items-center justify-between text-[11px] text-ink-muted">
                  <span>By {plan.ownerName}</span>
                  <span>Updated {new Date(plan.updatedAt).toLocaleDateString()}</span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </EditorialSection>

      {/* Section 03: Attached AI Research Sessions (Turns as User-Attributed Comments) */}
      <EditorialSection index="03" title="AI Research Sessions" id="ai-sessions">
        {site.aiSessions.length === 0 ? (
          <p className="text-sm text-ink-muted">
            No AI analysis sessions are attached to this site yet. Run an analysis on the 3D map
            and attach it here so reviewers and collaborators can read every turn.
          </p>
        ) : (
          <div className="space-y-4">
            {site.aiSessions.map((session) => (
              <article
                key={session.id}
                className="rounded-lg border border-rule-faint bg-paper p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-faint pb-2.5">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />
                    <h3 className="font-editorial-display text-sm font-bold text-ink">
                      {session.title}
                    </h3>
                  </div>
                  <span className="text-xs text-ink-muted">
                    Session by <strong className="text-ink">{session.authorName}</strong> ·{" "}
                    {new Date(session.createdAt).toLocaleDateString()}
                  </span>
                </div>

                <div className="mt-3 space-y-3">
                  {session.turns.map((turn) => (
                    <div
                      key={turn.id}
                      className={cn(
                        "rounded-md border p-3 text-sm",
                        turn.role === "user"
                          ? "border-accent/30 bg-accent/10"
                          : "border-rule-faint bg-rule-faint/10"
                      )}
                    >
                      <div className="mb-1.5 flex items-center justify-between text-[11px] text-ink-muted">
                        <span className="font-semibold text-ink">
                          {turn.role === "user" ? session.authorName : "PlantGeo AI Advisor"}
                        </span>
                        <time dateTime={turn.createdAt}>
                          {new Date(turn.createdAt).toLocaleTimeString()}
                        </time>
                      </div>
                      {turn.role === "assistant" && turn.structuredResponse ? (
                        <RegionalIntelligenceReport
                          response={turn.structuredResponse as RegionalIntelligenceResponse}
                        />
                      ) : (
                        <p className="whitespace-pre-wrap text-ink">{turn.content}</p>
                      )}
                    </div>
                  ))}
                </div>
              </article>
            ))}
          </div>
        )}
      </EditorialSection>

      {/* Section 04: Community Discussion */}
      <EditorialSection index="04" title="Discussion" id="discussion">
        <InterventionCommentThread featureId={site.id} />
      </EditorialSection>
    </EditorialContainer>
  );
}
