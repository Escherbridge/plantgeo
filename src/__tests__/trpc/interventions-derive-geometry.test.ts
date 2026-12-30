import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/db", () => ({ db: {} }));
vi.mock("@/lib/server/auth", () => ({ getServerSession: vi.fn() }));

const deriveMocks = vi.hoisted(() => ({
  deriveSiteGeometry: vi.fn(),
}));

vi.mock("@/lib/server/services/site-geometry-derivation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/services/site-geometry-derivation")>()),
  deriveSiteGeometry: deriveMocks.deriveSiteGeometry,
}));

import type { Context } from "@/lib/server/trpc/init";
import { interventionsRouter } from "@/lib/server/trpc/routers/interventions";
import { GeometryDerivationRefusalError } from "@/lib/server/services/site-geometry-derivation";
import type { DerivedSiteGeometry } from "@/lib/geo/site-geometry-derivation-contract";

const CONTRIBUTOR_USER_ID = "22222222-2222-4222-8222-222222222222";
const LAYER_ID = "33333333-3333-4333-8333-333333333333";

type Row = Record<string, unknown>;
type BuilderCall = { method: string; args: unknown[] };

function createQueryStub(queue: Row[][], calls: BuilderCall[]): unknown {
  const proxy: unknown = new Proxy(() => {}, {
    get(_target, property) {
      if (property === "then") {
        return (resolve: (rows: Row[]) => unknown) => resolve(queue.shift() ?? []);
      }
      return (...args: unknown[]) => {
        calls.push({ method: String(property), args });
        return proxy;
      };
    },
  });
  return proxy;
}

function createScriptedDatabase(script: Row[][], calls: BuilderCall[] = []): Context["db"] {
  const queue = script.map((rows) => [...rows]);
  return {
    select: () => createQueryStub(queue, calls),
    insert: () => createQueryStub(queue, calls),
    update: () => createQueryStub(queue, calls),
    delete: () => createQueryStub(queue, calls),
  } as unknown as Context["db"];
}

function sessionOf(platformRole: string): NonNullable<Context["session"]> {
  return {
    expires: "2099-01-01T00:00:00.000Z",
    user: {
      id: CONTRIBUTOR_USER_ID,
      platformRole,
    } as NonNullable<Context["session"]>["user"],
  };
}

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
    mode: "soil_unit",
    source: "usda-ssurgo",
    featureId: "mupoly-1",
    featureLabel: "Deschutes sandy loam",
    observedDay: "2026-09-01",
    derivedAt: "2026-10-15T12:00:00.000Z",
    clippedToAreaCap: false,
    originalAreaAcres: 35.2,
    derivedAreaAcres: 35.2,
    vertexCount: 5,
    userRefined: false,
  },
};

describe("interventions.deriveGeometry & geometryProvenance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects unauthenticated callers with UNAUTHORIZED", async () => {
    const caller = interventionsRouter.createCaller({
      db: createScriptedDatabase([]),
      session: null,
    } as Context);

    await expect(
      caller.deriveGeometry({ lat: 44.2, lon: -121.5, mode: "soil_unit" })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("returns derived site geometry for an authenticated contributor", async () => {
    deriveMocks.deriveSiteGeometry.mockResolvedValue(SAMPLE_DERIVED);
    const caller = interventionsRouter.createCaller({
      db: createScriptedDatabase([]),
      session: sessionOf("contributor"),
    } as Context);

    const result = await caller.deriveGeometry({
      lat: 44.2,
      lon: -121.5,
      mode: "soil_unit",
      category: "land",
      radiusMeters: 400,
    });

    expect(result).toEqual(SAMPLE_DERIVED);
    expect(deriveMocks.deriveSiteGeometry).toHaveBeenCalledWith(
      expect.objectContaining({
        lat: 44.2,
        lon: -121.5,
        mode: "soil_unit",
        category: "land",
        radiusMeters: 400,
      })
    );
  });

  it.each([
    ["cv_provider_not_configured", "PRECONDITION_FAILED"],
    ["no_covering_feature", "NOT_FOUND"],
    ["source_unavailable", "SERVICE_UNAVAILABLE"],
    ["invalid_parameters", "BAD_REQUEST"],
  ] as const)("maps refusal reason %s to tRPC code %s", async (reason, expectedCode) => {
    deriveMocks.deriveSiteGeometry.mockRejectedValue(
      new GeometryDerivationRefusalError(reason, `refused: ${reason}`)
    );
    const caller = interventionsRouter.createCaller({
      db: createScriptedDatabase([]),
      session: sessionOf("contributor"),
    } as Context);

    await expect(
      caller.deriveGeometry({ lat: 44.2, lon: -121.5, mode: "cv_boundary" })
    ).rejects.toMatchObject({ code: expectedCode, message: `refused: ${reason}` });
  });

  it("persists optional geometryProvenance on submitIntervention", async () => {
    const calls: BuilderCall[] = [];
    const caller = interventionsRouter.createCaller({
      db: createScriptedDatabase(
        [
          [{ id: LAYER_ID }],
          [
            {
              id: "feat-derived-1",
              properties: {},
              status: "pending_review",
              reviewNote: null,
              createdAt: new Date("2026-10-15T12:00:00.000Z"),
              updatedAt: new Date("2026-10-15T12:00:00.000Z"),
            },
          ],
        ],
        calls
      ),
      session: sessionOf("contributor"),
    } as Context);

    const refinedProvenance = { ...SAMPLE_DERIVED.provenance, userRefined: true };
    await caller.submitIntervention({
      name: "SSURGO keyline terrace",
      type: "keyline",
      category: "land",
      geometry: SAMPLE_DERIVED.geometry,
      geometryProvenance: refinedProvenance,
      publicationConsent: true,
    });

    const insertValues = calls.find((entry) => entry.method === "values")?.args[0] as {
      properties?: Record<string, unknown>;
    };
    expect(insertValues.properties?.geometryProvenance).toEqual(refinedProvenance);
  });
});
