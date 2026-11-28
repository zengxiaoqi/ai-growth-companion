/* eslint-disable */
// 自动生成，请勿手改。来源：src/video-remotion/src/stage/camera.ts
// 重生成：cd src/backend && npm run sync:three-stage
/**
 * 2.5D 镜头：纯函数，无 React/remotion 依赖（后端测试可直接 import）。
 *
 * 镜头只有三个量：缩放、水平平移、垂直平移（平移单位是画面宽高的比例）。
 * 视差由 ParallaxBackground 用不同图层的 factor 乘平移得到，所以这里只描述
 * "镜头怎么动"，不关心画了什么。
 */

export const CAMERA_MOVES = [
  'static',
  'push-in',
  'pull-out',
  'pan-left',
  'pan-right',
  'drift',
] as const;
export type CameraMove = (typeof CAMERA_MOVES)[number];

export type CameraState = {
  /** 1 = 原始取景 */
  scale: number;
  /** 水平平移，单位：画面宽度的比例，正数 = 镜头向右 */
  panX: number;
  /** 垂直平移，单位：画面高度的比例，正数 = 镜头向下 */
  panY: number;
};

export function isCameraMove(value: unknown): value is CameraMove {
  return typeof value === 'string' && (CAMERA_MOVES as readonly string[]).includes(value);
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
/** 起止都有加速段：匀速推拉像监控画面 */
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t));

/**
 * 在 `frame` 帧时刻的镜头状态。
 * 幅度刻意克制（推拉 ≤12%、平移 ≤6%）：给 3-6 岁孩子看的画面，镜头是"呼吸"，
 * 不是"运镜秀"；幅度大了会抢走对主体的注意。
 */
export function cameraAt(move: CameraMove, frame: number, durationFrames: number): CameraState {
  const dur = Math.max(1, durationFrames);
  const t = easeInOut(clamp01(frame / dur));
  switch (move) {
    case 'push-in':
      return { scale: 1 + 0.12 * t, panX: 0, panY: -0.01 * t };
    case 'pull-out':
      return { scale: 1.12 - 0.12 * t, panX: 0, panY: -0.01 * (1 - t) };
    case 'pan-left':
      return { scale: 1.06, panX: 0.03 - 0.06 * t, panY: 0 };
    case 'pan-right':
      return { scale: 1.06, panX: -0.03 + 0.06 * t, panY: 0 };
    case 'drift':
      // 缓慢的"呼吸式"漂移：始终有一点动，但回到原位
      return {
        scale: 1.03 + 0.012 * Math.sin(frame / 55),
        panX: 0.008 * Math.sin(frame / 90),
        panY: 0.004 * Math.cos(frame / 70),
      };
    case 'static':
    default:
      return { scale: 1, panX: 0, panY: 0 };
  }
}
