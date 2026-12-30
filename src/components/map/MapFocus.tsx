"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { readMapFocus } from "@/lib/map/focus-params";
import { useMap } from "@/lib/map/map-context";
import { useInterventionDetailStore } from "@/stores/intervention-detail-store";
import { useMapStore } from "@/stores/map-store";

const FOCUS_MARKER_SOURCE_ID = "plantgeo-focus-site-source";
const FOCUS_HALO_LAYER_ID = "plantgeo-focus-site-halo";
const FOCUS_PIN_LAYER_ID = "plantgeo-focus-site-pin";

/**
 * Drives the camera from the URL so a place can be linked to from off the map
 * (the `/feed` "view on the map" links). Renders nothing.
 *
 * When `focusIntervention` is present, it also enables the interventions layer,
 * draws a high-contrast target marker on the map, and opens the intervention's
 * detail card so the user immediately sees what was labeled.
 */
export function MapFocus() {
  const map = useMap();
  const searchParams = useSearchParams();
  const appliedTargetRef = useRef<string | null>(null);

  useEffect(() => {
    if (!map) return;

    const focus = readMapFocus(searchParams);
    if (!focus) {
      appliedTargetRef.current = null;
      return;
    }

    const target = `${focus.longitude},${focus.latitude},${focus.zoom},${focus.interventionId ?? ""}`;
    if (appliedTargetRef.current === target) return;
    appliedTargetRef.current = target;

    const camera = {
      center: [focus.longitude, focus.latitude] as [number, number],
      zoom: focus.zoom,
    };

    // camera-cap-exempt: focus.zoom is already clamped to MAP_MAX_ZOOM by readMapFocus's
    // clampCameraZoom (focus-params.ts), the shared contract both the /feed writer and this reader obey.
    map.jumpTo(camera);

    if (focus.interventionId) {
      // Ensure interventions are visible on the map and open the site's detail card immediately.
      const mapStore = useMapStore.getState();
      if (!mapStore.activeLayers.includes("interventions")) {
        mapStore.toggleLayer("interventions");
      }
      useInterventionDetailStore.getState().openById(focus.interventionId);
    }

    // Draw a crisp highlight marker at the focused coordinates so the labeled site stands out immediately.
    if (
      typeof map.getSource === "function" &&
      typeof map.addSource === "function" &&
      typeof map.addLayer === "function"
    ) {
      const pointGeoJson: GeoJSON.FeatureCollection<GeoJSON.Point> = {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Point",
              coordinates: [focus.longitude, focus.latitude],
            },
            properties: {
              interventionId: focus.interventionId ?? "",
            },
          },
        ],
      };

      const paintMarker = () => {
        try {
          const existing = map.getSource(FOCUS_MARKER_SOURCE_ID) as
            | { setData?: (d: GeoJSON.FeatureCollection) => void }
            | undefined;
          if (existing && typeof existing.setData === "function") {
            existing.setData(pointGeoJson);
          } else if (!existing) {
            map.addSource(FOCUS_MARKER_SOURCE_ID, {
              type: "geojson",
              data: pointGeoJson,
            });
          }

          if (!map.getLayer(FOCUS_HALO_LAYER_ID)) {
            map.addLayer({
              id: FOCUS_HALO_LAYER_ID,
              type: "circle",
              source: FOCUS_MARKER_SOURCE_ID,
              paint: {
                "circle-radius": 18,
                "circle-color": "#10b981",
                "circle-opacity": 0.28,
                "circle-stroke-width": 2,
                "circle-stroke-color": "#34d399",
              },
            });
          }

          if (!map.getLayer(FOCUS_PIN_LAYER_ID)) {
            map.addLayer({
              id: FOCUS_PIN_LAYER_ID,
              type: "circle",
              source: FOCUS_MARKER_SOURCE_ID,
              paint: {
                "circle-radius": 7,
                "circle-color": "#10b981",
                "circle-stroke-width": 2.5,
                "circle-stroke-color": "#ffffff",
              },
            });
          }
        } catch {
          // Ignore transient style teardown races during map unmount
        }
      };

      if (typeof map.isStyleLoaded === "function" && map.isStyleLoaded()) {
        paintMarker();
      } else if (typeof map.once === "function") {
        map.once("style.load", paintMarker);
      }
    }
  }, [map, searchParams]);

  return null;
}
