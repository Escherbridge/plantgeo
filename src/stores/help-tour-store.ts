"use client";

import { create } from "zustand";

export const ONBOARDING_STORAGE_KEY = "plantgeo-onboarding-v1-seen";

interface HelpTourState {
  helpOpen: boolean;
  tourActive: boolean;
  tourStep: number;
  openHelp: () => void;
  closeHelp: () => void;
  toggleHelp: () => void;
  startTour: () => void;
  setTourStep: (step: number) => void;
  nextStep: (totalSteps: number) => void;
  prevStep: () => void;
  endTour: (markSeen?: boolean) => void;
}

function persistSeen() {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(ONBOARDING_STORAGE_KEY, "1");
    }
  } catch {
    // Ignore storage failures (private mode / SSR)
  }
}

export const useHelpTourStore = create<HelpTourState>((set) => ({
  helpOpen: false,
  tourActive: false,
  tourStep: 0,

  openHelp: () => set({ helpOpen: true, tourActive: false }),
  closeHelp: () => set({ helpOpen: false }),
  toggleHelp: () =>
    set((s) => ({
      helpOpen: !s.helpOpen,
      tourActive: !s.helpOpen ? false : s.tourActive,
    })),

  startTour: () => set({ helpOpen: false, tourActive: true, tourStep: 0 }),
  setTourStep: (step) => set({ tourStep: Math.max(0, step) }),
  nextStep: (totalSteps) =>
    set((s) => {
      if (s.tourStep + 1 >= totalSteps) {
        persistSeen();
        return { tourActive: false, tourStep: 0 };
      }
      return { tourStep: s.tourStep + 1 };
    }),
  prevStep: () => set((s) => ({ tourStep: Math.max(0, s.tourStep - 1) })),
  endTour: (markSeen = true) => {
    if (markSeen) persistSeen();
    set({ tourActive: false, tourStep: 0 });
  },
}));
