/**
 * Recipe panel: pick a target colour and the paints you own,
 * get whole-number mixing recipes plus step-by-step instructions.
 */
import { describeDeltaE, mixingSteps, solveRecipes, type Recipe } from './recipe';
import { formatAll, hexToRgb, linToRgb8, rgbToCmyk, rgbToHex } from './color';
import { printStatus } from './print';
import type { Pigment } from './pigments';

interface Deps {
  /** All pigments currently in the tray (presets + custom). */
  pigments: () => Pigment[];
  /** Load a mixed colour onto the brush. */
  loadColor: (hex: string, name: string) => void;
}

const STORE = { off: 'smear.recipe.off', max: 'smear.recipe.max', target: 'smear.recipe.target' };
const read = <T>(k: string, fallback: T): T => {
  try { const v = localStorage.getItem(k); return v === null ? fallback : (JSON.parse(v) as T); } catch { return fallback; }
};
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Accepts "8a9a5b", "#8A9A5B", "#abc" → "#8A9A5B" (or null). */
export function normaliseHex(input: string): string | null {
  let h = input.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.replace(/./g, (c) => c + c);
  return /^[0-9a-f]{6}$/i.test(h) ? `#${h.toUpperCase()}` : null;
}

export function initRecipe(deps: Deps) {
  const hexInput = $<HTMLInputElement>('targetHex');
  const colorInput = $<HTMLInputElement>('targetColor');
  const swatch = $('targetSwatch');
  const hexError = $('targetError');
  const ratioEl = $('targetRatio');
  const ownedEl = $('owned');
  const ownedCount = $('ownedCount');
  const listEl = $('recipes');
  const howtoEl = $('howto');
  const maxButtons = document.querySelectorAll<HTMLButtonElement>('[data-max]');

  let target = normaliseHex(read(STORE.target, '#8A9A5B')) ?? '#8A9A5B';
  let off = new Set<string>(read<string[]>(STORE.off, []));
  let maxPigments = Math.min(4, Math.max(2, read(STORE.max, 3)));
  let recipes: Recipe[] = [];
  let shown = 0; // which recipe the instructions describe
  let timer = 0;

  // ---- Target --------------------------------------------------------------
  function setTarget(hex: string, fromInput = false) {
    target = hex;
    write(STORE.target, hex);
    swatch.style.setProperty('--c', hex);
    colorInput.value = hex.toLowerCase();
    if (!fromInput) hexInput.value = hex;
    hexInput.removeAttribute('aria-invalid');
    hexError.textContent = '';
    renderRatio();
    schedule();
  }

  hexInput.addEventListener('input', () => {
    const h = normaliseHex(hexInput.value);
    if (h) setTarget(h, true);
    else if (hexInput.value.replace('#', '').length >= 6) {
      hexInput.setAttribute('aria-invalid', 'true');
      hexError.textContent = '色號格式是 #RRGGBB，例如 #8A9A5B';
    }
  });
  hexInput.addEventListener('blur', () => { hexInput.value = target; hexError.textContent = ''; hexInput.removeAttribute('aria-invalid'); });
  colorInput.addEventListener('input', () => setTarget(colorInput.value.toUpperCase()));

  /** Bars for the target's RGB and CMYK ratios. */
  function renderRatio() {
    const rgb = hexToRgb(target);
    const cmyk = rgbToCmyk(rgb);
    const row = (label: string, pct: number, value: string) =>
      `<div class="bar-row"><span>${label}</span><div class="bar-track"><i style="width:${pct}%"></i></div><b>${value}</b></div>`;
    ratioEl.innerHTML =
      `<div class="ratio-group"><h3 class="sub">RGB</h3>` +
      ['R', 'G', 'B'].map((l, i) => row(l, (rgb[i] / 255) * 100, String(rgb[i]))).join('') +
      `</div><div class="ratio-group"><h3 class="sub">CMYK <small>${printStatus().state === 'ready' ? esc(printStatus().profileName) : '參考值'}</small></h3>` +
      ['C', 'M', 'Y', 'K'].map((l, i) => row(l, cmyk[i], `${cmyk[i]}%`)).join('') +
      `</div>`;
  }

  // ---- Owned paints --------------------------------------------------------
  function renderOwned() {
    const pigs = deps.pigments();
    ownedEl.innerHTML = pigs
      .map((p) => `<label class="own" title="${esc(p.en)} ${p.hex}">
          <input type="checkbox" value="${esc(p.id)}" ${off.has(p.id) ? '' : 'checked'} />
          <span class="own-dot" style="--c:${p.hex}"></span><span>${esc(p.name)}</span></label>`)
      .join('');
    ownedCount.textContent = `${pigs.filter((p) => !off.has(p.id)).length} / ${pigs.length}`;
  }
  ownedEl.addEventListener('change', (e) => {
    const box = e.target as HTMLInputElement;
    if (box.checked) off.delete(box.value); else off.add(box.value);
    write(STORE.off, [...off]);
    ownedCount.textContent = `${deps.pigments().filter((p) => !off.has(p.id)).length} / ${deps.pigments().length}`;
    schedule();
  });

  function setMax(n: number) {
    maxPigments = n;
    write(STORE.max, n);
    maxButtons.forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.max! === n)));
    schedule();
  }
  maxButtons.forEach((b) => b.addEventListener('click', () => setMax(+b.dataset.max!)));

  // ---- Solve & render ------------------------------------------------------
  function schedule() {
    clearTimeout(timer);
    timer = window.setTimeout(solve, 60); // coalesce rapid input (colour picker drags)
  }

  function solve() {
    const owned = deps.pigments().filter((p) => !off.has(p.id));
    if (!owned.length) {
      recipes = [];
      listEl.innerHTML = '<li class="empty">至少勾選一種顏料，才能算配方。</li>';
      howtoEl.innerHTML = '';
      return;
    }
    recipes = solveRecipes(target, owned, maxPigments);
    shown = Math.max(0, recipes.findIndex((r) => r.recommended));
    renderList();
    renderHowto();
  }

  function renderList() {
    listEl.innerHTML = recipes
      .map((r, i) => {
        const mixHex = rgbToHex(linToRgb8(r.lin));
        const ratio = r.parts.map((p) => `${esc(p.pigment.name)} ${p.parts}`).join(' : ');
        const pct = r.parts.map((p) => `${esc(p.pigment.name)} ${Math.round(p.weight * 100)}%`).join('、');
        const bar = r.parts
          .map((p) => `<i style="flex:${p.parts};--c:${p.pigment.hex}" title="${esc(p.pigment.name)} ${p.parts} 份"></i>`)
          .join('');
        return `<li class="rcp${i === shown ? ' is-shown' : ''}">
          <div class="rcp-cmp" aria-hidden="true">
            <span style="--c:${target}"><em>目標</em></span><span style="--c:${mixHex}"><em>混出來</em></span>
          </div>
          <div class="rcp-body">
            <p class="rcp-top">
              <span class="rcp-n">${r.parts.length} 種顏料</span>
              ${r.recommended ? '<span class="rcp-rec">建議</span>' : ''}
              <span class="rcp-de">ΔE ${r.partsDeltaE.toFixed(1)}・${describeDeltaE(r.partsDeltaE)}</span>
            </p>
            <div class="rcp-bar">${bar}</div>
            <p class="rcp-ratio">${ratio}</p>
            <p class="rcp-pct">${pct}・混出來約 <code>${mixHex}</code></p>
            <div class="row">
              <button class="btn ghost" data-howto="${i}">看調法</button>
              <button class="btn ghost" data-load="${i}">沾這個顏色試試</button>
            </div>
          </div>
        </li>`;
      })
      .join('');
  }

  listEl.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('button');
    if (!btn) return;
    if (btn.dataset.howto) {
      shown = +btn.dataset.howto;
      listEl.querySelectorAll('.rcp').forEach((li, i) => li.classList.toggle('is-shown', i === shown));
      renderHowto();
      howtoEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } else if (btn.dataset.load) {
      const r = recipes[+btn.dataset.load];
      deps.loadColor(rgbToHex(linToRgb8(r.lin)), `配方 ${r.parts.map((p) => p.pigment.name).join('＋')}`);
    }
  });

  function renderHowto() {
    const r = recipes[shown];
    if (!r) { howtoEl.innerHTML = ''; return; }
    const ratio = r.parts.map((p) => `${esc(p.pigment.name)} ${p.parts}`).join(' : ');
    const steps = mixingSteps(r).map((s) => `<li>${esc(s)}</li>`).join('');
    const f = formatAll(hexToRgb(target));
    howtoEl.innerHTML = `
      <p class="howto-kicker">調法</p>
      <h3>${ratio}</h3>
      <p class="howto-lede">目標是 <code>${f.hex}</code>，照這個比例調，色差約 ΔE ${r.partsDeltaE.toFixed(1)}，${describeDeltaE(r.partsDeltaE)}。</p>
      <ol>${steps}</ol>
      <p class="howto-note">這份配方是用螢幕上的近似色算出來的。不同品牌的顏料著色力差很多，同樣叫群青，換一家就可能偏紫或偏綠；塑膠、PVC 用色母或色粉調色時，還要考慮底材本身的顏色和透明度。請把它當成第一次打樣的起點，再依照實際結果微調。</p>`;
  }

  // ---- Public API ----------------------------------------------------------
  maxButtons.forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.max! === maxPigments)));
  renderOwned();
  setTarget(target);

  return {
    /** Use a colour from elsewhere (eyedropper, swatch) as the target. */
    setTarget: (hex: string) => {
      const h = normaliseHex(hex);
      if (h) setTarget(h);
    },
    /** Call when pigments are added or removed from the tray. */
    refreshPigments: () => { renderOwned(); schedule(); },
    refreshPrint: () => renderRatio(),
  };
}
