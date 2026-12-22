/**
 * Preset pigments — approximate sRGB values for common artist acrylics.
 * These are visual approximations, not measured spectral data;
 * brands differ a lot. Measured / calibrated pigments come in Phase 3–4.
 */
export interface Pigment {
  id: string;
  name: string;     // 中文名
  en: string;       // English pigment name
  hex: string;
  custom?: boolean;
  strength?: number; // tinting strength from calibration (1 = default)
}

export const PRESET_PIGMENTS: Pigment[] = [
  { id: 'titanium-white', name: '鈦白', en: 'Titanium White', hex: '#F4F4EE' },
  { id: 'lemon-yellow', name: '檸檬黃', en: 'Lemon Yellow', hex: '#F7E21B' },
  { id: 'cad-yellow', name: '鎘黃', en: 'Cadmium Yellow Medium', hex: '#FDB813' },
  { id: 'yellow-ochre', name: '土黃', en: 'Yellow Ochre', hex: '#C99A3A' },
  { id: 'cad-red', name: '鎘紅', en: 'Cadmium Red', hex: '#D42A20' },
  { id: 'quin-magenta', name: '洋紅', en: 'Quinacridone Magenta', hex: '#A0215A' },
  { id: 'burnt-sienna', name: '焦赭', en: 'Burnt Sienna', hex: '#8C4A2F' },
  { id: 'burnt-umber', name: '熟褐', en: 'Burnt Umber', hex: '#5A3A26' },
  { id: 'ultramarine', name: '群青', en: 'Ultramarine Blue', hex: '#23297A' },
  { id: 'phthalo-blue', name: '酞菁藍', en: 'Phthalo Blue', hex: '#0E4A8A' },
  { id: 'phthalo-green', name: '酞菁綠', en: 'Phthalo Green', hex: '#00573F' },
  { id: 'ivory-black', name: '象牙黑', en: 'Ivory Black', hex: '#1E1C1A' },
];
