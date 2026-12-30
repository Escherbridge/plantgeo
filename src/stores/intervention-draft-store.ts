import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import type { InterventionCategory, InterventionType } from '@/lib/environmental/intervention';
import type { InterventionGeometry } from '@/lib/geo/intervention-geometry-schema';
import type { DerivedGeometryProvenance } from '@/lib/geo/site-geometry-derivation-contract';
import type { DataInterventionDetails } from '@/lib/environmental/data-intervention';

interface InterventionDraftState {
  category: InterventionCategory;
  interventionType: InterventionType;
  name: string;
  description: string;
  dataDetails: DataInterventionDetails;
  publicationConsent: boolean;
  geometry: InterventionGeometry | null;
  geometryError: string | null;
  derivedProvenance: DerivedGeometryProvenance | null;
  injectedGeometryRevision: number;
  lat: number | null;
  lon: number | null;

  setCategory: (category: InterventionCategory) => void;
  setInterventionType: (interventionType: InterventionType) => void;
  setName: (name: string) => void;
  setDescription: (description: string) => void;
  setDataDetails: (dataDetails: DataInterventionDetails) => void;
  setPublicationConsent: (publicationConsent: boolean) => void;
  setGeometry: (geometry: InterventionGeometry | null) => void;
  setGeometryError: (geometryError: string | null) => void;
  injectDerivedGeometry: (
    geometry: InterventionGeometry,
    provenance: DerivedGeometryProvenance,
    options?: {
      category?: InterventionCategory;
      interventionType?: InterventionType;
    }
  ) => void;
  /** Sets the seeded lat/lon for a genuinely new location and resets the rest of the draft. */
  seedLocation: (lat: number, lon: number) => void;
  /** Explicit-only reset. Never called implicitly on mount. */
  clearDraft: () => void;
}

const draftDefaults = {
  category: 'land' as InterventionCategory,
  interventionType: 'reforestation' as InterventionType,
  name: '',
  description: '',
  dataDetails: { lane: '', collectionMethod: '' } as DataInterventionDetails,
  publicationConsent: false,
  geometry: null as InterventionGeometry | null,
  geometryError: null as string | null,
  derivedProvenance: null as DerivedGeometryProvenance | null,
};

/** Whether a draft contains work beyond its initial location. */
export function hasInterventionDraftWork(state: InterventionDraftState): boolean {
  return Object.entries(draftDefaults).some(
    ([key, value]) => key === 'dataDetails'
      ? Object.values(state.dataDetails).some((field) => Boolean(field))
      : state[key as keyof typeof draftDefaults] !== value
  );
}

export const useInterventionDraftStore = create<InterventionDraftState>()(
  devtools(
    (set) => ({
      ...draftDefaults,
      injectedGeometryRevision: 0,
      lat: null,
      lon: null,

      setCategory: (category) => set({ category }),
      setInterventionType: (interventionType) => set({ interventionType }),
      setName: (name) => set({ name }),
      setDescription: (description) => set({ description }),
      setDataDetails: (dataDetails) => set({ dataDetails }),
      setPublicationConsent: (publicationConsent) => set({ publicationConsent }),
      setGeometry: (geometry) =>
        set((state) => ({
          geometry,
          geometryError: null,
          derivedProvenance:
            geometry === null
              ? null
              : state.derivedProvenance
                ? { ...state.derivedProvenance, userRefined: true }
                : null,
        })),
      setGeometryError: (geometryError) => set({ geometryError }),
      injectDerivedGeometry: (geometry, provenance, options) =>
        set((state) => ({
          geometry,
          geometryError: null,
          derivedProvenance: { ...provenance, userRefined: false },
          injectedGeometryRevision: state.injectedGeometryRevision + 1,
          ...(options?.category ? { category: options.category } : {}),
          ...(options?.interventionType
            ? { interventionType: options.interventionType }
            : {}),
        })),
      seedLocation: (lat, lon) => set({ ...draftDefaults, lat, lon }),
      clearDraft: () => set({ ...draftDefaults, lat: null, lon: null }),
    }),
    { name: 'intervention-draft' }
  )
);
