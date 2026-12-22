/**
 * PaintSurface — the palette the user smears paint on.
 *
 * Per pixel we store:
 *   col[3]  linear RGB of the paint sitting there
 *   amt     how much paint is there (0 = bare palette, 1 = fully covered)
 *
 * The brush carries its own small reservoir (colour + load). Every dab both
 * DEPOSITS paint from the reservoir and PICKS UP paint from the surface,
 * so colours drag and blend into each other like real wet paint.
 */
import { linToSrgb8, mixPaint, mixRGB, type MixFn } from './pigment';

export type Tool = 'brush' | 'smudge' | 'picker';

export interface BrushSettings {
  size: number;    // radius in surface pixels
  flow: number;    // 0–1, how much paint leaves the brush per dab
  wetness: number; // 0–1, how much paint the brush picks up (blending strength)
}

interface UndoEntry {
  x: number; y: number; w: number; h: number;
  col: Float32Array; amt: Float32Array;
}

const MAX_UNDO = 30;

export class PaintSurface {
  readonly w: number;
  readonly h: number;
  readonly col: Float32Array;
  readonly amt: Float32Array;

  private ctx: CanvasRenderingContext2D;
  private img: ImageData;
  private bg: Uint8ClampedArray;      // ceramic palette background (sRGB)
  private grain: Float32Array;        // static bristle/texture noise 0..1

  // Brush reservoir (linear RGB + load 0..1)
  private bCol = new Float32Array(3);
  private bLoad = 0;
  private tmp = new Float32Array(3);

  // Bristles: per-stroke random strengths across the brush width.
  // Indexed by the pixel's position PERPENDICULAR to the stroke direction,
  // so paint lays down in streaks that follow the motion — like a real brush.
  private bristles = new Float32Array(48);
  private dirX = 1; private dirY = 0;
  private lastDab: { x: number; y: number } | null = null;

  // Dirty rect for incremental rendering
  private dx0 = Infinity; private dy0 = Infinity; private dx1 = -1; private dy1 = -1;

  // Undo: full copy taken at stroke start, cropped to the stroke bbox at end.
  private preCol: Float32Array;
  private preAmt: Float32Array;
  private sx0 = 0; private sy0 = 0; private sx1 = 0; private sy1 = 0;
  private undoStack: UndoEntry[] = [];

  mix: MixFn = mixPaint;

  constructor(canvas: HTMLCanvasElement, w: number, h: number) {
    this.w = w;
    this.h = h;
    canvas.width = w;
    canvas.height = h;
    this.ctx = canvas.getContext('2d', { willReadFrequently: false })!;
    this.img = this.ctx.createImageData(w, h);
    this.col = new Float32Array(w * h * 3);
    this.amt = new Float32Array(w * h);
    this.preCol = new Float32Array(w * h * 3);
    this.preAmt = new Float32Array(w * h);
    this.bg = new Uint8ClampedArray(w * h * 3);
    this.grain = new Float32Array(w * h);
    this.buildBackground();
    this.markDirty(0, 0, w - 1, h - 1);
    this.render();
  }

  setMixMode(mode: 'paint' | 'rgb') {
    this.mix = mode === 'paint' ? mixPaint : mixRGB;
  }

  /** Neutral, slightly uneven white — like a ceramic palette, but with no colour cast
   *  so the paint you mix isn't tinted by the background (see DESIGN.md). */
  private buildBackground() {
    const { w, h, bg, grain } = this;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        // cheap hash noise
        let n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
        n -= Math.floor(n);
        grain[i] = n;
        const v = 243 + (n - 0.5) * 4;
        bg[i * 3] = v;
        bg[i * 3 + 1] = v;
        bg[i * 3 + 2] = v;
      }
    }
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

  /** Empty brush (used by the smudge tool). */
  cleanBrush() {
    this.bLoad = 0;
  }

  get brushColor(): Float32Array { return this.bCol; }
  get brushLoad(): number { return this.bLoad; }

  // -------------------------------------------------------------------------
  // Strokes
  // -------------------------------------------------------------------------

  beginStroke() {
    this.newBristles();
    this.lastDab = null;
    this.preCol.set(this.col);
    this.preAmt.set(this.amt);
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

  endStroke() {
    if (this.sx1 < 0) return; // nothing painted
    const x = this.sx0, y = this.sy0;
    const w = this.sx1 - this.sx0 + 1, h = this.sy1 - this.sy0 + 1;
    const col = new Float32Array(w * h * 3);
    const amt = new Float32Array(w * h);
    for (let row = 0; row < h; row++) {
      const src = (y + row) * this.w + x;
      amt.set(this.preAmt.subarray(src, src + w), row * w);
      col.set(this.preCol.subarray(src * 3, (src + w) * 3), row * w * 3);
    }
    this.undoStack.push({ x, y, w, h, col, amt });
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
  }

  undo(): boolean {
    const e = this.undoStack.pop();
    if (!e) return false;
    for (let row = 0; row < e.h; row++) {
      const dst = (e.y + row) * this.w + e.x;
      this.amt.set(e.amt.subarray(row * e.w, (row + 1) * e.w), dst);
      this.col.set(e.col.subarray(row * e.w * 3, (row + 1) * e.w * 3), dst * 3);
    }
    this.markDirty(e.x, e.y, e.x + e.w - 1, e.y + e.h - 1);
    return true;
  }

  get canUndo() { return this.undoStack.length > 0; }

  clear() {
    this.beginStroke();
    this.sx0 = 0; this.sy0 = 0; this.sx1 = this.w - 1; this.sy1 = this.h - 1;
    this.amt.fill(0);
    this.col.fill(0);
    this.endStroke();
    this.markDirty(0, 0, this.w - 1, this.h - 1);
  }

  /**
   * Smudge tool starts by soaking up whatever is under the brush,
   * so the first drag already carries colour.
   */
  primeFromSurface(cx: number, cy: number, r: number) {
    const s = this.sample(cx, cy, r);
    if (s.amount > 0.01) {
      this.bCol[0] = s.lin[0]; this.bCol[1] = s.lin[1]; this.bCol[2] = s.lin[2];
      this.bLoad = s.amount * 0.6;
    } else {
      this.bLoad = 0;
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

    const { col, amt, grain, bCol, tmp, mix, bristles } = this;
    const r2 = r * r;
    const invR = 1 / r;
    const nB = bristles.length;
    const px = -this.dirY, py = this.dirX; // perpendicular to motion

    // Tool tuning: the brush lays paint down; the smudge tool mostly moves it.
    const give = tool === 'brush' ? s.flow * (0.25 + 0.75 * pressure) : 0.55 * s.flow;
    const take = tool === 'brush' ? 0.06 + 0.3 * s.wetness : 0.25 + 0.45 * s.wetness;

    const load0 = this.bLoad;
    let sumF = 0, sumGive = 0, sumTake = 0;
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
        const u = (dx * px + dy * py) * invR; // -1..1 across the brush
        let bi = ((u + 1) * 0.5 * nB) | 0;
        if (bi < 0) bi = 0; else if (bi >= nB) bi = nB - 1;
        f *= bristles[bi] * (0.85 + 0.15 * grain[i]);
        sumF += f;

        const a = amt[i];
        const tk = a * take * f;       // paint lifted off the palette
        const gv = load0 * give * f;   // paint laid down from the brush

        if (tk > 0) {
          tr += col[i3] * tk; tg += col[i3 + 1] * tk; tb += col[i3 + 2] * tk;
          sumTake += tk;
        }

        const remain = a - tk;
        if (gv > 1e-5) {
          mix(col[i3], col[i3 + 1], col[i3 + 2], remain,
              bCol[0], bCol[1], bCol[2], gv, tmp, 0);
          col[i3] = tmp[0]; col[i3 + 1] = tmp[1]; col[i3 + 2] = tmp[2];
          sumGive += gv;
        }
        const na = remain + gv;
        amt[i] = na > 1 ? 1 : na;
      }
    }

    if (sumF > 0) {
      // Brush picks up the colours it dragged through.
      const takeN = sumTake / sumF;
      const giveN = sumGive / sumF;
      if (sumTake > 1e-6) {
        const pr = tr / sumTake, pg = tg / sumTake, pb = tb / sumTake;
        // A loaded brush resists contamination; the smudge tool takes on colour fast.
        const resist = tool === 'brush' ? 10 : 1.2;
        mix(bCol[0], bCol[1], bCol[2], Math.max(this.bLoad, 0.05) * resist,
            pr, pg, pb, takeN, tmp, 0);
        bCol[0] = tmp[0]; bCol[1] = tmp[1]; bCol[2] = tmp[2];
      }
      // Reservoir: the brush slowly runs dry; the smudge tool carries what it lifts.
      const use = tool === 'brush' ? 0.015 : 0.35;
      const gain = tool === 'brush' ? 0 : 0.35;
      this.bLoad = Math.min(1, Math.max(0, this.bLoad - giveN * use + takeN * gain));
    }

    this.markDirty(x0 - 1, y0 - 1, x1 + 1, y1 + 1); // +1 for relief shading
    if (x0 < this.sx0) this.sx0 = x0;
    if (y0 < this.sy0) this.sy0 = y0;
    if (x1 > this.sx1) this.sx1 = x1;
    if (y1 > this.sy1) this.sy1 = y1;
  }

  /** Average paint colour + coverage in a small circle (for the eyedropper). */
  sample(cx: number, cy: number, r = 2): { lin: [number, number, number]; amount: number } {
    let sr = 0, sg = 0, sb = 0, sa = 0, n = 0;
    const r2 = r * r;
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        if (x < 0 || y < 0 || x >= this.w || y >= this.h) continue;
        if ((x - cx) ** 2 + (y - cy) ** 2 > r2) continue;
        const i = y * this.w + x;
        const a = this.amt[i];
        sr += this.col[i * 3] * a; sg += this.col[i * 3 + 1] * a; sb += this.col[i * 3 + 2] * a;
        sa += a; n++;
      }
    }
    if (sa < 1e-6) return { lin: [0, 0, 0], amount: 0 };
    return { lin: [sr / sa, sg / sa, sb / sa], amount: sa / Math.max(1, n) };
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  markDirty(x0: number, y0: number, x1: number, y1: number) {
    this.dx0 = Math.max(0, Math.min(this.dx0, x0));
    this.dy0 = Math.max(0, Math.min(this.dy0, y0));
    this.dx1 = Math.min(this.w - 1, Math.max(this.dx1, x1));
    this.dy1 = Math.min(this.h - 1, Math.max(this.dy1, y1));
  }

  /** Redraw only the dirty rectangle. Call once per animation frame. */
  render() {
    if (this.dx1 < this.dx0 || this.dy1 < this.dy0) return;
    const { w, h, col, amt, bg, grain } = this;
    const data = this.img.data;
    const x0 = this.dx0, y0 = this.dy0, x1 = this.dx1, y1 = this.dy1;

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * w + x;
        const a = amt[i];
        const p = i * 4;
        if (a <= 0.002) {
          data[p] = bg[i * 3]; data[p + 1] = bg[i * 3 + 1]; data[p + 2] = bg[i * 3 + 2]; data[p + 3] = 255;
          continue;
        }
        // Coverage: thin paint lets the palette show through a little.
        let cov = a >= 0.5 ? 1 : a <= 0.04 ? 0 : (a - 0.04) / 0.46;
        cov = cov * cov * (3 - 2 * cov); // smoothstep
        // Light relief from paint-amount gradient (light from top-left).
        const xl = x > 0 ? amt[i - 1] : a, yu = y > 0 ? amt[i - w] : a;
        const xr = x < w - 1 ? amt[i + 1] : a, yd = y < h - 1 ? amt[i + w] : a;
        const shade = 1 + ((xl - xr) + (yu - yd)) * 0.12 + (grain[i] - 0.5) * 0.025 * cov;

        const pr = linToSrgb8(col[i * 3]) * shade;
        const pg = linToSrgb8(col[i * 3 + 1]) * shade;
        const pb = linToSrgb8(col[i * 3 + 2]) * shade;
        data[p] = bg[i * 3] + (pr - bg[i * 3]) * cov;
        data[p + 1] = bg[i * 3 + 1] + (pg - bg[i * 3 + 1]) * cov;
        data[p + 2] = bg[i * 3 + 2] + (pb - bg[i * 3 + 2]) * cov;
        data[p + 3] = 255;
      }
    }
    this.ctx.putImageData(this.img, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
    this.dx0 = Infinity; this.dy0 = Infinity; this.dx1 = -1; this.dy1 = -1;
  }
}
