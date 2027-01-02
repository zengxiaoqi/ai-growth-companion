/**
 * 连续镜头计划（纯函数，确定性）。
 *
 * 阶段一的核心结构变化：一段旁白（slide）不再等于一个静止画面，
 * 而是按 2–4 秒切成多个镜头，镜头之间硬切、机位轮换。镜头时长由
 * 旁白时长驱动（durationFrames），机位由 slide+shot 索引确定性轮换，
 * 不使用 Math.random / Date.now，保证同一输入逐帧可复现。
 */

export type CameraKind =
  | "wide-push" // 全景推近
  | "pan-follow" // 横移跟随
  | "close-up" // 特写推近
  | "tilt-down" // 下摇（从上部景物摇到主体）
  | "pull-back" // 拉远揭示全景
  | "pan-reverse"; // 反向横移

export type ShotPlan = {
  index: number;
  startFrame: number;
  durationFrames: number;
  camera: CameraKind;
  /** 背景缩放起止（1 = cover 满屏）。特写可达 1.5–1.8。 */
  scaleFrom: number;
  scaleTo: number;
  /** 背景平移起止，单位为画面宽/高的比例（正 = 画面内容右移）。 */
  xFrom: number;
  xTo: number;
  yFrom: number;
  yTo: number;
  /** 缩放焦点（transform-origin），比例坐标。 */
  focusX: number;
  focusY: number;
};

const CAMERA_ROTATION: CameraKind[] = [
  "wide-push",
  "pan-follow",
  "close-up",
  "tilt-down",
  "pull-back",
  "pan-reverse",
];

/**
 * 每种机位的运动参数。幅度明显大于旧 stage/camera.ts 的 ±12% 上限：
 * 推近 1.08→1.30、特写 1.45→1.78、横移 ±3.5% 画面宽（3 秒内横移 7%，
 * 对 3–6 岁是"明显在动"与"不晕"的平衡点，样片帧差实测校准）。
 * 平移量受缩放余量约束：scale=1.15 时可平移约 ±6.5% 不露边。
 */
const CAMERA_MOVES: Record<
  CameraKind,
  Pick<ShotPlan, "scaleFrom" | "scaleTo" | "xFrom" | "xTo" | "yFrom" | "yTo" | "focusX" | "focusY">
> = {
  "wide-push": {
    scaleFrom: 1.08, scaleTo: 1.3,
    xFrom: 0.012, xTo: -0.012, yFrom: 0.008, yTo: -0.006,
    focusX: 0.5, focusY: 0.55,
  },
  "pan-follow": {
    scaleFrom: 1.22, scaleTo: 1.3,
    xFrom: 0.035, xTo: -0.035, yFrom: 0.004, yTo: -0.004,
    focusX: 0.5, focusY: 0.58,
  },
  "close-up": {
    scaleFrom: 1.45, scaleTo: 1.78,
    xFrom: 0.02, xTo: -0.015, yFrom: 0.012, yTo: -0.01,
    focusX: 0.46, focusY: 0.54,
  },
  "tilt-down": {
    scaleFrom: 1.28, scaleTo: 1.42,
    xFrom: -0.01, xTo: 0.01, yFrom: 0.035, yTo: -0.032,
    focusX: 0.5, focusY: 0.5,
  },
  "pull-back": {
    scaleFrom: 1.5, scaleTo: 1.12,
    xFrom: -0.018, xTo: 0.01, yFrom: -0.01, yTo: 0.006,
    focusX: 0.5, focusY: 0.55,
  },
  "pan-reverse": {
    scaleFrom: 1.3, scaleTo: 1.2,
    xFrom: -0.035, xTo: 0.035, yFrom: -0.004, yTo: 0.004,
    focusX: 0.54, focusY: 0.52,
  },
};

export const MIN_SHOT_SECONDS = 2;
export const MAX_SHOT_SECONDS = 4;
export const TARGET_SHOT_SECONDS = 3;

/**
 * 把一段旁白时长切成 2–4 秒的镜头。
 * - 时长 < 2 秒：单镜（不硬切碎旁白）。
 * - 镜头数 = round(时长 / 3s)，并钳制到每镜落在 [2s, 4s]。
 * - 余数帧摊到前面的镜头，总和严格等于 durationFrames。
 */
export function splitShots(
  durationFrames: number,
  fps: number,
  slideIndex: number,
): ShotPlan[] {
  const total = Math.max(1, Math.floor(durationFrames));
  const safeFps = fps > 0 ? fps : 30;
  const minShot = Math.max(1, Math.round(MIN_SHOT_SECONDS * safeFps));
  const maxShot = Math.max(minShot, Math.round(MAX_SHOT_SECONDS * safeFps));

  let count = Math.round(total / (TARGET_SHOT_SECONDS * safeFps));
  count = Math.max(1, count);
  // 每镜不超过 maxShot、不少于 minShot（单镜短旁白除外）。
  count = Math.max(count, Math.ceil(total / maxShot));
  if (total >= minShot) {
    count = Math.min(count, Math.max(1, Math.floor(total / minShot)));
  }

  const base = Math.floor(total / count);
  const remainder = total - base * count;
  const shots: ShotPlan[] = [];
  let start = 0;
  for (let i = 0; i < count; i += 1) {
    const duration = base + (i < remainder ? 1 : 0);
    const camera =
      CAMERA_ROTATION[
        (((slideIndex + i) % CAMERA_ROTATION.length) + CAMERA_ROTATION.length) %
          CAMERA_ROTATION.length
      ];
    shots.push({
      index: i,
      startFrame: start,
      durationFrames: duration,
      camera,
      ...CAMERA_MOVES[camera],
    });
    start += duration;
  }
  return shots;
}

/** 当前帧属于哪个镜头（硬切：不做跨镜插值）。 */
export function shotAtFrame(shots: ShotPlan[], frame: number): ShotPlan {
  for (let i = shots.length - 1; i >= 0; i -= 1) {
    if (frame >= shots[i].startFrame) return shots[i];
  }
  return shots[0];
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const smoothstep = (v: number) => {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export type CameraTransform = {
  scale: number;
  x: number; // 画面宽比例
  y: number; // 画面高比例
  focusX: number;
  focusY: number;
};

/** 镜头内相机变换：smoothstep 缓入缓出，起止幅度见 CAMERA_MOVES。 */
export function cameraAtShot(shot: ShotPlan, frameInSlide: number): CameraTransform {
  const local = frameInSlide - shot.startFrame;
  const progress = smoothstep(local / Math.max(1, shot.durationFrames - 1));
  return {
    scale: lerp(shot.scaleFrom, shot.scaleTo, progress),
    x: lerp(shot.xFrom, shot.xTo, progress),
    y: lerp(shot.yFrom, shot.yTo, progress),
    focusX: shot.focusX,
    focusY: shot.focusY,
  };
}

export type EnvironmentKind = "underwater" | "land";

const UNDERWATER_HINTS = [
  "underwater", "ocean", "sea", "marine", "beach", "tidepool", "tide-pool",
  "river", "lake", "pond", "water", "aquarium", "coast", "shore",
  "海", "水下", "沙滩", "河", "湖", "池塘", "海洋",
];

/**
 * 环境动态层选择：只看 visual.bgType 的通用语义（不按主题名硬编码）。
 * 水下/海洋/水边 → 气泡+光柱+焦散；其余（或无声明但有底图）→ 粒子/花瓣+视差前景。
 */
export function resolveEnvironmentKind(bgType?: string | null): EnvironmentKind {
  const normalized = (bgType || "").toLowerCase();
  if (!normalized) return "land";
  return UNDERWATER_HINTS.some((hint) => normalized.includes(hint))
    ? "underwater"
    : "land";
}

/**
 * 主体在一段旁白内的世界位移（单调推进，不是原地 sin 摆动）。
 * progress 为旁白进度 0–1；返回画面宽比例的 x 偏移与浮动 y（像素级在组件里缩放）。
 * 方向按 slide 奇偶交替，避免每段都从同一侧入画的模板感；
 * 位移用 smoothstep 使起步/停步有加减速，但全程单调。
 */
export function subjectTravel(
  progress: number,
  slideIndex: number,
  subjectIndex: number,
): { xRatio: number; direction: 1 | -1 } {
  const direction: 1 | -1 = slideIndex % 2 === 0 ? 1 : -1;
  const distance = 0.16 + (subjectIndex % 3) * 0.02; // 16%–20% 画面宽
  return {
    xRatio: direction * (smoothstep(progress) - 0.5) * distance,
    direction,
  };
}

/** 确定性伪随机（种子整数 → [0,1)），粒子排布用；禁止 Math.random。 */
export function seededUnit(seed: number): number {
  let x = Math.floor(Math.abs(seed)) + 1;
  x = (x * 1103515245 + 12345) % 2147483648;
  x = (x * 1103515245 + 12345) % 2147483648;
  return x / 2147483648;
}
