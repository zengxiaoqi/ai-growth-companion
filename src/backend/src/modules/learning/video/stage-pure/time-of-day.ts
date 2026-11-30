/* eslint-disable */
// 自动生成，请勿手改。来源：src/video-remotion/src/stage/time-of-day.ts
// 重生成：cd src/backend && npm run sync:three-stage
/**
 * 时段变换（纯函数）：同一套主题在 day / dusk / night 下换天空与明度。
 *
 * 契约里的 setting.timeOfDay 是**声明**，这里负责把它变成画面。只有能力登记为
 * consumes.setting='apply' 的组件才调用；颜色本身承载知识的组件（混色、彩虹）
 * 不压暗，它们的登记是 agnostic，根本不走这里。
 */

import type { ThemeSpec } from './themes';

export type TimeOfDay = 'day' | 'dusk' | 'night';

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

/** 按系数把颜色拉向目标色：k=0 原色，k=1 全目标色 */
export function mixColor(from: string, to: string, k: number): string {
  const t = clamp01(k);
  const [r1, g1, b1] = hexToRgb(from);
  const [r2, g2, b2] = hexToRgb(to);
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

const DARKEN = '#0d1630';
const DUSK_TINT = '#7a3550';

/**
 * 返回一份新的 ThemeSpec。白天的主题原样返回（同一引用），保证老分镜逐像素不变。
 */
export function applyTimeOfDay(theme: ThemeSpec, timeOfDay: TimeOfDay | undefined): ThemeSpec {
  if (!timeOfDay || timeOfDay === 'day') return theme;

  if (timeOfDay === 'dusk') {
    return {
      ...theme,
      sky: { top: mixColor(theme.sky.top, '#F08A5D', 0.75), bottom: mixColor(theme.sky.bottom, DUSK_TINT, 0.55), kind: 'sunset' },
      far: { ...theme.far, color: mixColor(theme.far.color, DUSK_TINT, 0.28), color2: mixColor(theme.far.color2, DUSK_TINT, 0.28) },
      mid: { ...theme.mid, color: mixColor(theme.mid.color, DUSK_TINT, 0.34), color2: mixColor(theme.mid.color2, DUSK_TINT, 0.34) },
      ground: { ...theme.ground, color: mixColor(theme.ground.color, DUSK_TINT, 0.3), color2: mixColor(theme.ground.color2, DUSK_TINT, 0.3) },
      ink: '#3A2233',
    };
  }

  return {
    ...theme,
    sky: { top: mixColor(theme.sky.top, DARKEN, 0.88), bottom: mixColor(theme.sky.bottom, DARKEN, 0.72), kind: 'moon-stars' },
    far: { ...theme.far, color: mixColor(theme.far.color, DARKEN, 0.62), color2: mixColor(theme.far.color2, DARKEN, 0.62) },
    mid: { ...theme.mid, color: mixColor(theme.mid.color, DARKEN, 0.66), color2: mixColor(theme.mid.color2, DARKEN, 0.66) },
    ground: { ...theme.ground, color: mixColor(theme.ground.color, DARKEN, 0.6), color2: mixColor(theme.ground.color2, DARKEN, 0.6) },
    ink: '#F4F6FF',
  };
}

export function isTimeOfDay(value: unknown): value is TimeOfDay {
  return value === 'day' || value === 'dusk' || value === 'night';
}