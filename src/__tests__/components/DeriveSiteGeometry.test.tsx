import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Map as MapLibreMap } from "maplibre-gl";
import type { DerivedSiteGeometry } from "@/lib/geo/site-geometry-derivation-contract";
import type { RegionalIntelligenceResponse } from "@/lib/regional-intelligence";
import type { ChatMessage } from "@/stores/regional-intelligence-store";

Element.prototype.scrollIntoView = vi.fn();

const trpcMocks = vi.hoisted(() => ({
  deriveMutate: vi.fn(),
  deriveOptions: null as {
    onSuccess?: (data: DerivedSiteGeometry) => void;
    onError?: (err: { message: string }) => void;
  } | null,
  includeDeriveProcedure: true,
}));

vi.mock("@/lib/trpc/client", () => ({
  trpc: {
    interventions: new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "deriveGeometry") {
            if (!trpcMocks.includeDeriveProcedure) return undefined;
            return {
              useMutation: (options: typeof trpcMocks.deriveOptions) => {
                trpcMocks.deriveOptions = options;
                return { mutate: trpcMocks.deriveMutate, isPending: false };
              },
            };
          }
          return undefined;
        },
      }
    ),
  },
}));

const drawChangeListeners: Array<() => void> = [];
const selectModeOptionsSpy = vi.hoisted(() => vi.fn());
const fakeDraw = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  setMode: vi.fn(),
  clear: vi.fn(),
  addFeatures: vi.fn(() => [{ valid: true }]),
  getSnapshot: vi.fn(() => [] as GeoJSON.Feature[]),
  on: vi.fn((event: string, listener: () => void) => {
    if (event === "change") drawChangeListeners.push(listener);
  }),
  off: vi.fn(),
}));

vi.mock("terra-draw", () => ({
  TerraDraw: vi.fn(() => fakeDraw),
  TerraDrawPointMode: vi.fn(),
  TerraDrawPolygonMode: vi.fn(),
  TerraDrawSelectMode: vi.fn((opts: unknown) => {
    selectModeOptionsSpy(opts);
    return {};
  }),
}));

vi.mock("terra-draw-maplibre-gl-adapter", () => ({
  TerraDrawMapLibreGLAdapter: vi.fn(),
}));

const panelMocks = vi.hoisted(() => ({
  state: {
    isOpen: true,
    isVisible: true,
    selectedLocation: { lat: 44.2, lon: -121.5, precision: "exact" as const },
    messages: [] as ChatMessage[],
    isLoading: false,
    error: null as string | null,
    errorRetryable: false,
    analysisCancelled: false,
    dataFreshness: {} as Record<string, string>,
    analysisEvidence: null,
    toolActivity: null,
    activity: [],
    conversationId: null,
    closePanel: vi.fn(),
    cancelAnalysis: vi.fn(),
    setError: vi.fn(),
  },
}));

vi.mock("@/stores/regional-intelligence-store", () => ({
  useRegionalIntelligenceStore: (selector: (state: typeof panelMocks.state) => unknown) =>
    selector(panelMocks.state),
}));

vi.mock("@/hooks/useRegionalIntelligence", () => ({
  useRegionalIntelligence: () => ({ sendFollowUp: vi.fn(), retryLastRequest: vi.fn() }),
}));

import { DeriveSiteGeometryBar } from "@/components/panels/DeriveSiteGeometryBar";
import { InterventionDrawControl } from "@/components/map/InterventionDrawControl";
import RegionalIntelligencePanel from "@/components/panels/RegionalIntelligencePanel";
import { useInterventionDraftStore } from "@/stores/intervention-draft-store";

const SAMPLE_DERIVED: DerivedSiteGeometry = {
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [-121.502, 44.198],
        [-121.498, 44.198],
        [-121.498, 44.202],
        [-121.502, 44.202],
        [-121.502, 44.198],
      ],
    ],
  },
  provenance: {
    mode: "watershed_buffer",
    source: "usgs-wbd-watersheds",
    featureId: "170703010402",
    featureLabel: "Tumalo Creek (HUC12 170703010402)",
    observedDay: "2026-09-15",
    derivedAt: "2026-10-15T12:00:00.000Z",
    clippedToAreaCap: false,
    originalAreaAcres: 12000,
    derivedAreaAcres: 68.4,
    vertexCount: 5,
    userRefined: false,
  },
};

beforeEach(() => {
  trpcMocks.includeDeriveProcedure = true;
  trpcMocks.deriveMutate.mockClear();
  trpcMocks.deriveOptions = null;
  drawChangeListeners.length = 0;
  selectModeOptionsSpy.mockClear();
  fakeDraw.start.mockClear();
  fakeDraw.stop.mockClear();
  fakeDraw.setMode.mockClear();
  fakeDraw.clear.mockClear();
  fakeDraw.addFeatures.mockReset().mockReturnValue([{ valid: true }]);
  fakeDraw.getSnapshot.mockReset().mockReturnValue([]);
  panelMocks.state.messages = [];
  useInterventionDraftStore.getState().clearDraft();
});

afterEach(() => {
  cleanup();
});

describe("DeriveSiteGeometryBar", () => {
  it("invokes deriveGeometry mutation with chosen mode and radius and renders honest provenance", () => {
    const onDerived = vi.fn();
    const { rerender } = render(
      <DeriveSiteGeometryBar
        lat={44.2}
        lon={-121.5}
        category="land"
        interventionType="water_harvesting"
        provenance={null}
        onDerived={onDerived}
      />
    );

    fireEvent.change(screen.getByLabelText("Geometry derivation source"), {
      target: { value: "watershed_buffer" },
    });
    fireEvent.change(screen.getByLabelText("Buffer radius"), {
      target: { value: "750" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Derive polygon" }));

    expect(trpcMocks.deriveMutate).toHaveBeenCalledWith({
      lat: 44.2,
      lon: -121.5,
      mode: "watershed_buffer",
      category: "land",
      interventionType: "water_harvesting",
      radiusMeters: 750,
    });

    act(() => trpcMocks.deriveOptions?.onSuccess?.(SAMPLE_DERIVED));
    expect(onDerived).toHaveBeenCalledWith(SAMPLE_DERIVED);

    rerender(
      <DeriveSiteGeometryBar
        lat={44.2}
        lon={-121.5}
        category="land"
        interventionType="water_harvesting"
        provenance={SAMPLE_DERIVED.provenance}
        onDerived={onDerived}
      />
    );
    expect(screen.getByTestId("derived-geometry-provenance").textContent).toContain(
      "Tumalo Creek"
    );
    expect(screen.queryByTestId("derived-geometry-refined-badge")).toBeNull();

    rerender(
      <DeriveSiteGeometryBar
        lat={44.2}
        lon={-121.5}
        category="land"
        interventionType="water_harvesting"
        provenance={{ ...SAMPLE_DERIVED.provenance, userRefined: true }}
        onDerived={onDerived}
      />
    );
    expect(screen.getByTestId("derived-geometry-refined-badge").textContent).toBe(
      "(vertices refined manually)"
    );
  });

  it("renders a refusal error alert and degrades safely when deriveGeometry is missing from legacy mocks", () => {
    const { unmount } = render(
      <DeriveSiteGeometryBar
        lat={44.2}
        lon={-121.5}
        category="land"
        interventionType="reforestation"
        provenance={null}
        onDerived={vi.fn()}
      />
    );
    act(() =>
      trpcMocks.deriveOptions?.onError?.({
        message: "CV boundary segmentation is not configured in this environment.",
      })
    );
    expect(screen.getByRole("alert").textContent).toContain("not configured");
    unmount();

    trpcMocks.includeDeriveProcedure = false;
    render(
      <DeriveSiteGeometryBar
        lat={44.2}
        lon={-121.5}
        category="land"
        interventionType="reforestation"
        provenance={null}
        onDerived={vi.fn()}
      />
    );
    const button = screen.getByRole("button", { name: "Derive polygon" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });
});

describe("intervention-draft-store userRefined tracking", () => {
  it("tracks derivedProvenance, increments revision on inject, and marks userRefined on edit", () => {
    const store = useInterventionDraftStore.getState();
    store.injectDerivedGeometry(SAMPLE_DERIVED.geometry, SAMPLE_DERIVED.provenance, {
      category: "land",
      interventionType: "water_harvesting",
    });

    const afterInject = useInterventionDraftStore.getState();
    expect(afterInject.injectedGeometryRevision).toBeGreaterThan(0);
    expect(afterInject.derivedProvenance?.userRefined).toBe(false);
    expect(afterInject.interventionType).toBe("water_harvesting");

    afterInject.setGeometry({
      type: "Polygon",
      coordinates: [
        [
          [-121.503, 44.198],
          [-121.498, 44.198],
          [-121.498, 44.202],
          [-121.503, 44.198],
        ],
      ],
    });
    expect(useInterventionDraftStore.getState().derivedProvenance?.userRefined).toBe(true);

    useInterventionDraftStore.getState().setGeometry(null);
    expect(useInterventionDraftStore.getState().derivedProvenance).toBeNull();
  });
});

describe("InterventionDrawControl vertex editing & live injection", () => {
  it("configures TerraDrawSelectMode vertex flags, supports Edit mode, and live-replaces injectedGeometry", () => {
    const fitBounds = vi.fn();
    const fakeMap = {
      isStyleLoaded: () => true,
      on: vi.fn(),
      off: vi.fn(),
      fitBounds,
    } as unknown as MapLibreMap;
    const onGeometryChange = vi.fn();

    const { rerender } = render(
      <InterventionDrawControl map={fakeMap} onGeometryChange={onGeometryChange} />
    );

    expect(selectModeOptionsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        flags: expect.objectContaining({
          polygon: expect.objectContaining({
            feature: expect.objectContaining({
              draggable: true,
              coordinates: expect.objectContaining({
                midpoints: true,
                draggable: true,
                deletable: true,
              }),
            }),
          }),
        }),
      })
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(fakeDraw.setMode).toHaveBeenCalledWith("select");

    rerender(
      <InterventionDrawControl
        map={fakeMap}
        injectedGeometry={{ geometry: SAMPLE_DERIVED.geometry, revision: 1 }}
        onGeometryChange={onGeometryChange}
      />
    );

    expect(fakeDraw.clear).toHaveBeenCalled();
    expect(fakeDraw.addFeatures).toHaveBeenCalledWith([
      {
        type: "Feature",
        geometry: SAMPLE_DERIVED.geometry,
        properties: { mode: "polygon" },
      },
    ]);
    expect(fitBounds).toHaveBeenCalledWith(
      [
        [-121.502, 44.198],
        [-121.498, 44.202],
      ],
      expect.objectContaining({ maxZoom: 16 })
    );
    expect(onGeometryChange).not.toHaveBeenCalled();
  });
});

describe("RegionalIntelligencePanel agent geometry handoff", () => {
  it("renders handoff card below report and applies geometry + type into the draft store", () => {
    const onOpenInterventionProposal = vi.fn();
    const response: RegionalIntelligenceResponse = {
      aiGenerated: true,
      riskSummary: {
        level: "moderate",
        headline: "Watershed runoff risk elevated.",
        factors: ["Steep slope"],
        evidenceOrigin: "model_inference",
        evidenceSources: [],
      },
      observations: [],
      remediation: [
        {
          strategy: "water_harvesting",
          title: "Install contour swales",
          rationale: "Slows surface runoff.",
          timeframe: "short_term",
          confidence: "moderate",
          consultProfessionals: ["hydrologist"],
          evidenceOrigin: "model_inference",
        },
      ],
      professionalConsultation: "Consult a local hydrologist.",
      webSources: [],
      dataFreshness: {},
      suggestedGeometry: SAMPLE_DERIVED,
      suggestedInterventionType: "water_harvesting",
    };

    panelMocks.state.messages = [
      { id: "msg-1", role: "assistant", content: "", parsedResponse: response },
    ];

    render(
      <RegionalIntelligencePanel
        embedded
        onOpenInterventionProposal={onOpenInterventionProposal}
      />
    );

    const card = screen.getByTestId("agent-geometry-handoff");
    expect(card.textContent).toContain("Tumalo Creek");
    expect(card.textContent).toContain("68.4 ac");

    fireEvent.click(
      screen.getByRole("button", { name: "Apply agent geometry to proposal" })
    );

    expect(onOpenInterventionProposal).toHaveBeenCalledTimes(1);
    expect(useInterventionDraftStore.getState()).toMatchObject({
      geometry: SAMPLE_DERIVED.geometry,
      interventionType: "water_harvesting",
      category: "land",
      derivedProvenance: expect.objectContaining({
        mode: "watershed_buffer",
        userRefined: false,
      }),
    });
  });
});
