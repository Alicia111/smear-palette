import { cmykOf } from './print';
/** Colour readout helpers (8-bit sRGB in, display strings out). */
import { linToSrgb8Exact } from './pigment';

export type RGB8 = [number, number, number];

export function linToRgb8(lin: [number, number, number]): RGB8 {
  return [linToSrgb8Exact(lin[0]), linToSrgb8Exact(lin[1]), linToSrgb8Exact(lin[2])];
}

export function rgbToHex([r, g, b]: RGB8): string {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function hexToRgb(hex: string): RGB8 {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** → [h 0–360, s 0–100, l 0–100] */
export function rgbToHsl([r, g, b]: RGB8): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}

/** CMYK (percent): through the active ICC profile once it's loaded, else the naive formula. */
export const rgbToCmyk = (rgb: RGB8) => cmykOf(rgb).cmyk;

export interface Formats {
  hex: string;
  rgb: string;
  hsl: string;
  cmyk: string;
}

export function formatAll(rgb: RGB8): Formats {
  const [h, s, l] = rgbToHsl(rgb);
  const [c, m, y, k] = rgbToCmyk(rgb);
  return {
    hex: rgbToHex(rgb),
    rgb: `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`,
    hsl: `hsl(${h}, ${s}%, ${l}%)`,
    cmyk: `cmyk(${c}%, ${m}%, ${y}%, ${k}%)`,
  };
}

/** Pick black or white text for a given background. */
export function readableOn([r, g, b]: RGB8): string {
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#1d1b18' : '#ffffff';
}
