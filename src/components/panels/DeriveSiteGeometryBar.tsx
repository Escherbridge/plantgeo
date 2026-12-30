"use client";

import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { trpc } from "@/lib/trpc/client";
import type {
  InterventionCategory,
  InterventionType,
} from "@/lib/environmental/intervention";
import {
  DERIVATION_MODES,
  DERIVATION_MODE_LABELS,
  type DerivationMode,
  type DerivedGeometryProvenance,
  type DerivedSiteGeometry,
} from "@/lib/geo/site-geometry-derivation-contract";
import { NO_IOS_FOCUS_ZOOM, TOUCH_TARGET } from "@/components/ui/touch-target";

const RADIUS_OPTIONS = [
  { value: 150, label: "150 m" },
  { value: 400, label: "400 m" },
  { value: 750, label: "750 m" },
  { value: 1500, label: "1.5 km" },
  { value: 3000, label: "3 km" },
] as const;

type DeriveMutationInput = {
  lat: number;
  lon: number;
  mode: DerivationMode;
  category: InterventionCategory;
  interventionType?: InterventionType;
  radiusMeters?: number;
};

type DeriveMutationResult = {
  mutate: (input: DeriveMutationInput) => void;
  isPending: boolean;
};

type DeriveMutationHook = (options?: {
  onSuccess?: (data: DerivedSiteGeometry) => void;
  onError?: (error: { message: string }) => void;
}) => DeriveMutationResult;

function useUnavailableDeriveMutation(): DeriveMutationResult | null {
  return null;
}

export interface DeriveSiteGeometryBarProps {
  lat: number;
  lon: number;
  category: InterventionCategory;
  interventionType: InterventionType;
  provenance: DerivedGeometryProvenance | null;
  onDerived: (derived: DerivedSiteGeometry) => void;
}

/**
 * Toolbar for deriving an intervention site polygon from authoritative spatial
 * layers (SSURGO, burn/fire perimeters, USGS watersheds, Terrarium DEM) or a
 * configured CV boundary service, plus an honest provenance card.
 */
export function DeriveSiteGeometryBar({
  lat,
  lon,
  category,
  interventionType,
  provenance,
  onDerived,
}: DeriveSiteGeometryBarProps) {
  const [mode, setMode] = useState<DerivationMode>("soil_unit");
  const [radiusMeters, setRadiusMeters] = useState<number>(400);
  const [deriveError, setDeriveError] = useState<string | null>(null);

  // Guard against legacy plain-object `trpc.interventions` mocks in component tests
  // that only stub `submitIntervention`.
  const useDeriveMutation =
    (
      trpc.interventions as {
        deriveGeometry?: { useMutation?: DeriveMutationHook };
      } | undefined
    )?.deriveGeometry?.useMutation ?? useUnavailableDeriveMutation;

  const deriveMutation = useDeriveMutation({
    onSuccess: (derived) => {
      setDeriveError(null);
      onDerived(derived);
    },
    onError: (err) => {
      setDeriveError(err.message);
    },
  });

  const isPending = deriveMutation?.isPending ?? false;

  function handleDerive() {
    if (!deriveMutation || isPending) return;
    setDeriveError(null);
    deriveMutation.mutate({
      lat,
      lon,
      mode,
      category,
      interventionType,
      radiusMeters,
    });
  }

  return (
    <div
      data-testid="derive-site-geometry-bar"
      className="flex flex-col gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.35)] p-2.5"
    >
      <div className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--foreground))]">
        <Sparkles aria-hidden="true" className="h-3.5 w-3.5 text-[hsl(var(--primary))]" />
        <span>Derive from data</span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select
          id="derive-geometry-mode"
          aria-label="Geometry derivation source"
          value={mode}
          onChange={(event) => setMode(event.target.value as DerivationMode)}
          disabled={isPending}
          className={`min-w-0 flex-1 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 py-1.5 text-xs text-[hsl(var(--foreground))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))] disabled:opacity-50 ${TOUCH_TARGET} ${NO_IOS_FOCUS_ZOOM}`}
        >
          {DERIVATION_MODES.map((entry) => (
            <option key={entry} value={entry}>
              {DERIVATION_MODE_LABELS[entry]}
            </option>
          ))}
        </select>

        <select
          id="derive-geometry-radius"
          aria-label="Buffer radius"
          value={radiusMeters}
          onChange={(event) => setRadiusMeters(Number(event.target.value))}
          disabled={isPending}
          className={`rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2 py-1.5 text-xs text-[hsl(var(--foreground))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))] disabled:opacity-50 ${TOUCH_TARGET} ${NO_IOS_FOCUS_ZOOM}`}
        >
          {RADIUS_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={handleDerive}
          disabled={isPending || !deriveMutation}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg border border-[hsl(var(--primary))] bg-[hsl(var(--primary)/0.12)] px-3 py-1.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--primary)/0.2)] disabled:opacity-50 ${TOUCH_TARGET}`}
        >
          {isPending ? (
            <>
              <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
              Deriving...
            </>
          ) : (
            "Derive polygon"
          )}
        </button>
      </div>

      {deriveError && (
        <p role="alert" className="text-xs text-red-400">
          {deriveError}
        </p>
      )}

      {provenance && (
        <div
          data-testid="derived-geometry-provenance"
          className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 py-2 text-xs text-[hsl(var(--muted-foreground))]"
        >
          <div className="flex flex-wrap items-center gap-1.5 text-[hsl(var(--foreground))]">
            <span className="font-medium">{DERIVATION_MODE_LABELS[provenance.mode]}</span>
            {provenance.featureLabel && (
              <span className="truncate text-[hsl(var(--muted-foreground))]">
                &middot; {provenance.featureLabel}
              </span>
            )}
            {provenance.userRefined && (
              <span
                data-testid="derived-geometry-refined-badge"
                className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-300"
              >
                (vertices refined manually)
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">
            Source: {provenance.source}
            {provenance.observedDay ? ` · ${provenance.observedDay}` : ""}
            {` · ${provenance.derivedAreaAcres.toFixed(1)} ac · ${provenance.vertexCount} pts`}
            {provenance.clippedToAreaCap ? " · clipped to site area cap" : ""}
          </p>
          {provenance.notes && provenance.notes.length > 0 && (
            <p className="mt-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">
              {provenance.notes[0]}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
