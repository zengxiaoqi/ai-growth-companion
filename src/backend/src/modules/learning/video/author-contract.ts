import { promises as fs } from 'fs';
import * as path from 'path';
import { checkGeneratedFiles } from '../remotion-ts-validator';
import { throwIfVideoAborted } from '../video-reliability';
import type { MotionPreset } from './choreography';
import { SCENE_PLAN_CONTRACT_TYPES, type ScenePlan } from './scene-plan';

/**
 * agent-remotion 引擎的单代码路径契约。
 *
 * 服务层预置 contract.ts / index.ts / Root.tsx / props.json，创作 agent 只写
 * GeneratedLesson.tsx。契约 = 固定导出 + 固定 props 类型 + 禁 fs/network/eval/
 * 非帧驱动 + 真 tsc 类型检查（复用 remotion-ts-validator，与确定性引擎同一套）。
 * render-stills 工具与引擎服务共用本模块，避免"两条路径校验覆盖不全"。
 */

export type AuthorBeat = {
  sentenceIndex: number;
  span?: number;
  focus?: string;
  reveal?: string[];
  motion: MotionPreset;
  params?: Record<string, unknown>;
};

export type AuthorScene = {
  id: string;
  title: string;
  narration: string;
  /** 服务层预生成的 TTS mp3（public 相对路径），可空串（该场景无配音） */
  narrationSrc: string;
  onScreenText: string;
  topic?: string;
  visualDescription?: string;
  durationFrames: number;
  accentColor: string;
  beats: AuthorBeat[];
  figure?: {
    shapes: Array<Record<string, unknown>>;
    labels?: Array<{ text: string; x: number; y: number; color?: string }>;
  };
  sceneGraph?: {
    relation: string;
    caption?: string;
    nodes: Array<Record<string, unknown>>;
  };
  sceneType?: string;
  summaryPoints?: Array<{ title: string; detail?: string; icon?: string }>;
  characterSrc?: string;
  backgroundSrc?: string;
  overlaySrcs?: string[];
  /** sceneGraph 节点 id → 图标素材（public 相对路径） */
  graphIcons?: Record<string, string>;
  /** 服务层编译的场景计划：舞台按它分派，模板不再从旁白文本里猜主题 */
  scenePlan?: ScenePlan;
  /** 部位讲解场景：服务层从标题/旁白推导。存在时必须用 ./part-focus 的
   * PartFocusStage 渲染（组件自带角色几何与放大裁剪，保证放大区域==部位）。 */
  partFocus?: { subject: string; part: string; callout?: string };
};

export type AuthorLessonProps = {
  title: string;
  topic: string;
  domain: string;
  ageGroup: string;
  fps: number;
  durationFrames: number;
  accentColor: string;
  backgroundColor: string;
  scenes: AuthorScene[];
};

/** 预置进任务目录的 contract.ts：remotion 项目内自包含，不引 backend 模块 */
export const AUTHOR_CONTRACT_TS = `${SCENE_PLAN_CONTRACT_TYPES}
export type AuthorBeat = {
  sentenceIndex: number;
  span?: number;
  focus?: string;
  reveal?: string[];
  motion: MotionPreset;
  params?: Record<string, unknown>;
};

export type AuthorScene = {
  id: string;
  title: string;
  narration: string;
  narrationSrc: string;
  onScreenText: string;
  topic?: string;
  visualDescription?: string;
  durationFrames: number;
  accentColor: string;
  beats: AuthorBeat[];
  figure?: {
    shapes: Array<Record<string, unknown>>;
    labels?: Array<{ text: string; x: number; y: number; color?: string }>;
  };
  sceneGraph?: {
    relation: string;
    caption?: string;
    nodes: Array<Record<string, unknown>>;
  };
  sceneType?: string;
  summaryPoints?: Array<{ title: string; detail?: string; icon?: string }>;
  characterSrc?: string;
  backgroundSrc?: string;
  overlaySrcs?: string[];
  graphIcons?: Record<string, string>;
  scenePlan?: ScenePlan;
  partFocus?: { subject: string; part: string; callout?: string };
};

export type AuthorLessonProps = {
  title: string;
  topic: string;
  domain: string;
  ageGroup: string;
  fps: number;
  durationFrames: number;
  accentColor: string;
  backgroundColor: string;
  scenes: AuthorScene[];
};
`;

/** 预置进任务目录的 motion-helpers.ts：从确定性引擎内联配方提取的动效原语。
 * 常规动效（焦点/入场/stagger/pop/swell）调它拿质量下限；bespoke 场景仍可写
 * 原始 interpolate/spring。参数与 video-generation-agent 的已验证配方同口径。 */
export const AUTHOR_MOTION_HELPERS_TS = `import { interpolate, spring } from "remotion";

/** 年龄动效幅度：3-4 岁大而慢 1.25，5-6 岁稍收敛 1.12。所有 scale/swell 乘它。 */
export const ageAmplitude = (ageGroup: string): number => (ageGroup === "3-4" ? 1.25 : 1.12);

export const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** [start,end] 帧窗内的 clamp 进度 0→1。帧的纯函数，任意静帧可复现。 */
export const progress = (frame: number, start: number, end: number): number =>
  interpolate(frame, [start, Math.max(start + 1, end)], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

/** spring 入场 0→1。pop=原地弹性过冲；travel=远处飞入近乎无回弹。enterFrame 必须是进入帧而非全局帧。 */
export const springEnter = (
  frame: number,
  enterFrame: number,
  fps: number,
  kind: "pop" | "travel" = "pop",
): number =>
  spring({
    frame: frame - enterFrame,
    fps,
    config: kind === "travel" ? { damping: 26, stiffness: 62, mass: 1.1 } : { damping: 13, stiffness: 150, mass: 0.85 },
  });

/** 焦点三档缩放：active 推前+呼吸（周期约 36 帧），visited 归位，pending 退后。amp 取 ageAmplitude。 */
export const focusScale = (frame: number, state: "active" | "visited" | "pending", amp = 1): number =>
  state === "active"
    ? 1 + 0.16 * amp + Math.sin(frame / 5.7) * 0.05 * amp
    : state === "visited"
      ? 0.97
      : 0.86;

/** stagger 入场：兄弟元素逐个错开 offset 帧（规格 6-10，默认 8）。返回该项入场 spring 0→1。 */
export const staggerEnter = (frame: number, enterFrame: number, index: number, fps: number, offset = 8): number =>
  springEnter(frame, enterFrame + index * offset, fps);

/** spring-pop 强调：0.62→1 弹性弹出，落定后接 focusScale 呼吸档。popFrame=旁白念到该主体的帧。 */
export const popScale = (frame: number, popFrame: number, fps: number): number =>
  0.62 + 0.38 * spring({ frame: frame - popFrame, fps, config: { damping: 8, stiffness: 170, mass: 0.7 } });

/** swell 体量：跟讲解进度 0→1，grow +28% / shrink -28%，够看出变化又不挤到邻居。 */
export const swellScale = (progress01: number, direction: "grow" | "shrink"): number =>
  direction === "grow" ? 1 + 0.28 * clamp01(progress01) : 1 - 0.28 * clamp01(progress01);
`;

/** 预置进任务目录的 part-focus.tsx：部位讲解的"正确即构造"组件。
 * 角色几何与放大镜裁剪共用同一张 CAT_PARTS 坐标表与同一个 CatFigure，
 * 放大区域必然等于被讲部位——作者只传 part/callout，无法再画错裁剪。
 * 未知部位退化为整只角色居中（不给出误导性的局部裁剪）。 */
export const AUTHOR_PART_FOCUS_TSX = `import React, { useId } from "react";
import { ageAmplitude, progress, springEnter } from "./motion-helpers";

type Part = { cx: number; cy: number; r: number };

/** 猫角色坐标表（CatFigure 的 400×440 空间）。左卡与放大镜共用，单一真源。 */
const CAT_PARTS: Record<string, Part> = {
  头: { cx: 200, cy: 185, r: 150 },
  眼睛: { cx: 200, cy: 168, r: 88 },
  鼻子: { cx: 200, cy: 236, r: 48 },
  耳朵: { cx: 200, cy: 78, r: 122 },
  胡须: { cx: 200, cy: 252, r: 122 },
  嘴巴: { cx: 200, cy: 268, r: 54 },
  尾巴: { cx: 320, cy: 330, r: 96 },
  条纹: { cx: 200, cy: 360, r: 122 },
  爪子: { cx: 200, cy: 408, r: 92 },
};

const resolvePart = (part: string): Part => {
  const key = Object.keys(CAT_PARTS).find((k) => part.includes(k));
  return key ? CAT_PARTS[key] : { cx: 200, cy: 220, r: 210 };
};

/** 纯 SVG 猫角色（400×440 坐标），左卡与放大镜裁剪复用同一份。 */
const CatFigure: React.FC = () => (
  <g>
    <path d="M310 340 q70 -10 62 -78 q-4 -34 -34 -40" fill="none" stroke="#F6A94E" strokeWidth="26" strokeLinecap="round" />
    <ellipse cx="200" cy="360" rx="118" ry="68" fill="#F6A94E" stroke="#7A4A1F" strokeWidth="6" />
    <path d="M150 312 q6 26 0 44 M185 306 q6 30 0 52 M220 306 q6 30 0 52 M252 312 q6 26 0 44" fill="none" stroke="#D3883E" strokeWidth="9" strokeLinecap="round" />
    <ellipse cx="160" cy="408" rx="30" ry="17" fill="#F6A94E" stroke="#7A4A1F" strokeWidth="5" />
    <ellipse cx="240" cy="408" rx="30" ry="17" fill="#F6A94E" stroke="#7A4A1F" strokeWidth="5" />
    <path d="M120 122 L92 30 L178 74 Z" fill="#F6A94E" stroke="#7A4A1F" strokeWidth="6" strokeLinejoin="round" />
    <path d="M124 104 L108 52 L160 78 Z" fill="#F7BFC6" />
    <path d="M280 122 L308 30 L222 74 Z" fill="#F6A94E" stroke="#7A4A1F" strokeWidth="6" strokeLinejoin="round" />
    <path d="M276 104 L292 52 L240 78 Z" fill="#F7BFC6" />
    <circle cx="200" cy="185" r="148" fill="#FBF3DC" stroke="#C9BFA8" strokeWidth="5" />
    <path d="M170 52 q4 20 0 40 M200 46 q4 22 0 44 M230 52 q4 20 0 40" fill="none" stroke="#E8D9B8" strokeWidth="7" strokeLinecap="round" />
    <ellipse cx="150" cy="168" rx="27" ry="35" fill="#FFFFFF" stroke="#4A3B2A" strokeWidth="5" />
    <ellipse cx="150" cy="170" rx="13" ry="25" fill="#35C46B" />
    <ellipse cx="150" cy="172" rx="5" ry="16" fill="#1E5B36" />
    <circle cx="145" cy="158" r="6" fill="#FFFFFF" />
    <ellipse cx="250" cy="168" rx="27" ry="35" fill="#FFFFFF" stroke="#4A3B2A" strokeWidth="5" />
    <ellipse cx="250" cy="170" rx="13" ry="25" fill="#35C46B" />
    <ellipse cx="250" cy="172" rx="5" ry="16" fill="#1E5B36" />
    <circle cx="245" cy="158" r="6" fill="#FFFFFF" />
    <path d="M182 228 L218 228 L200 250 Z" fill="#F26D9C" stroke="#7A4A1F" strokeWidth="4" strokeLinejoin="round" />
    <path d="M200 250 q0 12 -14 15 M200 250 q0 12 14 15" fill="none" stroke="#7A4A1F" strokeWidth="4" strokeLinecap="round" />
    <path d="M62 236 L120 244 M62 260 L120 258 M338 236 L280 244 M338 260 L280 258" fill="none" stroke="#C9BFA8" strokeWidth="4" strokeLinecap="round" />
  </g>
);

export type PartFocusProps = {
  frame: number;
  fps: number;
  part: string;
  callout: string;
  accent: string;
  ageGroup: string;
};

const CARD = { x: 110, y: 170, w: 760, h: 760 };
const MAG = { cx: 1360, cy: 250, r: 150 };
const CALL = { x: 1180, y: 430, w: 640, h: 240 };
const S = 1.5;
const OX = CARD.x + (CARD.w - 400 * S) / 2;
const OY = CARD.y + (CARD.h - 440 * S) / 2;

const wrap = (text: string, n: number): string[] => {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += n) out.push(text.slice(i, i + n));
  return out.length ? out : [""];
};

/** 部位讲解舞台：左卡角色+虚线焦点圈，右上放大镜（裁剪==部位），右下讲解卡。
 * frame 传场景局部帧。标题/背景/进度条由作者的场景外壳负责。 */
export const PartFocusStage: React.FC<PartFocusProps> = ({ frame, fps, part, callout, accent, ageGroup }) => {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const p = resolvePart(part);
  const amp = ageAmplitude(ageGroup);
  const cardK = springEnter(frame, 0, fps, "pop");
  const magK = springEnter(frame, 10, fps, "pop");
  const callK = springEnter(frame, 18, fps, "pop");
  const guideO = progress(frame, 12, 26);
  const breath = 1 + 0.04 * amp * Math.sin(frame / 5.7);
  const px = OX + S * p.cx;
  const py = OY + S * p.cy;
  const zoom = ((MAG.r * 0.82) / p.r) * (1 + 0.03 * amp * Math.sin(frame / 6));
  const ccx = CARD.x + CARD.w / 2;
  const ccy = CARD.y + CARD.h / 2;
  const lines = wrap(callout, 13);
  const clipId = "mag-" + uid;
  return (
    <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
      <defs>
        <clipPath id={clipId}>
          <circle cx={MAG.cx} cy={MAG.cy} r={MAG.r - 7} />
        </clipPath>
      </defs>
      <g opacity={cardK} transform={"translate(" + ccx + " " + ccy + ") scale(" + cardK + ") translate(" + -ccx + " " + -ccy + ")"}>
        <rect x={CARD.x} y={CARD.y} width={CARD.w} height={CARD.h} rx="40" fill="#FFFFFF" opacity="0.92" />
        <g transform={"translate(" + OX + " " + OY + ") scale(" + S + ")"}>
          <CatFigure />
        </g>
      </g>
      <g opacity={guideO}>
        <path d={"M" + px + " " + py + " Q " + (px + MAG.cx) / 2 + " " + (py - 60) + " " + MAG.cx + " " + MAG.cy} fill="none" stroke={accent} strokeWidth="6" strokeDasharray="14 12" strokeLinecap="round" />
        <circle cx={px} cy={py} r="12" fill={accent} />
        <circle cx={px} cy={py} r={S * p.r * 0.95 * breath} fill="none" stroke="#35C4E0" strokeWidth="7" strokeDasharray="20 14" strokeLinecap="round" />
      </g>
      <g opacity={magK} transform={"translate(" + MAG.cx + " " + MAG.cy + ") scale(" + magK + ") translate(" + -MAG.cx + " " + -MAG.cy + ")"}>
        <g clipPath={"url(#" + clipId + ")"}>
          <circle cx={MAG.cx} cy={MAG.cy} r={MAG.r} fill="#FFFFFF" />
          <g transform={"translate(" + MAG.cx + " " + MAG.cy + ") scale(" + zoom + ") translate(" + -p.cx + " " + -p.cy + ")"}>
            <CatFigure />
          </g>
        </g>
        <circle cx={MAG.cx} cy={MAG.cy} r={MAG.r} fill="none" stroke={accent} strokeWidth="9" />
      </g>
      <g opacity={callK} transform={"translate(" + (CALL.x + CALL.w / 2) + " " + (CALL.y + CALL.h / 2) + ") scale(" + callK + ") translate(" + -(CALL.x + CALL.w / 2) + " " + -(CALL.y + CALL.h / 2) + ")"}>
        <rect x={CALL.x} y={CALL.y} width={CALL.w} height={CALL.h} rx="28" fill="#FFFFFF" stroke={accent} strokeWidth="6" />
        <rect x={CALL.x + 28} y={CALL.y - 26} width={part.length * 44 + 40} height="56" rx="28" fill={accent} />
        <text x={CALL.x + 48} y={CALL.y + 14} fontSize="38" fontWeight="700" fill="#FFFFFF" fontFamily="sans-serif">{part}</text>
        {lines.map((ln, i) => (
          <text key={i} x={CALL.x + 40} y={CALL.y + 88 + i * 56} fontSize="40" fontWeight="600" fill="#203040" fontFamily="sans-serif">{ln}</text>
        ))}
      </g>
    </svg>
  );
};
`;

export const AUTHOR_SCIENCE_STAGE_TSX = `import React, { useState } from "react";
import { staticFile } from "remotion";
import type { AuthorScene, ScenePlan, ScenePlanBeat, ScenePlanEntity, TransformPrimitive } from "./contract";
import { ageAmplitude, focusScale, popScale, progress, springEnter } from "./motion-helpers";

const n = (value: unknown, fallback = 0): number => (Number.isFinite(Number(value)) ? Number(value) : fallback);

const wrap = (text: string, width: number, maxLines = 2): string[] => {
  const clean = String(text || "").replace(/\\s+/g, " ").trim();
  if (!clean) return [""];
  const lines: string[] = [];
  for (let i = 0; i < clean.length; i += width) lines.push(clean.slice(i, i + width));
  return lines.slice(0, maxLines);
};

const ScienceBackdrop: React.FC<{ scene: AuthorScene }> = ({ scene }) => scene.backgroundSrc && scene.backgroundSrc.includes("/") ? <image href={staticFile(scene.backgroundSrc)} width="1920" height="1080" preserveAspectRatio="xMidYMid slice" opacity={0.24} /> : null;

type GlyphProps = { shape: string; label: string; tint?: string; sign?: string; accent: string; x: number; y: number; size: number; baseShape?: string; baseTint?: string; trend?: "expand" | "contract" };

/** 形状家族渲染：只按 plan 给出的 shape 键分派，不从文本里判断主题。 */
const ShapeGlyph: React.FC<GlyphProps> = ({ shape, label, tint, sign, accent, x, y, size, baseShape, baseTint, trend }) => {
  const s = size;
  const cx = x + s / 2;
  const cy = y + s / 2;
  const fill = tint || accent;
  const stroke = accent;
  switch (shape) {
    case "bubble": {
      const r = s * 0.42;
      return <g><circle cx={cx} cy={cy} r={r} fill={tint || "#9BDCF5"} stroke={stroke} strokeWidth={s * 0.055} opacity={0.88} /><ellipse cx={cx - r * 0.34} cy={cy - r * 0.36} rx={r * 0.24} ry={r * 0.13} fill="#FFF" transform={"rotate(-35 " + (cx - r * 0.34) + " " + (cy - r * 0.36) + ")"} /></g>;
    }
    case "ball":
      return <g><circle cx={cx} cy={cy} r={s * 0.4} fill={fill} stroke={stroke} strokeWidth={s * 0.05} /><path d={"M" + (cx - s * 0.4) + " " + cy + " Q" + cx + " " + (cy - s * 0.16) + " " + (cx + s * 0.4) + " " + cy + " M" + (cx - s * 0.34) + " " + (cy + s * 0.18) + " Q" + cx + " " + (cy + s * 0.34) + " " + (cx + s * 0.34) + " " + (cy + s * 0.18)} fill="none" stroke="#FFF" strokeWidth={s * 0.05} /></g>;
    case "elastic": {
      // 动作形必须带着作用对象出现：只有箭头时儿童不知道"什么在被拉长"。
      // 基线几何按形变方向区分：拉长态更长更细、缩回态更短更粗；不依赖动画进度，
      // 任意抽帧都能分辨两个状态（连续三轮只靠箭头区分被 QA 拦下）。
      const squeeze = trend === "contract" ? "scale(0.7 1.12)" : trend === "expand" ? "scale(1.18 0.86)" : "";
      const baseInner = baseShape && baseShape !== "elastic"
        ? <ShapeGlyph shape={baseShape} label={label} tint={baseTint || tint} sign={sign} accent={accent} x={x + s * 0.06} y={y + s * 0.1} size={s * 0.88} />
        : <rect x={x + s * 0.06} y={cy - s * (trend === "contract" ? 0.18 : trend === "expand" ? 0.1 : 0.14)} width={s * (trend === "contract" ? 0.56 : trend === "expand" ? 1 : 0.84)} height={s * (trend === "contract" ? 0.36 : trend === "expand" ? 0.2 : 0.28)} rx={s * 0.14} fill={fill} opacity={0.6} stroke={stroke} strokeWidth={s * 0.045} />;
      const base = squeeze
        ? <g transform={"translate(" + cx + " " + cy + ") " + squeeze + " translate(" + (-cx) + " " + (-cy) + ")"}>{baseInner}</g>
        : baseInner;
      const arrows = trend === "contract"
        ? <path d={"M" + (x + s * 0.12) + " " + (cy - s * 0.24) + " L" + (x + s * 0.3) + " " + cy + " L" + (x + s * 0.12) + " " + (cy + s * 0.24) + " M" + (x + s * 0.7) + " " + (cy - s * 0.24) + " L" + (x + s * 0.88) + " " + cy + " L" + (x + s * 0.7) + " " + (cy + s * 0.24)} fill="none" stroke={stroke} strokeWidth={s * 0.05} strokeLinecap="round" strokeLinejoin="round" />
        : <path d={"M" + (x + s * 0.2) + " " + (cy - s * 0.26) + " L" + (x + s * 0.06) + " " + cy + " L" + (x + s * 0.2) + " " + (cy + s * 0.26) + " M" + (x + s * 0.8) + " " + (cy - s * 0.26) + " L" + (x + s * 0.94) + " " + cy + " L" + (x + s * 0.8) + " " + (cy + s * 0.26)} fill="none" stroke={stroke} strokeWidth={s * 0.05} strokeLinecap="round" strokeLinejoin="round" />;
      return <g>{base}{arrows}</g>;
    }
    case "block":
      return <g><rect x={x + s * 0.08} y={y + s * 0.3} width={s * 0.84} height={s * 0.42} rx={s * 0.14} fill={fill} /><path d={"M" + (x + s * 0.26) + " " + (y + s * 0.32) + " L" + (x + s * 0.18) + " " + (y + s * 0.7) + " M" + (x + s * 0.5) + " " + (y + s * 0.32) + " L" + (x + s * 0.42) + " " + (y + s * 0.7) + " M" + (x + s * 0.74) + " " + (y + s * 0.32) + " L" + (x + s * 0.66) + " " + (y + s * 0.7)} stroke="#FFF" strokeWidth={s * 0.05} opacity={0.7} strokeLinecap="round" /></g>;
    case "granules":
      return <g>{[[0.26, 0.3], [0.56, 0.26], [0.4, 0.56], [0.66, 0.6]].map(([dx, dy], i) => <rect key={i} x={x + s * dx} y={y + s * dy} width={s * 0.22} height={s * 0.22} rx={s * 0.04} fill={tint || "#FFF4D6"} stroke={stroke} strokeWidth={s * 0.035} transform={"rotate(" + (i % 2 ? 12 : -8) + " " + (x + s * (dx + 0.11)) + " " + (y + s * (dy + 0.11)) + ")"} />)}</g>;
    case "disc":
      return <g><ellipse cx={cx} cy={cy} rx={s * 0.42} ry={s * 0.24} fill={fill} opacity={0.75} stroke={stroke} strokeWidth={s * 0.04} /><ellipse cx={cx} cy={cy - s * 0.05} rx={s * 0.28} ry={s * 0.12} fill="#FFF" opacity={0.25} /></g>;
    case "fruit-round":
      return <g><circle cx={cx} cy={cy + s * 0.04} r={s * 0.34} fill={fill} stroke={stroke} strokeWidth={s * 0.035} /><path d={"M" + cx + " " + (cy - s * 0.29) + " Q" + (cx + s * 0.04) + " " + (cy - s * 0.46) + " " + (cx + s * 0.16) + " " + (cy - s * 0.46)} fill="none" stroke="#5D4037" strokeWidth={s * 0.05} strokeLinecap="round" /><ellipse cx={cx + s * 0.16} cy={cy - s * 0.42} rx={s * 0.13} ry={s * 0.065} fill="#4CAF50" transform={"rotate(-24 " + (cx + s * 0.16) + " " + (cy - s * 0.42) + ")"} /></g>;
    case "fruit-slice":
      return <g><path d={"M" + (x + s * 0.1) + " " + (y + s * 0.3) + " A" + (s * 0.4) + " " + (s * 0.4) + " 0 0 0 " + (x + s * 0.9) + " " + (y + s * 0.3) + " Z"} fill={fill} stroke="#36A65B" strokeWidth={s * 0.07} /><circle cx={cx - s * 0.14} cy={y + s * 0.46} r={s * 0.025} fill="#533" /><circle cx={cx + s * 0.12} cy={y + s * 0.5} r={s * 0.025} fill="#533" /></g>;
    case "berry-cluster":
      return <g fill={fill} stroke={stroke} strokeWidth={s * 0.02}>{[[-0.18, 0.12], [0.18, 0.12], [0, -0.16]].map(([dx, dy], i) => <circle key={i} cx={cx + s * dx} cy={cy + s * dy} r={s * 0.22} />)}<path d={"M" + cx + " " + (cy - s * 0.3) + " Q" + (cx + s * 0.14) + " " + (cy - s * 0.42) + " " + (cx + s * 0.24) + " " + (cy - s * 0.38)} fill="none" stroke="#3E9B58" strokeWidth={s * 0.05} strokeLinecap="round" /></g>;
    case "citrus":
      return <g><path d={"M" + (x + s * 0.06) + " " + cy + " Q" + (x + s * 0.22) + " " + (y + s * 0.16) + " " + cx + " " + (y + s * 0.18) + " Q" + (x + s * 0.78) + " " + (y + s * 0.16) + " " + (x + s * 0.94) + " " + cy + " Q" + (x + s * 0.78) + " " + (y + s * 0.84) + " " + cx + " " + (y + s * 0.82) + " Q" + (x + s * 0.22) + " " + (y + s * 0.84) + " " + (x + s * 0.06) + " " + cy + " Z"} fill={fill} stroke={stroke} strokeWidth={s * 0.035} /><circle cx={cx - s * 0.18} cy={cy - s * 0.08} r={s * 0.025} fill="#FFF" opacity={0.6} /><circle cx={cx + s * 0.12} cy={cy + s * 0.12} r={s * 0.02} fill="#FFF" opacity={0.6} /></g>;
    case "liquid-drop":
      return <g><path d={"M" + cx + " " + (y + s * 0.12) + " C" + (x + s * 0.25) + " " + (y + s * 0.48) + " " + (x + s * 0.28) + " " + (y + s * 0.82) + " " + cx + " " + (y + s * 0.82) + " C" + (x + s * 0.72) + " " + (y + s * 0.82) + " " + (x + s * 0.75) + " " + (y + s * 0.48) + " " + cx + " " + (y + s * 0.12)} fill={fill} opacity={0.85} stroke={stroke} strokeWidth={s * 0.03} /><ellipse cx={cx - s * 0.08} cy={y + s * 0.58} rx={s * 0.05} ry={s * 0.1} fill="#FFF" opacity={0.5} transform={"rotate(25 " + (cx - s * 0.08) + " " + (y + s * 0.58) + ")"} /></g>;
    case "container":
      return <g><path d={"M" + (x + s * 0.2) + " " + (y + s * 0.24) + " L" + (x + s * 0.3) + " " + (y + s * 0.82) + " L" + (x + s * 0.7) + " " + (y + s * 0.82) + " L" + (x + s * 0.8) + " " + (y + s * 0.24) + " Z"} fill={fill} opacity={0.55} stroke={stroke} strokeWidth={s * 0.045} strokeLinejoin="round" /><path d={"M" + (x + s * 0.16) + " " + (y + s * 0.24) + " H" + (x + s * 0.84)} stroke={stroke} strokeWidth={s * 0.05} strokeLinecap="round" /></g>;
    case "creature":
      return <g><path d={"M" + (cx - s * 0.3) + " " + (cy - s * 0.12) + " L" + (cx - s * 0.36) + " " + (cy - s * 0.42) + " L" + (cx - s * 0.12) + " " + (cy - s * 0.28) + " Z"} fill={fill} stroke={stroke} strokeWidth={s * 0.03} /><path d={"M" + (cx + s * 0.3) + " " + (cy - s * 0.12) + " L" + (cx + s * 0.36) + " " + (cy - s * 0.42) + " L" + (cx + s * 0.12) + " " + (cy - s * 0.28) + " Z"} fill={fill} stroke={stroke} strokeWidth={s * 0.03} /><circle cx={cx} cy={cy + s * 0.06} r={s * 0.3} fill={fill} stroke={stroke} strokeWidth={s * 0.04} /><circle cx={cx - s * 0.1} cy={cy} r={s * 0.028} fill="#233" /><circle cx={cx + s * 0.1} cy={cy} r={s * 0.028} fill="#233" /><path d={"M" + (cx - s * 0.05) + " " + (cy + s * 0.1) + " L" + (cx + s * 0.05) + " " + (cy + s * 0.1) + " L" + cx + " " + (cy + s * 0.15) + " Z"} fill={stroke} /></g>;
    case "plant":
      return <g><path d={"M" + cx + " " + (y + s * 0.86) + " L" + cx + " " + (y + s * 0.36)} stroke="#3E8E52" strokeWidth={s * 0.05} strokeLinecap="round" /><path d={"M" + cx + " " + (y + s * 0.6) + " Q" + (x + s * 0.24) + " " + (y + s * 0.5) + " " + (x + s * 0.28) + " " + (y + s * 0.32) + " Q" + (x + s * 0.46) + " " + (y + s * 0.4) + " " + cx + " " + (y + s * 0.6) + " Z"} fill={fill} stroke="#3E8E52" strokeWidth={s * 0.03} /><path d={"M" + cx + " " + (y + s * 0.5) + " Q" + (x + s * 0.74) + " " + (y + s * 0.42) + " " + (x + s * 0.7) + " " + (y + s * 0.24) + " Q" + (x + s * 0.54) + " " + (y + s * 0.3) + " " + cx + " " + (y + s * 0.5) + " Z"} fill={fill} stroke="#3E8E52" strokeWidth={s * 0.03} /><circle cx={cx} cy={y + s * 0.28} r={s * 0.1} fill="#F783AC" /></g>;
    case "tool":
      return <g><rect x={cx - s * 0.08} y={cy - s * 0.04} width={s * 0.16} height={s * 0.46} rx={s * 0.06} fill="#B08968" stroke={stroke} strokeWidth={s * 0.03} /><path d={"M" + (cx - s * 0.26) + " " + (cy - s * 0.4) + " A" + (s * 0.26) + " " + (s * 0.26) + " 0 1 0 " + (cx + s * 0.26) + " " + (cy + s * 0.36)} fill="none" stroke={fill} strokeWidth={s * 0.16} strokeLinecap="round" /><rect x={cx - s * 0.3} y={cy - s * 0.46} width={s * 0.18} height={s * 0.16} rx={s * 0.03} fill="#D64545" /><rect x={cx + s * 0.12} y={cy - s * 0.46} width={s * 0.18} height={s * 0.16} rx={s * 0.03} fill="#3E63DD" /></g>;
    case "body-mouth":
      return <g><path d={"M" + (x + s * 0.12) + " " + cy + " Q" + cx + " " + (y + s * 0.8) + " " + (x + s * 0.88) + " " + cy + " Q" + cx + " " + (y + s * 0.32) + " " + (x + s * 0.12) + " " + cy} fill={fill} opacity={0.55} stroke={stroke} strokeWidth={s * 0.04} /><path d={"M" + (x + s * 0.3) + " " + (cy + s * 0.06) + " Q" + cx + " " + (y + s * 0.64) + " " + (x + s * 0.7) + " " + (cy + s * 0.06) + " Z"} fill="#F06292" opacity={0.75} /></g>;
    case "sound-wave":
      return <g>{[0.16, 0.26, 0.36].map((r, i) => <path key={i} d={"M" + (x + s * 0.3) + " " + (cy - s * r) + " A" + (s * r) + " " + (s * r) + " 0 0 1 " + (x + s * 0.3) + " " + (cy + s * r)} fill="none" stroke={fill} strokeWidth={s * 0.06} strokeLinecap="round" opacity={0.9 - i * 0.2} />)}<circle cx={x + s * 0.28} cy={cy} r={s * 0.06} fill={stroke} /></g>;
    case "flow-lines":
      return <g>{[0.28, 0.5, 0.72].map((row, i) => <path key={i} d={"M" + (x + s * 0.1) + " " + (y + s * row) + " Q" + (x + s * 0.34) + " " + (y + s * (row - 0.1)) + " " + (x + s * 0.52) + " " + (y + s * row) + " T" + (x + s * 0.9) + " " + (y + s * row)} fill="none" stroke={fill} strokeWidth={s * 0.05} strokeLinecap="round" opacity={0.9 - i * 0.18} />)}</g>;
    case "shadow":
      return <g><ellipse cx={cx} cy={cy + s * 0.18} rx={s * 0.38} ry={s * 0.16} fill="#203040" opacity={0.55} /><path d={"M" + (cx - s * 0.2) + " " + (cy - s * 0.16) + " Q" + cx + " " + (cy - s * 0.34) + " " + (cx + s * 0.2) + " " + (cy - s * 0.16) + " L" + (cx + s * 0.26) + " " + (cy + s * 0.1) + " L" + (cx - s * 0.26) + " " + (cy + s * 0.1) + " Z"} fill="#203040" opacity={0.38} /></g>;
    case "cloud":
      return <g><circle cx={cx - s * 0.18} cy={cy + s * 0.04} r={s * 0.2} fill={fill} /><circle cx={cx + s * 0.04} cy={cy - s * 0.1} r={s * 0.26} fill={fill} /><circle cx={cx + s * 0.26} cy={cy + s * 0.06} r={s * 0.18} fill={fill} /><rect x={cx - s * 0.36} y={cy + s * 0.02} width={s * 0.7} height={s * 0.2} rx={s * 0.1} fill={fill} /></g>;
    case "celestial":
      return <g>{[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => { const r = (deg * Math.PI) / 180; return <line key={deg} x1={cx + Math.cos(r) * s * 0.34} y1={cy + Math.sin(r) * s * 0.34} x2={cx + Math.cos(r) * s * 0.46} y2={cy + Math.sin(r) * s * 0.46} stroke={fill} strokeWidth={s * 0.055} strokeLinecap="round" />; })}<circle cx={cx} cy={cy} r={s * 0.3} fill={fill} /></g>;
    case "color-band":
      return tint
        ? <g><rect x={x + s * 0.14} y={y + s * 0.24} width={s * 0.72} height={s * 0.52} rx={s * 0.14} fill={tint} /><rect x={x + s * 0.14} y={y + s * 0.24} width={s * 0.72} height={s * 0.2} rx={s * 0.14} fill="#FFF" opacity={0.28} /></g>
        : <g fill="none" strokeWidth={s * 0.08} strokeLinecap="round">{["#E5484D", "#FFB020", "#3E63DD", "#2F9E44"].map((color, i) => <path key={i} d={"M" + (x + s * 0.12) + " " + (y + s * 0.76) + " A" + (s * (0.4 - i * 0.09)) + " " + (s * (0.4 - i * 0.09)) + " 0 0 1 " + (x + s * 0.88) + " " + (y + s * 0.76)} stroke={color} />)}</g>;
    case "warning":
      return <g><path d={"M" + cx + " " + (y + s * 0.12) + " L" + (x + s * 0.88) + " " + (y + s * 0.82) + " H" + (x + s * 0.12) + " Z"} fill="#FFF1C7" stroke="#D97706" strokeWidth={s * 0.05} strokeLinejoin="round" /><path d={"M" + cx + " " + (y + s * 0.34) + " V" + (y + s * 0.56)} stroke="#B45309" strokeWidth={s * 0.07} strokeLinecap="round" /><circle cx={cx} cy={y + s * 0.68} r={s * 0.045} fill="#B45309" /></g>;
    case "no-swallow":
      return <g><path d={"M" + (x + s * 0.16) + " " + cy + " Q" + cx + " " + (y + s * 0.72) + " " + (x + s * 0.84) + " " + cy + " Q" + cx + " " + (y + s * 0.38) + " " + (x + s * 0.16) + " " + cy} fill="#FFD7DF" stroke={stroke} strokeWidth={s * 0.05} /><circle cx={cx} cy={cy} r={s * 0.44} fill="none" stroke={stroke} strokeWidth={s * 0.1} /><path d={"M" + (x + s * 0.16) + " " + (y + s * 0.16) + " L" + (x + s * 0.84) + " " + (y + s * 0.84)} stroke={stroke} strokeWidth={s * 0.1} strokeLinecap="round" /></g>;
    case "bin":
      return <g><rect x={x + s * 0.18} y={y + s * 0.24} width={s * 0.64} height={s * 0.62} rx={s * 0.07} fill="#EAF3F5" stroke={stroke} strokeWidth={s * 0.05} /><path d={"M" + (x + s * 0.1) + " " + (y + s * 0.2) + " H" + (x + s * 0.9) + " M" + (x + s * 0.3) + " " + (y + s * 0.34) + " V" + (y + s * 0.75) + " M" + (x + s * 0.5) + " " + (y + s * 0.34) + " V" + (y + s * 0.75) + " M" + (x + s * 0.7) + " " + (y + s * 0.34) + " V" + (y + s * 0.75)} stroke={stroke} strokeWidth={s * 0.06} strokeLinecap="round" /></g>;
    case "label-card":
    default:
      // 词卡是"要读的字"，不是色块：底必须是实底浅色，字必须是深色。
      // 以前用 tint 半透明底 + 同色文字，叠在背景上等于没写。
      return <g><rect x={x + s * 0.1} y={y + s * 0.1} width={s * 0.8} height={s * 0.8} rx={s * 0.2} fill="#FFFFFF" opacity={0.92} /><rect x={x + s * 0.1} y={y + s * 0.1} width={s * 0.8} height={s * 0.8} rx={s * 0.2} fill="none" stroke={fill} strokeWidth={s * 0.045} /><text x={cx} y={cy + s * 0.1} textAnchor="middle" fontSize={s * 0.26} fontWeight={800} fill="#203040">{wrap(label, 2, 1)[0] || "知"}</text></g>;
  }
};

/** 抽象节点的示意符号（scene-graph 的 sign）：消费上游声明，不再靠文本猜。 */
const SignBadge: React.FC<{ sign?: string; x: number; y: number; size: number; accent: string }> = ({ sign, x, y, size, accent }) => {
  if (!sign || sign === "orb") return null;
  const s = size;
  const cx = x + s / 2;
  const cy = y + s / 2;
  if (sign === "count") {
    return <g>{[-0.18, 0, 0.18].map((dx) => <circle key={dx} cx={cx + s * dx} cy={y - s * 0.08} r={s * 0.06} fill={accent} />)}</g>;
  }
  if (sign === "rise") {
    return <path d={"M" + cx + " " + (y - s * 0.02) + " V" + (y - s * 0.22) + " M" + (cx - s * 0.08) + " " + (y - s * 0.14) + " L" + cx + " " + (y - s * 0.24) + " L" + (cx + s * 0.08) + " " + (y - s * 0.14)} fill="none" stroke={accent} strokeWidth={s * 0.05} strokeLinecap="round" />;
  }
  if (sign === "level") {
    return <g>{[0.08, 0.14, 0.2].map((h, i) => <rect key={i} x={x + s * (0.14 + i * 0.24)} y={y - s * h - s * 0.06} width={s * 0.16} height={s * h} rx={s * 0.03} fill={accent} opacity={0.5 + i * 0.2} />)}</g>;
  }
  if (sign === "flow") {
    return <path d={"M" + (x + s * 0.16) + " " + (y - s * 0.16) + " Q" + cx + " " + (y - s * 0.26) + " " + (x + s * 0.84) + " " + (y - s * 0.16)} fill="none" stroke={accent} strokeWidth={s * 0.05} strokeLinecap="round" />;
  }
  if (sign === "time") {
    return <g><circle cx={cx} cy={y - s * 0.14} r={s * 0.12} fill="none" stroke={accent} strokeWidth={s * 0.04} /><path d={"M" + cx + " " + (y - s * 0.14) + " V" + (y - s * 0.22) + " M" + cx + " " + (y - s * 0.14) + " H" + (cx + s * 0.07)} stroke={accent} strokeWidth={s * 0.035} strokeLinecap="round" /></g>;
  }
  return null;
};

const AssetIcon: React.FC<{ src?: string; label: string; shape: string; tint?: string; sign?: string; accent: string; x: number; y: number; size: number; baseShape?: string; baseTint?: string; trend?: "expand" | "contract" }> = ({ src, label, shape, tint, sign, accent, x, y, size, baseShape, baseTint, trend }) => {
  const [failed, setFailed] = useState(false);
  if (src && src.includes("/") && !failed) {
    return <image href={staticFile(src)} x={x} y={y} width={size} height={size} preserveAspectRatio="xMidYMid meet" onError={() => setFailed(true)} />;
  }
  if (src && !src.includes("/") && /\\p{Extended_Pictographic}/u.test(src)) {
    return <text x={x + size / 2} y={y + size * 0.8} textAnchor="middle" fontSize={size * 0.7}>{src}</text>;
  }
  return <ShapeGlyph shape={shape} label={label} tint={tint} sign={sign} accent={accent} x={x} y={y} size={size} baseShape={baseShape} baseTint={baseTint} trend={trend} />;
};

/** 标签排版按可用像素宽度折行，而不是按字形大小猜字数：卡片里 7 个字的
 * "粉红色·草莓味"应该一行放下，猜字数会把"莓味"折到第二行并溢出卡片。 */
const labelMetrics = (text: string, size: number, maxWidth?: number): { fontSize: number; lines: string[]; lineHeight: number } => {
  const fontSize = Math.max(24, Math.min(40, size * 0.155));
  const maxChars = maxWidth ? Math.max(3, Math.floor(maxWidth / (fontSize * 1.04))) : (size >= 220 ? 6 : 5);
  return { fontSize, lines: wrap(text, maxChars, 2), lineHeight: fontSize + 8 };
};

const EntityLabel: React.FC<{ text: string; x: number; y: number; size: number; color?: string; maxWidth?: number }> = ({ text, x, y, size, color, maxWidth }) => {
  const { fontSize, lines, lineHeight } = labelMetrics(text, size, maxWidth);
  const widest = lines.reduce((width, line) => Math.max(width, line.length * fontSize * 1.02), 0);
  const pillW = widest + fontSize * 1.2;
  const pillTop = y - fontSize * 1.28;
  const pillH = fontSize * 1.56 + (lines.length - 1) * lineHeight;
  // 步骤标签会压在树冠、天空等有纹理的背景上，描边字在 22px 仍不够读：
  // 所有标签统一垫白色圆角底托（底托尺寸按最长行实测，而非猜字数）。
  return <g>
    <rect x={x - pillW / 2} y={pillTop} width={pillW} height={pillH} rx={pillH * 0.3} fill="#FFFFFF" opacity={0.94} />
    {lines.map((line, index) => <text key={index} x={x} y={y + index * lineHeight} textAnchor="middle" fontSize={fontSize} fontWeight={800} fill={color || "#203040"} stroke="#FFFFFF" strokeWidth={6} paintOrder="stroke">{line}</text>)}
  </g>;
};

const FocusRing: React.FC<{ cx: number; cy: number; r: number; accent: string; frame: number }> = ({ cx, cy, r, accent, frame }) => {
  const pulse = 1 + 0.03 * Math.sin(frame / 5.7);
  return <circle cx={cx} cy={cy} r={r * pulse} fill="none" stroke={accent} strokeWidth={8} strokeDasharray="18 14" strokeLinecap="round" opacity={0.9} />;
};

const stageEntities = (plan: ScenePlan): ScenePlanEntity[] => plan.entities.filter((entity) => entity.role !== "summary");

const entityOf = (plan: ScenePlan | undefined, ref: unknown): ScenePlanEntity | undefined => {
  const value = String(ref || "").trim();
  if (!plan || !value) return undefined;
  return plan.entities.find((entity) => entity.nodeId === value || entity.label === value)
    || plan.entities.find((entity) => entity.label && (value.includes(entity.label) || entity.label.includes(value)));
};

const beatIndexAt = (plan: ScenePlan, frame: number): number => {
  let index = -1;
  for (let i = 0; i < plan.beats.length; i += 1) {
    if (frame >= plan.beats[i].frameSpan[0]) index = i;
  }
  return index;
};

const currentBeat = (plan: ScenePlan, frame: number): ScenePlanBeat | undefined => {
  const index = beatIndexAt(plan, frame);
  return index >= 0 ? plan.beats[index] : plan.beats[0];
};

const beatTouches = (beat: ScenePlanBeat, entity: ScenePlanEntity): boolean => {
  const focus = String(beat.focus || "");
  return beat.reveal.indexOf(entity.nodeId) >= 0
    || focus === entity.nodeId
    || (!!entity.label && focus.indexOf(entity.label) >= 0);
};

const revealFrame = (plan: ScenePlan, entity: ScenePlanEntity): number => (
  typeof entity.enter === "number" ? entity.enter : 8
);

const focusEntity = (plan: ScenePlan, frame: number): ScenePlanEntity | undefined => {
  const index = beatIndexAt(plan, frame);
  for (let i = Math.max(0, index); i >= 0; i -= 1) {
    const found = entityOf(plan, plan.beats[i] ? plan.beats[i].focus : undefined);
    if (found) return found;
  }
  const first = plan.beats[0];
  return entityOf(plan, first ? first.focus : undefined) || stageEntities(plan)[0];
};

const visitedIds = (plan: ScenePlan, frame: number): string[] => {
  const ids: string[] = [];
  for (const beat of plan.beats) {
    if (beat.frameSpan[0] > frame) break;
    const found = entityOf(plan, beat.focus);
    if (found && ids.indexOf(found.nodeId) < 0) ids.push(found.nodeId);
  }
  return ids;
};

const actionOf = (plan: ScenePlan, entity: ScenePlanEntity) => plan.actions.find((action) => action.nodeId === entity.nodeId);

const actionProgress = (plan: ScenePlan, entity: ScenePlanEntity, frame: number): number => {
  const action = actionOf(plan, entity);
  if (!action) return 1;
  const from = Number.isFinite(Number(action.from)) ? Number(action.from) : 0;
  const to = Number.isFinite(Number(action.to)) ? Number(action.to) : 1;
  return from + (to - from) * progress(frame, action.frameSpan[0], action.frameSpan[1]);
};

const transformFor = (primitive: TransformPrimitive | undefined, value: number) => {
  const t = Math.max(0, Math.min(1, value));
  switch (primitive) {
    case "grow": return { sx: 0.55 + 0.45 * t, sy: 0.55 + 0.45 * t, dx: 0, dy: 0, rot: 0, alpha: 1 };
    case "shrink": return { sx: 1 - 0.42 * t, sy: 1 - 0.42 * t, dx: 0, dy: 0, rot: 0, alpha: 1 - 0.15 * t };
    case "stretch": return { sx: 1 + 0.5 * t, sy: 1 - 0.22 * t, dx: 0, dy: 0, rot: 0, alpha: 1 };
    case "compress": return { sx: 1 - 0.3 * t, sy: 1 - 0.34 * t, dx: 0, dy: 0, rot: 0, alpha: 1 };
    case "break": return { sx: 1 + 0.35 * t, sy: 1 + 0.35 * t, dx: 0, dy: 0, rot: 0, alpha: 1 - 0.9 * t };
    case "split": return { sx: 1 + 0.45 * t, sy: 1 - 0.12 * t, dx: 0, dy: 0, rot: 0, alpha: 1 };
    case "merge": return { sx: 1 - 0.25 * t, sy: 1 - 0.25 * t, dx: 0, dy: 0, rot: 0, alpha: 1 };
    case "flow": return { sx: 1, sy: 1, dx: 46 * t, dy: 0, rot: 0, alpha: 1 };
    case "fall": return { sx: 1, sy: 1, dx: 0, dy: 90 * t, rot: 0, alpha: 1 - 0.25 * t };
    case "rise": return { sx: 0.9 + 0.1 * t, sy: 0.9 + 0.1 * t, dx: 0, dy: -110 * t, rot: 0, alpha: 1 - 0.5 * t };
    case "rotate": return { sx: 1, sy: 1, dx: 0, dy: 0, rot: 360 * t, alpha: 1 };
    case "pour": return { sx: 1, sy: 1, dx: 0, dy: 0, rot: 24 * t, alpha: 1 };
    case "melt": return { sx: 1 + 0.4 * t, sy: 1 - 0.55 * t, dx: 0, dy: 18 * t, rot: 0, alpha: 1 - 0.2 * t };
    case "emit": return { sx: 1 + 0.15 * t, sy: 1 + 0.15 * t, dx: 0, dy: 0, rot: 0, alpha: 1 - 0.35 * t };
    case "bounce": return { sx: 1, sy: 1, dx: 0, dy: -Math.abs(Math.sin(t * Math.PI * 2)) * 46, rot: 0, alpha: 1 };
    default: return { sx: 1, sy: 1, dx: 0, dy: 0, rot: 0, alpha: 1 };
  }
};

const cameraPush = (plan: ScenePlan, frame: number): number => {
  const beat = currentBeat(plan, frame);
  if (!beat || beat.motion !== "camera-push") return 0;
  return progress(frame, beat.frameSpan[0], beat.frameSpan[1]);
};

const cameraTransform = (plan: ScenePlan, frame: number): string => {
  const k = cameraPush(plan, frame);
  if (!k) return "";
  return "translate(960 540) scale(" + (1 + 0.06 * k) + ") translate(-960 -540)";
};

type EntityViewProps = {
  plan: ScenePlan;
  scene: AuthorScene;
  entity: ScenePlanEntity;
  frame: number;
  fps: number;
  x: number;
  y: number;
  size: number;
  accent: string;
  showLabel?: boolean;
};

/** 一个实体的标准视件：入场、焦点、动作原语、图标/形状回退，全部由 plan 驱动。 */
const EntityView: React.FC<EntityViewProps> = ({ plan, scene, entity, frame, fps, x, y, size, accent, showLabel }) => {
  const enter = revealFrame(plan, entity);
  const enterK = Math.max(0, Math.min(1, springEnter(frame, enter, fps)));
  const beat = currentBeat(plan, frame);
  const focus = focusEntity(plan, frame);
  const state = focus && focus.nodeId === entity.nodeId ? "active" : visitedIds(plan, frame).indexOf(entity.nodeId) >= 0 ? "visited" : "pending";
  const pop = beat && beat.motion === "spring-pop" && state === "active" ? popScale(frame, enter, fps) : 1;
  const scale = focusScale(frame, state, ageAmplitude("5-6")) * (0.88 + 0.12 * enterK) * pop * (entity.scale || 1);
  const action = actionOf(plan, entity);
  const t = transformFor(action ? action.primitive : undefined, actionProgress(plan, entity, frame));
  const cx = x + size / 2;
  const cy = y + size / 2;
  const transform = "translate(" + (cx + t.dx) + " " + (cy + t.dy) + ") scale(" + (scale * t.sx) + " " + (scale * t.sy) + ") rotate(" + t.rot + ") translate(" + (-cx) + " " + (-cy) + ")";
  return <g opacity={enterK * t.alpha}>
    <g transform={transform}>
      <AssetIcon src={scene.graphIcons ? scene.graphIcons[entity.nodeId] : undefined} label={entity.label} shape={entity.shape} tint={entity.tint} sign={entity.sign} accent={accent} x={x} y={y} size={size} baseShape={entity.subjectShape} baseTint={entity.subjectTint} trend={entity.trend} />
      <SignBadge sign={entity.sign} x={x} y={y} size={size} accent={accent} />
    </g>
    {state === "active" ? <FocusRing cx={cx} cy={cy} r={size * 0.6} accent={accent} frame={frame} /> : null}
    {showLabel ? <EntityLabel text={entity.label} x={cx} y={y + size + Math.max(34, size * 0.18)} size={size} /> : null}
  </g>;
};

const CautionChips: React.FC<{ plan: ScenePlan; frame: number; fps: number }> = ({ plan, frame, fps }) => {
  const active = plan.cautions.filter((cue) => frame >= cue.frameSpan[0]);
  return <g>{active.map((cue, index) => {
    const width = active.length > 1 ? 760 : 780;
    const left = active.length > 1 ? (index === 0 ? 160 : 1000) : 570;
    const color = cue.kind === "safety" ? "#D9485F" : "#D97706";
    const ink = cue.kind === "safety" ? "#B52F45" : "#B45309";
    return <g key={cue.kind + index} transform="translate(0 -20)" opacity={Math.max(0.7, springEnter(frame, cue.frameSpan[0], fps))}>
      <rect x={left} y="842" width={width} height="72" rx="36" fill="#FFFFFF" stroke={color} strokeWidth="5" />
      <ShapeGlyph shape={cue.kind === "safety" ? "no-swallow" : "warning"} label={cue.kind} accent={color} x={left + 14} y={846} size={64} />
      <text x={left + width / 2 + 24} y="890" textAnchor="middle" fontSize="30" fontWeight="800" fill={ink}>{wrap(cue.text, 15, 1)[0]}</text>
    </g>;
  })}</g>;
};

const FigureStage: React.FC<{ scene: AuthorScene; frame: number; fps: number }> = ({ scene, frame, fps }) => {
  const plan = scene.scenePlan;
  const polar = (cx: number, cy: number, r: number, deg: number): [number, number] => [cx + r * Math.cos(deg * Math.PI / 180), cy - r * Math.sin(deg * Math.PI / 180)];
  const arcPath = (shape: Record<string, any>): string => {
    const from = Math.min(n(shape.from), n(shape.to));
    const to = Math.max(n(shape.from), n(shape.to));
    const start = polar(n(shape.cx), n(shape.cy), n(shape.r), from);
    const end = polar(n(shape.cx), n(shape.cy), n(shape.r), to);
    const sweep = n(shape.to) < n(shape.from) ? 1 : 0;
    return "M" + start[0] + " " + start[1] + " A" + n(shape.r) + " " + n(shape.r) + " 0 " + (to - from > 180 ? 1 : 0) + " " + sweep + " " + end[0] + " " + end[1];
  };
  return <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
    <ScienceBackdrop scene={scene} />
    <g transform="translate(160 220)">
    {(scene.figure?.shapes || []).map((raw, i) => {
      const shape = raw as Record<string, any>;
      const k = Math.max(0, Math.min(1, springEnter(frame, n(shape.reveal) * Math.min(50, scene.durationFrames * 0.3), fps)));
      const common = { opacity: k, transform: "translate(800 320) scale(" + (0.92 + k * 0.08) + ") translate(-800 -320)" };
      const key = String(shape.id || i);
      if (shape.kind === "subjectIcon") {
        const entity = plan ? entityOf(plan, String(shape.id)) : undefined;
        return <g key={key} opacity={k}><AssetIcon src={String(shape.iconSrc || (scene.graphIcons ? scene.graphIcons[String(shape.id)] : "") || "")} label={String(shape.subject || shape.label || "主体")} shape={entity ? entity.shape : "label-card"} tint={entity ? entity.tint : undefined} sign={entity ? entity.sign : undefined} accent={scene.accentColor} x={n(shape.x)} y={n(shape.y)} size={n(shape.size, 180)} /></g>;
      }
      if (shape.kind === "circle") return <circle key={key} {...common} cx={n(shape.cx)} cy={n(shape.cy)} r={n(shape.r, 60)} fill={String(shape.fill || scene.accentColor)} stroke={String(shape.stroke || "#FFFFFF")} strokeWidth={n(shape.width, 4)} />;
      if (shape.kind === "rect") return <rect key={key} {...common} x={n(shape.x)} y={n(shape.y)} width={n(shape.w, 160)} height={n(shape.h, 100)} rx={n(shape.rx, 24)} fill={String(shape.fill || scene.accentColor)} stroke={String(shape.stroke || "#FFFFFF")} strokeWidth={n(shape.width, 4)} />;
      if (shape.kind === "curve") return <path key={key} {...common} d={"M" + n(shape.x1) + " " + n(shape.y1) + " C" + n(shape.c1x) + " " + n(shape.c1y) + " " + n(shape.c2x) + " " + n(shape.c2y) + " " + n(shape.x2) + " " + n(shape.y2)} fill="none" stroke={String(shape.stroke || scene.accentColor)} strokeWidth={n(shape.width, 12)} strokeLinecap="round" />;
      if (shape.kind === "arc") return <path key={key} {...common} d={arcPath(shape)} fill="none" stroke={String(shape.stroke || scene.accentColor)} strokeWidth={n(shape.width, 12)} strokeLinecap="round" />;
      if (shape.kind === "line") return <line key={key} {...common} x1={n(shape.x1)} y1={n(shape.y1)} x2={n(shape.x2)} y2={n(shape.y2)} stroke={String(shape.stroke || scene.accentColor)} strokeWidth={n(shape.width, 8)} strokeLinecap="round" />;
      if (shape.kind === "polygon") return <polygon key={key} {...common} points={String(shape.points || "")} fill={String(shape.fill || scene.accentColor)} stroke={String(shape.stroke || "#FFFFFF")} strokeWidth={n(shape.width, 4)} strokeLinejoin="round" />;
      return null;
    })}
    {(scene.figure?.labels || []).map((label, i) => {
      const lines = wrap(label.text, 8);
      return <g key={i} opacity={progress(frame, 10 + i * 8, 28 + i * 8)}>{lines.map((line, row) => <text key={row} x={n(label.x)} y={n(label.y) + row * 44} textAnchor="middle" fontSize="38" fontWeight="700" fill="#203040" stroke="#FFF" strokeWidth="8" paintOrder="stroke">{line}</text>)}</g>;
    })}
    </g>
  </svg>;
};

const HeroStage: React.FC<{ scene: AuthorScene; plan: ScenePlan; frame: number; fps: number }> = ({ scene, plan, frame, fps }) => {
  const enter = Math.max(0, Math.min(1, springEnter(frame, 0, fps)));
  const hop = Math.sin(frame / 9) * 9;
  const entities = stageEntities(plan);
  const focus = focusEntity(plan, frame) || entities[0];
  const action = focus ? actionOf(plan, focus) : undefined;
  const t = transformFor(action ? action.primitive : undefined, focus ? actionProgress(plan, focus, frame) : 1);
  const cx = 1335;
  const cy = 490;
  return <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
    <ScienceBackdrop scene={scene} />
    <g transform={cameraTransform(plan, frame)}>
      <ellipse cx="610" cy="825" rx="330" ry="42" fill="#B8D8D0" opacity={0.45 * enter} />
      <g opacity={enter} transform={"translate(" + ((1 - enter) * -180) + " " + hop + ")"}>
        <circle cx="610" cy="515" r="315" fill="#FFFFFF" opacity="0.9" />
        <AssetIcon src={scene.characterSrc} label={scene.title || "角色"} shape="creature" accent={scene.accentColor} x={320} y={225} size={580} />
      </g>
      <g opacity={springEnter(frame, 20, fps)}>
        <path d="M885 520 Q980 420 1060 485" fill="none" stroke={scene.accentColor} strokeWidth="10" strokeLinecap="round" strokeDasharray="16 18" />
        <rect x="1030" y="280" width="610" height="420" rx="48" fill="#FFFFFF" stroke={scene.accentColor} strokeWidth="7" />
        {focus ? <g transform={"translate(" + (cx + t.dx) + " " + (cy + t.dy) + ") scale(" + t.sx + " " + t.sy + ") translate(" + (-cx) + " " + (-cy) + ")"}><AssetIcon src={scene.graphIcons ? scene.graphIcons[focus.nodeId] : undefined} label={focus.label} shape={focus.shape} tint={focus.tint} sign={focus.sign} accent={scene.accentColor} x={1100} y={335} size={250} /></g> : null}
        <text x="1335" y="590" textAnchor="middle" fontSize="52" fontWeight="800" fill="#203040">{wrap(focus ? focus.label : scene.title || "观察对象", 8, 2).map((line, row) => <tspan key={row} x="1335" dy={row === 0 ? 0 : 64}>{line}</tspan>)}</text>
      </g>
    </g>
    <CautionChips plan={plan} frame={frame} fps={fps} />
  </svg>;
};

const GroupStage: React.FC<{ scene: AuthorScene; plan: ScenePlan; frame: number; fps: number; spotlight: boolean }> = ({ scene, plan, frame, fps, spotlight }) => {
  const entities = stageEntities(plan).slice(0, 6);
  if (!entities.length) return <HeroStage scene={scene} plan={plan} frame={frame} fps={fps} />;
  return <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
    <ScienceBackdrop scene={scene} />
    <g transform={cameraTransform(plan, frame)}>
      {spotlight ? <g>
        <EntityView plan={plan} scene={scene} entity={entities[0]} frame={frame} fps={fps} x={300} y={250} size={420} accent={scene.accentColor} />
        {entities.slice(1).map((entity, index) => <g key={entity.nodeId}>
          <EntityView plan={plan} scene={scene} entity={entity} frame={frame} fps={fps} x={940} y={200 + index * 150} size={120} accent={scene.accentColor} showLabel={false} />
          <EntityLabel text={entity.label} x={940 + 60} y={270 + index * 150} size={40} color="#203040" />
        </g>)}
      </g> : (() => {
        const columns = entities.length > 4 ? 3 : entities.length;
        const rows = Math.ceil(entities.length / columns);
        const left = 150;
        const right = 1770;
        const top = 250;
        const bottom = 830;
        const cellW = (right - left) / columns;
        const cellH = (bottom - top) / rows;
        const cardW = cellW * 0.82;
        const cardH = cellH * 0.86;
        const size = Math.min(240, cardW * 0.62, cardH * 0.62);
        return entities.map((entity, index) => {
          const x = left + cellW * (index % columns) + (cellW - cardW) / 2;
          const y = top + cellH * Math.floor(index / columns) + (cellH - cardH) / 2;
          const display = entity.detail ? entity.label + "·" + entity.detail : entity.label;
          const metrics = labelMetrics(display, size, cardW - 48);
          const labelY = y + cardH - 24 - metrics.lineHeight * (metrics.lines.length - 1);
          return <g key={entity.nodeId}>
            <rect x={x} y={y} width={cardW} height={cardH} rx="36" fill="#FFFFFF" opacity={0.86} />
            <EntityView plan={plan} scene={scene} entity={entity} frame={frame} fps={fps} x={x + (cardW - size) / 2} y={y + (cardH - size) / 2 - 20} size={size} accent={scene.accentColor} showLabel={false} />
            <EntityLabel text={display} x={x + cardW / 2} y={labelY} size={size} maxWidth={cardW - 48} />
          </g>;
        });
      })()}
    </g>
    <CautionChips plan={plan} frame={frame} fps={fps} />
  </svg>;
};

const FlowStage: React.FC<{ scene: AuthorScene; plan: ScenePlan; frame: number; fps: number }> = ({ scene, plan, frame, fps }) => {
  const entities = stageEntities(plan).slice(0, 5);
  if (!entities.length) return <HeroStage scene={scene} plan={plan} frame={frame} fps={fps} />;
  const radial = plan.layout === "flow:radial";
  const center = { x: 960, y: 500 };
  const radius = 300;
  const size = radial ? 200 : 210;
  const points = radial
    ? entities.map((_entity, index) => {
        if (index === 0) return { x: center.x - size / 2, y: center.y - size / 2 };
        const deg = -90 + ((360 / Math.max(1, entities.length - 1)) * (index - 1));
        const rad = (deg * Math.PI) / 180;
        return { x: center.x + Math.cos(rad) * radius - size / 2, y: center.y + Math.sin(rad) * radius - size / 2 };
      })
    : entities.map((_entity, index) => ({ x: 160 + (1480 / Math.max(1, entities.length - 1)) * index, y: 400 }));
  return <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
    <ScienceBackdrop scene={scene} />
    <defs><marker id="science-arrow" markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto"><path d="M0 0 L12 6 L0 12 Z" fill={scene.accentColor} /></marker></defs>
    <g transform={cameraTransform(plan, frame)}>
      {entities.map((entity, index) => {
        const from = points[index];
        const to = radial ? (index === 0 ? undefined : from) : points[index + 1];
        const origin = radial ? points[0] : from;
        if (!to || (radial && index === 0)) return null;
        const startX = radial ? origin.x + size / 2 : origin.x + size + 24;
        const startY = radial ? origin.y + size / 2 : origin.y + size / 2;
        const endX = radial ? to.x + size / 2 : to.x - 16;
        const endY = radial ? to.y + size / 2 : to.y + size / 2;
        const reveal = Math.max(0, Math.min(1, springEnter(frame, revealFrame(plan, entity), fps)));
        return <path key={"edge-" + index} d={"M" + startX + " " + startY + " L" + endX + " " + endY} fill="none" stroke={scene.accentColor} strokeWidth="8" strokeLinecap="round" opacity={reveal * 0.6} markerEnd="url(#science-arrow)" />;
      })}
      {entities.map((entity, index) => <EntityView key={entity.nodeId} plan={plan} scene={scene} entity={entity} frame={frame} fps={fps} x={points[index].x} y={points[index].y} size={size} accent={scene.accentColor} showLabel />)}
    </g>
    <CautionChips plan={plan} frame={frame} fps={fps} />
  </svg>;
};

const CycleStage: React.FC<{ scene: AuthorScene; plan: ScenePlan; frame: number; fps: number }> = ({ scene, plan, frame, fps }) => {
  const entities = stageEntities(plan).slice(0, 6);
  if (!entities.length) return <HeroStage scene={scene} plan={plan} frame={frame} fps={fps} />;
  const center = { x: 960, y: 500 };
  const radius = 300;
  const size = 180;
  const dotAngle = (frame / Math.max(1, scene.durationFrames)) * 360;
  const dotX = center.x + Math.cos((dotAngle * Math.PI) / 180) * radius;
  const dotY = center.y + Math.sin((dotAngle * Math.PI) / 180) * radius;
  const points = entities.map((_entity, index) => {
    const deg = -90 + (360 / entities.length) * index;
    const rad = (deg * Math.PI) / 180;
    return { x: center.x + Math.cos(rad) * radius - size / 2, y: center.y + Math.sin(rad) * radius - size / 2 };
  });
  return <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
    <ScienceBackdrop scene={scene} />
    <g transform={cameraTransform(plan, frame)}>
      <circle cx={center.x} cy={center.y} r={radius} fill="none" stroke={scene.accentColor} strokeWidth="7" strokeDasharray="22 18" opacity={0.4} />
      <circle cx={dotX} cy={dotY} r="16" fill={scene.accentColor} opacity={0.9} />
      {entities.map((entity, index) => <EntityView key={entity.nodeId} plan={plan} scene={scene} entity={entity} frame={frame} fps={fps} x={points[index].x} y={points[index].y} size={size} accent={scene.accentColor} />)}
      {scene.sceneGraph && scene.sceneGraph.caption ? <text x={center.x} y={center.y + 18} textAnchor="middle" fontSize="52" fontWeight="800" fill={scene.accentColor}>{wrap(String(scene.sceneGraph.caption), 6, 1)[0]}</text> : null}
    </g>
    <CautionChips plan={plan} frame={frame} fps={fps} />
  </svg>;
};

const CompareStage: React.FC<{ scene: AuthorScene; plan: ScenePlan; frame: number; fps: number }> = ({ scene, plan, frame, fps }) => {
  const entities = stageEntities(plan).slice(0, 2);
  if (entities.length < 2) return <GroupStage scene={scene} plan={plan} frame={frame} fps={fps} spotlight={false} />;
  const panels = [
    { x: 230, y: 250, w: 660, h: 560 },
    { x: 1030, y: 250, w: 660, h: 560 },
  ];
  const focus = focusEntity(plan, frame);
  return <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
    <ScienceBackdrop scene={scene} />
    <g transform={cameraTransform(plan, frame)}>
      <path d={"M960 280 V820"} stroke={scene.accentColor} strokeWidth="6" strokeDasharray="16 16" opacity={0.35} />
      {entities.map((entity, index) => {
        const panel = panels[index];
        const active = Boolean(focus && focus.nodeId === entity.nodeId);
        const size = 300;
        return <g key={entity.nodeId}>
          <rect x={panel.x} y={panel.y} width={panel.w} height={panel.h} rx="40" fill="#FFFFFF" opacity={active ? 0.98 : 0.82} stroke={scene.accentColor} strokeWidth={active ? 12 : 4} />
          <EntityView plan={plan} scene={scene} entity={entity} frame={frame} fps={fps} x={panel.x + (panel.w - size) / 2} y={panel.y + 70} size={size} accent={scene.accentColor} />
          <EntityLabel text={entity.label} x={panel.x + panel.w / 2} y={panel.y + panel.h - 60} size={size} />
        </g>;
      })}
    </g>
    <CautionChips plan={plan} frame={frame} fps={fps} />
  </svg>;
};

const ProcessStage: React.FC<{ scene: AuthorScene; plan: ScenePlan; frame: number; fps: number }> = ({ scene, plan, frame, fps }) => {
  const entities = stageEntities(plan).slice(0, 5);
  const focus = focusEntity(plan, frame);
  const action = (focus ? actionOf(plan, focus) : undefined) || plan.actions[0];
  const subject = (action ? entityOf(plan, action.nodeId) : undefined) || focus || entities[0];
  if (!subject) return <HeroStage scene={scene} plan={plan} frame={frame} fps={fps} />;
  const progressValue = actionProgress(plan, subject, frame);
  const t = transformFor(action ? action.primitive : undefined, progressValue);
  // 单焦点：中央动作光晕只在「焦点就是中央主体」时出现。分步图标被高亮时，
  // 中央仍挂同心虚线圈会造成双焦点（5-6 岁步骤幕实测）。
  const subjectFocused = !focus || focus.nodeId === subject.nodeId ? 1 : 0;
  // 底部 842 起是提示条带（CautionChips），过程轴与分步标签必须收在它上方
  const size = 360;
  const sx = 760 - size / 2;
  const sy = 200;
  const cx = sx + size / 2;
  const cy = sy + size / 2;
  const axisY = 760;
  const others = entities.filter((entity) => entity.nodeId !== subject.nodeId);
  return <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
    <ScienceBackdrop scene={scene} />
    <defs><marker id="science-arrow" markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto"><path d="M0 0 L12 6 L0 12 Z" fill={scene.accentColor} /></marker></defs>
    <g transform={cameraTransform(plan, frame)}>
      <circle cx={cx} cy={cy} r={size * 0.34} fill="none" stroke={scene.accentColor} strokeWidth="6" strokeDasharray="14 12" opacity={0.45 * (1 - progressValue) * subjectFocused} />
      <circle cx={cx} cy={cy} r={size * 0.62} fill="none" stroke={scene.accentColor} strokeWidth="6" strokeDasharray="14 12" opacity={(0.35 + 0.45 * progressValue) * subjectFocused} />
      <g transform={"translate(" + (cx + t.dx) + " " + (cy + t.dy) + ") scale(" + t.sx + " " + t.sy + ") rotate(" + t.rot + ") translate(" + (-cx) + " " + (-cy) + ")"} opacity={t.alpha}>
        <AssetIcon src={scene.graphIcons ? scene.graphIcons[subject.nodeId] : undefined} label={subject.label} shape={subject.shape} tint={subject.tint} sign={subject.sign} accent={scene.accentColor} x={sx} y={sy} size={size} />
      </g>
      <SignBadge sign={subject.sign} x={sx} y={sy} size={size} accent={scene.accentColor} />
      <EntityLabel text={subject.label} x={cx} y={sy + size + 44} size={size} />
      <path d={"M260 " + axisY + " H1620"} stroke={scene.accentColor} strokeWidth="8" strokeLinecap="round" opacity={0.35} markerEnd="url(#science-arrow)" />
      {others.map((entity) => {
        // 槽位按实体在 plan 里的固定顺序分配，不随焦点变化重排：
        // 同一个位置的含义必须整幕不变，孩子才记得住三步顺序。
        const slot = Math.max(0, entities.findIndex((item) => item.nodeId === entity.nodeId));
        const step = 1560 / Math.max(1, entities.length);
        const stepSize = 130;
        const x = 260 + step * slot + step / 2 - stepSize / 2;
        return <g key={entity.nodeId}>
          {/* 分步图标垫白底：场景背景有树丛，粉色主体直接压在绿色上几乎看不清 */}
          <circle cx={x + stepSize / 2} cy={axisY - 170 + stepSize / 2} r={stepSize * 0.72} fill="#FFFFFF" opacity={0.85} />
          <EntityView plan={plan} scene={scene} entity={entity} frame={frame} fps={fps} x={x} y={axisY - 170} size={stepSize} accent={scene.accentColor} showLabel />
        </g>;
      })}
    </g>
    <CautionChips plan={plan} frame={frame} fps={fps} />
  </svg>;
};

const fallbackPlan = (scene: AuthorScene): ScenePlan => ({
  mode: "group",
  layout: "group:grid",
  entities: (scene.sceneGraph ? scene.sceneGraph.nodes : []).map((node, index) => ({
    nodeId: String(node.id || "n" + (index + 1)),
    label: String(node.label || node.subject || "知识点"),
    category: "abstract",
    shape: "label-card",
    role: String(node.role || "object"),
  })),
  beats: [],
  actions: [],
  cautions: [],
  degradations: ["plan:missing"],
});

export type ScienceStageProps = { scene: AuthorScene; frame: number; fps: number };

export const ScienceStage: React.FC<ScienceStageProps> = ({ scene, frame, fps }) => {
  if (scene.figure && scene.figure.shapes && scene.figure.shapes.length) return <FigureStage scene={scene} frame={frame} fps={fps} />;
  const plan = scene.scenePlan || fallbackPlan(scene);
  if (!stageEntities(plan).length) {
    if (scene.characterSrc) return <HeroStage scene={scene} plan={plan} frame={frame} fps={fps} />;
    return null;
  }
  if (plan.mode === "process") return <ProcessStage scene={scene} plan={plan} frame={frame} fps={fps} />;
  if (plan.mode === "cycle") return <CycleStage scene={scene} plan={plan} frame={frame} fps={fps} />;
  if (plan.mode === "compare") return <CompareStage scene={scene} plan={plan} frame={frame} fps={fps} />;
  if (plan.mode === "flow") return <FlowStage scene={scene} plan={plan} frame={frame} fps={fps} />;
  if (plan.mode === "group") return <GroupStage scene={scene} plan={plan} frame={frame} fps={fps} spotlight={plan.layout === "group:spotlight"} />;
  return <HeroStage scene={scene} plan={plan} frame={frame} fps={fps} />;
};

export type SummaryStageProps = { scene: AuthorScene; frame: number; fps: number };
export const SummaryStage: React.FC<SummaryStageProps> = ({ scene, frame, fps }) => {
  const plan = scene.scenePlan || fallbackPlan(scene);
  const cardOf = (entity: ScenePlanEntity) => ({ title: entity.label || "知识点", detail: entity.detail || "", entity });
  const summaryEntities = plan.entities.filter((entity) => entity.role === "summary");
  const source = summaryEntities.length ? summaryEntities.map(cardOf) : stageEntities(plan).map(cardOf);
  const items = source.slice(0, 6);
  if (!items.length) return <HeroStage scene={scene} plan={plan} frame={frame} fps={fps} />;
  const columns = items.length > 4 ? 3 : 2;
  const rows = Math.max(1, Math.ceil(items.length / columns));
  const gap = columns === 3 ? 24 : 32;
  const width = (1680 - gap * (columns - 1)) / columns;
  const height = rows > 1 ? (columns === 3 ? 235 : 290) : 420;
  const top = rows > 1 ? (columns === 3 ? 170 : 220) : 260;
  const rowGap = columns === 3 ? 22 : 36;
  const activeIndex = Math.min(items.length - 1, Math.floor((frame / Math.max(1, scene.durationFrames)) * items.length));
  return <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
    <ScienceBackdrop scene={scene} />
    {columns === 3 ? <g opacity={springEnter(frame, 18, fps)}><rect x="650" y="750" width="620" height="140" rx="70" fill="#FFFFFF" stroke={scene.accentColor} strokeWidth="6" /><AssetIcon src={scene.graphIcons ? scene.graphIcons["topic"] : undefined} label={scene.topic || scene.title || "本课主题"} shape="label-card" accent={scene.accentColor} x={675} y={760} size={120} /><text x="830" y="835" fontSize="40" fontWeight="800" fill="#203040">{wrap(scene.topic || scene.title || "本课主题", 12, 1)[0]}</text></g> : null}
    {items.map((item, i) => {
      const row = Math.floor(i / columns);
      const rowCount = Math.min(columns, items.length - row * columns);
      const rowOffset = (columns - rowCount) * (width + gap) / 2;
      const x = 120 + (i % columns) * (width + gap) + rowOffset;
      const y = top + row * (height + rowGap);
      const k = Math.max(0.92, Math.min(1, springEnter(frame, 6, fps)));
      const active = i === activeIndex;
      const iconSize = columns === 3 ? 148 : 170;
      const textX = x + (columns === 3 ? 200 : 220);
      const titleLines = wrap(String(item.title || ""), columns === 3 ? 8 : 12, 2);
      const detailY = y + 108 + (titleLines.length - 1) * 38;
      return <g key={i} opacity={k} transform={"translate(" + (x + width / 2) + " " + (y + height / 2) + ") scale(" + (active ? 1.02 : 0.98) + ") translate(" + (-x - width / 2) + " " + (-y - height / 2) + ")"}>
        <rect x={x} y={y} width={width} height={height} rx="34" fill={active ? "#FFFFFF" : "#FFFFFF"} stroke={scene.accentColor} strokeWidth={active ? 12 : 5} />
        <AssetIcon src={scene.graphIcons && item.entity ? scene.graphIcons[item.entity.sourceId || item.entity.nodeId] : undefined} label={item.title} shape={item.entity ? item.entity.shape : "label-card"} tint={item.entity ? item.entity.tint : undefined} sign={item.entity ? item.entity.sign : undefined} accent={scene.accentColor} x={x + 22} y={y + (height - iconSize) / 2} size={iconSize} />
        {titleLines.map((line, rowIndex) => <text key={"title-" + rowIndex} x={textX} y={y + 60 + rowIndex * 38} fontSize={columns === 3 ? 34 : 42} fontWeight="800" fill="#203040">{line}</text>)}
        {(item.detail ? wrap(item.detail, columns === 3 ? 11 : 19, rows > 1 ? 4 : 5) : []).map((line, rowIndex) => <text key={rowIndex} x={textX} y={detailY + rowIndex * (columns === 3 ? 33 : 40)} fontSize={columns === 3 ? 26 : 30} fontWeight="600" fill="#405466">{line}</text>)}
      </g>;
    })}
  </svg>;
};
`;

export const AUTHOR_GENERATED_LESSON_TSX = `import React from "react";
import { AbsoluteFill, Audio, Sequence, staticFile, useCurrentFrame } from "remotion";
import type { AuthorLessonProps, AuthorScene } from "./contract";
import { PartFocusStage } from "./part-focus";
import { SceneChrome } from "./scene-chrome";
import { ScienceStage, SummaryStage } from "./science-stage";

export const GeneratedLesson: React.FC<AuthorLessonProps> = (props) => {
  const frame = useCurrentFrame();
  let startFrame = 0;
  const starts = props.scenes.map((scene) => {
    const start = startFrame;
    startFrame += scene.durationFrames;
    return start;
  });
  const finalIndex = props.scenes.length - 1;
  return (
    <AbsoluteFill style={{ backgroundColor: props.backgroundColor }}>
      {props.scenes.map((scene, index) => {
        const localFrame = frame - starts[index];
        return (
          <Sequence key={scene.id} from={starts[index]} durationInFrames={scene.durationFrames}>
            <AbsoluteFill>
              {scene.backgroundSrc ? <img src={staticFile(scene.backgroundSrc)} alt="" style={{ position: "absolute", width: "100%", height: "100%", objectFit: "cover", opacity: 0.22 }} /> : null}
              {scene.partFocus ? <PartFocusStage frame={localFrame} fps={props.fps} part={scene.partFocus.part} callout={scene.partFocus.callout || scene.onScreenText} accent={scene.accentColor} ageGroup={props.ageGroup === "3-4" ? "3-4" : "5-6"} /> : index === finalIndex ? <SummaryStage scene={scene} frame={localFrame} fps={props.fps} /> : <ScienceStage scene={scene} frame={localFrame} fps={props.fps} />}
              <SceneChrome title={scene.title} caption={scene.onScreenText} accent={scene.accentColor} progress={localFrame / scene.durationFrames} />
              {scene.narrationSrc ? <Audio src={staticFile(scene.narrationSrc)} /> : null}
            </AbsoluteFill>
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};
`;

export const AUTHOR_SCENE_CHROME_TSX = `import React from "react";
import { SafeText } from "./safe-text";

export type SceneChromeProps = {
  title: string;
  caption?: string;
  accent: string;
  progress: number;
};

export const SceneChrome: React.FC<SceneChromeProps> = ({ title, caption, accent, progress }) => {
  const value = Math.max(0, Math.min(1, progress));
  const displayCaption = caption && caption !== title && !title.includes(caption) && !caption.includes(title) ? caption : undefined;
  return (
    <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }} pointerEvents="none">
      <SafeText text={title} x={960} y={82} maxChars={18} fontSize={54} fontWeight={800} fill="#172B3A" anchor="middle" background="#FFFFFF" />
      {displayCaption ? <SafeText text={displayCaption} x={960} y={972} maxChars={24} fontSize={46} fontWeight={700} fill="#172B3A" anchor="middle" background="#FFFFFF" /> : null}
      <rect x={120} y={1030} width={1680} height={10} rx={5} fill="#DCEAF2" />
      <rect x={120} y={1030} width={1680 * value} height={10} rx={5} fill={accent} />
    </svg>
  );
};
`;

export const AUTHOR_SAFE_TEXT_TSX = `import React from "react";

export type SafeTextProps = {
  text: string;
  x: number;
  y: number;
  maxChars?: number;
  fontSize?: number;
  fontWeight?: number;
  fill?: string;
  anchor?: "start" | "middle" | "end";
  background?: string;
  maxLines?: number;
};

export const fitText = (value: string, maxChars: number, maxLines: number): string[] => {
  const chars = Array.from(String(value || "").replace(/\\s+/g, " ").trim());
  const capacity = Math.max(1, maxChars) * Math.max(1, maxLines);
  const body = chars.length > capacity ? chars.slice(0, capacity - 1).concat("…") : chars;
  const lines: string[] = [];
  for (let i = 0; i < body.length; i += Math.max(1, maxChars)) {
    lines.push(body.slice(i, i + Math.max(1, maxChars)).join(""));
  }  return lines.length ? lines : [""];
};

export const SafeText: React.FC<SafeTextProps> = ({
  text,
  x,
  y,
  maxChars = 24,
  fontSize = 42,
  fontWeight = 700,
  fill = "#172B3A",
  anchor = "middle",
  background = "#FFFFFF",
  maxLines = 2,
}) => {
  const lines = fitText(text, maxChars, maxLines);
  const lineHeight = fontSize * 1.24;
  const width = Math.max(...lines.map((line) => Array.from(line).length)) * fontSize + 44;
  const height = lines.length * lineHeight + 24;
  const left = anchor === "middle" ? x - width / 2 : anchor === "end" ? x - width : x;
  const top = y - fontSize - 12;
  return (
    <g>
      {background ? <rect x={left} y={top} width={width} height={height} rx={18} fill={background} opacity={0.94} /> : null}
      <text x={x} y={y} fontSize={fontSize} fontWeight={fontWeight} fill={fill} textAnchor={anchor} fontFamily="sans-serif">
        {lines.map((line, index) => (
          <tspan key={index} x={x} dy={index === 0 ? 0 : lineHeight}>{line}</tspan>
        ))}
      </text>
    </g>
  );
};
`;

export const AUTHOR_INDEX_TS = `import { registerRoot } from "remotion";
import { RemotionRoot } from "./Root";

registerRoot(RemotionRoot);
`;

export function buildAuthorRootTsx(compositionId: string, durationFrames: number): string {
  return [
    'import React from "react";',
    'import { Composition } from "remotion";',
    'import { GeneratedLesson } from "./GeneratedLesson";',
    'import type { AuthorLessonProps } from "./contract";',
    '',
    'export const RemotionRoot: React.FC = () => {',
    `  const defaultProps: AuthorLessonProps = { title: "", topic: "", domain: "science", ageGroup: "5-6", fps: 30, durationFrames: ${durationFrames}, accentColor: "#00B4D8", backgroundColor: "#E8F8FF", scenes: [] };`,
    '  return (',
    '    <Composition',
    `      id=${JSON.stringify(compositionId)}`,
    '      component={GeneratedLesson}',
    '      fps={30}',
    '      width={1920}',
    '      height={1080}',
    '      defaultProps={defaultProps}',
    '      calculateMetadata={({ props }) => ({',
    '        durationInFrames: Number(props.durationFrames) || defaultProps.durationFrames,',
    '        props,',
    '      })}',
    '    />',
    '  );',
    '};',
    '',
  ].join('\n');
}

const FORBIDDEN: Array<[RegExp, string]> = [
  [/\brequire\s*\(/, 'require()'],
  [/\beval\s*\(/, 'eval()'],
  [/new\s+Function\s*\(/, 'new Function()'],
  [/\bfetch\s*\(/, 'fetch()'],
  [/XMLHttpRequest/, 'XMLHttpRequest'],
  [/\bprocess\s*\./, 'process.*'],
  [/Date\.now\s*\(/, 'Date.now()'],
  [/Math\.random\s*\(/, 'Math.random()'],
  [/setTimeout\s*\(/, 'setTimeout()'],
  [/setInterval\s*\(/, 'setInterval()'],
  [/\bwindow\b|\bdocument\b|localStorage/, 'browser globals'],
  [/from\s+["'](fs|child_process|net|http|https|os|path|node:[a-z_]+)["']/, 'node builtin import'],
];

const ALLOWED_IMPORT =
  /^(react|react\/[a-z-]+|remotion|\.\/contract|\.\/motion-helpers|\.\/part-focus|\.\/scene-chrome|\.\/safe-text|\.\/science-stage)$/;

/** 剥离注释与单/双引号字符串内容（保留模板字面量——${} 里可能是真代码）。
 * 禁项检查只应落在真实代码上：注释里的 "document"/"window" 曾让 task 15 反复
 * 误报 browser globals，模型怎么改都过不了契约。注释按字符替换成空格但保留
 * 换行，使剥离后的行号与源码对齐（linear 豁免注释按行匹配依赖这一点）。 */
function stripCommentsAndStrings(source: string): string {
  return source.replace(
    /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (m) => (m.startsWith('//') || m.startsWith('/*') ? m.replace(/[^\n]/g, ' ') : '""'),
  );
}

/** 静态契约：固定导出/props 类型/帧驱动/禁项。错误回喂 agent，不静默。 */
export function validateAuthorSource(source: string, props?: AuthorLessonProps): string[] {
  const errors: string[] = [];
  if (!/export\s+(const|function)\s+GeneratedLesson\b/.test(source)) {
    errors.push('must export const GeneratedLesson (fixed composition entry)');
  }
  if (
    !/import\s+type\s+\{[^}]*AuthorLessonProps[^}]*\}\s+from\s+["']\.\/contract["']/.test(source)
  ) {
    errors.push(
      'must import type { AuthorLessonProps } from "./contract" and type the component with it',
    );
  }
  if (!/useCurrentFrame\s*\(/.test(source)) {
    errors.push('must be frame-driven: use useCurrentFrame()');
  }
  if (!/import\s*\{[^}]*SceneChrome[^}]*\}\s*from\s+["']\.\/scene-chrome["']/.test(source)) {
    errors.push(
      'must import { SceneChrome } from "./scene-chrome" for deterministic safe-area text',
    );
  }
  if (
    !/<SceneChrome\b[^>]*\btitle\s*=\s*\{\s*scene\.title\s*\}[^>]*\bcaption\s*=\s*\{\s*scene\.onScreenText\s*\}/s.test(
      source,
    )
  ) {
    errors.push(
      'each scene must render <SceneChrome title={scene.title} caption={scene.onScreenText} .../>',
    );
  }
  const code = stripCommentsAndStrings(source);
  if (props?.domain === 'science') {
    if (!/import\s*\{[^}]*ScienceStage[^}]*SummaryStage[^}]*\}\s*from\s+["']\.\/science-stage["']/.test(source)) {
      errors.push('science lessons must import { ScienceStage, SummaryStage } from "./science-stage"');
    }
    if (!/<ScienceStage\b/.test(source) || !/<SummaryStage\b/.test(source)) {
      errors.push('science lessons must render both <ScienceStage> and <SummaryStage>');
    }
    if (/\bscene\.id\s*===?\s*["']scene-\d+["']/.test(source) || /\bswitch\s*\(\s*scene\.id\s*\)/.test(source)) {
      errors.push('science lessons must be data-driven; fixed scene-id branches are not allowed');
    }
  }
  for (const [re, label] of FORBIDDEN) {
    // node builtin import 的模块名在字符串里，剥离后就没了，须查原始源码
    // （ALLOWED_IMPORT 白名单也兜底，但这里给出更明确的错误标签）。
    if (re.test(label === 'node builtin import' ? source : code)) {
      errors.push(`forbidden in authored code: ${label}`);
    }
  }
  const importRe = /from\s+["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = importRe.exec(source))) {
    if (!ALLOWED_IMPORT.test(m[1])) {
      errors.push(
        `import not allowed: ${m[1]} (only react / remotion and the preplaced ./ author helpers)`,
      );
    }
  }
  // 入场/退场禁用线性缓动（skill 硬规则里唯一可静态强制的一条）。连续运动
  // （旋转/进度条）用同/上行 "// linear-ok: 原因" 注释豁免；按行匹配避免误伤。
  const codeLines = code.split('\n');
  const srcLines = source.split('\n');
  codeLines.forEach((line, i) => {
    if (!/Easing\.linear\b/.test(line)) return;
    const exempt =
      /\/\/\s*linear-ok\b/.test(srcLines[i]) ||
      (i > 0 && /\/\/\s*linear-ok\b/.test(srcLines[i - 1]));
    if (!exempt) {
      errors.push(
        `Easing.linear at line ${i + 1}: entrances/exits must use spring() or ease-out (prefer ./motion-helpers). ` +
          'For continuous motion (rotation/progress) add "// linear-ok: <reason>" on the same or previous line.',
      );
    }
  });
  return errors;
}

/** 静态契约 + 真 tsc（任务目录内，继承 remotion tsconfig）。 */
export async function validateAuthorTaskDir(
  taskDir: string,
  remotionDir: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean; errors: string[] }> {
  throwIfVideoAborted(signal);
  let source: string;
  try {
    source = await fs.readFile(path.join(taskDir, 'GeneratedLesson.tsx'), 'utf8');
  } catch {
    throwIfVideoAborted(signal);
    return { ok: false, errors: ['GeneratedLesson.tsx not written yet'] };
  }
  throwIfVideoAborted(signal);
  let props: AuthorLessonProps | undefined;
  try {
    props = JSON.parse(await fs.readFile(path.join(taskDir, 'props.json'), 'utf8')) as AuthorLessonProps;
  } catch {}
  const errors = validateAuthorSource(source, props);
  const ts = await checkGeneratedFiles(taskDir, remotionDir, signal);
  throwIfVideoAborted(signal);
  if (!ts.passed) {
    errors.push(
      ...ts.errors
        .slice(0, 12)
        .map((e) => `${path.basename(e.file)}(${e.line},${e.col}): ${e.message}`),
    );
  }
  return { ok: errors.length === 0, errors };
}
