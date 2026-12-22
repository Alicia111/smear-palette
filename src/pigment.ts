/**
 * Pigment mixing engine.
 *
 * Implements the same Kubelka–Munk approach as spectral.js, but rewritten
 * for per-pixel use: no object allocation, flat typed arrays, scratch buffers.
 *
 * Pipeline for one mix:
 *   linear RGB → reflectance curve R(λ) (7 base spectra)
 *   R → K/S  (absorption / scattering ratio)
 *   weighted average of K/S  (this is where "paint" mixing happens)
 *   K/S → R → XYZ → linear RGB
 *
 * All colours inside the engine are LINEAR RGB in [0, 1].
 */
import { BASE_SPECTRA, CMF } from './spectralData';

const N = 38;

// Flatten tables into Float64Arrays for fast inner loops.
const SW = Float64Array.from(BASE_SPECTRA.W);
const SC = Float64Array.from(BASE_SPECTRA.C);
const SM = Float64Array.from(BASE_SPECTRA.M);
const SY = Float64Array.from(BASE_SPECTRA.Y);
const SR = Float64Array.from(BASE_SPECTRA.R);
const SG = Float64Array.from(BASE_SPECTRA.G);
const SB = Float64Array.from(BASE_SPECTRA.B);
const CX = Float64Array.from(CMF[0]);
const CY = Float64Array.from(CMF[1]);
const CZ = Float64Array.from(CMF[2]);

// Scratch buffers (reused every call → zero GC pressure while painting).
const ksA = new Float64Array(N);
const ksB = new Float64Array(N);

/** Linear RGB → K/S curve, written into `out`. */
function linToKS(r: number, g: number, b: number, out: Float64Array): void {
  // Split the colour into white + secondary (CMY) + primary (RGB) parts.
  const w = Math.min(r, g, b);
  r -= w;
  g -= w;
  b -= w;
  const c = Math.min(g, b);
  const m = Math.min(r, b);
  const y = Math.min(r, g);
  const pr = Math.max(0, Math.min(r - b, r - g));
  const pg = Math.max(0, Math.min(g - b, g - r));
  const pb = Math.max(0, Math.min(b - g, b - r));

  for (let i = 0; i < N; i++) {
    let R = w * SW[i] + c * SC[i] + m * SM[i] + y * SY[i] + pr * SR[i] + pg * SG[i] + pb * SB[i];
    if (R < 1e-9) R = 1e-9;
    const k = 1 - R;
    out[i] = (k * k) / (2 * R);
  }
}

/** Relative luminance of a linear RGB colour (never 0). */
function luminance(r: number, g: number, b: number): number {
  return Math.max(1e-6, 0.21263900587151027 * r + 0.715168678767756 * g + 0.07219231536073371 * b);
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/**
 * Mix two linear-RGB colours as paint.
 * `wa` / `wb` are paint AMOUNTS (any non-negative scale; only the ratio matters).
 * Result is written into `out` (length ≥ 3, at `o`).
 */
export function mixPaint(
  ar: number, ag: number, ab: number, wa: number,
  br: number, bg: number, bb: number, wb: number,
  out: Float32Array | Float64Array, o = 0,
): void {
  // Trivial cases: skip the spectral maths entirely.
  if (wb <= 1e-6) { out[o] = ar; out[o + 1] = ag; out[o + 2] = ab; return; }
  if (wa <= 1e-6) { out[o] = br; out[o + 1] = bg; out[o + 2] = bb; return; }

  linToKS(ar, ag, ab, ksA);
  linToKS(br, bg, bb, ksB);

  // Concentration weighting follows spectral.js (amount × luminance),
  // which keeps dark pigments from overpowering everything.
  const ca = wa * luminance(ar, ag, ab);
  const cb = wb * luminance(br, bg, bb);
  const inv = 1 / (ca + cb);

  let X = 0, Y = 0, Z = 0;
  for (let i = 0; i < N; i++) {
    const ks = (ksA[i] * ca + ksB[i] * cb) * inv;
    const R = 1 + ks - Math.sqrt(ks * ks + 2 * ks); // K/S → reflectance
    X += CX[i] * R;
    Y += CY[i] * R;
    Z += CZ[i] * R;
  }

  // XYZ → linear sRGB
  out[o] = clamp01(3.2409699419045226 * X - 1.537383177570094 * Y - 0.4986107602930034 * Z);
  out[o + 1] = clamp01(-0.9692436362808796 * X + 1.8759675015077202 * Y + 0.04155505740717559 * Z);
  out[o + 2] = clamp01(0.05563007969699366 * X - 0.20397695888897652 * Y + 1.0569715142428786 * Z);
}

/** Plain linear-RGB averaging — the "digital" way, kept for comparison. */
export function mixRGB(
  ar: number, ag: number, ab: number, wa: number,
  br: number, bg: number, bb: number, wb: number,
  out: Float32Array | Float64Array, o = 0,
): void {
  const s = wa + wb;
  if (s <= 1e-9) { out[o] = ar; out[o + 1] = ag; out[o + 2] = ab; return; }
  const t = wb / s;
  out[o] = ar + (br - ar) * t;
  out[o + 1] = ag + (bg - ag) * t;
  out[o + 2] = ab + (bb - ab) * t;
}

export type MixFn = typeof mixPaint;

// ---------------------------------------------------------------------------
// sRGB ⇄ linear helpers
// ---------------------------------------------------------------------------

/** 8-bit sRGB → linear lookup table. */
export const SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const x = i / 255;
  SRGB_TO_LIN[i] = x > 0.04045 ? ((x + 0.055) / 1.055) ** 2.4 : x / 12.92;
}

/** linear → 8-bit sRGB lookup table (4096 steps is plenty for display). */
const LIN_LUT_SIZE = 4096;
const LIN_TO_SRGB = new Uint8ClampedArray(LIN_LUT_SIZE + 1);
for (let i = 0; i <= LIN_LUT_SIZE; i++) {
  const x = i / LIN_LUT_SIZE;
  const s = x > 0.0031308 ? 1.055 * x ** (1 / 2.4) - 0.055 : x * 12.92;
  LIN_TO_SRGB[i] = Math.round(s * 255);
}

/** Fast linear → 8-bit sRGB (for rendering). */
export function linToSrgb8(x: number): number {
  return LIN_TO_SRGB[(clamp01(x) * LIN_LUT_SIZE + 0.5) | 0];
}

/** Exact linear → 8-bit sRGB (for colour readouts). */
export function linToSrgb8Exact(x: number): number {
  x = clamp01(x);
  const s = x > 0.0031308 ? 1.055 * x ** (1 / 2.4) - 0.055 : x * 12.92;
  return Math.round(s * 255);
}

export function hexToLin(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.replace(/./g, (c) => c + c) : h;
  const n = parseInt(full.slice(0, 6), 16);
  return [SRGB_TO_LIN[(n >> 16) & 255], SRGB_TO_LIN[(n >> 8) & 255], SRGB_TO_LIN[n & 255]];
}

// ---------------------------------------------------------------------------
// Multi-pigment helpers (used by the recipe solver)
// ---------------------------------------------------------------------------

/** A pigment prepared for fast repeated mixing. */
export interface PreparedPigment {
  ks: Float64Array; // K/S curve
  lum: number;      // luminance, part of the concentration weighting
}

export function preparePigment(lin: [number, number, number]): PreparedPigment {
  const ks = new Float64Array(N);
  linToKS(lin[0], lin[1], lin[2], ks);
  return { ks, lum: luminance(lin[0], lin[1], lin[2]) };
}

/**
 * Mix any number of prepared pigments by parts (same weighting as mixPaint)
 * and return CIE XYZ (D65, white Y ≈ 1) in `out`. Unclamped, so colour
 * differences stay meaningful even outside sRGB.
 */
export function mixToXYZ(pigs: PreparedPigment[], parts: ArrayLike<number>, out: Float64Array): void {
  let total = 0;
  for (let k = 0; k < pigs.length; k++) total += parts[k] * pigs[k].lum;
  const inv = total > 0 ? 1 / total : 0;
  let X = 0, Y = 0, Z = 0;
  for (let i = 0; i < N; i++) {
    let ks = 0;
    for (let k = 0; k < pigs.length; k++) ks += pigs[k].ks[i] * parts[k] * pigs[k].lum;
    ks *= inv;
    const R = 1 + ks - Math.sqrt(ks * ks + 2 * ks);
    X += CX[i] * R; Y += CY[i] * R; Z += CZ[i] * R;
  }
  out[0] = X; out[1] = Y; out[2] = Z;
}

export function xyzToLin(xyz: ArrayLike<number>): [number, number, number] {
  const [X, Y, Z] = [xyz[0], xyz[1], xyz[2]];
  return [
    clamp01(3.2409699419045226 * X - 1.537383177570094 * Y - 0.4986107602930034 * Z),
    clamp01(-0.9692436362808796 * X + 1.8759675015077202 * Y + 0.04155505740717559 * Z),
    clamp01(0.05563007969699366 * X - 0.20397695888897652 * Y + 1.0569715142428786 * Z),
  ];
}
