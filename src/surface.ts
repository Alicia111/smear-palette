/**
 * PaintSurface — the palette the user smears paint on (data + brush model only;
 * drawing lives in renderer.ts).
 *
 * Per pixel we store:
 *   col[3]  linear RGB of the paint sitting there
 *   amt     coverage (0 = bare palette, 1 = fully covered); also the mixing weight
 *   ht      paint thickness for impasto relief (0 – MAX_HEIGHT)
 *   wetT    time (seconds) paint was last laid here; wetness = 1 − age / dryTime
 *
 * The brush carries its own small reservoir (colour + load). Every dab both
 * DEPOSITS paint from the reservoir and PICKS UP paint from the surface,
 * so colours drag and blend into each other like real wet paint.
 * Dry paint can't be picked up and barely blends — new paint layers over it.
 */
import { mixPaint, mixRGB, type MixFn } from './pigment';

export type Tool = 'brush' | 'smudge' | 'picker';

export interface BrushSettings {
  size: number;    // radius in surface pixels
  flow: number;    // 0–1, how much paint leaves the brush per dab
  wetness: number; // 0–1, how much paint the brush picks up (blending strength)
  body: number;    // 0–1, paint thickness (impasto)
}

export interface Rect { x0: number; y0: number; x1: number; y1: number }

/** A per-pixel data layer; undo snapshots every layer the same way. */
interface Layer { data: Float32Array; ch: number; pre: Float32Array }

interface UndoEntry { x: number; y: number; w: number; h: number; parts: Float32Array[] }

const MAX_UNDO = 30;
export const MAX_HEIGHT = 4;
/** wetT value meaning "dry since forever". */
export const DRY = -1e9;

export class PaintSurface {
  readonly w: number;
  readonly h: number;
  readonly col: Float32Array;
  readonly amt: Float32Array;
  readonly ht: Float32Array;
  readonly wetT: Float32Array;
  /** Static per-pixel noise 0..1, shared with the 2D renderer. */
  readonly grain: Float32Array;

  /** Seconds until paint is fully dry. Infinity = never dries. */
  dryTime = 60;
  /** Clock in seconds; overridable for tests. */
  clock = () => performance.now() / 1000;
  /** Latest time any paint was laid (lets the renderer stop redrawing once all is dry). */
  lastWet = DRY;

  mix: MixFn = mixPaint;

  // Brush reservoir (linear RGB + load 0..1) and carried paint height (smudge)
  private bCol = new Float32Array(3);
  private bLoad = 0;
  private bHt = 0;
  private tmp = new Float32Array(3);

  // Bristles: per-stroke random strengths across the brush width.
  // Indexed by the pixel's position PERPENDICULAR to the stroke direction,
  // so paint lays down in streaks (and ridges) that follow the motion.
  private bristles = new Float32Array(48);
  private dirX = 1; private dirY = 0;
  private lastDab: { x: number; y: number } | null = null;

  private dirty: Rect | null = null;

  private layers: Layer[];
  private sx0 = 0; private sy0 = 0; private sx1 = 0; private sy1 = 0;
  private undoStack: UndoEntry[] = [];

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    const n = w * h;
    this.col = new Float32Array(n * 3);
    this.amt = new Float32Array(n);
    this.ht = new Float32Array(n);
    this.wetT = new Float32Array(n).fill(DRY);
    this.layers = [
      { data: this.col, ch: 3, pre: new Float32Array(n * 3) },
      { data: this.amt, ch: 1, pre: new Float32Array(n) },
      { data: this.ht, ch: 1, pre: new Float32Array(n) },
      { data: this.wetT, ch: 1, pre: new Float32Array(n) },
    ];
    this.grain = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
        this.grain[y * w + x] = v - Math.floor(v);
      }
    }
    this.markDirty(0, 0, w - 1, h - 1);
  }

  setMixMode(mode: 'paint' | 'rgb') {
    this.mix = mode === 'paint' ? mixPaint : mixRGB;
  }

  /** 0 (dry) – 1 (fresh) for pixel i at time `now`. */
  wetness(i: number, now: number): number {
    if (this.dryTime === Infinity) return this.amt[i] > 0 ? 1 : 0;
    const w = 1 - (now - this.wetT[i]) / this.dryTime;
    return w <= 0 ? 0 : w >= 1 ? 1 : w;
  }

  /** True while some paint is still drying (gloss is changing). */
  isDrying(now = this.clock()): boolean {
    return this.dryTime !== Infinity && now < this.lastWet + this.dryTime;
  }

  /** Instantly dry everything ("hair dryer"). */
  dryAll() {
    this.wetT.fill(DRY);
    this.lastWet = DRY;
    this.markDirty(0, 0, this.w - 1, this.h - 1);
  }

  // -------------------------------------------------------------------------
  // Brush reservoir
  // -------------------------------------------------------------------------

  /** Load the brush with fresh pigment. */
  loadBrush(lin: [number, number, number], load = 1) {
    this.bCol[0] = lin[0];
    this.bCol[1] = lin[1];
    this.bCol[2] = lin[2];
    this.bLoad = load;
  }

  get brushColor(): Float32Array { return this.bCol; }
  get brushLoad(): number { return this.bLoad; }

  // -------------------------------------------------------------------------
  // Strokes & undo
  // -------------------------------------------------------------------------

  beginStroke() {
    this.newBristles();
    this.lastDab = null;
    for (const l of this.layers) l.pre.set(l.data);
    this.sx0 = Infinity; this.sy0 = Infinity; this.sx1 = -1; this.sy1 = -1;
  }

  private newBristles() {
    const b = this.bristles;
    for (let i = 0; i < b.length; i++) b[i] = Math.random();
    // Light smoothing so neighbouring bristles clump together a bit.
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < b.length; i++) {
        b[i] = (b[Math.max(0, i - 1)] + b[i] * 2 + b[Math.min(b.length - 1, i + 1)]) / 4;
      }
    }
    // Normalise into 0.25..1 so no bristle is completely dry.
    let lo = Infinity, hi = -Infinity;
    for (const v of b) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    for (let i = 0; i < b.length; i++) b[i] = 0.25 + 0.75 * ((b[i] - lo) / (hi - lo || 1));
  }

  /** Crop the pre-stroke snapshot to the touched bbox and push it as one undo step. */
  endStroke() {
    if (this.sx1 < 0) return; // nothing painted
    const x = this.sx0, y = this.sy0;
    const w = this.sx1 - this.sx0 + 1, h = this.sy1 - this.sy0 + 1;
    const parts = this.layers.map(({ ch, pre }) => {
      const part = new Float32Array(w * h * ch);
      for (let row = 0; row < h; row++) {
        const src = ((y + row) * this.w + x) * ch;
        part.set(pre.subarray(src, src + w * ch), row * w * ch);
      }
      return part;
    });
    this.undoStack.push({ x, y, w, h, parts });
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
  }

  undo(): boolean {
    const e = this.undoStack.pop();
    if (!e) return false;
    this.layers.forEach(({ data, ch }, k) => {
      const part = e.parts[k];
      for (let row = 0; row < e.h; row++) {
        const dst = ((e.y + row) * this.w + e.x) * ch;
        data.set(part.subarray(row * e.w * ch, (row + 1) * e.w * ch), dst);
      }
    });
    this.markDirty(e.x, e.y, e.x + e.w - 1, e.y + e.h - 1);
    return true;
  }

  get canUndo() { return this.undoStack.length > 0; }

  clear() {
    this.beginStroke();
    this.sx0 = 0; this.sy0 = 0; this.sx1 = this.w - 1; this.sy1 = this.h - 1;
    this.col.fill(0);
    this.amt.fill(0);
    this.ht.fill(0);
    this.wetT.fill(DRY);
    this.endStroke();
    this.markDirty(0, 0, this.w - 1, this.h - 1);
  }

  /**
   * Smudge tool starts by soaking up whatever wet paint is under it,
   * so the first drag already carries colour.
   */
  primeFromSurface(cx: number, cy: number, r: number) {
    const s = this.sample(cx, cy, r, true);
    if (s.amount > 0.01) {
      this.bCol[0] = s.lin[0]; this.bCol[1] = s.lin[1]; this.bCol[2] = s.lin[2];
      this.bLoad = s.amount * 0.6;
      this.bHt = s.height;
    } else {
      this.bLoad = 0;
      this.bHt = 0;
    }
  }

  /**
   * One dab of the brush at (cx, cy).
   * pressure 0..1 scales both size and paint transfer.
   */
  dab(cx: number, cy: number, pressure: number, s: BrushSettings, tool: Tool) {
    const r = Math.max(1, s.size * (0.35 + 0.65 * pressure));
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(this.w - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(this.h - 1, Math.ceil(cy + r));
    if (x0 > x1 || y0 > y1) return;

    // Track stroke direction for bristle streaks.
    if (this.lastDab) {
      const mx = cx - this.lastDab.x, my = cy - this.lastDab.y;
      const ml = Math.hypot(mx, my);
      if (ml > 0.5) { this.dirX = mx / ml; this.dirY = my / ml; }
    }
    this.lastDab = { x: cx, y: cy };

    const { col, amt, ht, wetT, grain, bCol, tmp, mix, bristles } = this;
    const now = this.clock();
    const r2 = r * r;
    const invR = 1 / r;
    const nB = bristles.length;
    const px = -this.dirY, py = this.dirX; // perpendicular to motion
    const isBrush = tool === 'brush';

    // Tool tuning: the brush lays paint down; the smudge tool mostly moves it.
    const give = isBrush ? s.flow * (0.25 + 0.75 * pressure) : 0.55 * s.flow;
    const take = isBrush ? 0.06 + 0.3 * s.wetness : 0.25 + 0.45 * s.wetness;
    // How much height one unit of deposited paint builds (impasto).
    const build = 0.15 + 2.4 * s.body;

    const load0 = this.bLoad;
    let sumF = 0, sumGive = 0, sumTake = 0, sumH = 0, sumHW = 0;
    let tr = 0, tg = 0, tb = 0; // colour picked up (weighted)

    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const d2 = dx * dx + dy * dy;
        if (d2 > r2) continue;

        const i = y * this.w + x;
        const i3 = i * 3;
        // Flat core + soft rim (crisper than an airbrush), then bristle streaks.
        const d = Math.sqrt(d2) * invR;
        let f = (1 - d) * 3;
        if (f > 1) f = 1;
        // Position across the brush → bristle strength, linearly interpolated
        // so neighbouring bristles form soft ridges rather than hard steps.
        let bu = ((dx * px + dy * py) * invR + 1) * 0.5 * (nB - 1);
        if (bu < 0) bu = 0; else if (bu > nB - 1) bu = nB - 1;
        const b0 = bu | 0, b1 = b0 < nB - 1 ? b0 + 1 : b0, bt = bu - b0;
        const bristle = bristles[b0] + (bristles[b1] - bristles[b0]) * bt;
        f *= bristle * (0.85 + 0.15 * grain[i]);
        sumF += f;

        const a = amt[i];
        const wet = a > 0 ? this.wetness(i, now) : 0;
        const tk = a * take * f * wet;  // only wet paint lifts off
        const gv = load0 * give * f;    // paint laid down from the brush

        if (tk > 0) {
          tr += col[i3] * tk; tg += col[i3 + 1] * tk; tb += col[i3 + 2] * tk;
          sumTake += tk;
        }
        if (wet > 0) { sumH += ht[i] * f * wet; sumHW += f * wet; }

        const remain = a - tk;
        if (gv > 1e-5) {
          // Dry paint underneath barely blends: the new layer sits on top.
          mix(col[i3], col[i3 + 1], col[i3 + 2], remain * (0.08 + 0.92 * wet),
              bCol[0], bCol[1], bCol[2], gv, tmp, 0);
          col[i3] = tmp[0]; col[i3 + 1] = tmp[1]; col[i3 + 2] = tmp[2];
          sumGive += gv;
          wetT[i] = now;
        }
        const na = remain + gv;
        amt[i] = na > 1 ? 1 : na;

        // Thickness
        let h = ht[i];
        if (isBrush) {
          // Builds up quickly, then saturates smoothly. Each bristle has its own
          // ceiling, so ridges survive many overlapping dabs instead of
          // flattening into a plateau.
          const cap = MAX_HEIGHT * (0.35 + 0.65 * bristle);
          const room = 1 - h / cap;
          h = h * (1 - take * f * wet * 0.5) + (room > 0 ? gv * build * room : 0);
        } else if (a > 0 || gv > 1e-5) {
          // Palette knife: drags the carried height along and flattens peaks.
          const k = f * 0.5 * (a > 0 ? Math.max(wet, gv > 1e-5 ? 1 : 0) : 1);
          h += (this.bHt - h) * k;
        }
        ht[i] = h > MAX_HEIGHT ? MAX_HEIGHT : h < 0 ? 0 : h;
      }
    }

    if (sumF > 0) {
      // Brush picks up the colours it dragged through.
      const takeN = sumTake / sumF;
      const giveN = sumGive / sumF;
      if (sumTake > 1e-6) {
        const pr = tr / sumTake, pg = tg / sumTake, pb = tb / sumTake;
        // A loaded brush resists contamination; the smudge tool takes on colour fast.
        const resist = isBrush ? 10 : 1.2;
        mix(bCol[0], bCol[1], bCol[2], Math.max(this.bLoad, 0.05) * resist,
            pr, pg, pb, takeN, tmp, 0);
        bCol[0] = tmp[0]; bCol[1] = tmp[1]; bCol[2] = tmp[2];
      }
      if (sumHW > 0) this.bHt += (sumH / sumHW - this.bHt) * 0.25;
      // Reservoir: the brush slowly runs dry; the smudge tool carries what it lifts.
      const use = isBrush ? 0.015 : 0.35;
      const gain = isBrush ? 0 : 0.35;
      this.bLoad = Math.min(1, Math.max(0, this.bLoad - giveN * use + takeN * gain));
      if (sumGive > 0) this.lastWet = now;
    }

    this.markDirty(x0 - 1, y0 - 1, x1 + 1, y1 + 1); // +1 for relief shading
    if (x0 < this.sx0) this.sx0 = x0;
    if (y0 < this.sy0) this.sy0 = y0;
    if (x1 > this.sx1) this.sx1 = x1;
    if (y1 > this.sy1) this.sy1 = y1;
  }

  /** Average paint colour, coverage and height in a small circle (eyedropper, smudge priming). */
  sample(cx: number, cy: number, r = 2, wetOnly = false):
    { lin: [number, number, number]; amount: number; height: number } {
    let sr = 0, sg = 0, sb = 0, sa = 0, sh = 0, n = 0;
    const r2 = r * r;
    const now = this.clock();
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        if (x < 0 || y < 0 || x >= this.w || y >= this.h) continue;
        if ((x - cx) ** 2 + (y - cy) ** 2 > r2) continue;
        const i = y * this.w + x;
        const a = this.amt[i] * (wetOnly ? this.wetness(i, now) : 1);
        sr += this.col[i * 3] * a; sg += this.col[i * 3 + 1] * a; sb += this.col[i * 3 + 2] * a;
        sh += this.ht[i] * a;
        sa += a; n++;
      }
    }
    if (sa < 1e-6) return { lin: [0, 0, 0], amount: 0, height: 0 };
    return { lin: [sr / sa, sg / sa, sb / sa], amount: sa / Math.max(1, n), height: sh / sa };
  }

  // -------------------------------------------------------------------------
  // Dirty tracking (consumed by the renderer)
  // -------------------------------------------------------------------------

  markDirty(x0: number, y0: number, x1: number, y1: number) {
    x0 = Math.max(0, x0); y0 = Math.max(0, y0);
    x1 = Math.min(this.w - 1, x1); y1 = Math.min(this.h - 1, y1);
    const d = this.dirty;
    this.dirty = d
      ? { x0: Math.min(d.x0, x0), y0: Math.min(d.y0, y0), x1: Math.max(d.x1, x1), y1: Math.max(d.y1, y1) }
      : { x0, y0, x1, y1 };
  }

  /** Returns and clears the dirty rect. */
  takeDirty(): Rect | null {
    const d = this.dirty;
    this.dirty = null;
    return d;
  }
}
