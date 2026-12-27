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

/** 3-6 岁镜头幅度上限（画面比例）。声明式镜头语法与 cameraAt 共用这一份。 */
export const CAMERA_AMPLITUDE_CAPS = {
  /** 推近/拉远最大缩放增量 */
  push: 0.12,
  /** 平移最大比例 */
  pan: 0.06,
  /** drift 呼吸缩放振幅 */
  drift: 0.012,
} as const;

/**
 * 在 `frame` 帧时刻的镜头状态。
 * 幅度刻意克制（推拉 ≤12%、平移 ≤6%）：给 3-6 岁孩子看的画面，镜头是"呼吸"，
 * 不是"运镜秀"；幅度大了会抢走对主体的注意。
 */
export function cameraAt(move: CameraMove, frame: number, durationFrames: number): CameraState {
  const dur = Math.max(1, durationFrames);
  const t = easeInOut(clamp01(frame / dur));
  const push = CAMERA_AMPLITUDE_CAPS.push;
  const pan = CAMERA_AMPLITUDE_CAPS.pan;
  switch (move) {
    case 'push-in':
      return { scale: 1 + push * t, panX: 0, panY: -0.01 * t };
    case 'pull-out':
      return { scale: 1 + push - push * t, panX: 0, panY: -0.01 * (1 - t) };
    case 'pan-left':
      return { scale: 1 + pan, panX: pan / 2 - pan * t, panY: 0 };
    case 'pan-right':
      return { scale: 1 + pan, panX: -pan / 2 + pan * t, panY: 0 };
    case 'drift':
      // 缓慢的"呼吸式"漂移：始终有一点动，但回到原位
      return {
        scale: 1.03 + CAMERA_AMPLITUDE_CAPS.drift * Math.sin(frame / 55),
        panX: 0.008 * Math.sin(frame / 90),
        panY: 0.004 * Math.cos(frame / 70),
      };
    case 'static':
    default:
      return { scale: 1, panX: 0, panY: 0 };
  }
}

// ---------------------------------------------------------------------------
// 声明式镜头语法：拍动作 → 镜头 cue
//
// 节奏由时间轴（后端 video/scene-timeline.ts）统一编译，镜头只是节奏的派生物：
// 哪些拍动作会产生运镜、基准幅度多大、上限在哪，全部写在下面的规则表里。
// 渲染端与后端共用同一份（sync:three-stage 同步到 video/stage-pure/camera.ts），
// 不允许另写一套幅度或分支。
// ---------------------------------------------------------------------------

export const CAMERA_GRAMMAR_VERSION = 'camera-grammar-v1';

export type CameraMotionRule = {
  move: CameraMove;
  /** 基准幅度（画面比例）；实际幅度 = base × 年龄幅度系数，再按 cap 截断 */
  base: number;
  cap: keyof typeof CAMERA_AMPLITUDE_CAPS;
};

/**
 * 拍动作 → 镜头运动的唯一映射。
 * 只有列在这里的 motion 才产生镜头 cue；焦点环/生长/揭示类动作保持静止，
 * 避免运镜抢走对主体的注意。
 */
export const CAMERA_MOTION_RULES: Readonly<Record<string, CameraMotionRule>> = {
  'camera-push': { move: 'push-in', base: 0.05, cap: 'push' },
};

export type CameraBeatCue = {
  startFrame: number;
  endFrame: number;
  motion?: string;
  focus?: string;
};

export type CameraCue = {
  startFrame: number;
  endFrame: number;
  move: CameraMove;
  focus?: string;
  /** 本拍实际镜头幅度（画面比例），已乘年龄系数并 clamp 到 3-6 岁上限 */
  amount: number;
  /**
   * 镜头接管到哪一帧：下一拍的开场帧（最后一拍为 Infinity）。
   * 与 beat 解释器"当前拍 = 最后一个 startFrame ≤ frame 的拍"同口径——
   * 拍间空隙里保持上一拍镜头，下一拍开场即交接。
   */
  activeUntilFrame: number;
};

/**
 * 从拍时间轴派生镜头 cue（纯函数）。
 * `ageAmplitude` 取 ageMotionProfile（3-4 岁 1.25 / 5-6 岁 1.12），缺省 1。
 */
export function deriveCameraCues(
  beats: CameraBeatCue[] | undefined,
  opts: { ageAmplitude?: number } = {},
): CameraCue[] {
  if (!Array.isArray(beats) || beats.length === 0) return [];
  const rawAmplitude = Number(opts.ageAmplitude);
  const amplitude = Number.isFinite(rawAmplitude) && rawAmplitude > 0 ? rawAmplitude : 1;
  const cues: CameraCue[] = [];
  for (let index = 0; index < beats.length; index += 1) {
    const beat = beats[index];
    const rule = CAMERA_MOTION_RULES[String(beat?.motion || '')];
    if (!rule) continue;
    const startFrame = Math.max(0, Math.round(Number(beat.startFrame) || 0));
    const endFrame = Math.max(startFrame + 1, Math.round(Number(beat.endFrame) || startFrame + 1));
    const next = beats[index + 1];
    const nextStart = next ? Math.round(Number(next.startFrame)) : NaN;
    const activeUntilFrame = Number.isFinite(nextStart) ? Math.max(startFrame, nextStart) : Infinity;
    const cap = CAMERA_AMPLITUDE_CAPS[rule.cap];
    const amount = Math.max(0, Math.min(cap, rule.base * amplitude));
    cues.push({
      startFrame,
      endFrame,
      move: rule.move,
      ...(beat.focus ? { focus: beat.focus } : {}),
      amount,
      activeUntilFrame,
    });
  }
  return cues;
}

/**
 * `frame` 帧时刻的镜头推近量（画面比例，0..amount）。
 *
 * 拍内按线性进度推进、拍后 clamp 到 1（不回弹），与旧 beatProgress 行为逐帧一致；
 * 后一拍开场时由后一拍接管镜头（若后一拍不是运镜拍，推近归零）。
 */
export function cameraCuePushAt(cues: CameraCue[] | undefined, frame: number): number {
  if (!Array.isArray(cues) || cues.length === 0) return 0;
  let active: CameraCue | null = null;
  for (const cue of cues) {
    if (!cue || !Number.isFinite(cue.startFrame) || !Number.isFinite(cue.endFrame)) continue;
    if (frame < cue.startFrame) continue;
    const until = Number.isFinite(cue.activeUntilFrame) ? cue.activeUntilFrame : Infinity;
    if (frame < until) active = cue;
  }
  if (!active) return 0;
  const span = Math.max(1, active.endFrame - active.startFrame);
  return active.amount * clamp01((frame - active.startFrame) / span);
}
