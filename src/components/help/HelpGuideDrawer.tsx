"use client";

import {
  BookOpen,
  ChevronDown,
  Compass,
  HelpCircle,
  Keyboard,
  Layers,
  MapPin,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { editorialFocusRing, editorialFocusRingInverse } from "@/components/ui/editorial";
import { cn } from "@/lib/utils";
import { useHelpTourStore } from "@/stores/help-tour-store";

interface GuideSection {
  id: string;
  title: string;
  summary: string;
  icon: ReactNode;
  screenshot?: { src: string; alt: string; caption: string };
  steps: { heading: string; detail: string }[];
  action?: { label: string; href: string };
}

const GUIDE_SECTIONS: GuideSection[] = [
  {
    id: "getting-started",
    title: "1. Map Navigation & 3D Terrain",
    summary: "Pan, zoom, tilt into 3D relief, and switch basemaps.",
    icon: <Compass className="h-4 w-4 text-accent" aria-hidden="true" />,
    screenshot: {
      src: "/images/help/map-overview.png",
      alt: "PlantGeo 3D map with the Map Manager panel open on the left",
      caption: "The main PlantGeo map opens with the Map Manager ready on the left.",
    },
    steps: [
      {
        heading: "Pan & zoom",
        detail:
          "Drag to pan and scroll (or use the + / − controls on the top right) to zoom into any parcel or watershed.",
      },
      {
        heading: "3D pitch & rotation",
        detail:
          "Hold right-click (or Ctrl + drag) to tilt the map and inspect bare-earth elevation, ridges, and drainage swales.",
      },
      {
        heading: "Switch basemaps",
        detail:
          "Open 'Map view' inside the Map Manager to toggle satellite imagery, topographic styles, or 3D terrain exaggeration.",
      },
    ],
  },
  {
    id: "map-layers",
    title: "2. Map Manager & Environmental Layers",
    summary: "Turn data layers on/off, adjust opacity, and inspect category reports.",
    icon: <Layers className="h-4 w-4 text-accent" aria-hidden="true" />,
    steps: [
      {
        heading: "Toggle any layer with the eye icon",
        detail:
          "Expand Fire, Water, Vegetation, Soil, Climate, or Land Context in the left Map Manager. Click the eye icon to load a layer onto the map.",
      },
      {
        heading: "Adjust opacity & time",
        detail:
          "Use each layer's percentage slider to blend overlapping datasets (e.g. burn history over soils), and use per-layer date controls when available.",
      },
      {
        heading: "Open category reports",
        detail:
          "Expand a category's report row (such as Fire Dashboard or Soil details) to inspect quantitative summaries for your current viewport.",
      },
    ],
  },
  {
    id: "regional-ai",
    title: "3. AI Regional Intelligence Agent",
    summary: "Click any point on the map for a synthesized environmental report.",
    icon: <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />,
    steps: [
      {
        heading: "Sign in & click a location",
        detail:
          "Sign in via the top bar, then click any spot on the map canvas to open the Regional Intelligence panel for those coordinates.",
      },
      {
        heading: "Review grounded findings",
        detail:
          "The agent pulls live context (fire risk, drought, MTBS burn history, soil, and water) and returns risk summaries, historical events, and ranked intervention strategies.",
      },
      {
        heading: "Ask follow-up questions",
        detail:
          "Use the chat box at the bottom of the report to ask site-specific questions (e.g. keyline spacing, species suitability, or wildfire buffers) and inspect the Data Freshness footer.",
      },
    ],
  },
  {
    id: "site-plans",
    title: "4. Site Plans & Sample Parcel",
    summary: "Create a private site workspace or explore the Ada County demo.",
    icon: <MapPin className="h-4 w-4 text-accent" aria-hidden="true" />,
    screenshot: {
      src: "/images/help/site-plan.png",
      alt: "Ada County Sample Plan workspace beside the interactive map",
      caption: "Explore the Ada County Sample Plan or name your own private site plan.",
    },
    steps: [
      {
        heading: "Explore the sample parcel",
        detail:
          "Open the Ada County Sample Plan to see how elevation contours, drainage lines, wetlands, and soil units come together on a real parcel.",
      },
      {
        heading: "Start your own plan",
        detail:
          "Click 'Plan a site' in the top bar. Guests get a private edit link saved in their browser; signed-in users save plans directly to their account.",
      },
      {
        heading: "Reference tools & systems",
        detail:
          "Attach optional Aevani preview catalogue items to your layout to plan materials and systems alongside your spatial notes.",
      },
    ],
    action: { label: "Open Sample Plan", href: "/plan/sample-ada-county" },
  },
  {
    id: "community-feed",
    title: "5. Community Requests & Review Feed",
    summary: "Share regenerative strategy requests and review pending proposals.",
    icon: <Users className="h-4 w-4 text-accent" aria-hidden="true" />,
    screenshot: {
      src: "/images/help/community.png",
      alt: "PlantGeo Community page for public strategy requests",
      caption: "Post public strategy requests or review pending proposals in the Feed.",
    },
    steps: [
      {
        heading: "Post a strategy request",
        detail:
          "Visit Community to record where keyline earthworks, silvopasture, reforestation, biochar, water harvesting, or cover cropping should go.",
      },
      {
        heading: "Browse the Review Feed",
        detail:
          "Signed-in members can inspect intervention proposals awaiting expert review in the Feed; approved proposals become public on the map.",
      },
    ],
    action: { label: "Visit Community", href: "/community" },
  },
  {
    id: "shortcuts",
    title: "6. Keyboard Shortcuts & Field Guides",
    summary: "Fast navigation keys and in-depth reading.",
    icon: <Keyboard className="h-4 w-4 text-accent" aria-hidden="true" />,
    steps: [
      {
        heading: "Ctrl / Cmd + K",
        detail: "Jump directly to the Map Manager's Search Places input.",
      },
      {
        heading: "Escape",
        detail: "Close the Help Guide, dropdown menus, or active onboarding bubble.",
      },
      {
        heading: "Read the Field Guides",
        detail:
          "Open Learn → Guides in the top bar for practical walkthroughs on reading drainage, microclimates, and soils before staking beds.",
      },
    ],
    action: { label: "Read Field Guides", href: "/guides" },
  },
];

export function HelpGuideDrawer() {
  const helpOpen = useHelpTourStore((s) => s.helpOpen);
  const closeHelp = useHelpTourStore((s) => s.closeHelp);
  const startTour = useHelpTourStore((s) => s.startTour);
  const pathname = usePathname();

  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    "getting-started": true,
    "map-layers": false,
    "regional-ai": false,
    "site-plans": false,
    "community-feed": false,
    shortcuts: false,
  });

  useEffect(() => {
    if (!helpOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") closeHelp();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [helpOpen, closeHelp]);

  function toggleSection(id: string) {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function expandAll(open: boolean) {
    const next: Record<string, boolean> = {};
    for (const section of GUIDE_SECTIONS) next[section.id] = open;
    setExpanded(next);
  }

  function handleStartTour() {
    if (pathname !== "/") {
      closeHelp();
      try {
        window.localStorage.removeItem("plantgeo-onboarding-v1-seen");
      } catch {
        // ignore storage errors
      }
      window.location.assign("/");
    } else {
      startTour();
    }
  }

  if (!helpOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label="PlantGeo Help Guide"
      data-testid="help-guide-drawer"
      className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-rule bg-paper text-ink shadow-2xl"
      style={{
        top: "var(--application-top-bar-height)",
        bottom: "var(--application-site-footer-height)",
      }}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-rule px-4 py-3">
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="font-editorial-display text-base font-bold text-ink">
            PlantGeo Help Guide
          </h2>
        </div>
        <button
          type="button"
          onClick={closeHelp}
          aria-label="Collapse Help Guide"
          className={cn(
            "rounded p-1.5 text-ink-muted transition-colors hover:text-ink",
            editorialFocusRing
          )}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Quick actions bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule-faint bg-rule-faint/10 px-4 py-2.5">
        <button
          type="button"
          onClick={handleStartTour}
          className={cn(
            "inline-flex items-center gap-1.5 rounded bg-accent px-3 py-1.5 font-editorial-label text-xs font-semibold text-accent-ink uppercase transition-opacity hover:opacity-90",
            editorialFocusRingInverse
          )}
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          Start Interactive Tour
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => expandAll(true)}
            className={cn(
              "font-editorial-label text-xs text-ink-muted uppercase hover:text-ink",
              editorialFocusRing
            )}
          >
            Expand all
          </button>
          <span className="text-rule-faint" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            onClick={() => expandAll(false)}
            className={cn(
              "font-editorial-label text-xs text-ink-muted uppercase hover:text-ink",
              editorialFocusRing
            )}
          >
            Collapse all
          </button>
        </div>
      </div>

      {/* Scrollable collapsible sections */}
      <div className="flex-1 space-y-2 overflow-y-auto p-4">
        <p className="text-xs leading-relaxed text-ink-muted">
          Everything you can do with PlantGeo—from reading 3D terrain and environmental data layers
          to running AI regional intelligence and saving site plans. Click any section below to
          expand or collapse it.
        </p>

        {GUIDE_SECTIONS.map((section) => {
          const isOpen = Boolean(expanded[section.id]);
          return (
            <section
              key={section.id}
              className="overflow-hidden rounded-md border border-rule-faint bg-paper"
            >
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggleSection(section.id)}
                className={cn(
                  "flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left transition-colors hover:bg-rule-faint/15",
                  editorialFocusRing
                )}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  {section.icon}
                  <div className="min-w-0">
                    <div className="font-editorial-display text-sm font-bold text-ink">
                      {section.title}
                    </div>
                    <div className="truncate text-xs text-ink-muted">{section.summary}</div>
                  </div>
                </div>
                <ChevronDown
                  className={cn(
                    "h-4 w-4 shrink-0 text-ink-muted transition-transform",
                    isOpen && "rotate-180"
                  )}
                  aria-hidden="true"
                />
              </button>

              {isOpen && (
                <div className="space-y-3 border-t border-rule-faint px-3.5 py-3">
                  {section.screenshot && (
                    <figure className="overflow-hidden rounded border border-rule-faint">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={section.screenshot.src}
                        alt={section.screenshot.alt}
                        className="h-auto w-full object-cover"
                        loading="lazy"
                      />
                      <figcaption className="bg-rule-faint/10 px-2.5 py-1.5 text-[11px] text-ink-muted">
                        {section.screenshot.caption}
                      </figcaption>
                    </figure>
                  )}

                  <ul className="space-y-2.5">
                    {section.steps.map((step) => (
                      <li key={step.heading} className="text-xs leading-relaxed">
                        <span className="font-semibold text-ink">{step.heading}: </span>
                        <span className="text-ink-muted">{step.detail}</span>
                      </li>
                    ))}
                  </ul>

                  {section.action && (
                    <div className="pt-1">
                      <Link
                        href={section.action.href}
                        onClick={closeHelp}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded border border-rule px-3 py-1.5 font-editorial-label text-xs text-ink uppercase transition-colors hover:border-accent hover:text-accent",
                          editorialFocusRing
                        )}
                      >
                        <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        {section.action.label}
                      </Link>
                    </div>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
