/**
 * Pure Node.js (`node:zlib`) 8-bit RGB/RGBA PNG decoder and Terrarium DEM
 * subgrid sampler feeding `buildIsobands` (`@/lib/geo/isobands`).
 *
 * Avoids native image dependencies (`sharp`, `canvas`) so terrain-contour
 * site derivation runs cleanly in every Node.js runtime and test environment.
 */
import { inflateSync } from "node:zlib";
import type { FieldSample } from "@/lib/geo/isobands";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const MAX_DIMENSION = 2048;
const METERS_PER_DEGREE_LAT = 111_320;

export interface DecodedPng {
  width: number;
  height: number;
  channels: 3 | 4;
  data: Uint8Array;
}

export interface TileCoord {
  z: number;
  x: number;
  y: number;
  pixelX: number;
  pixelY: number;
}

export interface TerrariumSubgrid {
  samples: FieldSample[];
  stepDegrees: number;
  centerElevationMeters: number;
  minElevationMeters: number;
  maxElevationMeters: number;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decodes an 8-bit non-interlaced RGB (colorType 2) or RGBA (colorType 6) PNG.
 */
export function decodePngRgb(bytes: Uint8Array): DecodedPng {
  if (bytes.length < 33) {
    throw new Error("Invalid PNG: buffer too short");
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error("Invalid PNG: signature mismatch");
    }
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let channels: 3 | 4 | 0 = 0;
  let ihdrSeen = false;
  const idatChunks: Uint8Array[] = [];

  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) {
      throw new Error(`Invalid PNG: truncated ${type} chunk`);
    }

    if (type === "IHDR") {
      if (length !== 13) throw new Error("Invalid PNG: malformed IHDR length");
      width = readUint32BE(bytes, dataStart);
      height = readUint32BE(bytes, dataStart + 4);
      const bitDepth = bytes[dataStart + 8];
      const colorType = bytes[dataStart + 9];
      const compressionMethod = bytes[dataStart + 10];
      const filterMethod = bytes[dataStart + 11];
      const interlaceMethod = bytes[dataStart + 12];

      if (width === 0 || height === 0 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
        throw new Error(`Unsupported PNG dimensions: ${width}x${height}`);
      }
      if (bitDepth !== 8) {
        throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
      }
      if (colorType !== 2 && colorType !== 6) {
        throw new Error(`Unsupported PNG color type: ${colorType}`);
      }
      if (compressionMethod !== 0 || filterMethod !== 0 || interlaceMethod !== 0) {
        throw new Error("Unsupported PNG compression, filter, or interlace method");
      }
      channels = colorType === 2 ? 3 : 4;
      ihdrSeen = true;
    } else if (type === "IDAT") {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }

    offset = dataEnd + 4;
  }

  if (!ihdrSeen || channels === 0 || idatChunks.length === 0) {
    throw new Error("Invalid PNG: missing IHDR or IDAT chunks");
  }

  let totalCompressed = 0;
  for (const chunk of idatChunks) totalCompressed += chunk.byteLength;
  const compressed = new Uint8Array(totalCompressed);
  let pos = 0;
  for (const chunk of idatChunks) {
    compressed.set(chunk, pos);
    pos += chunk.byteLength;
  }

  const stride = width * channels;
  const expectedRawLength = height * (stride + 1);
  const inflated = inflateSync(compressed, { maxOutputLength: expectedRawLength + 1024 });
  if (inflated.byteLength < expectedRawLength) {
    throw new Error("Invalid PNG: decompressed scanlines shorter than expected");
  }

  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const rawRowStart = y * (stride + 1);
    const filterType = inflated[rawRowStart];
    const rowOut = y * stride;
    const prevRowOut = (y - 1) * stride;

    for (let i = 0; i < stride; i += 1) {
      const x = inflated[rawRowStart + 1 + i];
      const a = i >= channels ? pixels[rowOut + i - channels] : 0;
      const b = y > 0 ? pixels[prevRowOut + i] : 0;
      const c = y > 0 && i >= channels ? pixels[prevRowOut + i - channels] : 0;

      let recon: number;
      switch (filterType) {
        case 0:
          recon = x;
          break;
        case 1:
          recon = (x + a) & 0xff;
          break;
        case 2:
          recon = (x + b) & 0xff;
          break;
        case 3:
          recon = (x + ((a + b) >>> 1)) & 0xff;
          break;
        case 4:
          recon = (x + paethPredictor(a, b, c)) & 0xff;
          break;
        default:
          throw new Error(`Unsupported PNG scanline filter type: ${filterType}`);
      }
      pixels[rowOut + i] = recon;
    }
  }

  return { width, height, channels, data: pixels };
}

/** Mapzen / AWS Terrarium RGB-to-elevation decoding in meters. */
export function terrariumElevationMeters(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/** Converts WGS84 `(lon, lat)` to Web Mercator slippy tile coordinates + fractional pixel. */
export function lngLatToTileCoords(
  lon: number,
  lat: number,
  zoom: number,
  tileSize = 256
): TileCoord {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const n = 2 ** zoom;
  const xExact = ((lon + 180) / 360) * n;
  const latRad = (clampedLat * Math.PI) / 180;
  const yExact =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;

  const x = Math.max(0, Math.min(n - 1, Math.floor(xExact)));
  const y = Math.max(0, Math.min(n - 1, Math.floor(yExact)));
  return {
    z: zoom,
    x,
    y,
    pixelX: (xExact - x) * tileSize,
    pixelY: (yExact - y) * tileSize,
  };
}

/** Converts a fractional pixel `(px, py)` in tile `(z, x, y)` back to WGS84 `[lon, lat]`. */
export function tilePixelToLngLat(
  z: number,
  x: number,
  y: number,
  px: number,
  py: number,
  tileSize = 256
): [number, number] {
  const n = 2 ** z;
  const lon = ((x + px / tileSize) / n) * 360 - 180;
  const mercY = Math.PI * (1 - (2 * (y + py / tileSize)) / n);
  const lat = (Math.atan(Math.sinh(mercY)) * 180) / Math.PI;
  return [lon, lat];
}

function samplePixelElevation(png: DecodedPng, px: number, py: number): number {
  const clampedX = Math.max(0, Math.min(png.width - 1, px));
  const clampedY = Math.max(0, Math.min(png.height - 1, py));
  const x0 = Math.floor(clampedX);
  const y0 = Math.floor(clampedY);
  const x1 = Math.min(png.width - 1, x0 + 1);
  const y1 = Math.min(png.height - 1, y0 + 1);
  const fx = clampedX - x0;
  const fy = clampedY - y0;

  const readAt = (ix: number, iy: number): number => {
    const idx = (iy * png.width + ix) * png.channels;
    return terrariumElevationMeters(png.data[idx], png.data[idx + 1], png.data[idx + 2]);
  };

  const v00 = readAt(x0, y0);
  const v10 = readAt(x1, y0);
  const v01 = readAt(x0, y1);
  const v11 = readAt(x1, y1);

  return (
    v00 * (1 - fx) * (1 - fy) +
    v10 * fx * (1 - fy) +
    v01 * (1 - fx) * fy +
    v11 * fx * fy
  );
}

/**
 * Samples a regular `(lon, lat)` lattice from a decoded Terrarium PNG tile around
 * `(centerLon, centerLat)` suitable for passing directly into `buildIsobands`.
 */
export function sampleTerrariumSubgrid(
  png: DecodedPng,
  tile: { z: number; x: number; y: number },
  centerLon: number,
  centerLat: number,
  radiusMeters: number,
  gridSteps = 24
): TerrariumSubgrid {
  const steps = Math.max(6, Math.min(48, Math.floor(gridSteps)));
  const [west, north] = tilePixelToLngLat(tile.z, tile.x, tile.y, 0, 0, png.width);
  const [east, south] = tilePixelToLngLat(tile.z, tile.x, tile.y, png.width, png.height, png.width);

  const cosLat = Math.max(0.1, Math.cos((centerLat * Math.PI) / 180));
  const halfLatDeg = radiusMeters / METERS_PER_DEGREE_LAT;
  const halfLonDeg = radiusMeters / (METERS_PER_DEGREE_LAT * cosLat);

  const minLon = Math.max(west, centerLon - halfLonDeg);
  const maxLon = Math.min(east, centerLon + halfLonDeg);
  const minLat = Math.max(south, centerLat - halfLatDeg);
  const maxLat = Math.min(north, centerLat + halfLatDeg);

  const spanLon = Math.max(1e-6, maxLon - minLon);
  const spanLat = Math.max(1e-6, maxLat - minLat);
  // Uniform step in degrees on both axes so `buildIsobands` maps every node onto a clean lattice.
  const stepDegrees = Math.max(spanLon, spanLat) / steps;
  const cols = Math.max(2, Math.floor(spanLon / stepDegrees));
  const rows = Math.max(2, Math.floor(spanLat / stepDegrees));

  const n = 2 ** tile.z;
  const toTilePixel = (lon: number, lat: number): [number, number] => {
    const xExact = ((lon + 180) / 360) * n;
    const latRad = (lat * Math.PI) / 180;
    const yExact =
      ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
    return [(xExact - tile.x) * png.width, (yExact - tile.y) * png.height];
  };

  const samples: FieldSample[] = [];
  let minElevationMeters = Number.POSITIVE_INFINITY;
  let maxElevationMeters = Number.NEGATIVE_INFINITY;

  for (let col = 0; col <= cols; col += 1) {
    const lon = minLon + col * stepDegrees;
    for (let row = 0; row <= rows; row += 1) {
      const lat = minLat + row * stepDegrees;
      const [px, py] = toTilePixel(lon, lat);
      const value = samplePixelElevation(png, px, py);
      if (value < minElevationMeters) minElevationMeters = value;
      if (value > maxElevationMeters) maxElevationMeters = value;
      samples.push({ lon, lat, value });
    }
  }

  const [centerPx, centerPy] = toTilePixel(centerLon, centerLat);
  const centerElevationMeters = samplePixelElevation(png, centerPx, centerPy);

  return {
    samples,
    stepDegrees,
    centerElevationMeters,
    minElevationMeters,
    maxElevationMeters,
  };
}
