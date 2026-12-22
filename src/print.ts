/**
 * Print colour: sRGB → CMYK through a real ICC profile (Little CMS, WebAssembly).
 *
 * - Default profile: FOGRA39L coated (CC0, from the colord project), shipped in /public/icc.
 * - Users can load their printer's own .icc; it's kept in IndexedDB.
 * - Every colour also gets a "proof": CMYK converted back to the screen, i.e.
 *   roughly what the print will look like, so out-of-gamut colours are visible.
 * - Little CMS loads lazily on first use. Until it's ready — or if WebAssembly
 *   is blocked — cmykOf() falls back to the naive formula and says so (icc: false).
 */
import wasmUrl from 'lcms-wasm/dist/lcms.wasm?url';
import { idbDel, idbGet, idbSet } from './idb';

type RGB8 = [number, number, number]; // (kept local: color.ts imports this module)
type CMYK = [number, number, number, number];
export type Intent = 'relative' | 'perceptual';

export interface PrintInfo {
  cmyk: CMYK;          // percent 0–100
  proof: RGB8 | null;  // how the CMYK will look on screen (null without ICC)
  icc: boolean;        // false = naive formula
}

export interface PrintStatus {
  state: 'idle' | 'loading' | 'ready' | 'failed';
  profileName: string;
  custom: boolean;
  intent: Intent;
  error?: string;
}

const DEFAULT_PROFILE_URL = `${import.meta.env.BASE_URL}icc/FOGRA39L_coated.icc`;
const IDB_PROFILE = 'print.profile';
const LS_INTENT = 'smear.print.intent';

// Little CMS handles (numbers are pointers inside the WASM heap)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Lcms = any;
let L: Record<string, any> | null = null; // module namespace (constants)
let lcms: Lcms = null;
let srgb = 0, cmykProfile = 0, fwd = 0, back = 0;

const status: PrintStatus = {
  state: 'idle',
  profileName: 'FOGRA39 塗佈紙',
  custom: false,
  intent: (localStorage.getItem(LS_INTENT) as Intent) === 'perceptual' ? 'perceptual' : 'relative',
};
const cache = new Map<string, PrintInfo>();
const listeners = new Set<() => void>();

export const printStatus = (): Readonly<PrintStatus> => status;
export function onPrintChange(cb: () => void) { listeners.add(cb); }
function changed() { cache.clear(); listeners.forEach((cb) => cb()); }

/** Naive device-independent formula — only a fallback. */
export function naiveCmyk([r, g, b]: RGB8): CMYK {
  const rr = r / 255, gg = g / 255, bb = b / 255;
  const k = 1 - Math.max(rr, gg, bb);
  if (k >= 1) return [0, 0, 0, 100];
  return [(1 - rr - k) / (1 - k), (1 - gg - k) / (1 - k), (1 - bb - k) / (1 - k), k].map((v) =>
    Math.round(v * 100),
  ) as CMYK;
}

/** CMYK for a colour — ICC when ready, otherwise the naive formula. */
export function cmykOf(rgb: RGB8): PrintInfo {
  const key = rgb.join(',');
  const hit = cache.get(key);
  if (hit) return hit;
  let info: PrintInfo;
  if (status.state === 'ready' && fwd) {
    const out = lcms.cmsDoTransform(fwd, new Uint8Array(rgb), 1) as Uint16Array;
    const proof = lcms.cmsDoTransform(back, out, 1) as Uint8Array;
    info = {
      cmyk: [...out].map((v) => Math.round(v / 655.35)) as CMYK,
      proof: [proof[0], proof[1], proof[2]],
      icc: true,
    };
  } else {
    info = { cmyk: naiveCmyk(rgb), proof: null, icc: false };
  }
  cache.set(key, info);
  return info;
}

function buildTransforms() {
  if (!L) return;
  if (fwd) lcms.cmsDeleteTransform(fwd);
  if (back) lcms.cmsDeleteTransform(back);
  const intent = status.intent === 'perceptual' ? L.INTENT_PERCEPTUAL : L.INTENT_RELATIVE_COLORIMETRIC;
  // Black-point compensation keeps shadow detail when the paper's black isn't 0.
  fwd = lcms.cmsCreateTransform(srgb, L.TYPE_RGB_8, cmykProfile, L.TYPE_CMYK_16, intent, L.cmsFLAGS_BLACKPOINTCOMPENSATION);
  // Proof back to screen colorimetrically, so the preview shows the real print colour.
  back = lcms.cmsCreateTransform(cmykProfile, L.TYPE_CMYK_16, srgb, L.TYPE_RGB_8, L.INTENT_RELATIVE_COLORIMETRIC, 0);
  if (!fwd || !back) throw new Error('無法建立色彩轉換');
}

/** Open a CMYK profile from bytes; throws with a readable message if unusable. */
function openProfile(bytes: Uint8Array): { handle: number; name: string } {
  const handle = lcms.cmsOpenProfileFromMem(bytes, bytes.byteLength);
  if (!handle) throw new Error('這不是有效的 ICC 色彩描述檔');
  if (lcms.cmsGetColorSpaceASCII(handle) !== 'CMYK') {
    lcms.cmsCloseProfile(handle);
    throw new Error('這個描述檔不是 CMYK 印刷用的');
  }
  const name = lcms.cmsGetProfileInfoASCII(handle, L!.cmsInfoDescription, 'en', 'US') || '自訂描述檔';
  return { handle, name };
}

function useProfile(bytes: Uint8Array, custom: boolean) {
  const { handle, name } = openProfile(bytes);
  if (cmykProfile) lcms.cmsCloseProfile(cmykProfile);
  cmykProfile = handle;
  status.profileName = custom ? name : 'FOGRA39 塗佈紙';
  status.custom = custom;
  buildTransforms();
}

let initPromise: Promise<void> | null = null;

/** Load Little CMS + the saved or default profile. Safe to call repeatedly. */
export function initPrint(): Promise<void> {
  initPromise ??= (async () => {
    status.state = 'loading';
    changed();
    try {
      const mod = await import('lcms-wasm');
      L = mod;
      lcms = await mod.instantiate({ locateFile: () => wasmUrl });
      srgb = lcms.cmsCreate_sRGBProfile();
      const saved = await idbGet<Uint8Array>(IDB_PROFILE);
      let loaded = false;
      if (saved) {
        try { useProfile(saved, true); loaded = true; } catch { await idbDel(IDB_PROFILE); }
      }
      if (!loaded) {
        const res = await fetch(DEFAULT_PROFILE_URL);
        if (!res.ok) throw new Error(`下載預設描述檔失敗（${res.status}）`);
        useProfile(new Uint8Array(await res.arrayBuffer()), false);
      }
      status.state = 'ready';
    } catch (err) {
      status.state = 'failed';
      status.error = err instanceof Error ? err.message : String(err);
      console.warn('ICC CMYK unavailable, using the naive formula', err);
    }
    changed();
  })();
  return initPromise;
}

/** Use a printer's own .icc file. Rejects with a readable message. */
export async function loadCustomProfile(file: File): Promise<string> {
  await initPrint();
  if (status.state !== 'ready') throw new Error('色彩管理引擎沒有載入成功，無法使用 ICC 描述檔');
  const bytes = new Uint8Array(await file.arrayBuffer());
  useProfile(bytes, true);
  await idbSet(IDB_PROFILE, bytes);
  changed();
  return status.profileName;
}

export async function resetProfile() {
  await idbDel(IDB_PROFILE);
  const res = await fetch(DEFAULT_PROFILE_URL);
  useProfile(new Uint8Array(await res.arrayBuffer()), false);
  changed();
}

export function setIntent(intent: Intent) {
  status.intent = intent;
  localStorage.setItem(LS_INTENT, intent);
  if (status.state === 'ready') buildTransforms();
  changed();
}
