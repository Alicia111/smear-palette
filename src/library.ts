/**
 * Colour libraries: named colour sets you can match a picked colour against.
 *
 * - Built in: the 148 CSS named colours (W3C, free to use).
 * - Import: Adobe Swatch Exchange (.ase), JSON, CSV/TXT. Libraries the user
 *   has a licence for (e.g. brand or Pantone swatch exports) can be imported;
 *   nothing proprietary ships with the app.
 * - Matching uses CIEDE2000, so "nearest" means nearest to the eye.
 */
import { SRGB_TO_LIN } from './pigment';
import { deltaE2000, xyzToLab } from './recipe';
import { idbGet, idbSet } from './idb';

export interface LibColor { name: string; code?: string; hex: string }
export interface Library { id: string; name: string; builtin?: boolean; enabled: boolean; colors: LibColor[] }
export interface Match { color: LibColor; library: Library; deltaE: number }

// ---------------------------------------------------------------------------
// Built-in: CSS named colours (CSS Color Module Level 4)
// ---------------------------------------------------------------------------
const CSS_NAMED =
  'aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc bisque ffe4c4 ' +
  'black 000000 blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a burlywood deb887 cadetblue 5f9ea0 ' +
  'chartreuse 7fff00 chocolate d2691e coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c cyan 00ffff ' +
  'darkblue 00008b darkcyan 008b8b darkgoldenrod b8860b darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 ' +
  'darkkhaki bdb76b darkmagenta 8b008b darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000 ' +
  'darksalmon e9967a darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f darkslategrey 2f4f4f ' +
  'darkturquoise 00ced1 darkviolet 9400d3 deeppink ff1493 deepskyblue 00bfff dimgray 696969 dimgrey 696969 ' +
  'dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ' +
  'ghostwhite f8f8ff gold ffd700 goldenrod daa520 gray 808080 green 008000 greenyellow adff2f grey 808080 ' +
  'honeydew f0fff0 hotpink ff69b4 indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa ' +
  'lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd lightblue add8e6 lightcoral f08080 lightcyan e0ffff ' +
  'lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 ' +
  'lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 lightslategrey 778899 ' +
  'lightsteelblue b0c4de lightyellow ffffe0 lime 00ff00 limegreen 32cd32 linen faf0e6 magenta ff00ff maroon 800000 ' +
  'mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3 mediumpurple 9370db mediumseagreen 3cb371 ' +
  'mediumslateblue 7b68ee mediumspringgreen 00fa9a mediumturquoise 48d1cc mediumvioletred c71585 ' +
  'midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 moccasin ffe4b5 navajowhite ffdead navy 000080 ' +
  'oldlace fdf5e6 olive 808000 olivedrab 6b8e23 orange ffa500 orangered ff4500 orchid da70d6 palegoldenrod eee8aa ' +
  'palegreen 98fb98 paleturquoise afeeee palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 peru cd853f ' +
  'pink ffc0cb plum dda0dd powderblue b0e0e6 purple 800080 rebeccapurple 663399 red ff0000 rosybrown bc8f8f ' +
  'royalblue 4169e1 saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee ' +
  'sienna a0522d silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090 snow fffafa ' +
  'springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347 turquoise 40e0d0 ' +
  'violet ee82ee wheat f5deb3 white ffffff whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32';

function cssNamed(): LibColor[] {
  const t = CSS_NAMED.split(' ');
  const out: LibColor[] = [];
  for (let i = 0; i < t.length; i += 2) out.push({ name: t[i], code: t[i], hex: `#${t[i + 1].toUpperCase()}` });
  return out;
}

// ---------------------------------------------------------------------------
// Conversions
// ---------------------------------------------------------------------------
const toHex = (r: number, g: number, b: number) =>
  '#' + [r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('').toUpperCase();

export function hexToLab(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const r = SRGB_TO_LIN[(n >> 16) & 255], g = SRGB_TO_LIN[(n >> 8) & 255], b = SRGB_TO_LIN[n & 255];
  return xyzToLab([
    0.41239079926595934 * r + 0.357584339383878 * g + 0.1804807884018343 * b,
    0.21263900587151027 * r + 0.715168678767756 * g + 0.07219231536073371 * b,
    0.01933081871559182 * r + 0.11919477979462598 * g + 0.9505321522496607 * b,
  ]);
}

/** Lab (D50, as Adobe stores it) → sRGB hex, via Bradford adaptation to D65. */
function labD50ToHex(L: number, a: number, b: number): string {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const inv = (t: number) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  const X50 = 0.96422 * inv(fx), Y50 = inv(fy), Z50 = 0.82521 * inv(fz);
  const X = 0.9555766 * X50 - 0.0230393 * Y50 + 0.0631636 * Z50;
  const Y = -0.0282895 * X50 + 1.0099416 * Y50 + 0.0210077 * Z50;
  const Z = 0.0122982 * X50 - 0.020483 * Y50 + 1.3299098 * Z50;
  const lin = [
    3.2409699419045226 * X - 1.537383177570094 * Y - 0.4986107602930034 * Z,
    -0.9692436362808796 * X + 1.8759675015077202 * Y + 0.04155505740717559 * Z,
    0.05563007969699366 * X - 0.20397695888897652 * Y + 1.0569715142428786 * Z,
  ];
  const s = lin.map((v) => {
    v = Math.min(1, Math.max(0, v));
    return (v > 0.0031308 ? 1.055 * v ** (1 / 2.4) - 0.055 : v * 12.92) * 255;
  });
  return toHex(s[0], s[1], s[2]);
}

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

/** Adobe Swatch Exchange (binary, big-endian). */
export function parseASE(buf: ArrayBuffer): LibColor[] {
  const v = new DataView(buf);
  if (v.byteLength < 12 || String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)) !== 'ASEF') {
    throw new Error('這不是 Adobe 色票檔（.ase）');
  }
  const count = v.getUint32(8);
  const out: LibColor[] = [];
  let p = 12;
  for (let i = 0; i < count && p + 6 <= v.byteLength; i++) {
    const type = v.getUint16(p);
    const len = v.getUint32(p + 2);
    const start = p + 6;
    p = start + len;
    if (type !== 0x0001) continue; // group start/end blocks carry no colour
    let q = start;
    const nameLen = v.getUint16(q); q += 2;
    let name = '';
    for (let c = 0; c < nameLen; c++, q += 2) {
      const ch = v.getUint16(q);
      if (ch) name += String.fromCharCode(ch);
    }
    const model = String.fromCharCode(v.getUint8(q), v.getUint8(q + 1), v.getUint8(q + 2), v.getUint8(q + 3)).trim();
    q += 4;
    const f = (k: number) => v.getFloat32(q + k * 4);
    let hex: string | null = null;
    if (model === 'RGB') hex = toHex(f(0) * 255, f(1) * 255, f(2) * 255);
    else if (model === 'LAB') hex = labD50ToHex(f(0) * 100, f(1), f(2));
    else if (model === 'CMYK') hex = toHex(255 * (1 - f(0)) * (1 - f(3)), 255 * (1 - f(1)) * (1 - f(3)), 255 * (1 - f(2)) * (1 - f(3)));
    else if (model === 'Gray') hex = toHex(f(0) * 255, f(0) * 255, f(0) * 255);
    if (hex) out.push({ name: name || hex, hex });
  }
  return out;
}

const HEX_RE = /#?([0-9a-f]{6}|[0-9a-f]{3})\b/i;
const normHex = (h: string) => {
  h = h.replace('#', '');
  if (h.length === 3) h = h.replace(/./g, (c) => c + c);
  return `#${h.toUpperCase()}`;
};

/** CSV / TXT: one colour per line; the hex can be in any column, the rest is the name. */
export function parseCSV(text: string): LibColor[] {
  const out: LibColor[] = [];
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ''));
    const hi = cells.findIndex((c) => HEX_RE.test(c) && c.replace('#', '').length <= 7 && /^#?[0-9a-f]+$/i.test(c));
    if (hi < 0) continue;
    const hex = normHex(cells[hi].match(HEX_RE)![1]);
    const rest = cells.filter((c, i) => i !== hi && c);
    out.push({ name: rest.join(' ') || hex, code: rest.length > 1 ? rest[0] : undefined, hex });
  }
  return out;
}

/** JSON: an array (or {colors: [...]}) of {name, hex, code?} — or a {name: hex} map. */
export function parseJSON(text: string): LibColor[] {
  const data = JSON.parse(text);
  let list: unknown[];
  if (Array.isArray(data)) list = data;
  else if (Array.isArray(data?.colors)) list = data.colors;
  else if (data && typeof data === 'object') list = Object.entries(data).map(([name, hex]) => ({ name, hex }));
  else list = [];
  const out: LibColor[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const raw = String(o.hex ?? o.color ?? o.value ?? '');
    const m = raw.match(HEX_RE);
    if (!m) continue;
    const hex = normHex(m[1]);
    out.push({ name: String(o.name ?? o.code ?? hex), code: o.code != null ? String(o.code) : undefined, hex });
  }
  return out;
}

export async function parseLibraryFile(file: File): Promise<LibColor[]> {
  const ext = file.name.toLowerCase().split('.').pop();
  let colors: LibColor[];
  if (ext === 'ase') colors = parseASE(await file.arrayBuffer());
  else if (ext === 'json') colors = parseJSON(await file.text());
  else colors = parseCSV(await file.text());
  if (!colors.length) throw new Error('檔案裡找不到任何色號');
  return colors;
}

// ---------------------------------------------------------------------------
// Store + matching
// ---------------------------------------------------------------------------
const IDB_KEY = 'libraries';
const LS_ENABLED = 'smear.library.builtinEnabled';

let libraries: Library[] = [];
const labCache = new Map<string, [number, number, number]>();
const lab = (hex: string) => {
  let v = labCache.get(hex);
  if (!v) { v = hexToLab(hex); labCache.set(hex, v); }
  return v;
};

export const getLibraries = () => libraries;

export async function loadLibraries(): Promise<Library[]> {
  const builtinOn = localStorage.getItem(LS_ENABLED) !== 'false';
  const imported = (await idbGet<Library[]>(IDB_KEY)) ?? [];
  libraries = [{ id: 'css', name: 'CSS 標準色名', builtin: true, enabled: builtinOn, colors: cssNamed() }, ...imported];
  return libraries;
}

async function persist() {
  await idbSet(IDB_KEY, libraries.filter((l) => !l.builtin));
  const css = libraries.find((l) => l.builtin);
  try { localStorage.setItem(LS_ENABLED, String(css?.enabled ?? true)); } catch { /* ignore */ }
}

export async function addLibrary(name: string, colors: LibColor[]): Promise<Library> {
  const lib: Library = { id: `lib-${Date.now()}`, name, enabled: true, colors };
  libraries.push(lib);
  await persist();
  return lib;
}

export async function setLibraryEnabled(id: string, enabled: boolean) {
  const lib = libraries.find((l) => l.id === id);
  if (lib) { lib.enabled = enabled; await persist(); }
}

export async function removeLibrary(id: string) {
  libraries = libraries.filter((l) => l.id !== id || l.builtin);
  await persist();
}

/** The `count` nearest colours (CIEDE2000) across enabled libraries. */
export function nearest(hex: string, count = 3): Match[] {
  const target = lab(hex);
  const out: Match[] = [];
  for (const library of libraries) {
    if (!library.enabled) continue;
    for (const color of library.colors) {
      // Same colour under two names (e.g. aqua / cyan): list it once.
      if (out.some((m) => m.color.hex === color.hex && m.library === library)) continue;
      const deltaE = deltaE2000(target, lab(color.hex));
      if (out.length < count || deltaE < out[out.length - 1].deltaE) {
        out.push({ color, library, deltaE });
        out.sort((a, b) => a.deltaE - b.deltaE);
        if (out.length > count) out.pop();
      }
    }
  }
  return out;
}
