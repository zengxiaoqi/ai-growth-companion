/* eslint-disable */
// 自动生成，请勿手改。来源：src/video-remotion/src/stage/themes.ts
// 重生成：cd src/backend && npm run sync:three-stage
/**
 * 场景背景主题（数据）。纯数据，无 React 依赖。
 *
 * 一个主题 = 天空 + 远景 + 中景 + 地面 + 前景点缀，五层分别以不同速度跟随镜头，
 * 这就是 2.5D 视差的来源。主题是**内容**不是代码：加一个主题只在这里加一条，
 * ParallaxBackground 按 kind 渲染。
 */

export const THEME_IDS = [
  'meadow',
  'forest',
  'indoor',
  'seaside',
  'night',
  'classroom',
  'plain',
] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export type SkyKind = 'sun-clouds' | 'clouds' | 'moon-stars' | 'sunset' | 'wall' | 'none';
export type FarKind = 'hills' | 'skyline' | 'waves' | 'window' | 'none';
export type MidKind = 'trees' | 'bushes' | 'palms' | 'shelves' | 'blackboard' | 'none';
export type GroundKind = 'grass' | 'sand' | 'floor' | 'carpet' | 'flat';

export type ThemeSpec = {
  id: ThemeId;
  sky: { top: string; bottom: string; kind: SkyKind };
  far: { kind: FarKind; color: string; color2: string };
  mid: { kind: MidKind; color: string; color2: string };
  ground: { kind: GroundKind; color: string; color2: string };
  /** 地平线位置（占画面高度比例，主体脚底大致落在它下方） */
  horizon: number;
  /** 主体文字/标签用的深色，保证在背景上可读 */
  ink: string;
};

export const THEMES: Record<ThemeId, ThemeSpec> = {
  meadow: {
    id: 'meadow',
    sky: { top: '#8EDBFF', bottom: '#E6F8FF', kind: 'sun-clouds' },
    far: { kind: 'hills', color: '#A8E0A0', color2: '#8FD18A' },
    mid: { kind: 'bushes', color: '#6CC070', color2: '#58AE63' },
    ground: { kind: 'grass', color: '#7ED37F', color2: '#6CC36F' },
    horizon: 0.62,
    ink: '#2F4A33',
  },
  forest: {
    id: 'forest',
    sky: { top: '#B9E8D0', bottom: '#F0FBE8', kind: 'clouds' },
    far: { kind: 'hills', color: '#8DCB9B', color2: '#79BC8B' },
    mid: { kind: 'trees', color: '#3FA566', color2: '#2E8F55' },
    ground: { kind: 'grass', color: '#6DBB6A', color2: '#5AAA5C' },
    horizon: 0.64,
    ink: '#24472F',
  },
  indoor: {
    id: 'indoor',
    sky: { top: '#FFF1DC', bottom: '#FFE3BE', kind: 'wall' },
    far: { kind: 'window', color: '#BFE6FF', color2: '#FFFFFF' },
    mid: { kind: 'shelves', color: '#E8B77A', color2: '#D39F5E' },
    ground: { kind: 'floor', color: '#E9C58F', color2: '#DDB47A' },
    horizon: 0.68,
    ink: '#5A3E22',
  },
  seaside: {
    id: 'seaside',
    sky: { top: '#7FD0FF', bottom: '#DDF4FF', kind: 'sun-clouds' },
    far: { kind: 'waves', color: '#4FB6E8', color2: '#7CCBF0' },
    mid: { kind: 'palms', color: '#3FA566', color2: '#2E8F55' },
    ground: { kind: 'sand', color: '#F6DDA0', color2: '#EFCF86' },
    horizon: 0.6,
    ink: '#1F4A6B',
  },
  night: {
    id: 'night',
    sky: { top: '#1C2A5A', bottom: '#4B5FA8', kind: 'moon-stars' },
    far: { kind: 'hills', color: '#2F3F7A', color2: '#26346A' },
    mid: { kind: 'trees', color: '#1F2D5C', color2: '#18254E' },
    ground: { kind: 'grass', color: '#2D4E63', color2: '#25445A' },
    horizon: 0.64,
    ink: '#F4F6FF',
  },
  classroom: {
    id: 'classroom',
    sky: { top: '#FFF7E6', bottom: '#FFEFD0', kind: 'wall' },
    far: { kind: 'none', color: '#FFFFFF', color2: '#FFFFFF' },
    mid: { kind: 'blackboard', color: '#2F6B4F', color2: '#8B5E34' },
    ground: { kind: 'floor', color: '#E3C08A', color2: '#D6AF76' },
    horizon: 0.7,
    ink: '#4A3520',
  },
  plain: {
    id: 'plain',
    sky: { top: '#F7FBFF', bottom: '#EAF4FF', kind: 'none' },
    far: { kind: 'none', color: '#FFFFFF', color2: '#FFFFFF' },
    mid: { kind: 'none', color: '#FFFFFF', color2: '#FFFFFF' },
    ground: { kind: 'flat', color: '#DCEBFA', color2: '#CFE2F6' },
    horizon: 0.72,
    ink: '#2B3A55',
  },
};

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && (THEME_IDS as readonly string[]).includes(value);
}

export function resolveTheme(id: unknown): ThemeSpec {
  return isThemeId(id) ? THEMES[id] : THEMES.meadow;
}
