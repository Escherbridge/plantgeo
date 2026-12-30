"use client";

import { Compass, Lock, MapPin } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";

interface SitePreviewCardProps {
  id: string;
  name: string;
  typeLabel: string;
  statusLabel: string;
  geojson?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  anonymized?: boolean;
}

type Coord = [number, number];

function extractRingsAndPoints(geojson: string | null | undefined): {
  kind: "Polygon" | "LineString" | "Point";
  paths: Coord[][];
} {
  if (!geojson) return { kind: "Point", paths: [] };
  try {
    const parsed = JSON.parse(geojson) as {
      type?: string;
      coordinates?: unknown;
    };
    if (parsed.type === "Polygon" && Array.isArray(parsed.coordinates)) {
      const rings = (parsed.coordinates as Coord[][]).filter(
        (ring) => Array.isArray(ring) && ring.length >= 3
      );
      if (rings.length > 0) return { kind: "Polygon", paths: rings };
    }
    if (parsed.type === "MultiPolygon" && Array.isArray(parsed.coordinates)) {
      const rings: Coord[][] = [];
      for (const poly of parsed.coordinates as Coord[][][]) {
        if (Array.isArray(poly) && Array.isArray(poly[0]) && poly[0].length >= 3) {
          rings.push(poly[0]);
        }
      }
      if (rings.length > 0) return { kind: "Polygon", paths: rings };
    }
    if (parsed.type === "LineString" && Array.isArray(parsed.coordinates)) {
      const line = parsed.coordinates as Coord[];
      if (line.length >= 2) return { kind: "LineString", paths: [line] };
    }
    if (parsed.type === "Point" && Array.isArray(parsed.coordinates)) {
      const pt = parsed.coordinates as Coord;
      if (pt.length >= 2) return { kind: "Point", paths: [[pt]] };
    }
  } catch {
    // Fallback to point preview
  }
  return { kind: "Point", paths: [] };
}

function projectToSvg(paths: Coord[][], width: number, height: number, pad: number): string[] {
  const allPoints = paths.flat();
  if (allPoints.length === 0) return [];

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const [lon, lat] of allPoints) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (lon < minX) minX = lon;
    if (lon > maxX) maxX = lon;
    if (lat < minY) minY = lat;
    if (lat > maxY) maxY = lat;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return [];

  const spanX = Math.max(maxX - minX, 0.0001);
  const spanY = Math.max(maxY - minY, 0.0001);
  const availW = width - pad * 2;
  const availH = height - pad * 2;
  const scale = Math.min(availW / spanX, availH / spanY);
  const offsetX = pad + (availW - spanX * scale) / 2;
  const offsetY = pad + (availH - spanY * scale) / 2;

  return paths.map((ring) =>
    ring
      .map(([lon, lat], idx) => {
        const x = offsetX + (lon - minX) * scale;
        const y = height - (offsetY + (lat - minY) * scale);
        return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ")
  );
}

/**
 * Visual image-post style preview card for a site on `/feed`.
 * Renders the site's actual GeoJSON polygon/line/point over a dark topo grid.
 */
export function SitePreviewCard({
  id,
  name,
  typeLabel,
  statusLabel,
  geojson,
  latitude,
  longitude,
  anonymized = false,
}: SitePreviewCardProps) {
  const { kind, svgPaths } = useMemo(() => {
    const extracted = extractRingsAndPoints(geojson);
    return {
      kind: extracted.kind,
      svgPaths:
        extracted.kind === "Point"
          ? []
          : projectToSvg(extracted.paths, 480, 240, 38),
    };
  }, [geojson]);

  const coordDigits = anonymized ? 2 : 4;
  const hasCoords =
    latitude !== null &&
    latitude !== undefined &&
    longitude !== null &&
    longitude !== undefined &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude);

  return (
    <Link
      href={`/sites/${id}`}
      aria-label={`Preview of ${name}`}
      className="group relative block aspect-[16/9] w-full overflow-hidden rounded-lg border border-rule-faint bg-[#0b1322] transition-colors hover:border-accent"
    >
      <svg
        viewBox="0 0 480 240"
        className="h-full w-full"
        role="img"
        aria-label={`${kind} map preview for ${name}`}
      >
        <defs>
          <pattern id={`grid-${id}`} width="32" height="32" patternUnits="userSpaceOnUse">
            <path
              d="M 32 0 L 0 0 0 32"
              fill="none"
              stroke="rgba(148,163,184,0.10)"
              strokeWidth="1"
            />
          </pattern>
          <radialGradient id={`glow-${id}`} cx="50%" cy="50%" r="55%">
            <stop offset="0%" stopColor="rgba(16,185,129,0.22)" />
            <stop offset="100%" stopColor="rgba(11,19,34,0)" />
          </radialGradient>
        </defs>

        <rect width="480" height="240" fill="#0b1322" />
        <rect width="480" height="240" fill={`url(#grid-${id})`} />
        <rect width="480" height="240" fill={`url(#glow-${id})`} />

        {/* Subtle topographic contour arcs */}
        <path
          d="M -20 190 Q 120 135 250 165 T 500 120"
          fill="none"
          stroke="rgba(52,211,153,0.12)"
          strokeWidth="1.2"
        />
        <path
          d="M -20 220 Q 150 165 280 195 T 500 155"
          fill="none"
          stroke="rgba(52,211,153,0.08)"
          strokeWidth="1.2"
        />

        {kind === "Polygon" &&
          svgPaths.map((d, idx) => (
            <path
              key={idx}
              d={`${d} Z`}
              fill="rgba(16,185,129,0.26)"
              stroke="#34d399"
              strokeWidth="2.5"
              strokeLinejoin="round"
            />
          ))}

        {kind === "LineString" &&
          svgPaths.map((d, idx) => (
            <path
              key={idx}
              d={d}
              fill="none"
              stroke="#34d399"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}

        {kind === "Point" && (
          <g>
            <circle cx="240" cy="120" r="28" fill="rgba(16,185,129,0.18)" stroke="#34d399" strokeWidth="1.5" />
            <circle cx="240" cy="120" r="8" fill="#10b981" stroke="#ffffff" strokeWidth="2.5" />
          </g>
        )}
      </svg>

      {/* Top overlay pills */}
      <div className="pointer-events-none absolute inset-x-3 top-3 flex items-center justify-between gap-2">
        <span className="rounded bg-black/70 px-2 py-0.5 font-editorial-label text-[10px] font-semibold tracking-wider text-emerald-300 uppercase backdrop-blur-sm">
          {typeLabel}
        </span>
        <div className="flex items-center gap-1.5">
          {anonymized && (
            <span className="inline-flex items-center gap-1 rounded bg-black/70 px-2 py-0.5 font-editorial-label text-[10px] text-slate-300 uppercase backdrop-blur-sm">
              <Lock className="h-2.5 w-2.5" aria-hidden="true" />
              ~1 km
            </span>
          )}
          <span className="rounded bg-black/70 px-2 py-0.5 font-editorial-label text-[10px] text-slate-200 uppercase backdrop-blur-sm">
            {statusLabel}
          </span>
        </div>
      </div>

      {/* Bottom coordinate & geometry bar */}
      <div className="pointer-events-none absolute inset-x-3 bottom-2.5 flex items-center justify-between gap-2 text-[11px] text-slate-300">
        <span className="inline-flex items-center gap-1 rounded bg-black/65 px-2 py-0.5 font-mono backdrop-blur-sm">
          <MapPin className="h-3 w-3 text-emerald-400" aria-hidden="true" />
          {hasCoords
            ? `${latitude.toFixed(coordDigits)}°, ${longitude.toFixed(coordDigits)}°`
            : "Location recorded"}
        </span>
        <span className="inline-flex items-center gap-1 rounded bg-black/65 px-2 py-0.5 font-editorial-label text-[10px] uppercase backdrop-blur-sm">
          <Compass className="h-3 w-3 text-emerald-400" aria-hidden="true" />
          {kind}
        </span>
      </div>
    </Link>
  );
}
