/**
 * Recipe solver: "which of my paints, in what proportions, make this colour?"
 *
 * Uses Kubelka–Munk mixing on the same reflectance spectra as the palette,
 * with parts treated as real volumes (see `asVolume` below).
 *
 *  1. Every subset of 1–2 pigments is optimised; then the best subsets are
 *     extended one pigment at a time (beam search) up to `maxPigments`.
 *  2. Inside a subset, proportions are found by pattern search on the simplex:
 *     move a little paint from pigment j to pigment i, keep it if ΔE drops,
 *     shrink the step when nothing helps.
 *  3. Continuous proportions are turned into small whole-number parts
 *     (e.g. 9 : 6 : 4) that a person can actually measure.
 */
import { hexToLin, mixToXYZ, preparePigment, xyzToLin, type PreparedPigment } from './pigment';
import type { Pigment } from './pigments';

export interface RecipePart { pigment: Pigment; weight: number; parts: number }

export interface Recipe {
  parts: RecipePart[];          // sorted by amount, largest first
  deltaE: number;               // ΔE2000 of the exact proportions
  partsDeltaE: number;          // ΔE2000 when mixed with the whole-number parts
  lin: [number, number, number];// predicted mix (linear RGB, for display)
  recommended: boolean;
}

// ---------------------------------------------------------------------------
// Colour difference (CIE Lab + CIEDE2000)
// ---------------------------------------------------------------------------

const WHITE = [0.95047, 1, 1.08883]; // D65

export function xyzToLab(x: ArrayLike<number>): [number, number, number] {
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const fx = f(x[0] / WHITE[0]), fy = f(x[1] / WHITE[1]), fz = f(x[2] / WHITE[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIEDE2000 colour difference (Sharma et al. 2005). */
export function deltaE2000(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const [L1, a1, b1] = [a[0], a[1], a[2]];
  const [L2, a2, b2] = [b[0], b[1], b[2]];
  const rad = Math.PI / 180;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
  const Cm = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
  const a1p = a1 * (1 + G), a2p = a2 * (1 + G);
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const h = (x: number, y: number) => {
    if (x === 0 && y === 0) return 0;
    const v = Math.atan2(y, x) / rad;
    return v < 0 ? v + 360 : v;
  };
  const h1p = h(a1p, b1), h2p = h(a2p, b2);

  const dL = L2 - L1;
  const dC = C2p - C1p;
  let dh = 0;
  if (C1p * C2p !== 0) {
    dh = h2p - h1p;
    if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
  }
  const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin((dh / 2) * rad);

  const Lm = (L1 + L2) / 2;
  const Cmp = (C1p + C2p) / 2;
  let hm = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) > 180) hm += h1p + h2p < 360 ? 360 : -360;
    hm /= 2;
  }
  const T = 1 - 0.17 * Math.cos((hm - 30) * rad) + 0.24 * Math.cos(2 * hm * rad)
    + 0.32 * Math.cos((3 * hm + 6) * rad) - 0.2 * Math.cos((4 * hm - 63) * rad);
  const dTheta = 30 * Math.exp(-(((hm - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cmp ** 7 / (Cmp ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lm - 50) ** 2) / Math.sqrt(20 + (Lm - 50) ** 2);
  const Sc = 1 + 0.045 * Cmp;
  const Sh = 1 + 0.015 * Cmp * T;
  const Rt = -Math.sin(2 * dTheta * rad) * Rc;
  return Math.sqrt((dL / Sl) ** 2 + (dC / Sc) ** 2 + (dH / Sh) ** 2 + Rt * (dC / Sc) * (dH / Sh));
}

/** Plain-language reading of a ΔE2000 value. */
export function describeDeltaE(dE: number): string {
  if (dE < 1) return '幾乎看不出差異';
  if (dE < 2) return '仔細比對才看得出來';
  if (dE < 5) return '看得出差異，但是同一個色系';
  return '明顯不同，手上的顏料調不出這個顏色';
}

// ---------------------------------------------------------------------------
// Solver
// ---------------------------------------------------------------------------

interface Candidate { idx: number[]; w: number[]; dE: number }

const BEAM = 8;
const STEPS = [0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002];
const MIN_WEIGHT = 0.015; // anything less than ~1.5 % isn't worth measuring

export function solveRecipes(targetHex: string, pigments: Pigment[], maxPigments: number): Recipe[] {
  if (!pigments.length) return [];
  // Parts here are real volumes a person squeezes out, so every pigment gets the
  // same concentration weight (textbook single-constant Kubelka–Munk). The palette's
  // mixPaint additionally weights by luminance (spectral.js's choice, which keeps
  // on-screen smears pleasant) — but that would make dark paints look weak, and a
  // recipe would then ask for far too much black or phthalo.
  // A calibrated tinting strength scales that volume (strong paints need less).
  const asVolume = (pp: PreparedPigment, strength = 1): PreparedPigment => ({ ...pp, lum: strength });
  const prepared = pigments.map((p) => asVolume(preparePigment(hexToLin(p.hex)), p.strength));
  const xyz = new Float64Array(3);

  // Target goes through the same spectral path, so a single pigment matches itself exactly.
  mixToXYZ([preparePigment(hexToLin(targetHex))], [1], xyz);
  const target = xyzToLab(xyz);

  const evalMix = (pigs: PreparedPigment[], w: ArrayLike<number>) => {
    mixToXYZ(pigs, w, xyz);
    return deltaE2000(target, xyzToLab(xyz));
  };

  /** Pattern search over proportions for one subset of pigments. */
  const optimise = (idx: number[], start?: number[]): Candidate => {
    const pigs = idx.map((i) => prepared[i]);
    const k = idx.length;
    const w = start ? start.slice() : new Array(k).fill(1 / k);
    let best = evalMix(pigs, w);
    if (k > 1) {
      for (const step of STEPS) {
        let improved = true;
        for (let sweep = 0; improved && sweep < 12; sweep++) {
          improved = false;
          for (let i = 0; i < k; i++) {
            for (let j = 0; j < k; j++) {
              if (i === j || w[j] <= 0) continue;
              const d = Math.min(step, w[j]);
              w[i] += d; w[j] -= d;
              const e = evalMix(pigs, w);
              if (e < best - 1e-6) { best = e; improved = true; }
              else { w[i] -= d; w[j] += d; }
            }
          }
        }
      }
    }
    return { idx, w, dE: best };
  };

  /** Drop pigments that ended up negligible and re-score. */
  const prune = (c: Candidate): Candidate => {
    const keep = c.idx.map((_, n) => n).filter((n) => c.w[n] >= MIN_WEIGHT);
    if (keep.length === c.idx.length) return c;
    const idx = keep.map((n) => c.idx[n]);
    const sum = keep.reduce((s, n) => s + c.w[n], 0);
    return optimise(idx, keep.map((n) => c.w[n] / sum));
  };

  const key = (idx: number[]) => [...idx].sort((a, b) => a - b).join(',');
  const seen = new Map<string, Candidate>();
  const consider = (c: Candidate) => {
    const p = prune(c);
    const kk = key(p.idx);
    const prev = seen.get(kk);
    if (!prev || p.dE < prev.dE) seen.set(kk, p);
    return p;
  };

  // Level 1 & 2: exhaustive (n + n(n-1)/2 subsets — tiny for a paint box).
  const n = pigments.length;
  let level: Candidate[] = [];
  for (let i = 0; i < n; i++) level.push(consider(optimise([i])));
  if (maxPigments >= 2) {
    const pairs: Candidate[] = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) pairs.push(consider(optimise([i, j])));
    level = pairs;
  }
  // Level 3+: extend the best few subsets by one pigment each.
  for (let size = 3; size <= maxPigments; size++) {
    const beam = [...level].sort((a, b) => a.dE - b.dE).slice(0, BEAM);
    const next: Candidate[] = [];
    const tried = new Set<string>();
    for (const c of beam) {
      for (let add = 0; add < n; add++) {
        if (c.idx.includes(add)) continue;
        const idx = [...c.idx, add];
        const kk = key(idx);
        if (tried.has(kk)) continue;
        tried.add(kk);
        // Warm start: keep the old proportions and give the new pigment a little.
        const w = [...c.w.map((v) => v * 0.9), 0.1];
        next.push(consider(optimise(idx, w)));
      }
    }
    if (!next.length) break;
    level = next;
  }

  // One recipe per pigment count, kept only if the extra pigment clearly helps.
  const bestBySize = new Map<number, Candidate>();
  for (const c of seen.values()) {
    const prev = bestBySize.get(c.idx.length);
    if (!prev || c.dE < prev.dE) bestBySize.set(c.idx.length, c);
  }
  let picked: Candidate[] = [];
  for (let size = 1; size <= maxPigments; size++) {
    const c = bestBySize.get(size);
    if (!c) continue;
    const last = picked[picked.length - 1];
    if (!last || c.dE < last.dE - 0.5) picked.push(c);
  }
  // A clearly-off recipe (ΔE ≥ 5) is only noise when a better one is listed;
  // keep it only if nothing closer exists, so the user sees the honest best.
  const usable = picked.filter((c) => c.dE < 5);
  picked = usable.length ? usable : picked.slice(-1);

  const recipes = picked.map((c): Recipe => {
    const pigs = c.idx.map((i) => prepared[i]);
    const parts = toWholeParts(c.w, (p) => evalMix(pigs, p), c.dE);
    mixToXYZ(pigs, c.w, xyz);
    const lin = xyzToLin(xyz);
    const order = c.idx.map((_, k) => k).sort((a, b) => c.w[b] - c.w[a]);
    return {
      parts: order.map((k) => ({ pigment: pigments[c.idx[k]], weight: c.w[k], parts: parts.parts[k] })),
      deltaE: c.dE,
      partsDeltaE: parts.dE,
      lin,
      recommended: false,
    };
  });

  // Recommend the simplest recipe that's hard to tell apart; else the closest.
  const good = recipes.find((r) => r.partsDeltaE < 2);
  (good ?? recipes[recipes.length - 1]).recommended = true;
  return recipes;
}

/**
 * Smallest whole-number parts (every pigment ≥ 1 part) whose mix is within
 * 0.5 ΔE of the exact proportions; falls back to the best found up to 40 parts.
 */
function toWholeParts(w: number[], score: (p: number[]) => number, exactDE: number) {
  let best = { parts: w.map(() => 1), dE: Infinity };
  for (let total = w.length; total <= 40; total++) {
    const parts = w.map((v) => Math.max(1, Math.round(v * total)));
    const dE = score(parts);
    if (dE < best.dE) best = { parts, dE };
    if (dE <= exactDE + 0.5) return { parts, dE };
  }
  return best;
}

// ---------------------------------------------------------------------------
// Step-by-step instructions
// ---------------------------------------------------------------------------

/**
 * Plain-language mixing steps. Rule of thumb painters use: start from the
 * lightest, largest component and add darker, stronger paints a little at a time.
 */
export function mixingSteps(r: Recipe): string[] {
  const lum = (hex: string) => {
    const [R, G, B] = hexToLin(hex);
    return 0.2126 * R + 0.7152 * G + 0.0722 * B;
  };
  if (r.parts.length === 1) {
    return [`直接用${r.parts[0].pigment.name}就可以，不需要混色。`];
  }
  // Always light → dark: dark paints are strong, and over-darkening a mix
  // takes far more light paint to rescue than adding dark paint slowly.
  const [base, ...rest] = [...r.parts].sort((a, b) => lum(b.pigment.hex) - lum(a.pigment.hex));
  const steps = [`先擠出${base.pigment.name} ${base.parts} 份當底色。`];
  for (const p of rest) {
    const strong = lum(p.pigment.hex) < 0.06;
    steps.push(
      `再分幾次加入${p.pigment.name} ${p.parts} 份，每次少量，攪拌均勻再加下一次。` +
        (strong ? `${p.pigment.name}很深，一點點就會讓顏色變很多，寧可慢慢加。` : ''),
    );
  }
  steps.push('調好之後先抹一小塊等它乾，再跟目標色比對。壓克力乾了之後通常會比濕的時候深一點。');
  return steps;
}
