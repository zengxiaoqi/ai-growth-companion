import React from "react";
import {
  AbsoluteFill,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { FONT_FAMILY } from "../../theme/fonts";
import type { TeachingSlide } from "../../data/topic-video";
import { WhiteboardSubtitles } from "./language/WhiteboardStoryScene";

type AnimatedSceneProps = {
  data: TeachingSlide;
  width: number;
  height: number;
};

type Point = { x: number; y: number };

type InkPath = {
  id: string;
  stage: number;
  points: Point[];
  color: string;
  fill?: string;
  width?: number;
  opacity?: number;
  endStage?: number;
  endOpacity?: number;
};

type TextCue = {
  id: string;
  stage: number;
  endStage?: number;
  x: number;
  y: number;
  text: string;
  color?: string;
  fontSize?: number;
  anchor?: "start" | "middle" | "end";
  background?: string;
};

type TeachingWhiteboardParams = {
  domain?: "math" | "science";
  kind?: string;
  subject?: string;
  steps?: string[];
  labels?: string[];
  colors?: string[];
  lineColor?: string;
  paper?: string;
  count?: number;
  left?: number;
  right?: number;
  operation?: "addition" | "subtraction";
  start?: number;
  end?: number;
};

const BOARD_WIDTH = 1000;
const BOARD_HEIGHT = 560;
const DEFAULT_COLORS = ["#4DABF7", "#FFD43B", "#FF6B6B", "#6BCB77"];
const STAGE_TIMINGS = [
  { start: 0.02, end: 0.24 },
  { start: 0.22, end: 0.46 },
  { start: 0.44, end: 0.7 },
  { start: 0.68, end: 0.9 },
];
const ARITHMETIC_STAGE_TIMINGS = [
  { start: 0.01, end: 0.08 },
  { start: 0.06, end: 0.24 },
  { start: 0.22, end: 0.56 },
  { start: 0.52, end: 0.84 },
];
const DEFAULT_STEPS = {
  math: ["摆一摆学具", "看一看数量", "找出好方法", "说一说结果"],
  science: ["观察新现象", "动手试一试", "发现小规律", "说说为什么"],
};

const toText = (value: unknown, fallback = ""): string =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;

const toInt = (value: unknown, fallback: number, min: number, max: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? Math.max(min, Math.min(max, Math.trunc(parsed)))
    : fallback;
};

const line = (...points: Point[]): Point[] => points;

const ellipse = (
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  start = 0,
  end = Math.PI * 2,
  segments = 48,
  rotation = 0,
): Point[] =>
  Array.from({ length: segments + 1 }, (_, index) => {
    const angle = start + ((end - start) * index) / segments;
    const x = Math.cos(angle) * rx;
    const y = Math.sin(angle) * ry;
    return {
      x: cx + x * Math.cos(rotation) - y * Math.sin(rotation),
      y: cy + x * Math.sin(rotation) + y * Math.cos(rotation),
    };
  });

const arc = (
  cx: number,
  cy: number,
  radius: number,
  start: number,
  end: number,
  segments = 48,
): Point[] => ellipse(cx, cy, radius, radius, start, end, segments);

const cubicBezier = (
  start: Point,
  controlA: Point,
  controlB: Point,
  end: Point,
  segments = 24,
): Point[] =>
  Array.from({ length: segments + 1 }, (_, index) => {
    const t = index / segments;
    const inverse = 1 - t;
    return {
      x:
        inverse ** 3 * start.x +
        3 * inverse ** 2 * t * controlA.x +
        3 * inverse * t ** 2 * controlB.x +
        t ** 3 * end.x,
      y:
        inverse ** 3 * start.y +
        3 * inverse ** 2 * t * controlA.y +
        3 * inverse * t ** 2 * controlB.y +
        t ** 3 * end.y,
    };
  });

const rectPoints = (x: number, y: number, width: number, height: number): Point[] => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + height },
  { x, y: y + height },
  { x, y },
];

const arrow = (start: Point, end: Point, head = 18): Point[] => {
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const left = {
    x: end.x - Math.cos(angle - Math.PI / 6) * head,
    y: end.y - Math.sin(angle - Math.PI / 6) * head,
  };
  const right = {
    x: end.x - Math.cos(angle + Math.PI / 6) * head,
    y: end.y - Math.sin(angle + Math.PI / 6) * head,
  };
  return [start, end, left, end, right];
};

const star = (cx: number, cy: number, radius: number): Point[] => {
  const points: Point[] = [];
  for (let index = 0; index < 10; index += 1) {
    const angle = -Math.PI / 2 + (index * Math.PI) / 5;
    const r = index % 2 === 0 ? radius : radius * 0.42;
    points.push({ x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
  }
  points.push(points[0]);
  return points;
};

const leaf = (base: Point, tip: Point, width: number): Point[] => {
  const direction = { x: tip.x - base.x, y: tip.y - base.y };
  const length = Math.hypot(direction.x, direction.y) || 1;
  const normal = { x: -direction.y / length, y: direction.x / length };
  const at = (along: number, across: number): Point => ({
    x: base.x + direction.x * along + normal.x * across,
    y: base.y + direction.y * along + normal.y * across,
  });
  const upper = cubicBezier(
    base,
    at(0.22, width),
    at(0.68, width * 0.72),
    tip,
    28,
  );
  const lower = cubicBezier(
    tip,
    at(0.68, -width * 0.72),
    at(0.22, -width),
    base,
    28,
  ).slice(1);
  return [...upper, ...lower];
};

const cloud = (cx: number, cy: number, scale = 1): Point[] => {
  const left = cubicBezier(
    { x: cx - 105 * scale, y: cy + 28 * scale },
    { x: cx - 132 * scale, y: cy - 18 * scale },
    { x: cx - 82 * scale, y: cy - 52 * scale },
    { x: cx - 48 * scale, y: cy - 34 * scale },
    20,
  );
  const middle = cubicBezier(
    left[left.length - 1],
    { x: cx - 26 * scale, y: cy - 96 * scale },
    { x: cx + 52 * scale, y: cy - 82 * scale },
    { x: cx + 58 * scale, y: cy - 24 * scale },
    20,
  ).slice(1);
  const right = cubicBezier(
    middle[middle.length - 1],
    { x: cx + 126 * scale, y: cy - 42 * scale },
    { x: cx + 146 * scale, y: cy + 24 * scale },
    { x: cx + 104 * scale, y: cy + 32 * scale },
    20,
  ).slice(1);
  return [...left, ...middle, ...right, { x: cx - 105 * scale, y: cy + 28 * scale }];
};

const drop = (cx: number, cy: number, scale = 1): Point[] => {
  const top = cubicBezier(
    { x: cx, y: cy - 42 * scale },
    { x: cx - 8 * scale, y: cy - 12 * scale },
    { x: cx - 34 * scale, y: cy + 12 * scale },
    { x: cx - 34 * scale, y: cy + 28 * scale },
    18,
  );
  const bottom = cubicBezier(
    top[top.length - 1],
    { x: cx - 34 * scale, y: cy + 58 * scale },
    { x: cx + 34 * scale, y: cy + 58 * scale },
    { x: cx + 34 * scale, y: cy + 28 * scale },
    22,
  ).slice(1);
  const right = cubicBezier(
    bottom[bottom.length - 1],
    { x: cx + 34 * scale, y: cy + 12 * scale },
    { x: cx + 8 * scale, y: cy - 12 * scale },
    { x: cx, y: cy - 42 * scale },
    18,
  ).slice(1);
  return [...top, ...bottom, ...right];
};

const ink = (
  id: string,
  stage: number,
  points: Point[],
  color: string,
  options: Partial<Pick<InkPath, "fill" | "width" | "opacity" | "endStage" | "endOpacity">> = {},
): InkPath => ({ id, stage, points, color, ...options });

const cue = (
  id: string,
  stage: number,
  x: number,
  y: number,
  text: string,
  options: Partial<Omit<TextCue, "id" | "stage" | "x" | "y" | "text">> = {},
): TextCue => ({ id, stage, x, y, text, ...options });

const nailPaths = (id: string, x: number, y: number, stage: number, scale = 1): InkPath[] => [
  ink(`${id}-cap`, stage, ellipse(x, y, 18 * scale, 7 * scale), "#546E7A", {
    fill: "#90A4AE",
    width: 3,
  }),
  ink(`${id}-shaft`, stage, line({ x, y: y + 5 * scale }, { x, y: y + 76 * scale }), "#546E7A", {
    width: 12 * scale,
  }),
  ink(
    `${id}-tip`,
    stage,
    line({ x: x - 8 * scale, y: y + 73 * scale }, { x, y: y + 96 * scale }, { x: x + 8 * scale, y: y + 73 * scale }, { x: x - 8 * scale, y: y + 73 * scale }),
    "#546E7A",
    { fill: "#78909C", width: 3 },
  ),
  ink(`${id}-shine`, stage, line({ x: x - 3 * scale, y: y + 15 * scale }, { x: x - 3 * scale, y: y + 65 * scale }), "#ECEFF1", {
    width: 3 * scale,
  }),
];

const applePaths = (cx: number, cy: number, radius: number, stage: number, color: string, lineColor: string): InkPath[] => [
  ink(`apple-${cx}`, stage, ellipse(cx, cy, radius, radius * 0.92), lineColor, {
    fill: color,
    width: 6,
  }),
  ink(
    `apple-leaf-${cx}`,
    stage,
    leaf({ x: cx, y: cy - radius * 0.82 }, { x: cx + radius * 0.55, y: cy - radius * 1.2 }, radius * 0.18),
    "#2E7D32",
    { fill: "#6BCB77", width: 4 },
  ),
];

const buildMathRecipe = (
  kind: string,
  params: TeachingWhiteboardParams,
  colors: string[],
  lineColor: string,
): { paths: InkPath[]; cues: TextCue[] } => {
  const [blue, yellow, red, green] = colors;
  const paths: InkPath[] = [];
  const cues: TextCue[] = [];

  if (kind === "shapes") {
    paths.push(
      ink("math-circle", 0, ellipse(270, 300, 118, 118), lineColor, {
        fill: blue,
        width: 8,
      }),
      ink(
        "math-triangle",
        1,
        line({ x: 500, y: 160 }, { x: 650, y: 420 }, { x: 350, y: 420 }, { x: 500, y: 160 }),
        lineColor,
        { fill: yellow, width: 8 },
      ),
      ink("math-square", 2, rectPoints(705, 190, 200, 200), lineColor, {
        fill: red,
        width: 8,
      }),
    );
    cues.push(
      cue("shape-circle-label", 3, 270, 470, "圆形", { color: blue, fontSize: 30 }),
      cue("shape-triangle-label", 3, 500, 470, "三角形", { color: "#C98A00", fontSize: 30 }),
      cue("shape-square-label", 3, 805, 470, "正方形", { color: red, fontSize: 30 }),
    );
    return { paths, cues };
  }

  if (kind === "number-line") {
    const start = toInt(params.start, 1, 0, 10);
    const end = toInt(params.end, 4, 0, 10);
    const xAt = (value: number) => 125 + value * 82;
    paths.push(ink("number-line-base", 0, line({ x: 110, y: 330 }, { x: 955, y: 330 }), lineColor, { width: 7 }));
    for (let value = 0; value <= 10; value += 1) {
      paths.push(
        ink(`number-tick-${value}`, 0, line({ x: xAt(value), y: 312 }, { x: xAt(value), y: 348 }), lineColor, {
          width: 5,
        }),
      );
      cues.push(cue(`number-label-${value}`, 0, xAt(value), 392, String(value), { fontSize: 25 }));
    }
    paths.push(
      ink("number-start-dot", 1, ellipse(xAt(start), 330, 20, 20), blue, { fill: blue, width: 4 }),
      ink("number-end-dot", 1, ellipse(xAt(end), 330, 20, 20), red, { fill: red, width: 4 }),
      ink(
        "number-hop",
        2,
        cubicBezier(
          { x: xAt(start), y: 292 },
          { x: xAt(start) + 70, y: 205 },
          { x: xAt(end) - 70, y: 205 },
          { x: xAt(end), y: 292 },
          36,
        ),
        green,
        { width: 8 },
      ),
      ink("number-result-card", 3, rectPoints(385, 420, 230, 82), lineColor, {
        fill: "#FFFFFF",
        width: 5,
      }),
    );
    cues.push(
      cue("number-hop-label", 2, 500, 188, `从 ${start} 到 ${end}`, { color: green, fontSize: 28 }),
      cue("number-result", 3, 500, 474, `到达 ${end}`, { color: lineColor, fontSize: 32 }),
    );
    return { paths, cues };
  }

  if (kind === "arithmetic" || kind === "comparison") {
    const left = toInt(params.left, 2, 1, 5);
    const requestedRight = toInt(params.right, 3, 1, 5);
    const subtraction = kind === "arithmetic" && params.operation === "subtraction";
    const right = subtraction ? Math.min(requestedRight, left) : requestedRight;
    const leftDots: Point[] = [];
    const rightDots: Point[] = [];
    paths.push(
      ink("math-group-left", 0, rectPoints(120, 165, 300, 260), lineColor, {
        fill: "#EAF4FF",
        width: 5,
      }),
      ink("math-group-right", 0, rectPoints(580, 165, 300, 260), lineColor, {
        fill: "#FFF4E5",
        width: 5,
      }),
    );
    for (let index = 0; index < left; index += 1) {
      const x = 175 + (index % 3) * 95;
      const y = 235 + Math.floor(index / 3) * 95;
      leftDots.push({ x, y });
      paths.push(ink(`math-left-dot-${index}`, 1, ellipse(x, y, 31, 31), blue, { fill: blue, width: 4 }));
    }
    for (let index = 0; index < right; index += 1) {
      const x = 635 + (index % 3) * 95;
      const y = 235 + Math.floor(index / 3) * 95;
      rightDots.push({ x, y });
      paths.push(ink(`math-right-dot-${index}`, 1, ellipse(x, y, 31, 31), red, { fill: red, width: 4 }));
    }
    cues.push(
      cue("math-left-count", 1, 270, 402, `${left} 个`, {
        color: "#1565C0",
        fontSize: 28,
        ...(subtraction ? { endStage: 3 } : {}),
      }),
      cue(
        "math-right-count",
        1,
        730,
        402,
        subtraction ? `拿走 ${right} 个` : `${right} 个`,
        { color: "#C62828", fontSize: 28 },
      ),
    );
    if (kind === "arithmetic") {
      const result = subtraction ? left - right : left + right;
      const symbol = subtraction ? "−" : "+";
      if (subtraction) {
        paths.push(
          ink("math-minus", 2, line({ x: 472, y: 295 }, { x: 528, y: 295 }), lineColor, { width: 12 }),
          ...rightDots.map((point, index) =>
            ink(
              `math-remove-${index}`,
              1,
              line(
                { x: point.x - 27, y: point.y - 27 },
                { x: point.x + 27, y: point.y + 27 },
              ),
              lineColor,
              { width: 7 },
            ),
          ),
        );
      } else {
        paths.push(
          ink("math-plus", 2, line({ x: 472, y: 295 }, { x: 528, y: 295 }), lineColor, { width: 12 }),
          ink("math-plus-vertical", 2, line({ x: 500, y: 267 }, { x: 500, y: 323 }), lineColor, { width: 12 }),
        );
      }
      if (subtraction) {
        for (let index = 0; index < result; index += 1) {
          const point = leftDots[index];
          paths.push(
            ink(`math-remain-ring-${index}`, 2, ellipse(point.x, point.y, 40, 40), "#2E7D32", {
              width: 7,
            }),
          );
        }
        cues.push(
          cue("math-remaining", 3, 270, 148, `还剩 ${result} 个`, {
            color: "#2E7D32",
            fontSize: 32,
          }),
        );
      }
      paths.push(
        ink("math-answer-card", 2, rectPoints(290, 438, 420, 78), lineColor, {
          fill: "#F2F8E9",
          width: 6,
        }),
      );
      cues.push(
        cue("math-answer", 3, 500, 492, `${left} ${symbol} ${right} = ${result}`, {
          color: "#1B5E20",
          fontSize: 46,
        }),
      );
    } else {
      const symbol = left > right ? ">" : left < right ? "<" : "=";
      paths.push(
        ink("math-compare", 2, line({ x: 455, y: 300 }, { x: 545, y: 260 }, { x: 545, y: 340 }, { x: 455, y: 300 }), lineColor, {
          width: 9,
        }),
        ink("math-compare-card", 3, rectPoints(320, 455, 360, 82), lineColor, {
          fill: "#FFF8E1",
          width: 6,
        }),
      );
      cues.push(cue("math-compare-result", 3, 500, 510, `${left} ${symbol} ${right}`, { fontSize: 44 }));
    }
    return { paths, cues };
  }

  const count = toInt(params.count, 5, 1, 10);
  const spacing = count > 6 ? 76 : 112;
  const startX = count > 6 ? 160 : 500 - ((count - 1) * spacing) / 2;
  paths.push(
    ink("counting-baseline", 0, line({ x: 130, y: 420 }, { x: 870, y: 420 }), lineColor, { width: 6 }),
  );
  for (let index = 0; index < count; index += 1) {
    const x = startX + index * spacing;
    const radius = count > 6 ? 29 : 42;
    paths.push(...applePaths(x, 325, radius, 1, index % 2 === 0 ? red : yellow, lineColor));
    cues.push(cue(`counting-number-${index}`, 2, x, 475, String(index + 1), { fontSize: count > 6 ? 22 : 27 }));
  }
  paths.push(
    ink("counting-result-card", 3, rectPoints(375, 105, 250, 88), lineColor, {
      fill: "#FFFFFF",
      width: 6,
    }),
  );
  cues.push(
    cue("counting-result-label", 3, 500, 140, "一共", { fontSize: 23, color: "#6D4C41" }),
    cue("counting-result", 3, 500, 181, `${count} 个`, { fontSize: 38, color: red }),
  );
  return { paths, cues };
};

const buildScienceRecipe = (
  kind: string,
  colors: string[],
  lineColor: string,
): { paths: InkPath[]; cues: TextCue[] } => {
  const [blue, yellow, red, green] = colors;
  const paths: InkPath[] = [];
  const cues: TextCue[] = [];

  if (kind === "water-cycle") {
    paths.push(
      ink("water-sun", 0, ellipse(805, 145, 58, 58), "#C98A00", { fill: yellow, width: 6 }),
      ...Array.from({ length: 8 }, (_, index) => {
        const angle = (index * Math.PI * 2) / 8;
        return ink(
          `water-sun-ray-${index}`,
          0,
          line(
            { x: 805 + Math.cos(angle) * 78, y: 145 + Math.sin(angle) * 78 },
            { x: 805 + Math.cos(angle) * 104, y: 145 + Math.sin(angle) * 104 },
          ),
          "#C98A00",
          { width: 7 },
        );
      }),
      ink(
        "water-surface",
        0,
        cubicBezier({ x: 120, y: 430 }, { x: 300, y: 395 }, { x: 420, y: 465 }, { x: 610, y: 430 }, 30),
        blue,
        { width: 9 },
      ),
      ink("water-evap-left", 1, arrow({ x: 300, y: 390 }, { x: 300, y: 225 }, 22), blue, { width: 7 }),
      ink("water-evap-mid", 1, arrow({ x: 430, y: 400 }, { x: 430, y: 205 }, 22), blue, { width: 7 }),
      ink("water-evap-right", 1, arrow({ x: 560, y: 400 }, { x: 560, y: 225 }, 22), blue, { width: 7 }),
      ink("water-cloud", 2, cloud(450, 175, 0.9), lineColor, { fill: "#FFFFFF", width: 6 }),
      ...Array.from({ length: 5 }, (_, index) => {
        const x = 315 + index * 68;
        return ink(`water-rain-${index}`, 3, drop(x, 315 + (index % 2) * 18, 0.36), blue, {
          fill: blue,
          width: 3,
        });
      }),
    );
    cues.push(
      cue("water-label-evap", 1, 230, 185, "蒸发", { color: blue, fontSize: 27 }),
      cue("water-label-cloud", 2, 450, 82, "凝结成云", { color: lineColor, fontSize: 27 }),
      cue("water-label-rain", 3, 730, 300, "降雨", { color: blue, fontSize: 27 }),
    );
    return { paths, cues };
  }

  if (kind === "plant-growth") {
    paths.push(
      ink("plant-soil", 0, line({ x: 220, y: 455 }, { x: 780, y: 455 }), "#8D6E63", { width: 9 }),
      ink("plant-seed", 0, ellipse(500, 430, 42, 25, 0, Math.PI * 2, 36, -0.25), "#8D6E63", {
        fill: "#A1887F",
        width: 5,
      }),
      ink(
        "plant-stem",
        1,
        cubicBezier({ x: 500, y: 430 }, { x: 482, y: 350 }, { x: 520, y: 280 }, { x: 500, y: 205 }, 32),
        "#2E7D32",
        { width: 11 },
      ),
      ink("plant-leaf-left", 2, leaf({ x: 500, y: 340 }, { x: 350, y: 265 }, 42), "#2E7D32", {
        fill: green,
        width: 5,
      }),
      ink("plant-leaf-right", 2, leaf({ x: 505, y: 295 }, { x: 655, y: 220 }, 42), "#2E7D32", {
        fill: green,
        width: 5,
      }),
      ...Array.from({ length: 6 }, (_, index) => {
        const angle = -Math.PI / 2 + (index * Math.PI * 2) / 6;
        return ink(
          `plant-petal-${index}`,
          3,
          ellipse(500 + Math.cos(angle) * 62, 165 + Math.sin(angle) * 62, 38, 62, 0, Math.PI * 2, 36, angle - Math.PI / 2),
          "#C2185B",
          { fill: index % 2 === 0 ? "#F06292" : "#F8BBD0", width: 4 },
        );
      }),
      ink("plant-flower-center", 3, ellipse(500, 165, 31, 31), "#C98A00", { fill: yellow, width: 5 }),
    );
    cues.push(
      cue("plant-label-seed", 0, 675, 425, "种子", { fontSize: 27 }),
      cue("plant-label-sprout", 1, 675, 315, "发芽", { color: "#2E7D32", fontSize: 27 }),
      cue("plant-label-leaves", 2, 260, 205, "长叶", { color: "#2E7D32", fontSize: 27 }),
      cue("plant-label-flower", 3, 710, 145, "开花", { color: "#C2185B", fontSize: 27 }),
    );
    return { paths, cues };
  }

  if (kind === "day-night") {
    paths.push(
      ink("day-earth", 0, ellipse(500, 315, 128, 128), "#1565C0", { fill: blue, width: 7 }),
      ink("day-land-left", 0, leaf({ x: 430, y: 245 }, { x: 485, y: 300 }, 28), "#2E7D32", {
        fill: green,
        width: 3,
      }),
      ink("day-land-right", 0, leaf({ x: 545, y: 350 }, { x: 590, y: 285 }, 25), "#2E7D32", {
        fill: green,
        width: 3,
      }),
      ink("day-sun", 1, ellipse(795, 155, 55, 55), "#C98A00", { fill: yellow, width: 6 }),
      ...Array.from({ length: 8 }, (_, index) => {
        const angle = (index * Math.PI * 2) / 8;
        return ink(
          `day-ray-${index}`,
          1,
          line(
            { x: 795 + Math.cos(angle) * 74, y: 155 + Math.sin(angle) * 74 },
            { x: 795 + Math.cos(angle) * 98, y: 155 + Math.sin(angle) * 98 },
          ),
          "#C98A00",
          { width: 6 },
        );
      }),
      ink("day-moon", 2, arc(235, 155, 58, Math.PI * 0.35, Math.PI * 1.65, 40), "#5C6BC0", { width: 13 }),
      ink("day-moon-cut", 2, arc(260, 135, 52, Math.PI * 0.42, Math.PI * 1.58, 40), "#FFFFFF", { width: 10 }),
      ink("day-star", 2, star(345, 120, 20), "#C98A00", { fill: yellow, width: 3 }),
      ink(
        "day-rotation",
        3,
        cubicBezier({ x: 350, y: 240 }, { x: 250, y: 420 }, { x: 750, y: 420 }, { x: 650, y: 240 }, 42),
        "#6D4C41",
        { width: 7 },
      ),
    );
    cues.push(
      cue("day-label-sun", 1, 805, 285, "白天", { color: "#C98A00", fontSize: 29 }),
      cue("day-label-moon", 2, 225, 285, "黑夜", { color: "#5C6BC0", fontSize: 29 }),
      cue("day-label-rotation", 3, 500, 505, "地球自转，昼夜交替", { fontSize: 29 }),
    );
    return { paths, cues };
  }

  if (kind === "seasons") {
    paths.push(
      ink("season-trunk", 0, line({ x: 500, y: 450 }, { x: 500, y: 250 }), "#8D6E63", { width: 26 }),
      ink("season-branch-left", 0, line({ x: 500, y: 320 }, { x: 390, y: 240 }), "#8D6E63", { width: 16 }),
      ink("season-branch-right", 0, line({ x: 500, y: 300 }, { x: 610, y: 225 }), "#8D6E63", { width: 16 }),
      ...Array.from({ length: 7 }, (_, index) => {
        const angle = (index * Math.PI * 2) / 7;
        return ink(
          `season-spring-${index}`,
          0,
          ellipse(500 + Math.cos(angle) * 92, 225 + Math.sin(angle) * 70, 18, 18),
          "#C2185B",
          { fill: "#F8BBD0", width: 3 },
        );
      }),
      ink("season-summer-canopy", 1, ellipse(500, 220, 180, 125), "#2E7D32", { fill: green, width: 6 }),
      ink("season-summer-sun", 1, ellipse(790, 140, 45, 45), "#C98A00", { fill: yellow, width: 5 }),
      ...Array.from({ length: 6 }, (_, index) => {
        const angle = (index * Math.PI * 2) / 6;
        return ink(
          `season-autumn-${index}`,
          2,
          leaf(
            { x: 500 + Math.cos(angle) * 120, y: 220 + Math.sin(angle) * 70 },
            { x: 500 + Math.cos(angle) * 175, y: 220 + Math.sin(angle) * 105 },
            18,
          ),
          "#C98A00",
          { fill: index % 2 === 0 ? "#FFB74D" : "#FF8A65", width: 3 },
        );
      }),
      ...Array.from({ length: 6 }, (_, index) => {
        const x = 330 + index * 68;
        return ink(
          `season-snow-${index}`,
          3,
          line({ x: x - 12, y: 455 }, { x: x + 12, y: 455 }, { x, y: 443 }, { x: x - 12, y: 455 }),
          "#64B5F6",
          { width: 5 },
        );
      }),
    );
    cues.push(
      cue("season-label-spring", 0, 195, 160, "春 · 开花", { color: "#C2185B", fontSize: 26 }),
      cue("season-label-summer", 1, 805, 270, "夏 · 茂盛", { color: "#2E7D32", fontSize: 26 }),
      cue("season-label-autumn", 2, 195, 350, "秋 · 叶黄", { color: "#C98A00", fontSize: 26 }),
      cue("season-label-winter", 3, 805, 430, "冬 · 积雪", { color: "#1976D2", fontSize: 26 }),
    );
    return { paths, cues };
  }

  if (kind === "rainbow") {
    paths.push(
      ink("rainbow-beam", 0, arrow({ x: 130, y: 250 }, { x: 420, y: 250 }, 24), yellow, { width: 12 }),
      ink(
        "rainbow-prism",
        1,
        line({ x: 450, y: 135 }, { x: 590, y: 365 }, { x: 330, y: 365 }, { x: 450, y: 135 }),
        lineColor,
        { fill: "#E1F5FE", width: 7 },
      ),
      ...Array.from({ length: 7 }, (_, index) => {
        const rainbowColors = ["#F44336", "#FF9800", "#FFEB3B", "#4CAF50", "#2196F3", "#3F51B5", "#9C27B0"];
        return ink(
          `rainbow-ray-${index}`,
          2,
          arrow(
            { x: 565, y: 245 + index * 5 },
            { x: 805, y: 150 + index * 38 },
            16,
          ),
          rainbowColors[index],
          { width: 7 },
        );
      }),
      ...Array.from({ length: 4 }, (_, index) => {
        return ink(
          `rainbow-arc-${index}`,
          3,
          arc(500, 510, 340 - index * 42, Math.PI, Math.PI * 2, 50),
          colors[index],
          { width: 18, opacity: 0.78 },
        );
      }),
    );
    cues.push(
      cue("rainbow-label-light", 0, 205, 195, "阳光", { color: "#C98A00", fontSize: 28 }),
      cue("rainbow-label-prism", 1, 455, 420, "水珠 / 棱镜", { fontSize: 27 }),
      cue("rainbow-label-colors", 2, 805, 455, "分成多种颜色", { fontSize: 26 }),
      cue("rainbow-label-result", 3, 500, 120, "彩虹", { fontSize: 31 }),
    );
    return { paths, cues };
  }

  if (kind === "magnet") {
    paths.push(
      ink(
        "magnet-u",
        0,
        line({ x: 260, y: 150 }, { x: 260, y: 320 }, { x: 330, y: 395 }, { x: 400, y: 320 }, { x: 400, y: 150 }),
        lineColor,
        { width: 40 },
      ),
      ink("magnet-north", 0, line({ x: 260, y: 150 }, { x: 260, y: 235 }), red, { width: 40 }),
      ink("magnet-south", 0, line({ x: 400, y: 150 }, { x: 400, y: 235 }), blue, { width: 40 }),
      ...nailPaths("magnet-nail-left", 292, 205, 1, 1.05).map((shape) => ({ ...shape, opacity: 0.5 })),
      ...nailPaths("magnet-nail-right", 368, 205, 1, 1.05).map((shape) => ({ ...shape, opacity: 0.5 })),
      ...nailPaths("magnet-nail-approach", 585, 205, 1, 1.5),
      ink("magnet-nail-focus", 1, ellipse(585, 252, 46, 96), "#2E7D32", {
        width: 7,
        opacity: 0.9,
      }),
      ink("magnet-attract-arrow", 1, arrow({ x: 525, y: 252 }, { x: 438, y: 252 }, 18), "#2E7D32", {
        width: 7,
      }),
      ink("magnet-field", 2, arc(330, 350, 245, Math.PI * 1.1, Math.PI * 1.9, 40), "#90A4AE", {
        width: 4,
        opacity: 0.3,
      }),
      ink("magnet-wood-block", 2, rectPoints(705, 302, 160, 96), "#8D6E63", {
        fill: "#D7A86E",
        width: 6,
      }),
      ink("magnet-wood-grain-top", 2, cubicBezier({ x: 728, y: 330 }, { x: 770, y: 316 }, { x: 820, y: 342 }, { x: 844, y: 328 }, 20), "#A1887F", {
        width: 4,
      }),
      ink("magnet-wood-grain-bottom", 2, cubicBezier({ x: 728, y: 370 }, { x: 775, y: 354 }, { x: 818, y: 382 }, { x: 844, y: 366 }, 20), "#A1887F", {
        width: 4,
      }),
      ink("magnet-result-card", 2, rectPoints(165, 438, 670, 72), lineColor, {
        fill: "#F2F8E9",
        width: 6,
      }),
    );
    cues.push(
      cue("magnet-label-n", 0, 260, 120, "N", { color: "#C62828", fontSize: 28 }),
      cue("magnet-label-s", 0, 400, 120, "S", { color: "#1565C0", fontSize: 28 }),
      cue("magnet-label-nail-left", 1, 145, 265, "铁钉", { color: "#546E7A", fontSize: 24, background: "#FFFDF8" }),
      cue("magnet-label-nail-approach", 1, 585, 372, "铁钉", { color: "#546E7A", fontSize: 24, background: "#FFFDF8" }),
      cue("magnet-label-wood", 2, 785, 424, "木块", { color: "#6D4C41", fontSize: 25 }),
      cue("magnet-label-field", 2, 735, 182, "看不见的磁场", { color: "#607D8B", fontSize: 25 }),
      cue("magnet-result-nail", 3, 365, 483, "铁钉：吸住", { color: "#1B5E20", fontSize: 29 }),
      cue("magnet-result-wood", 3, 650, 483, "木块：吸不住", { color: "#546E7A", fontSize: 29 }),
    );
    return { paths, cues };
  }

  if (kind === "states") {
    paths.push(
      ink("state-ice", 0, rectPoints(250, 230, 190, 190), "#1976D2", { fill: "#BBDEFB", width: 7 }),
      ink("state-ice-shine", 0, line({ x: 285, y: 270 }, { x: 330, y: 250 }, { x: 370, y: 285 }), "#FFFFFF", {
        width: 8,
      }),
      ...Array.from({ length: 3 }, (_, index) => {
        return ink(
          `state-heat-${index}`,
          1,
          cubicBezier(
            { x: 520 + index * 70, y: 390 },
            { x: 495 + index * 70, y: 340 },
            { x: 550 + index * 70, y: 300 },
            { x: 525 + index * 70, y: 235 },
            26,
          ),
          red,
          { width: 7 },
        );
      }),
      ink("state-water", 2, drop(500, 200, 1.25), "#1976D2", { fill: blue, width: 6 }),
      ...Array.from({ length: 3 }, (_, index) => {
        return ink(
          `state-steam-${index}`,
          3,
          cubicBezier(
            { x: 360 + index * 140, y: 430 },
            { x: 320 + index * 140, y: 365 },
            { x: 410 + index * 140, y: 320 },
            { x: 370 + index * 140, y: 245 },
            30,
          ),
          "#90A4AE",
          { width: 6,
            opacity: 0.75 },
        );
      }),
    );
    cues.push(
      cue("state-label-ice", 0, 345, 470, "冰", { color: "#1976D2", fontSize: 31 }),
      cue("state-label-heat", 1, 730, 180, "加热", { color: red, fontSize: 29 }),
      cue("state-label-water", 2, 500, 365, "水", { color: "#1976D2", fontSize: 31 }),
      cue("state-label-steam", 3, 500, 135, "水蒸气", { color: "#607D8B", fontSize: 29 }),
    );
    return { paths, cues };
  }

  paths.push(
    ink("process-box-1", 0, rectPoints(120, 205, 210, 170), lineColor, { fill: "#EAF4FF", width: 5 }),
    ink("process-box-2", 0, rectPoints(395, 205, 210, 170), lineColor, { fill: "#FFF8E1", width: 5 }),
    ink("process-box-3", 0, rectPoints(670, 205, 210, 170), lineColor, { fill: "#F2F8E9", width: 5 }),
    ink("process-arrow-1", 1, arrow({ x: 335, y: 290 }, { x: 385, y: 290 }, 16), lineColor, { width: 5 }),
    ink("process-arrow-2", 1, arrow({ x: 610, y: 290 }, { x: 660, y: 290 }, 16), lineColor, { width: 5 }),
    ink("process-icon-1", 2, ellipse(225, 280, 42, 42), blue, { fill: blue, width: 4 }),
    ink("process-icon-2", 2, star(500, 280, 48), "#C98A00", { fill: yellow, width: 4 }),
    ink("process-icon-3", 2, leaf({ x: 730, y: 320 }, { x: 805, y: 240 }, 30), "#2E7D32", {
      fill: green,
      width: 4,
    }),
    ink("process-check", 3, line({ x: 455, y: 455 }, { x: 490, y: 490 }, { x: 550, y: 420 }), "#2E7D32", {
      width: 12,
    }),
  );
  cues.push(
    cue("process-label-1", 2, 225, 415, "观察", { fontSize: 27 }),
    cue("process-label-2", 2, 500, 415, "实验", { fontSize: 27 }),
    cue("process-label-3", 2, 775, 415, "发现", { fontSize: 27 }),
    cue("process-label-result", 3, 500, 140, "一步一步找答案", { fontSize: 30 }),
  );
  return { paths, cues };
};

const inferKind = (domain: "math" | "science", text: string): string => {
  if (domain === "math") {
    if (/(形状|圆形|三角|方形|图形|长方|正方|梯形|菱形)/.test(text)) return "shapes";
    if (/(数轴|排序|顺序|相邻|倒数|规律|从.*到)/.test(text)) return "number-line";
    if (
      /(加法|减法|一共|还剩|分成|加上|减去)/.test(text) ||
      /(?:\d+|[零一二两三四五六七八九十]+)\s*(?:\+|＋|加|减)\s*(?:\d+|[零一二两三四五六七八九十]+)/.test(
        text,
      )
    ) {
      return "arithmetic";
    }
    if (/(比大小|多少|比较|大于|小于)/.test(text)) return "comparison";
    return "counting";
  }
  if (/(水循环|蒸发|凝结|降雨|下雨|云|水汽)/.test(text)) return "water-cycle";
  if (/(植物|种子|发芽|开花|生长|树|草|叶子|蔬菜)/.test(text)) return "plant-growth";
  if (/(昼夜|白天|黑夜|地球|太阳|月亮|自转)/.test(text)) return "day-night";
  if (/(四季|季节|春夏秋冬|天气)/.test(text)) return "seasons";
  if (/(彩虹|七色|折射|分光|水珠|棱镜)/.test(text)) return "rainbow";
  if (/(磁铁|磁场|吸铁|钉子)/.test(text)) return "magnet";
  if (/(三态|冰|水蒸气|融化|凝固|加热|水的变化)/.test(text)) return "states";
  return "process";
};

const pathData = (points: Point[]): string =>
  points
    .map(
      (point, index) =>
        `${index === 0 ? "M" : "L"}${point.x.toFixed(2)},${point.y.toFixed(2)}`,
    )
    .join(" ");

const pointAt = (points: Point[], progress: number): Point => {
  const lengths = points.slice(1).map((point, index) => {
    const previous = points[index];
    return Math.hypot(point.x - previous.x, point.y - previous.y);
  });
  const total = lengths.reduce((sum, length) => sum + length, 0);
  let remaining = total * progress;
  for (let index = 0; index < lengths.length; index += 1) {
    if (remaining <= lengths[index]) {
      const ratio = lengths[index] === 0 ? 0 : remaining / lengths[index];
      return {
        x: points[index].x + (points[index + 1].x - points[index].x) * ratio,
        y: points[index].y + (points[index + 1].y - points[index].y) * ratio,
      };
    }
    remaining -= lengths[index];
  }
  return points[points.length - 1];
};

const tangentAt = (points: Point[], progress: number): Point => {
  const before = pointAt(points, Math.max(0, progress - 0.002));
  const after = pointAt(points, Math.min(1, progress + 0.002));
  return { x: after.x - before.x, y: after.y - before.y };
};

const MarkerTip: React.FC<{ point: Point; rotation: number; compact: boolean }> = ({ point, rotation, compact }) => (
  <g transform={`translate(${point.x} ${point.y}) rotate(${rotation})`}>
    {compact ? (
      <>
        <circle r="10" fill="#FFFFFF" stroke="#4DABF7" strokeWidth="4" />
        <circle r="3" fill="#4DABF7" />
      </>
    ) : (
      <>
        <rect x="-11" y="-66" width="22" height="52" rx="5" fill="#FFD43B" stroke="#8D6E63" strokeWidth="3" />
        <rect x="-11" y="-66" width="22" height="14" rx="4" fill="#FF8A80" stroke="#8D6E63" strokeWidth="3" />
        <path d="M-7 -14 L0 0 L7 -14 Z" fill="#3B3228" />
        <path d="M-5 -46 H5" stroke="#FFFFFF" strokeWidth="3" strokeLinecap="round" opacity="0.7" />
      </>
    )}
  </g>
);

export const TeachingWhiteboardScene: React.FC<AnimatedSceneProps> = ({ data, width, height }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const templateId = data.animationTemplate?.id;
  const domain: "math" | "science" =
    templateId === "science.whiteboard-process" ? "science" : "math";
  const params = (data.animationTemplate?.params || {}) as TeachingWhiteboardParams;
  const authoredSubject = toText(params.subject, toText(data.title, domain === "math" ? "数学小知识" : "科学小发现"))
    .replace(/（[^）]*）/g, "")
    .slice(0, 18);
  const inferredKind = inferKind(domain, `${authoredSubject} ${data.narration || ""}`);
  const kind = toText(params.kind, inferredKind);
  const fallbackSteps = DEFAULT_STEPS[domain];
  const steps =
    Array.isArray(params.steps) && params.steps.length >= 4
      ? params.steps.slice(0, 4).map((step) => toText(step)).filter(Boolean)
      : fallbackSteps;
  const safeSteps = steps.length === 4 ? steps : fallbackSteps;
  const authoredColors = Array.isArray(params.colors) ? params.colors : [];
  const safeColors = DEFAULT_COLORS.map((fallback, index) => {
    const color = authoredColors[index];
    return typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color : fallback;
  });
  const lineColor = /^#[0-9a-f]{6}$/i.test(toText(params.lineColor))
    ? toText(params.lineColor)
    : "#3B3228";
  const paper = /^#[0-9a-f]{6}$/i.test(toText(params.paper))
    ? toText(params.paper)
    : "#F7F1E3";
  const operation =
    params.operation === "subtraction" ||
    (params.operation !== "addition" &&
      /(减法|减去|还剩|\d+\s*-\s*\d+|[零一二两三四五六七八九十]+\s*减\s*[零一二两三四五六七八九十]+)/.test(
        `${authoredSubject} ${data.narration || ""}`,
      ))
      ? "subtraction"
      : "addition";
  const arithmeticLeft = toInt(params.left, 2, 1, 5);
  const arithmeticRight = toInt(params.right, 3, 1, 5);
  const right = operation === "subtraction" ? Math.min(arithmeticRight, arithmeticLeft) : arithmeticRight;
  const subject =
    domain === "math" && kind === "arithmetic"
      ? `${arithmeticLeft}${operation === "subtraction" ? "减" : "加"}${right}`
      : authoredSubject;
  const recipe =
    domain === "math"
      ? buildMathRecipe(kind, { ...params, operation }, safeColors, lineColor)
      : buildScienceRecipe(kind, safeColors, lineColor);
  const stageTimings =
    domain === "math" && (kind === "arithmetic" || kind === "comparison")
      ? ARITHMETIC_STAGE_TIMINGS
      : STAGE_TIMINGS;
  const durationFrames = data.durationFrames || 660;
  const holdFrames = Math.max(18, Math.round(fps * 0.6));
  const drawFrames = Math.max(1, durationFrames - holdFrames);
  const drawProgress = Math.min(1, frame / drawFrames);
  const timelineStageIndex = stageTimings.findIndex((timing) => drawProgress < timing.end);
  const activeStage = timelineStageIndex >= 0 ? timelineStageIndex : 3;
  const boardScale = Math.min(width / 1120, (height - 150) / 620, 0.94);
  const boardX = (width - BOARD_WIDTH * boardScale) / 2;
  const boardY = 76;
  const entrance = interpolate(frame, [0, 15], [0, 1], { extrapolateRight: "clamp" });
  const floatOffset = Math.sin((frame / fps) * Math.PI * 1.2) * 2;

  const renderedShapes = recipe.paths.flatMap((shape) => {
    const siblings = recipe.paths.filter((candidate) => candidate.stage === shape.stage);
    const index = siblings.findIndex((candidate) => candidate.id === shape.id);
    const timing = stageTimings[shape.stage];
    const stageStart = timing.start * drawFrames;
    const stageDuration = (timing.end - timing.start) * drawFrames;
    const siblingDuration = stageDuration / Math.max(1, siblings.length);
    const start = stageStart + index * siblingDuration;
    const end = start + siblingDuration * 0.92;
    const progress = interpolate(frame, [start, end], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    return [{ shape, progress }];
  });

  const activeStageShapes = renderedShapes.filter(
    ({ shape, progress }) => shape.stage === activeStage && progress > 0.02,
  );
  const activePen = renderedShapes.find(
    ({ shape, progress }) => shape.stage === activeStage && progress > 0.02 && progress < 0.98,
  );
  const penShape = activePen || activeStageShapes[activeStageShapes.length - 1];
  const penProgress = penShape?.progress || 0;
  const penPoint = penShape ? pointAt(penShape.shape.points, penProgress) : null;
  const penTangent = penShape
    ? tangentAt(penShape.shape.points, penProgress)
    : { x: 1, y: 0 };
  const penRotation = Math.atan2(penTangent.y, penTangent.x) * (180 / Math.PI) - 35;
  const markerOpacity = interpolate(frame, [drawFrames, durationFrames], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const finalProgress = interpolate(
    frame,
    [durationFrames * 0.88, durationFrames * 0.97],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );

  return (
    <AbsoluteFill
      style={{
        backgroundColor: paper,
        color: "#3B3228",
        fontFamily: FONT_FAMILY,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          position: "absolute",
          top: 22,
          left: 0,
          right: 0,
          textAlign: "center",
          fontSize: Math.max(22, width * 0.025),
          fontWeight: 900,
          letterSpacing: "0.04em",
          opacity: entrance,
        }}
      >
        {domain === "math" ? "数学小课堂" : "科学探索课"} · {subject}
      </div>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        style={{ position: "absolute", inset: 0 }}
      >
        <defs>
          <filter id="teaching-board-shadow" x="-20%" y="-20%" width="140%" height="150%">
            <feDropShadow dx="0" dy="10" stdDeviation="12" floodColor="#5B4636" floodOpacity="0.16" />
          </filter>
          <pattern id="teaching-board-dots" width="28" height="28" patternUnits="userSpaceOnUse">
            <circle cx="3" cy="3" r="1.2" fill="#D8CFC0" opacity="0.55" />
          </pattern>
        </defs>
        <rect
          x={boardX - 22}
          y={boardY - 18}
          width={BOARD_WIDTH * boardScale + 44}
          height={BOARD_HEIGHT * boardScale + 36}
          rx="28"
          fill="#FFFDF8"
          stroke="#E4D7C5"
          strokeWidth="3"
          filter="url(#teaching-board-shadow)"
          opacity={entrance}
        />
        <g transform={`translate(${boardX} ${boardY + floatOffset}) scale(${boardScale})`} opacity={entrance}>
          <rect width={BOARD_WIDTH} height={BOARD_HEIGHT} rx="20" fill="#FFFDF8" />
          <rect width={BOARD_WIDTH} height={BOARD_HEIGHT} rx="20" fill="url(#teaching-board-dots)" />
          <text x="42" y="48" fill="#6D4C41" fontSize="22" fontWeight="900">
            第 {activeStage + 1} 步 · {safeSteps[activeStage]}
          </text>
          <g transform="translate(650 32)">
            {safeSteps.map((step, index) => {
              const completed = index < activeStage || frame >= drawFrames;
              const current = index === activeStage && frame < drawFrames;
              const cx = index * 84 + 18;
              return (
                <g key={`${index}-${step}`}>
                  <circle
                    cx={cx}
                    cy="0"
                    r="17"
                    fill={completed ? "#6BCB77" : current ? data.accentColor : "#E7DED1"}
                    stroke={current ? data.accentColor : "#D2C5B4"}
                    strokeWidth={current ? 4 : 2}
                  />
                  <text
                    x={cx}
                    y="6"
                    textAnchor="middle"
                    fill={completed || current ? "#FFFFFF" : "#8D7D6D"}
                    fontSize="17"
                    fontWeight="900"
                  >
                    {completed ? "✓" : index + 1}
                  </text>
                </g>
              );
            })}
          </g>
          {renderedShapes.map(({ shape, progress }) => {
            const fillOpacity = shape.fill
              ? interpolate(progress, [0.7, 1], [0, 1], {
                  extrapolateLeft: "clamp",
                  extrapolateRight: "clamp",
                })
              : 0;
            return (
              <path
                key={shape.id}
                d={pathData(shape.points)}
                pathLength="1"
                fill={shape.fill || "none"}
                fillOpacity={shape.fill ? fillOpacity * (shape.opacity || 1) : 0}
                stroke={shape.color}
                strokeWidth={shape.width || 7}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray="1"
                strokeDashoffset={1 - progress}
                opacity={shape.opacity || 1}
              />
            );
          })}
          {recipe.cues.map((item) => {
            const timing = stageTimings[item.stage];
            const start = timing.start * drawFrames + 18;
            const reveal = interpolate(frame, [start, start + 12], [0, 1], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
            });
            const endTiming = item.endStage === undefined ? null : stageTimings[item.endStage];
            const end = endTiming ? endTiming.start * drawFrames + 18 : null;
            const fade = end === null
              ? 1
              : interpolate(frame, [end, end + 12], [1, 0], {
                  extrapolateLeft: "clamp",
                  extrapolateRight: "clamp",
                });
            const cueOpacity = reveal * fade;
            const fontSize = item.fontSize || 27;
            const labelWidth = item.text.length * fontSize + 24;
            return (
              <React.Fragment key={item.id}>
                {item.background && (
                  <rect
                    x={item.x - labelWidth / 2}
                    y={item.y - fontSize * 0.88}
                    width={labelWidth}
                    height={fontSize + 16}
                    rx="12"
                    fill={item.background}
                    opacity={cueOpacity}
                    transform={`translate(0 ${(1 - reveal) * 10})`}
                  />
                )}
                <text
                  x={item.x}
                  y={item.y}
                  textAnchor={item.anchor || "middle"}
                  fill={item.color || lineColor}
                  fontSize={fontSize}
                  fontWeight="900"
                  opacity={cueOpacity}
                  transform={`translate(0 ${(1 - reveal) * 10})`}
                >
                  {item.text}
                </text>
              </React.Fragment>
            );
          })}
          {penPoint && activeStage < 3 && frame < drawFrames && (
            <g opacity={markerOpacity}>
              <MarkerTip point={penPoint} rotation={penRotation} compact={domain === "science"} />
            </g>
          )}
          <g opacity={finalProgress} transform={`translate(900 485) scale(${0.8 + finalProgress * 0.2})`}>
            <circle cx="0" cy="0" r="30" fill="#6BCB77" stroke="#2E7D32" strokeWidth="4" />
            <path d="M-14 0 L-3 11 L16 -12" fill="none" stroke="#FFFFFF" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
          </g>
          {[0, 1, 2].map((index) => {
            const twinkle = 0.3 + Math.abs(Math.sin((frame + index * 19) / 17)) * 0.7;
            return (
              <path
                key={`ambient-${index}`}
                d={pathData(star(90 + index * 410, 105 + (index % 2) * 355, 12 + index * 2))}
                fill="#FFD43B"
                opacity={twinkle * 0.6}
              />
            );
          })}
        </g>
      </svg>
      <WhiteboardSubtitles data={data} durationFrames={durationFrames} bottom={24} />
    </AbsoluteFill>
  );
};
