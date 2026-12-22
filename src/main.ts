import './style.css';
import { PaintSurface, type Tool, type BrushSettings } from './surface';
import { createRenderer } from './renderer';
import { initRecipe } from './recipeUI';
import { initPrefs } from './prefsUI';
import { applyCalibration } from './calibration';
import { hexToLin, linToSrgb8Exact } from './pigment';
import { PRESET_PIGMENTS, type Pigment } from './pigments';
import { formatAll, linToRgb8, readableOn, rgbToHex, type Formats, type RGB8 } from './color';

// Fixed internal resolution; CSS scales it to fit (aspect ratio is locked).
const SURFACE_W = 1200;
const SURFACE_H = 760;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('palette');
const wrap = $<HTMLDivElement>('paletteWrap');
const cursor = $<HTMLDivElement>('cursor');
const surface = new PaintSurface(SURFACE_W, SURFACE_H);
const renderer = createRenderer(canvas, surface);

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const STORE = { swatches: 'smear.swatches', pigments: 'smear.customPigments' };

const load = <T>(k: string, fallback: T): T => {
  try { return JSON.parse(localStorage.getItem(k) ?? '') as T; } catch { return fallback; }
};
const save = (k: string, v: unknown) => localStorage.setItem(k, JSON.stringify(v));

let tool: Tool = 'brush';
let pigments: Pigment[] = [...PRESET_PIGMENTS, ...load<Pigment[]>(STORE.pigments, [])];
let current: Pigment = pigments[0];
let picked: { rgb: RGB8; f: Formats } | null = null;
let swatches: string[] = load<string[]>(STORE.swatches, []);

// Recipe panel (created further down, once its helpers exist).
let recipeUI: ReturnType<typeof initRecipe> | null = null;
let prefsUI: ReturnType<typeof initPrefs> | null = null;

const brush: BrushSettings = { size: 28, flow: 0.6, wetness: 0.5, body: 0.45 };
surface.loadBrush(hexToLin(applyCalibration(current).hex));

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------
const toastEl = $('toast');
let toastTimer = 0;
function toast(msg: string) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 1600);
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`已複製 ${text.length > 40 ? '' : text}`.trim());
  } catch {
    toast('複製失敗，瀏覽器不允許存取剪貼簿');
  }
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------
const toolButtons = document.querySelectorAll<HTMLButtonElement>('[data-tool]');
function setTool(t: Tool) {
  tool = t;
  toolButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
  wrap.dataset.tool = t;
  updateCursorSize();
}
toolButtons.forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool as Tool)));
setTool('brush');

const undoBtn = $<HTMLButtonElement>('undo');
const refreshUndo = () => { undoBtn.disabled = !surface.canUndo; };
undoBtn.addEventListener('click', () => { surface.undo(); refreshUndo(); });
$('clear').addEventListener('click', () => {
  surface.clear();
  refreshUndo();
  toast('調色盤已清空（可以復原）');
});

// ---------------------------------------------------------------------------
// Pigment tray
// ---------------------------------------------------------------------------
const wellsEl = $('wells');

function renderWells() {
  wellsEl.innerHTML = '';
  for (const raw of pigments) {
    const p = applyCalibration(raw); // show measured colours when calibrated
    const b = document.createElement('button');
    b.className = 'well';
    b.setAttribute('aria-pressed', String(p.id === current.id));
    b.title = `${p.name} ${p.en} ${p.hex}`;
    b.innerHTML = `<span class="blob" style="--c:${p.hex}"></span><span class="wname">${p.name}</span>`;
    b.addEventListener('click', () => selectPigment(raw));
    if (p.custom) {
      const x = document.createElement('span');
      x.className = 'well-x';
      x.textContent = '×';
      x.title = '移除這個自訂顏料';
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        pigments = pigments.filter((q) => q.id !== p.id);
        save(STORE.pigments, pigments.filter((q) => q.custom));
        if (current.id === p.id) selectPigment(pigments[0]);
        renderWells();
      });
      b.appendChild(x);
      // Keyboard: Delete / Backspace on a focused custom well removes it.
      b.addEventListener('keydown', (e) => {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          x.click();
        }
      });
      b.setAttribute('aria-keyshortcuts', 'Delete');
    }
    wellsEl.appendChild(b);
  }
  // "Add custom" well with a native colour input
  const add = document.createElement('label');
  add.className = 'well add';
  add.title = '新增自訂顏料';
  add.innerHTML = `<span class="blob plus">＋</span><span class="wname">自訂</span><input type="color" value="#3a9d8f" />`;
  add.querySelector('input')!.addEventListener('change', (e) => {
    addCustomPigment((e.target as HTMLInputElement).value.toUpperCase());
  });
  wellsEl.appendChild(add);
  recipeUI?.refreshPigments(); // the recipe panel lists the same paints
  prefsUI?.refreshPigments();
}

function addCustomPigment(hex: string, name?: string) {
  const p: Pigment = { id: `custom-${Date.now()}`, name: name ?? hex, en: 'Custom', hex, custom: true };
  pigments.push(p);
  save(STORE.pigments, pigments.filter((q) => q.custom));
  selectPigment(p);
  renderWells();
}

function selectPigment(p: Pigment) {
  current = p;
  surface.loadBrush(hexToLin(applyCalibration(p).hex));
  if (tool !== 'brush') setTool('brush');
  wellsEl.querySelectorAll('.well').forEach((el, i) => {
    el.setAttribute('aria-pressed', String(pigments[i]?.id === p.id));
  });
  $('brushName').textContent = p.name;
  updateBrushPreview();
}
renderWells();

// ---------------------------------------------------------------------------
// Brush settings
// ---------------------------------------------------------------------------
function bindSlider(id: string, apply: (v: number) => void) {
  const input = $<HTMLInputElement>(id);
  const out = $<HTMLOutputElement>(`${id}Out`);
  const sync = () => { out.value = input.value; apply(+input.value); };
  input.addEventListener('input', sync);
  sync();
  return input;
}
const sizeInput = bindSlider('size', (v) => { brush.size = v; updateCursorSize(); });
bindSlider('flow', (v) => { brush.flow = v / 100; });
bindSlider('wet', (v) => { brush.wetness = v / 100; });
bindSlider('body', (v) => { brush.body = v / 100; });

// ---------------------------------------------------------------------------
// Drying
// ---------------------------------------------------------------------------
const DRY_STEPS: { s: number; label: string }[] = [
  { s: 15, label: '15 秒' },
  { s: 30, label: '30 秒' },
  { s: 60, label: '1 分鐘' },
  { s: 120, label: '2 分鐘' },
  { s: 300, label: '5 分鐘' },
  { s: Infinity, label: '不會乾' },
];
const dryInput = $<HTMLInputElement>('dry');
const dryOut = $<HTMLOutputElement>('dryOut');
const dryState = $('dryState');
const syncDry = () => {
  const step = DRY_STEPS[+dryInput.value];
  surface.dryTime = step.s;
  dryOut.value = step.label;
  surface.markDirty(0, 0, 0, 0); // force a redraw so gloss reflects the new setting
};
dryInput.addEventListener('input', syncDry);
syncDry();
$('dryNow').addEventListener('click', () => {
  surface.dryAll();
  toast('全部吹乾了，新顏料會疊在上面');
});
function updateDryState() {
  if (surface.dryTime === Infinity) dryState.textContent = surface.lastWet > -1e8 ? '一直保持濕潤' : '全部是乾的';
  else if (surface.isDrying()) {
    const left = Math.ceil(surface.lastWet + surface.dryTime - surface.clock());
    dryState.textContent = `最後一筆還要 ${left} 秒乾`;
  } else dryState.textContent = '全部是乾的';
}
$('rendererNote').textContent =
  renderer.kind === 'webgl2' ? '' : '你的瀏覽器不支援 WebGL2，目前用簡化的光影顯示，看不到反光。';
const rinse = $<HTMLInputElement>('rinse');

const mixButtons = document.querySelectorAll<HTMLButtonElement>('[data-mix]');
mixButtons.forEach((b) =>
  b.addEventListener('click', () => {
    const mode = b.dataset.mix as 'paint' | 'rgb';
    surface.setMixMode(mode);
    mixButtons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $('mixNote').textContent =
      mode === 'paint'
        ? 'Kubelka-Munk 光譜混色：藍 + 黃 = 綠，跟真的顏料一樣。'
        : '一般數位 RGB 平均：藍 + 黃 = 灰，拿來跟顏料混色比較用的。';
  }),
);

// Brush preview: dot shows what's on the brush right now
const brushDot = $('brushDot');
const loadFill = $('loadFill');
function updateBrushPreview() {
  const c = surface.brushColor;
  const hex = rgbToHex([linToSrgb8Exact(c[0]), linToSrgb8Exact(c[1]), linToSrgb8Exact(c[2])]);
  brushDot.style.setProperty('--c', hex);
  brushDot.style.opacity = String(0.35 + 0.65 * surface.brushLoad);
  loadFill.style.width = `${Math.round(surface.brushLoad * 100)}%`;
}
updateBrushPreview();

// ---------------------------------------------------------------------------
// Picking colours
// ---------------------------------------------------------------------------
const pickedSwatch = $('pickedSwatch');
const pickedHexBig = $('pickedHexBig');
const pickState = $('pickState');
const codeEls = document.querySelectorAll<HTMLElement>('#codes code');
const saveBtn = $<HTMLButtonElement>('saveSwatch');
const useBtn = $<HTMLButtonElement>('useAsPaint');
const toRecipeBtn = $<HTMLButtonElement>('toRecipe');

function showColor(rgb: RGB8 | null, locked: boolean) {
  if (!rgb) {
    pickedSwatch.style.background = '';
    pickedHexBig.textContent = locked ? '這裡沒有顏料' : '—';
    pickedHexBig.style.color = '';
    if (!picked) codeEls.forEach((el) => (el.textContent = '—'));
    prefsUI?.showPick(locked ? null : picked?.rgb ?? null);
    return;
  }
  const f = formatAll(rgb);
  pickedSwatch.style.background = f.hex;
  pickedHexBig.textContent = f.hex;
  pickedHexBig.style.color = readableOn(rgb);
  codeEls.forEach((el) => (el.textContent = f[el.dataset.k as keyof Formats]));
  prefsUI?.showPick(rgb);
  if (locked) {
    picked = { rgb, f };
    saveBtn.disabled = false;
    useBtn.disabled = false;
    toRecipeBtn.disabled = false;
    pickState.textContent = '已取色';
  }
}

function pickAt(x: number, y: number, locked: boolean) {
  const s = surface.sample(x, y, 2.5);
  if (s.amount < 0.05) {
    if (locked) showColor(null, true);
    else if (picked) showColor(picked.rgb, false); // hovering bare palette → keep last pick
    return;
  }
  showColor(linToRgb8(s.lin), locked);
  if (!locked) pickState.textContent = '預覽中・點一下鎖定';
}

document.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((b) =>
  b.addEventListener('click', () => {
    if (picked) copy(picked.f[b.dataset.copy as keyof Formats]);
  }),
);

saveBtn.addEventListener('click', () => {
  if (!picked) return;
  if (swatches.includes(picked.f.hex)) { toast('這個色票已經存過了'); return; }
  swatches.unshift(picked.f.hex);
  save(STORE.swatches, swatches);
  renderSwatches();
  toast(`已存色票 ${picked.f.hex}`);
});

useBtn.addEventListener('click', () => {
  if (picked) addCustomPigment(picked.f.hex);
});

// ---------------------------------------------------------------------------
// Recipe panel
// ---------------------------------------------------------------------------
recipeUI = initRecipe({
  pigments: () => pigments.map(applyCalibration),
  // A recipe's predicted mix goes on the brush without being added to the tray.
  loadColor: (hex, name) => {
    selectPigment({ id: 'recipe-mix', name, en: 'Recipe mix', hex });
    toast(`筆上是配方混出來的顏色 ${hex}`);
  },
});

// ---------------------------------------------------------------------------
// Print, colour libraries, calibration (Phase 4)
// ---------------------------------------------------------------------------
prefsUI = initPrefs({
  pigments: () => pigments,
  toast,
  onCalibrationChange: () => {
    renderWells();
    surface.loadBrush(hexToLin(applyCalibration(current).hex));
    updateBrushPreview();
  },
  // CMYK numbers change when the ICC engine finishes loading or the profile changes.
  onPrintChange: () => {
    if (picked) { picked = { rgb: picked.rgb, f: formatAll(picked.rgb) }; showColor(picked.rgb, true); }
    recipeUI?.refreshPrint();
  },
});

toRecipeBtn.addEventListener('click', () => {
  if (!picked) return;
  recipeUI?.setTarget(picked.f.hex);
  document.querySelector('.recipe')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

// ---------------------------------------------------------------------------
// Swatches
// ---------------------------------------------------------------------------
const swatchesEl = $('swatches');
const copyCssBtn = $<HTMLButtonElement>('copyCss');
const jsonBtn = $<HTMLButtonElement>('downloadJson');

function renderSwatches() {
  $('swatchCount').textContent = String(swatches.length);
  copyCssBtn.disabled = jsonBtn.disabled = swatches.length === 0;
  if (!swatches.length) {
    swatchesEl.innerHTML = '<p class="empty">還沒有色票。取色後按「存成色票」就會出現在這裡。</p>';
    return;
  }
  swatchesEl.innerHTML = '';
  for (const hex of swatches) {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.style.setProperty('--c', hex);
    b.title = `${hex}（點一下查看；按右上角 × 或 Delete 刪除）`;
    b.innerHTML = `<span>${hex}</span><i aria-label="刪除">×</i>`;
    b.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).tagName === 'I') {
        swatches = swatches.filter((h) => h !== hex);
        save(STORE.swatches, swatches);
        renderSwatches();
        return;
      }
      const n = parseInt(hex.slice(1), 16);
      showColor([(n >> 16) & 255, (n >> 8) & 255, n & 255], true);
    });
    // Keyboard: Delete / Backspace on a focused swatch removes it.
    b.addEventListener('keydown', (e) => {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        swatches = swatches.filter((h) => h !== hex);
        save(STORE.swatches, swatches);
        renderSwatches();
      }
    });
    b.setAttribute('aria-keyshortcuts', 'Delete');
    swatchesEl.appendChild(b);
  }
}
renderSwatches();

copyCssBtn.addEventListener('click', () => {
  const css = `:root {\n${swatches.map((h, i) => `  --swatch-${i + 1}: ${h};`).join('\n')}\n}`;
  copy(css);
});

jsonBtn.addEventListener('click', () => {
  const data = swatches.map((hex) => {
    const n = parseInt(hex.slice(1), 16);
    return formatAll([(n >> 16) & 255, (n >> 8) & 255, n & 255]);
  });
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'smear-palette-swatches.json';
  a.click();
  URL.revokeObjectURL(a.href);
});

// ---------------------------------------------------------------------------
// Pointer input
// ---------------------------------------------------------------------------
let drawing = false;
let strokeTool: Tool = 'brush';
let last: { x: number; y: number; p: number } | null = null;
let carry = 0; // leftover distance for even dab spacing

function toSurface(e: PointerEvent) {
  const r = canvas.getBoundingClientRect();
  return {
    x: ((e.clientX - r.left) / r.width) * SURFACE_W,
    y: ((e.clientY - r.top) / r.height) * SURFACE_H,
  };
}

function pressureOf(e: PointerEvent) {
  // Only pens report meaningful pressure; mouse & touch get a steady value.
  return e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.7;
}

/** Lay dabs evenly between the last point and this one. */
function strokeTo(x: number, y: number, p: number) {
  if (!last) {
    surface.dab(x, y, p, brush, strokeTool);
    last = { x, y, p };
    return;
  }
  const dx = x - last.x, dy = y - last.y;
  const dist = Math.hypot(dx, dy);
  const spacing = Math.max(1, brush.size * 0.12);
  let t = spacing - carry;
  while (t <= dist) {
    const k = t / dist;
    surface.dab(last.x + dx * k, last.y + dy * k, last.p + (p - last.p) * k, brush, strokeTool);
    t += spacing;
  }
  carry = dist - (t - spacing);
  last = { x, y, p };
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const { x, y } = toSurface(e);
  const t: Tool = e.altKey ? 'picker' : tool;

  if (t === 'picker') {
    pickAt(x, y, true);
    return;
  }

  canvas.setPointerCapture(e.pointerId);
  drawing = true;
  strokeTool = t;
  last = null;
  carry = 0;
  surface.beginStroke();

  if (t === 'brush' && rinse.checked) surface.loadBrush(hexToLin(applyCalibration(current).hex));
  if (t === 'smudge') surface.primeFromSurface(x, y, brush.size * 0.6);

  strokeTo(x, y, pressureOf(e));
  e.preventDefault();
});

canvas.addEventListener('pointermove', (e) => {
  moveCursor(e);
  if (!drawing) {
    if (tool === 'picker' || e.altKey) {
      const { x, y } = toSurface(e);
      pickAt(x, y, false);
    }
    return;
  }
  // Coalesced events give smooth strokes on fast pens / high-Hz mice.
  const events = e.getCoalescedEvents?.() ?? [e];
  for (const ev of events.length ? events : [e]) {
    const { x, y } = toSurface(ev);
    strokeTo(x, y, pressureOf(ev));
  }
});

function endStroke() {
  if (!drawing) return;
  drawing = false;
  last = null;
  surface.endStroke();
  refreshUndo();
}
canvas.addEventListener('pointerup', endStroke);
canvas.addEventListener('pointercancel', endStroke);
canvas.addEventListener('pointerleave', () => {
  cursor.style.opacity = '0';
  if (picked) showColor(picked.rgb, false);
});
canvas.addEventListener('pointerenter', () => (cursor.style.opacity = '1'));

// Brush outline that follows the pointer
function updateCursorSize() {
  const scale = canvas.getBoundingClientRect().width / SURFACE_W || 1;
  const d = tool === 'picker' ? 14 : brush.size * 2 * scale;
  cursor.style.width = cursor.style.height = `${d}px`;
}
function moveCursor(e: PointerEvent) {
  const r = wrap.getBoundingClientRect();
  cursor.style.transform = `translate(${e.clientX - r.left}px, ${e.clientY - r.top}px) translate(-50%, -50%)`;
}
new ResizeObserver(updateCursorSize).observe(canvas);

// ---------------------------------------------------------------------------
// Keyboard shortcuts
// ---------------------------------------------------------------------------
window.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).closest('input, textarea')) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z') {
    e.preventDefault();
    surface.undo();
    refreshUndo();
  } else if (k === 'b') setTool('brush');
  else if (k === 's') setTool('smudge');
  else if (k === 'i') setTool('picker');
  else if (k === '[' || k === ']') {
    const v = Math.max(4, Math.min(120, brush.size + (k === ']' ? 4 : -4)));
    sizeInput.value = String(v);
    sizeInput.dispatchEvent(new Event('input'));
  }
});

// ---------------------------------------------------------------------------
// Render loop — only redraws dirty pixels, so it's cheap when idle.
// ---------------------------------------------------------------------------
let lastDryUi = 0;
function frame(t: number) {
  renderer.frame();
  if (drawing) updateBrushPreview();
  if (t - lastDryUi > 250) { updateDryState(); lastDryUi = t; }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Debug / testing hook (handy for automated checks; harmless in production).
(window as unknown as { __smear: unknown }).__smear = { surface, renderer, selectPigment, pigments: () => pigments };
