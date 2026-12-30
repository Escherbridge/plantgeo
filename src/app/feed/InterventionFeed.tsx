"use client";

import { Check, Share2 } from "lucide-react";
import { useState } from "react";
import { useSession } from "next-auth/react";
import { SitePreviewCard } from "@/components/sites/SitePreviewCard";
import {
  EditorialActionLink,
  EditorialCaption,
  EditorialContainer,
  EditorialHeading,
  EditorialNotice,
  EditorialProse,
  EditorialRule,
  EditorialSection,
  EditorialTag,
} from "@/components/ui/editorial";
import { EditorialSelectField } from "@/components/ui/editorial/fields";
import { InterventionLikeButton } from "@/components/intervention/InterventionLikeButton";
import { DataInterventionSummary } from "@/components/intervention/DataInterventionSummary";
import { InterventionDetailModal } from "@/components/map/InterventionDetailModal";
import { buildMapFocusHref } from "@/lib/map/focus-params";
import { trpc } from "@/lib/trpc/client";
import { useInterventionDetailStore } from "@/stores/intervention-detail-store";
import { TOUCH_TARGET } from "@/components/ui/touch-target";

/** Mirrors `InterventionTypeSchema` in src/lib/server/trpc/routers/interventions.ts. */
const TYPE_OPTIONS = [
  { value: "", label: "All interventions" },
  { value: "reforestation", label: "Reforestation" },
  { value: "silvopasture", label: "Silvopasture" },
  { value: "cover_cropping", label: "Cover cropping" },
  { value: "biochar", label: "Biochar" },
  { value: "keyline", label: "Keyline design" },
  { value: "data_collection", label: "Data collection" },
  { value: "data_submission", label: "Data submission" },
] as const;

type TypeFilter = (typeof TYPE_OPTIONS)[number]["value"];

function typeLabel(type: string | null): string {
  if (!type) return "Unclassified";
  return TYPE_OPTIONS.find((option) => option.value === type)?.label ?? type;
}

function formatDate(value: Date | string | null): string | null {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toLocaleDateString();
}

type FeedItem = {
  id: string;
  name: string | null;
  type: string | null;
  category?: string | null;
  status?: string | null;
  dataDetails: Parameters<typeof DataInterventionSummary>[0]["dataDetails"];
  dataOrigin: string | null;
  description: string | null;
  longitude: number | null;
  latitude: number | null;
  geojson?: string | null;
  anonymized?: boolean;
  createdAt: Date | string | null;
};

function ProposalRow({ proposal }: { proposal: FeedItem }) {
  const submitted = formatDate(proposal.createdAt);
  const name = proposal.name ?? "Untitled proposal";
  const mapHref = buildMapFocusHref(proposal.longitude, proposal.latitude, undefined, proposal.id);
  const openDetail = useInterventionDetailStore((state) => state.openById);
  const [copied, setCopied] = useState(false);

  const statusLabel = proposal.status === "published" ? "Published" : "Awaiting review";

  function handleShare() {
    const shareUrl = `${window.location.origin}/sites/${proposal.id}`;
    void navigator.clipboard?.writeText(shareUrl).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  }

  return (
    <article className="rule-bottom-hairline grid grid-cols-1 gap-4 border-b-rule-faint py-comfortable md:grid-cols-12">
      {/* Visual image-post style site preview */}
      <div className="md:col-span-5">
        <SitePreviewCard
          id={proposal.id}
          name={name}
          typeLabel={typeLabel(proposal.type)}
          statusLabel={statusLabel}
          geojson={proposal.geojson}
          latitude={proposal.latitude}
          longitude={proposal.longitude}
          anonymized={Boolean(proposal.anonymized)}
        />
      </div>

      {/* Site details + actions */}
      <div className="flex flex-col justify-between md:col-span-7">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-editorial-display text-subheading font-semibold text-ink">
              {name}
            </h3>
            <EditorialTag>{typeLabel(proposal.type)}</EditorialTag>
          </div>
          {proposal.description && (
            <p className="mt-tight max-w-measure font-editorial-text text-caption text-ink-muted">
              {proposal.description}
            </p>
          )}
          <DataInterventionSummary
            type={proposal.type}
            dataDetails={proposal.dataDetails}
            dataOrigin={proposal.dataOrigin}
          />
          <p className="mt-tight font-editorial-label text-label text-ink-muted uppercase">
            {statusLabel}
            {submitted && <> — {submitted}</>}
            {proposal.anonymized && <> · Anonymized preview</>}
          </p>
        </div>

        <div className="mt-snug flex flex-wrap items-center justify-between gap-2 pt-2">
          <div className="flex flex-wrap items-center gap-tight">
            <InterventionLikeButton featureId={proposal.id} />
            <button
              type="button"
              onClick={() => openDetail(proposal.id)}
              aria-label={`Comments on ${name}`}
              className={`inline-flex items-center rounded border border-[hsl(var(--border))] px-2 py-1 text-xs ${TOUCH_TARGET}`}
            >
              Comments
            </button>
            <button
              type="button"
              onClick={handleShare}
              aria-label={`Copy share link for ${name}`}
              className={`inline-flex items-center gap-1 rounded border border-[hsl(var(--border))] px-2 py-1 text-xs ${TOUCH_TARGET}`}
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Share
                </>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <EditorialActionLink
              href={`/sites/${proposal.id}`}
              tone="solid"
              aria-label={`Open site post for ${name}`}
            >
              Site post
            </EditorialActionLink>
            {mapHref ? (
              <EditorialActionLink
                href={mapHref}
                tone="outline"
                aria-label={`View ${name} on the map`}
              >
                View on the map
              </EditorialActionLink>
            ) : (
              <EditorialCaption className="text-right">
                No mappable location recorded
              </EditorialCaption>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

export function InterventionFeed() {
  const { status } = useSession();
  const authenticated = status === "authenticated";
  const [type, setType] = useState<TypeFilter>("");

  const proposalsQuery = trpc.interventions.listProposed.useQuery(
    { type: type === "" ? undefined : type, limit: 100 },
    { enabled: authenticated, retry: false }
  );

  const publicFeedQuery = trpc.interventions.listPublicFeed.useQuery(
    { type: type === "" ? undefined : type, limit: 100 },
    { enabled: !authenticated && status !== "loading", retry: false }
  );

  if (status === "loading") {
    return (
      <EditorialContainer>
        <EditorialSection index="01" title="Feed" id="feed">
          <div role="status">
            <EditorialCaption>Checking your session…</EditorialCaption>
          </div>
        </EditorialSection>
      </EditorialContainer>
    );
  }

  const activeQuery = authenticated ? proposalsQuery : publicFeedQuery;
  const proposals: FeedItem[] = (activeQuery.data ?? []) as FeedItem[];

  return (
    <EditorialContainer>
      <EditorialSection index="01" title="Proposed" id="feed">
        <div className="grid grid-cols-4 gap-gutter md:grid-cols-8">
          <EditorialSelectField
            className="col-span-4"
            label="Intervention"
            value={type}
            onValueChange={(value) => setType(value as TypeFilter)}
            options={TYPE_OPTIONS.map((option) => ({ ...option }))}
          />
        </div>

        <EditorialProse className="mt-comfortable">
          <p>
            These proposals were submitted with their authors&rsquo; consent to
            publish. Signed-in readers can view them while they await a decision.
            Once approved, their locations and proposal details become public.
            Following an entry moves the map to the site — it does not endorse
            the proposal.
          </p>
        </EditorialProse>

        {/* Result count changes without a page change, so it is announced. */}
        <p role="status" className="sr-only">
          {activeQuery.isPending
            ? "Loading proposals"
            : `${proposals.length} site${proposals.length === 1 ? "" : "s"} in the feed`}
        </p>

        {!authenticated && (
          <div className="mt-comfortable rounded border border-rule-faint bg-rule-faint/10 px-3.5 py-2.5 text-xs text-ink-muted">
            Browsing public anonymized previews (~1 km coordinates, author names hidden).{" "}
            <EditorialActionLink href="/login?callbackUrl=%2Ffeed" tone="outline" className="ml-2">
              Log in for full details
            </EditorialActionLink>
          </div>
        )}

        <div className="mt-roomy rule-top-medium border-t-rule">
          {activeQuery.isPending ? (
            <p className="py-roomy font-editorial-label text-label text-ink-muted uppercase">
              Loading sites…
            </p>
          ) : activeQuery.error ? (
            <EditorialNotice
              tone="signal"
              title="Feed unavailable"
              role="alert"
              className="my-roomy"
            >
              <p>{activeQuery.error.message}</p>
            </EditorialNotice>
          ) : proposals.length === 0 ? (
            <div className="py-roomy">
              <EditorialHeading>Nothing awaiting review</EditorialHeading>
              <p className="mt-tight max-w-measure font-editorial-text text-body text-ink-muted">
                {type === ""
                  ? "No contributor has a proposal in the review queue right now. The next one appears here the moment it is submitted."
                  : `No ${typeLabel(type).toLowerCase()} proposal is awaiting review. Clear the filter to see every intervention type.`}
              </p>
            </div>
          ) : (
            proposals.map((proposal) => (
              <ProposalRow key={proposal.id} proposal={proposal} />
            ))
          )}
        </div>
      </EditorialSection>

      <EditorialSection index="02" title="Proposing a site" id="submit">
        <EditorialProse>
          <p>
            An intervention is anchored to ground you draw, so it is proposed
            from the map rather than from this page. Open the map, find the
            parcel, draw the site, and submit it; it lands in this feed and in
            the moderation queue at the same moment.
          </p>
          <p>
            If you would rather point at a place and say it needs attention,
            without committing to a drawn boundary or waiting on review, submit
            a strategy request instead. A request is pinned to a single point,
            published immediately, and open for anyone to respond to.
          </p>
        </EditorialProse>
        <div className="mt-comfortable flex flex-wrap gap-tight">
          <EditorialActionLink href="/">Open the map</EditorialActionLink>
          <EditorialActionLink href="/community" tone="outline">
            About strategy requests
          </EditorialActionLink>
        </div>
      </EditorialSection>

      <EditorialRule weight="massive" className="mb-chapter" />

      {/* The Phase 3 modal positions itself `absolute` inside the map canvas,
          so on `/feed` it gets an equivalent viewport-sized frame. The frame
          itself is click-through; the card inside it is not. */}
      <div className="pointer-events-none fixed inset-0 z-50 *:pointer-events-auto">
        <InterventionDetailModal />
      </div>
    </EditorialContainer>
  );
}
