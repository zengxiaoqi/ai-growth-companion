import React from "react";
import type { Puppet2DScene } from "../character/Puppet2D";
import type { ActorRig } from "../character/pose";

const BEAR: ActorRig = {
  fur: "#c98a5a",
  belly: "#f0cfae",
  ears: "round",
  tail: "stub",
  scale: 1,
};

const RABBIT: ActorRig = {
  fur: "#f2efe9",
  belly: "#ffffff",
  ears: "long",
  tail: "stub",
  scale: 0.92,
};

/**
 * 2D 角色的验收样例。
 *
 * 选这四个不是随意的：
 *  - walk   最容易看出"腿有没有真的摆"（贴图平移和骨骼摆腿差别极大）
 *  - climb  这正是线上第 2 幕缺失的动作，必须能看出手脚交替与离地
 *  - speak  检查徽章原有的强项没有丢（说话 + 点头 + 手势）
 *  - dribble 检查 2D 也能表达接触（掌球同帧），不再是 3D 专属
 */
export const WALK_PREVIEW: Puppet2DScene = {
  motion: "walk",
  rig: BEAR,
  start: [-1.9, 0.66, 0],
  end: [0.5, 0.66, 0],
  durationFrames: 90,
  accent: "#4d96ff",
  label: "小熊",
};

/**
 * 群像：三只小熊一起走进场地。
 * 验收要看的不是"画了三个"（那用复制粘贴也能做到），而是：
 * 队形不越出场地、不压标题带、主角色仍可辨识、错峰到同一帧不重影。
 */
export const ENSEMBLE_PREVIEW: Puppet2DScene = {
  motion: "walk",
  rig: BEAR,
  start: [-1.9, 0.66, 0],
  end: [0.5, 0.66, 0],
  durationFrames: 90,
  accent: "#4d96ff",
  label: "小熊",
  ensemble: { count: 3 },
};

export const CLIMB_PREVIEW: Puppet2DScene = {  motion: "climb",
  rig: BEAR,
  start: [-0.55, 0.66, 0],
  end: [-0.55, 1.5, 0],
  steps: 4,
  durationFrames: 120,
  accent: "#4d96ff",
  label: "小熊",
};

export const SPEAK_PREVIEW: Puppet2DScene = {
  motion: "speak",
  rig: BEAR,
  durationFrames: 90,
  accent: "#4d96ff",
  label: "小熊",
};

export const DRIBBLE_PREVIEW: Puppet2DScene = {
  motion: "dribble",
  rig: BEAR,
  bounce: { periodFrames: 18, height: 0.62 },
  ballRestY: 0.27,
  durationFrames: 96,
  accent: "#4d96ff",
  label: "小熊",
};

/**
 * 指认幕（线上第 1 幕的真实形态）：小熊站着指右边的滑梯。
 *
 * 道具节点不在夹具里构造——Remotion 的 defaultProps 会被 JSON 序列化，
 * React 元素过不去（真渲染时 JSX 是编译进模板源码的，不经过这条路径）。
 * 所以这里只给运动学与槽位坐标，占位图形由 PuppetPreview 在渲染时拼上。
 * 坐标与线上 SceneLayer 里 point 分支完全一致，所以"手臂末端有没有落到
 * 道具上"这个唯一会出错的几何关系仍然被验证到。
 */
export const POINT_PREVIEW: Puppet2DScene = {
  motion: "point",
  rig: BEAR,
  durationFrames: 90,
  accent: "#4d96ff",
  label: "小熊",
  // 旁白点名"滑梯"：预览同时验证被讲解道具的聚焦环（P14）
  narration: "小熊指着滑梯说：我们一起玩吧。",
};

/** 与 SceneLayer 的 point 分支同源：右侧 1430/580，260 见方 */
export const POINT_PROP_SLOT = { x: 1430, y: 690, size: 280, label: "滑梯" };

/**
 * 合抬：两人各托一侧，把积木从腰前举到肩上方。
 *
 * 验收看的是"挂点有没有真的上升"——静态截帧必须能区分合抬与递给
 * （递给的手停在对方身前，合抬的手在高位）。道具节点由预览组件注入，
 * 因为 defaultProps 会被 JSON 序列化（与 point 同一条限制）。
 */
export const LIFT_PREVIEW: Puppet2DScene = {
  motion: "lift",
  rig: BEAR,
  durationFrames: 180,
  accent: "#4d96ff",
  label: "小熊 · 小兔",
  narration: "小熊和小兔一起抬着大积木。",
  coStar: { rig: RABBIT, motion: "lift", durationFrames: 180 },
  carry: { node: null, size: 0.67, label: "积木", by: "shared" },
};

/**
 * 焦点道具（P14）：旁白点名"皮球"，地上的球必须有一圈聚焦环。
 * 道具节点由预览组件注入（defaultProps 会被 JSON 序列化），
 * 世界坐标用"地面上 0.26 米高的球"，与线上 heightRatio 协议一致。
 */
export const FOCUS_PROP_PREVIEW: Puppet2DScene = {
  motion: "speak",
  rig: BEAR,
  durationFrames: 90,
  accent: "#4d96ff",
  label: "小熊",
  narration: "小熊指着皮球说：我们一起玩吧。",
};

/** 与 stageProps 同一条协议：x 是世界横坐标，y 是道具**中心**高度（= size/2 表示落地） */
export const FOCUS_PROP_SLOT = { x: 0.95, y: 0.13, size: 0.26, label: "皮球" };

/**
 * 坐姿（P16）：验收"髋部落地、脚踩地面"——任务 96 scene-2 里小熊坐姿
 * 整体悬空约半个身位，QA 判为渲染异常。抽帧看脚/臀与地面阴影的关系。
 */
export const SIT_PREVIEW: Puppet2DScene = {
  motion: "sit",
  rig: BEAR,
  durationFrames: 120,
  accent: "#4d96ff",
  label: "小熊",
  narration: "小熊独自坐在地上玩积木。",
};

/**
 * 坐姿接缝（P16 的真实缺陷形态）：先站着说话，再坐下。
 * 线上 scene-2 就是 [speak, sit] 序列；旧 carry 把坐姿髋高抬回站姿高度，
 * 接缝帧呈现"腿已坐、人悬空"。验收看第 64 帧（接缝后 4 帧）脚是否还在地面。
 */
export const SIT_SEQUENCE_PREVIEW: Puppet2DScene = {
  motion: "speak",
  rig: BEAR,
  durationFrames: 120,
  accent: "#4d96ff",
  label: "小熊",
  sequence: [
    { motion: "speak", durationFrames: 60 },
    { motion: "sit", durationFrames: 60 },
  ],
};

/**
 * 情绪反转：旁白先难过、后开心。验收看两张静帧：反转点之前是难过脸
 * （眉眼下垂、长耳耷拉），之后换开心脸；不能整幕一个表情。
 */
export const MOOD_ARC_PREVIEW: Puppet2DScene = {
  motion: "speak",
  rig: BEAR,
  durationFrames: 120,
  accent: "#4d96ff",
  label: "小熊",
  narration: "小熊很难过，后来两个人一起分享，真开心。",
  mood: "sad",
  moodFrom: 0.5,
};
