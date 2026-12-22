/**
 * Phase 4 panels: print CMYK (ICC), colour libraries, pigment calibration,
 * plus the print preview and nearest-name list in the colour-pick card.
 */
import { rgbToHex, type RGB8 } from './color';
import { cmykOf, initPrint, loadCustomProfile, onPrintChange, printStatus, resetProfile, setIntent, type Intent } from './print';
import { addLibrary, getLibraries, loadLibraries, nearest, parseLibraryFile, removeLibrary, setLibraryEnabled, hexToLab } from './library';
import { applyCalibration, describeStrength, fitStrength, getCalibration, calibratedIds, predictTint, setCalibration } from './calibration';
import { deltaE2000 } from './recipe';
import type { Pigment } from './pigments';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const HEX = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i;
const norm = (v: string): string | null => {
  const m = v.trim().match(HEX);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  return `#${h.toUpperCase()}`;
};

interface Deps {
  pigments: () => Pigment[];          // raw (uncalibrated) list
  onCalibrationChange: () => void;    // tray + recipe should redraw
  onPrintChange: () => void;          // CMYK text elsewhere should refresh
  toast: (msg: string) => void;
}

export function initPrefs(deps: Deps) {
  let lastPick: RGB8 | null = null;

  // ======================================================================
  // Pick card: print preview + nearest names
  // ======================================================================
  const proofEl = $('proof');
  const cmykNote = $('cmykNote');
  const matchesEl = $('matches');
  const matchList = $('matchList');

  function showPick(rgb: RGB8 | null) {
    lastPick = rgb;
    const st = printStatus();
    cmykNote.textContent =
      st.state === 'ready' ? `CMYK 依「${st.profileName}」ICC 描述檔換算（${st.intent === 'perceptual' ? '感知' : '相對色度'}）。`
      : st.state === 'failed' ? 'CMYK 是公式換算的參考值：色彩管理引擎沒有載入成功。'
      : 'CMYK 是公式換算的參考值，色彩管理引擎載入中。';
    if (!rgb) { proofEl.hidden = true; matchesEl.hidden = true; return; }

    const info = cmykOf(rgb);
    if (info.proof) {
      const hex = rgbToHex(rgb), proofHex = rgbToHex(info.proof);
      const dE = deltaE2000(hexToLab(hex), hexToLab(proofHex));
      $('proofScreen').style.background = hex;
      $('proofPrint').style.background = proofHex;
      $('proofText').textContent =
        dE < 2 ? `${proofHex}・印得出來，幾乎一樣`
        : dE < 5 ? `${proofHex}・印出來會稍微不同（ΔE ${dE.toFixed(1)}）`
        : `${proofHex}・超出印刷色域，印出來會明顯偏灰或偏暗（ΔE ${dE.toFixed(1)}）`;
      proofEl.hidden = false;
    } else proofEl.hidden = true;

    // Past ΔE ~20 a "nearest" colour is a different colour; show at most the
    // single best one then, and say so, instead of a list of misses.
    const all = nearest(rgbToHex(rgb), 3);
    const close = all.filter((m) => m.deltaE < 20);
    const ms = close.length ? close : all.slice(0, 1);
    matchesEl.hidden = ms.length === 0;
    matchList.innerHTML = ms
      .map((m) => `<li><span class="own-dot" style="--c:${m.color.hex}"></span>
        <span class="m-name">${esc(m.color.name)}</span>
        <span class="m-meta">${esc(m.library.name)}・${m.color.hex}・ΔE ${m.deltaE.toFixed(1)}${close.length ? '' : '・差很多，勾選的色庫裡沒有接近的顏色'}</span></li>`)
      .join('');
  }

  // ======================================================================
  // Print (ICC)
  // ======================================================================
  const printStatusEl = $('printStatus');
  const intentBtns = document.querySelectorAll<HTMLButtonElement>('[data-intent]');
  const iccReset = $<HTMLButtonElement>('iccReset');
  const iccError = $('iccError');

  function renderPrint() {
    const st = printStatus();
    printStatusEl.textContent =
      st.state === 'ready' ? `目前：${st.profileName}${st.custom ? '（自訂）' : '，ISO 12647-2 歐規印刷標準'}`
      : st.state === 'failed' ? `ICC 無法使用，改用公式換算（${st.error ?? '未知原因'}）`
      : '色彩管理引擎（Little CMS）載入中';
    intentBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.intent === st.intent)));
    iccReset.hidden = !st.custom;
  }
  intentBtns.forEach((b) => b.addEventListener('click', () => setIntent(b.dataset.intent as Intent)));
  $<HTMLInputElement>('iccFile').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    iccError.textContent = '';
    try { deps.toast(`已換成 ${await loadCustomProfile(file)}`); }
    catch (err) { iccError.textContent = err instanceof Error ? err.message : String(err); }
  });
  iccReset.addEventListener('click', async () => { await resetProfile(); deps.toast('已恢復 FOGRA39'); });

  onPrintChange(() => { renderPrint(); showPick(lastPick); deps.onPrintChange(); });
  renderPrint();

  // ======================================================================
  // Libraries
  // ======================================================================
  const libsEl = $('libs');
  const libError = $('libError');

  function renderLibs() {
    libsEl.innerHTML = getLibraries()
      .map((l) => `<li><label class="own"><input type="checkbox" data-lib="${esc(l.id)}" ${l.enabled ? 'checked' : ''} />
        <span>${esc(l.name)}</span></label><small>${l.colors.length} 色</small>
        ${l.builtin ? '' : `<button type="button" class="link" data-rm="${esc(l.id)}" aria-label="移除 ${esc(l.name)}">移除</button>`}</li>`)
      .join('');
  }
  libsEl.addEventListener('change', async (e) => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.lib) { await setLibraryEnabled(t.dataset.lib, t.checked); showPick(lastPick); }
  });
  libsEl.addEventListener('click', async (e) => {
    const id = (e.target as HTMLElement).dataset.rm;
    if (!id) return;
    await removeLibrary(id);
    renderLibs(); showPick(lastPick);
  });
  $<HTMLInputElement>('libFile').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    libError.textContent = '';
    try {
      const colors = await parseLibraryFile(file);
      const lib = await addLibrary(file.name.replace(/\.[^.]+$/, ''), colors);
      renderLibs(); showPick(lastPick);
      deps.toast(`已匯入「${lib.name}」${colors.length} 色`);
    } catch (err) {
      libError.textContent = err instanceof SyntaxError ? 'JSON 格式有誤，讀不出來' : err instanceof Error ? err.message : String(err);
    }
  });
  loadLibraries().then(() => { renderLibs(); showPick(lastPick); });

  // ======================================================================
  // Calibration
  // ======================================================================
  const sel = $<HTMLSelectElement>('calPigment');
  const massColor = $<HTMLInputElement>('calMassColor');
  const massHex = $<HTMLInputElement>('calMassHex');
  const whiteIn = $<HTMLInputElement>('calWhite');
  const tintColor = $<HTMLInputElement>('calTintColor');
  const tintHex = $<HTMLInputElement>('calTintHex');
  const predictEl = $('calPredict');
  const calError = $('calError');
  const calStatus = $('calStatus');

  const raw = () => deps.pigments().filter((p) => p.id !== 'recipe-mix');
  const white = () => applyCalibration(raw().find((p) => p.id === 'titanium-white') ?? raw()[0]);
  const chosen = () => raw().find((p) => p.id === sel.value) ?? raw()[0];

  function renderStatus() {
    const ids = calibratedIds();
    const names = raw().filter((p) => ids.includes(p.id)).map((p) => {
      const c = getCalibration(p.id)!;
      return c.strength != null ? `${p.name} ×${c.strength.toFixed(2)}` : p.name;
    });
    calStatus.textContent = names.length ? `已校正：${names.join('、')}` : '還沒有校正過的顏料';
  }

  function renderSelect() {
    const keep = sel.value;
    const ids = calibratedIds();
    sel.innerHTML = raw()
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}${ids.includes(p.id) ? '（已校正）' : ''}</option>`)
      .join('');
    if (raw().some((p) => p.id === keep)) sel.value = keep;
    else sel.value = raw().find((p) => p.id !== 'titanium-white')?.id ?? ''; // white has no tint test
  }

  const setChip = (input: HTMLInputElement, hex: string) => {
    input.value = hex.toLowerCase();
    (input.parentElement as HTMLElement).style.setProperty('--c', hex);
  };

  /** Load the chosen pigment's current values into the form. */
  function loadForm() {
    const p = chosen();
    const cal = getCalibration(p.id);
    const mass = cal?.hex ?? p.hex;
    setChip(massColor, mass); massHex.value = mass;
    whiteIn.value = String(cal?.tint?.white ?? 10);
    const tint = cal?.tint?.hex ?? predictTint(applyCalibration(p), white(), Number(whiteIn.value));
    setChip(tintColor, tint); tintHex.value = tint;
    calError.textContent = '';
    $('calTintBlock').hidden = p.id === 'titanium-white'; // white is the reference for the tint test
    updatePredict();
  }

  /** Show what the app predicts for the tint test right now, before saving. */
  function updatePredict() {
    const mass = norm(massHex.value);
    const n = Number(whiteIn.value);
    if (!mass || !(n >= 1)) { predictEl.textContent = ''; return; }
    const p = { ...applyCalibration(chosen()), hex: mass };
    const pred = predictTint(p, white(), n);
    predictEl.innerHTML = `<span class="own-dot" style="--c:${pred}"></span>目前預測 ${pred}`;
  }

  const bindPair = (color: HTMLInputElement, hex: HTMLInputElement) => {
    color.addEventListener('input', () => { const h = color.value.toUpperCase(); hex.value = h; setChip(color, h); updatePredict(); });
    hex.addEventListener('input', () => { const h = norm(hex.value); if (h) { setChip(color, h); updatePredict(); } });
  };
  bindPair(massColor, massHex);
  bindPair(tintColor, tintHex);
  whiteIn.addEventListener('input', updatePredict);
  sel.addEventListener('change', loadForm);

  $('calSave').addEventListener('click', () => {
    const p = chosen();
    const mass = norm(massHex.value), tint = norm(tintHex.value);
    const n = Math.round(Number(whiteIn.value));
    if (!mass || !tint) { calError.textContent = '色號格式是 #RRGGBB，例如 #0E4A8A'; return; }
    if (!(n >= 1 && n <= 50)) { calError.textContent = '鈦白份數請填 1 到 50'; return; }
    calError.textContent = '';
    const fit = p.id === 'titanium-white' ? null : fitStrength(mass, white(), n, tint);
    if (fit && fit.deltaE > 6) {
      calError.textContent = `這兩個顏色對不起來（最接近也差 ΔE ${fit.deltaE.toFixed(1)}）。請確認本色和加白後的顏色是同一支顏料、份數也正確。`;
      return;
    }
    setCalibration(p.id, {
      hex: mass !== p.hex ? mass : undefined,
      strength: fit?.strength,
      tint: fit ? { white: n, hex: tint, deltaE: fit.deltaE } : undefined,
    });
    renderSelect(); renderStatus(); deps.onCalibrationChange();
    deps.toast(fit ? `${p.name} 著色力 ×${fit.strength.toFixed(2)}，${describeStrength(fit.strength)}` : `已更新${p.name}的本色`);
    updatePredict();
  });

  $('calReset').addEventListener('click', () => {
    const p = chosen();
    setCalibration(p.id, null);
    renderSelect(); renderStatus(); loadForm(); deps.onCalibrationChange();
    deps.toast(`已清除${p.name}的校正`);
  });

  function refreshPigments() { renderSelect(); renderStatus(); loadForm(); }
  refreshPigments();

  // Load Little CMS once the page is idle; CMYK uses the formula until then.
  const idle = (cb: () => void) => ('requestIdleCallback' in window ? requestIdleCallback(cb) : setTimeout(cb, 300));
  idle(() => void initPrint());

  return { showPick, refreshPigments };
}

