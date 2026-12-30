"use client";

import { ChevronLeft, ChevronRight, Sparkles, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { editorialFocusRing, editorialFocusRingInverse } from "@/components/ui/editorial";
import { cn } from "@/lib/utils";
import { ONBOARDING_STORAGE_KEY, useHelpTourStore } from "@/stores/help-tour-store";
import { usePanelStore } from "@/stores/panel-store";

interface TourStep {
  id: string;
  title: string;
  body: string;
  selector: string | null;
  placement: "center" | "right" | "left" | "bottom";
  tip?: string;
}

const TOUR_STEPS: TourStep[] = [
  {
    id: "welcome",
    title: "Welcome to PlantGeo",
    body: "Explore 3D terrain, wildfire risk, water, soils, and vegetation on one interactive map—and plan resilient land projects backed by real geospatial data.",
    selector: null,
    placement: "center",
    tip: "Takes ~30 seconds. You can replay this tour anytime from the Help button in the top bar.",
  },
  {
    id: "map-manager",
    title: "Map Manager & Data Layers",
    body: "Your left panel controls every environmental layer. Click any eye icon to turn a layer on or off, drag its opacity slider, or expand a category (Fire, Water, Vegetation, Soil, Climate) to open its detailed data report.",
    selector: 'aside[aria-label="Map manager"]',
    placement: "right",
    tip: "Click the collapse button at the top-right of the Map Manager whenever you want a full-screen map view.",
  },
  {
    id: "search",
    title: "Search Places & Coordinates",
    body: "Jump straight to any town, parcel, watershed, or latitude/longitude coordinate in the Pacific Northwest coverage area.",
    selector: 'aside[aria-label="Map manager"] input',
    placement: "right",
  },
  {
    id: "map-ai",
    title: "Click the Map for AI Regional Intelligence",
    body: "When signed in, click any spot on the map to launch the Regional Intelligence agent. It synthesizes fire history, drought, soil, water, and vegetation data into an actionable site brief.",
    selector: 'canvas[aria-label="Map"], .maplibregl-canvas',
    placement: "center",
    tip: "Hold right-click (or Ctrl + drag) to tilt and orbit the 3D terrain.",
  },
  {
    id: "plan-site",
    title: "Plan a Site",
    body: "Turn map observations into a structured site plan. Start with the Ada County sample parcel or create your own private workspace—no account required to start.",
    selector: 'header a[href="/plan/new"]',
    placement: "bottom",
  },
  {
    id: "help-guide",
    title: "Comprehensive Help Guide",
    body: "Need a refresher on layers, workflows, or shortcuts? Open the collapsible Help Guide anytime for illustrated step-by-step docs and to replay this tour.",
    selector: '[data-tour="help-button"]',
    placement: "bottom",
  },
];

interface HighlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export function OnboardingTour() {
  const pathname = usePathname();
  const tourActive = useHelpTourStore((s) => s.tourActive);
  const tourStep = useHelpTourStore((s) => s.tourStep);
  const startTour = useHelpTourStore((s) => s.startTour);
  const nextStep = useHelpTourStore((s) => s.nextStep);
  const prevStep = useHelpTourStore((s) => s.prevStep);
  const endTour = useHelpTourStore((s) => s.endTour);
  const openHelp = useHelpTourStore((s) => s.openHelp);

  const [rect, setRect] = useState<HighlightRect | null>(null);

  // Auto-launch once on the map page for first-time desktop visitors
  useEffect(() => {
    if (pathname !== "/") return;
    try {
      if (window.localStorage.getItem(ONBOARDING_STORAGE_KEY)) return;
      if (window.innerWidth < 768) return;
    } catch {
      return;
    }
    const timer = window.setTimeout(() => {
      startTour();
    }, 900);
    return () => window.clearTimeout(timer);
  }, [pathname, startTour]);

  // Ensure Map Manager is open when highlighting its elements
  useEffect(() => {
    if (!tourActive) return;
    const step = TOUR_STEPS[tourStep];
    if (step?.id === "map-manager" || step?.id === "search") {
      usePanelStore.setState({ layerPanelOpen: true });
    }
  }, [tourActive, tourStep]);

  // Measure highlighted target element
  useEffect(() => {
    if (!tourActive) {
      setRect(null);
      return;
    }

    const step = TOUR_STEPS[tourStep];
    if (!step?.selector) {
      setRect(null);
      return;
    }

    const measure = () => {
      const el = document.querySelector(step.selector!);
      if (!el) {
        setRect(null);
        return;
      }
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) {
        setRect(null);
        return;
      }
      setRect({
        top: r.top,
        left: r.left,
        width: r.width,
        height: r.height,
      });
    };

    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    const raf = window.requestAnimationFrame(measure);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      window.cancelAnimationFrame(raf);
    };
  }, [tourActive, tourStep]);

  // Keyboard navigation (Escape to close, arrows to step)
  useEffect(() => {
    if (!tourActive) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") endTour(true);
      if (e.key === "ArrowRight") nextStep(TOUR_STEPS.length);
      if (e.key === "ArrowLeft") prevStep();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [tourActive, endTour, nextStep, prevStep]);

  if (!tourActive) return null;

  const step = TOUR_STEPS[tourStep] ?? TOUR_STEPS[0];
  const isFirst = tourStep === 0;
  const isLast = tourStep === TOUR_STEPS.length - 1;

  // Compute safe bubble position within viewport
  const bubbleWidth = 360;
  const margin = 16;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;

  let bubbleStyle: React.CSSProperties;
  if (!rect || step.placement === "center") {
    bubbleStyle = {
      top: "50%",
      left: "50%",
      transform: "translate(-50%, -50%)",
      width: `min(${bubbleWidth}px, calc(100vw - 2rem))`,
    };
  } else if (step.placement === "right") {
    const left = Math.min(rect.left + rect.width + 16, vw - bubbleWidth - margin);
    const top = Math.max(72, Math.min(rect.top + 16, vh - 280));
    bubbleStyle = { top, left, width: bubbleWidth };
  } else if (step.placement === "bottom") {
    const idealLeft = rect.left + rect.width / 2 - bubbleWidth / 2;
    const left = Math.max(margin, Math.min(idealLeft, vw - bubbleWidth - margin));
    const top = Math.min(rect.top + rect.height + 14, vh - 280);
    bubbleStyle = { top, left, width: bubbleWidth };
  } else {
    const left = Math.max(margin, rect.left - bubbleWidth - 16);
    const top = Math.max(72, Math.min(rect.top + 16, vh - 280));
    bubbleStyle = { top, left, width: bubbleWidth };
  }

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label={`PlantGeo onboarding: ${step.title}`}
      data-testid="onboarding-tour-bubble"
      className="pointer-events-none fixed inset-0 z-50"
    >
      {/* Subtle backdrop only for centered steps so the map stays visible */}
      {(!rect || step.placement === "center") && (
        <div
          aria-hidden="true"
          className="pointer-events-auto fixed inset-0 bg-black/45 backdrop-blur-[1px]"
          onClick={() => endTour(true)}
        />
      )}

      {/* Spotlight ring around target element */}
      {rect && step.placement !== "center" && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed rounded-md border-2 border-accent shadow-[0_0_0_9999px_rgba(0,0,0,0.42)] transition-all duration-200"
          style={{
            top: Math.max(0, rect.top - 4),
            left: Math.max(0, rect.left - 4),
            width: rect.width + 8,
            height: rect.height + 8,
          }}
        />
      )}

      {/* Floating onboarding bubble */}
      <div
        className="pointer-events-auto fixed rounded-lg border-2 border-accent bg-paper p-5 text-ink shadow-2xl"
        style={bubbleStyle}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <span className="font-editorial-label text-xs tracking-wider text-ink-muted uppercase">
              Step {tourStep + 1} of {TOUR_STEPS.length}
            </span>
          </div>
          <button
            type="button"
            onClick={() => endTour(true)}
            aria-label="Close onboarding tour"
            className={cn(
              "rounded p-1 text-ink-muted transition-colors hover:text-ink",
              editorialFocusRing
            )}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <h2 className="mt-3 font-editorial-display text-lg font-bold text-ink">{step.title}</h2>
        <p className="mt-2 font-editorial-text text-sm leading-relaxed text-ink-muted">
          {step.body}
        </p>

        {step.tip && (
          <p className="mt-3 rounded border border-rule-faint bg-rule-faint/15 px-3 py-2 text-xs text-ink-muted">
            {step.tip}
          </p>
        )}

        {/* Progress dots */}
        <div className="mt-4 flex items-center gap-1.5" aria-hidden="true">
          {TOUR_STEPS.map((s, idx) => (
            <span
              key={s.id}
              className={cn(
                "h-1.5 rounded-full transition-all",
                idx === tourStep ? "w-5 bg-accent" : "w-1.5 bg-rule-faint"
              )}
            />
          ))}
        </div>

        {/* Footer controls */}
        <div className="mt-4 flex items-center justify-between gap-2 border-t border-rule-faint pt-3">
          <div className="flex items-center gap-2">
            {!isFirst ? (
              <button
                type="button"
                onClick={prevStep}
                className={cn(
                  "inline-flex items-center gap-1 rounded border border-rule px-2.5 py-1.5 font-editorial-label text-xs text-ink uppercase transition-colors hover:border-accent",
                  editorialFocusRing
                )}
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Back
              </button>
            ) : (
              <button
                type="button"
                onClick={() => endTour(true)}
                className={cn(
                  "rounded px-2 py-1.5 font-editorial-label text-xs text-ink-muted uppercase transition-colors hover:text-ink",
                  editorialFocusRing
                )}
              >
                Skip
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {isLast && (
              <button
                type="button"
                onClick={() => {
                  endTour(true);
                  openHelp();
                }}
                className={cn(
                  "rounded border border-rule px-2.5 py-1.5 font-editorial-label text-xs text-ink uppercase transition-colors hover:border-accent",
                  editorialFocusRing
                )}
              >
                Open Help Guide
              </button>
            )}
            <button
              type="button"
              onClick={() => nextStep(TOUR_STEPS.length)}
              className={cn(
                "inline-flex items-center gap-1 rounded bg-accent px-3 py-1.5 font-editorial-label text-xs font-semibold text-accent-ink uppercase transition-opacity hover:opacity-90",
                editorialFocusRingInverse
              )}
            >
              <span>{isFirst ? "Start tour" : isLast ? "Finish" : "Next"}</span>
              {!isLast && <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
