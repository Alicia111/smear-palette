/**
 * Pigment calibration: teach the app what *your* tubes of paint actually do.
 *
 * Two measurements per pigment, both optional:
 *  1. Masstone (本色) — the paint brushed out on its own. Replaces the preset hex.
 *  2. Tint test (加白測試) — 1 part paint + N parts white, and the colour that
 *     came out. From that we fit the paint's tinting strength: how hard it
 *     pushes a mix compared with the default. Phthalo is famously strong,
 *     earth colours are weak, and brands differ.
 *
 * The recipe solver uses strength as a concentration multiplier, so a strong
 * paint gets a smaller share. Stored in localStorage; nothing leaves the browser.
 */
import { hexToLin, mixToXYZ, preparePigment, xyzToLin, linToSrgb8Exact } from './pigment';
import { deltaE2000, xyzToLab } from './recipe';
import type { Pigment } from './pigments';

export interface Calibration {
  hex?: string;                                   // measured masstone
  strength?: number;                              // fitted tinting strength (1 = default)
  tint?: { white: number; hex: string; deltaE: number }; // the test it came from
}

const LS = 'smear.calibration';
let store: Record<string, Calibration> = (() => {
  try { return JSON.parse(localStorage.getItem(LS) ?? '{}') ?? {}; } catch { return {}; }
})();
const persist = () => { try { localStorage.setItem(LS, JSON.stringify(store)); } catch { /* full or blocked */ } };

export const getCalibration = (id: string): Calibration | undefined => store[id];
export const calibratedIds = () => Object.keys(store);

export function setCalibration(id: string, cal: Calibration | null) {
  if (!cal || (!cal.hex && cal.strength == null)) delete store[id];
  else store[id] = cal;
  persist();
}

/** The pigment as the rest of the app should see it: measured hex + strength. */
export function applyCalibration(p: Pigment): Pigment {
  const c = store[p.id];
  if (!c) return p;
  return { ...p, hex: c.hex ?? p.hex, strength: c.strength ?? p.strength };
}

const hexOf = (lin: [number, number, number]) =>
  '#' + lin.map((v) => linToSrgb8Exact(v).toString(16).padStart(2, '0')).join('').toUpperCase();

function labOfMix(pigHex: string, s: number, whiteHex: string, sw: number, whiteParts: number) {
  const xyz = new Float64Array(3);
  const pig = { ...preparePigment(hexToLin(pigHex)), lum: s };
  const white = { ...preparePigment(hexToLin(whiteHex)), lum: sw };
  mixToXYZ([white, pig], [whiteParts, 1], xyz);
  return { lab: xyzToLab(xyz), hex: hexOf(xyzToLin(xyz)) };
}

/**
 * Fit tinting strength from a tint test: 1 part pigment + `whiteParts` of white
 * gave `measuredHex`. Golden-section search on log(strength) in [1/20, 20].
 */
export function fitStrength(
  pigmentHex: string,
  white: Pigment,
  whiteParts: number,
  measuredHex: string,
): { strength: number; deltaE: number; predictedHex: string } {
  const target = (() => {
    const xyz = new Float64Array(3);
    mixToXYZ([preparePigment(hexToLin(measuredHex))], [1], xyz);
    return xyzToLab(xyz);
  })();
  const sw = white.strength ?? 1;
  const err = (logS: number) => deltaE2000(target, labOfMix(pigmentHex, Math.exp(logS), white.hex, sw, whiteParts).lab);
  let a = Math.log(1 / 20), b = Math.log(20);
  const g = (Math.sqrt(5) - 1) / 2;
  let c = b - g * (b - a), d = a + g * (b - a);
  let fc = err(c), fd = err(d);
  for (let i = 0; i < 60; i++) {
    if (fc < fd) { b = d; d = c; fd = fc; c = b - g * (b - a); fc = err(c); }
    else { a = c; c = d; fc = fd; d = a + g * (b - a); fd = err(d); }
  }
  const strength = Math.exp((a + b) / 2);
  const res = labOfMix(pigmentHex, strength, white.hex, sw, whiteParts);
  return { strength, deltaE: deltaE2000(target, res.lab), predictedHex: res.hex };
}

/** What the app currently predicts for the tint test, for the "before" preview. */
export function predictTint(pigment: Pigment, white: Pigment, whiteParts: number): string {
  return labOfMix(pigment.hex, pigment.strength ?? 1, white.hex, white.strength ?? 1, whiteParts).hex;
}

export function describeStrength(s: number): string {
  if (s >= 1.6) return '比預設強很多，一點點就很有存在感';
  if (s >= 1.15) return '比預設強一些';
  if (s > 0.87) return '跟預設差不多';
  if (s > 0.6) return '比預設弱一些';
  return '比預設弱很多，要多加一點才看得出來';
}
