import type { ThreeStageScene } from "../three/ThreeActionStage";

/** 与 action3d-registry.ts 的 MOTION_DEFAULTS / ACTOR_RIGS 保持一致的两份样例 */
export const SLIDE_PREVIEW: ThreeStageScene = {
  motion: "slide",
  actorId: "bear",
  rig: { fur: "#a9744f", belly: "#f0d3b2", ears: "round", tail: "stub", scale: 1 },
  start: [-3.1, 2.7, 0],
  end: [2.9, 0.3, 0],
  durationFrames: 90,
  accent: "#4d96ff",
  label: "小熊",
};

/**
 * 滑梯 + 排队同伴（任务 90 scene-4 的真实形态）：
 * 小兔滑下来，小熊在旁边排队等着。验收看的是"滑到底站起来之后，
 * 两个身体之间是否还留着身位"——等待位必须从落地点往外排。
 */
export const SLIDE_GUEST_PREVIEW: ThreeStageScene = {
  motion: "slide",
  actorId: "rabbit",
  rig: { fur: "#f2efe9", belly: "#ffffff", ears: "long", tail: "stub", scale: 0.92 },
  start: [0.66, 2.6, 0],
  end: [4.26, 0.3, 0],
  durationFrames: 120,
  accent: "#4d96ff",
  label: "小兔",
  guests: [
    {
      rig: { fur: "#a9744f", belly: "#f0d3b2", ears: "round", tail: "stub", scale: 1 },
      label: "小熊",
      motion: "idle",
    },
  ],
};

/**
 * 场地是舞台的独立 prop（不是分镜字段）：与线上 GeneratedLesson 的传法一致，
 * 预览才走"整节课一个世界"的相机，而不是按这一幕自动拟合。
 */
export const SLIDE_GUEST_WORLD = {
  venue: "playground",
  slide: { start: [0.66, 2.6, 0], end: [4.26, 0.3, 0] },
};

export const DRIBBLE_PREVIEW: ThreeStageScene = {
  motion: "dribble",
  actorId: "bear",
  rig: { fur: "#a9744f", belly: "#f0d3b2", ears: "round", tail: "stub", scale: 1 },
  start: [0.9, 0.95, 0.35],
  end: [0.9, 0.95, 0.35],
  bounce: { periodFrames: 18, height: 0.62 },
  ballRestY: 0.27,
  durationFrames: 96,
  accent: "#4d96ff",
};

/**
 * 拍球 + 两位配角（任务 94 scene-5 的形态）：小兔拍球，小熊和小猴在旁
 * 拍手。验收看三件事：小猴有浅色脸罩、两只配角都有名条、配角在拍手
 * 而不是垂手站着。
 */
export const DRIBBLE_GUESTS_PREVIEW: ThreeStageScene = {
  motion: "dribble",
  actorId: "rabbit",
  rig: { fur: "#f2efe9", belly: "#ffffff", ears: "long", tail: "stub", scale: 0.92 },
  start: [0.9, 0.95, 0.35],
  end: [0.9, 0.95, 0.35],
  bounce: { periodFrames: 18, height: 0.62 },
  ballRestY: 0.27,
  durationFrames: 120,
  accent: "#4d96ff",
  label: "小兔",
  narration: "小兔拍着皮球，小熊和小猴在旁边拍手欢呼。",
  propLabel: "皮球",
  guests: [
    {
      rig: { fur: "#a9744f", belly: "#f0d3b2", ears: "round", tail: "stub", scale: 1 },
      label: "小熊",
      motion: "clap",
    },
    {
      rig: { fur: "#8a5a36", belly: "#f1d3ae", ears: "round", tail: "long", scale: 0.9, face: "mask" },
      label: "小猴",
      motion: "clap",
    },
  ],
};

export const PLAYGROUND_WORLD = { venue: "playground" };

/** P0 A/B: exactly the action params and duration used by the Blender jobs. */
export const BLENDER_AB_SLIDE: ThreeStageScene = {
  motion: "slide",
  actorId: "bear",
  rig: { fur: "#a9744f", belly: "#f0d3b2", ears: "round", tail: "stub", scale: 1 },
  start: [0.66, 2.6, 0],
  end: [4.26, 0.3, 0],
  durationFrames: 90,
  accent: "#4d96ff",
};

export const BLENDER_AB_DRIBBLE: ThreeStageScene = {
  motion: "dribble",
  actorId: "bear",
  rig: { fur: "#a9744f", belly: "#f0d3b2", ears: "round", tail: "stub", scale: 1 },
  start: [0.9, 0.95, 0.35],
  end: [0.9, 0.95, 0.35],
  bounce: { periodFrames: 18, height: 0.62 },
  ballRestY: 0.27,
  durationFrames: 96,
  accent: "#4d96ff",
};
