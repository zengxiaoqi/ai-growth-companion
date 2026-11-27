import React from "react";
import {
  AbsoluteFill,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { FONT_FAMILY } from "../../../theme/fonts";
import type { TeachingSlide } from "../../../data/topic-video";
import { WhiteboardSubtitles } from "../language/WhiteboardStoryScene";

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
};

type ArtWhiteboardParams = {
  subject?: string;
  drawingKind?: string;
  steps?: string[];
  colors?: string[];
  lineColor?: string;
  paper?: string;
  focus?: "center" | "petals" | "stem" | "leaves";
  focusStage?: number;
  showGrowth?: boolean;
  showSeed?: boolean;
};

const DEFAULT_STEPS = [
  "观察主题的样子",
  "用简单的线条画轮廓",
  "添上主要的细节",
  "涂上喜欢的颜色",
];

const DEFAULT_COLORS = ["#FF6B6B", "#4DABF7", "#FFD43B", "#6BCB77"];
const DRAWING_STEPS: Record<string, string[]> = {
  rainbow: ["画一条大弧线", "从外到内添上弧线", "给彩虹涂上颜色", "添上两朵白云"],
  flower: ["画一条长长的花茎", "添上两片叶子", "画一圈花瓣", "点出圆圆的花心"],
  house: ["画一个方方的房子", "添上三角形的屋顶", "画门和窗户", "种下门前的小树"],
  tree: ["画粗粗的树干", "添上向两边伸展的树枝", "画一团树冠", "挂上红红的苹果"],
  fish: ["画一个椭圆的身体", "添上三角形的尾巴", "画上鱼鳍和鳞片", "点出眼睛和气泡"],
  cat: ["画一个圆圆的脑袋", "添上两只尖耳朵", "画眼睛、鼻子和嘴巴", "添上胡须"],
  sun: ["画一个圆圆的太阳", "向四周添上光芒", "画出开心的表情", "给太阳涂上颜色"],
  butterfly: ["画细细的身体", "画两对大翅膀", "给翅膀点上花纹", "添上触角"],
};
const BOARD_WIDTH = 1000;
const BOARD_HEIGHT = 560;
const FULL_DEMO_STAGE_TIMINGS = [
  { start: 0, end: 0.18 },
  { start: 0.16, end: 0.4 },
  { start: 0.38, end: 0.65 },
  { start: 0.62, end: 0.76 },
];

const toText = (value: unknown, fallback = ""): string =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;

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
    36,
  );
  const lower = cubicBezier(
    tip,
    at(0.68, -width * 0.72),
    at(0.22, -width),
    base,
    36,
  ).slice(1);
  return [...upper, ...lower];
};

const arc = (
  cx: number,
  cy: number,
  radius: number,
  start: number,
  end: number,
  segments = 48,
): Point[] => ellipse(cx, cy, radius, radius, start, end, segments);

const ink = (
  id: string,
  stage: number,
  points: Point[],
  color: string,
  options: Partial<Pick<InkPath, "fill" | "width" | "opacity">> = {},
): InkPath => ({ id, stage, points, color, ...options });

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

const cloud = (cx: number, cy: number, scale = 1): Point[] => {
  const points = arc(
    cx - 48 * scale,
    cy + 12 * scale,
    35 * scale,
    Math.PI,
    Math.PI * 2,
    18,
  );
  points.push(
    ...arc(
      cx - 8 * scale,
      cy - 10 * scale,
      48 * scale,
      Math.PI,
      Math.PI * 2,
      18,
    ).slice(1),
  );
  points.push(
    ...arc(
      cx + 42 * scale,
      cy + 4 * scale,
      38 * scale,
      Math.PI,
      Math.PI * 2,
      18,
    ).slice(1),
  );
  points.push(
    ...line(
      { x: cx + 80 * scale, y: cy + 24 * scale },
      { x: cx - 83 * scale, y: cy + 24 * scale },
    ).slice(1),
  );
  return points;
};

const buildRecipe = (
  kind: string,
  colors: string[],
  lineColor: string,
): InkPath[] => {
  const [red, blue, yellow, green] = colors;

  if (kind === "rainbow") {
    const radii = [360, 305, 250, 195];
    const outlines = radii.map((radius, index) =>
      ink(
        `rainbow-outline-${index}`,
        1,
        arc(500, 510, radius, Math.PI, Math.PI * 2),
        lineColor,
        { width: 7 },
      ),
    );
    const colorStrokes = radii.map((radius, index) =>
      ink(
        `rainbow-color-${index}`,
        2,
        arc(500, 510, radius, Math.PI, Math.PI * 2),
        colors[index],
        {
          width: 25,
          opacity: 0.72,
        },
      ),
    );
    return [
      ink("cloud-left", 0, cloud(205, 420, 0.8), lineColor, {
        fill: "#FFFFFF",
        width: 6,
      }),
      ink("cloud-right", 0, cloud(795, 420, 0.8), lineColor, {
        fill: "#FFFFFF",
        width: 6,
      }),
      ...outlines,
      ...colorStrokes,
      ink("sparkle-left", 3, star(155, 170, 24), yellow, {
        fill: yellow,
        width: 4,
      }),
      ink("sparkle-right", 3, star(845, 170, 24), yellow, {
        fill: yellow,
        width: 4,
      }),
    ];
  }

  if (kind === "flower") {
    const flowerCenter = { x: 500, y: 265 };
    const petals = Array.from({ length: 6 }, (_, index) => {
      const angle = -Math.PI / 2 + (index * Math.PI * 2) / 6;
      return {
        cx: flowerCenter.x + Math.cos(angle) * 96,
        cy: flowerCenter.y + Math.sin(angle) * 96,
        rotation: angle - Math.PI / 2,
      };
    });
    return [
      ink(
        "stem",
        0,
        cubicBezier(
          { x: 486, y: 510 },
          { x: 526, y: 430 },
          { x: 462, y: 370 },
          { x: 500, y: 315 },
        ),
        green,
        { width: 12 },
      ),
      ink(
        "leaf-left",
        1,
        leaf({ x: 492, y: 410 }, { x: 350, y: 450 }, 44),
        lineColor,
        { fill: green, width: 6 },
      ),
      ink(
        "leaf-right",
        1,
        leaf({ x: 508, y: 410 }, { x: 650, y: 450 }, 44),
        lineColor,
        { fill: green, width: 6 },
      ),
      ...petals.map(({ cx, cy, rotation }, index) =>
        ink(
          `petal-${index}`,
          2,
          ellipse(cx, cy, 48, 82, 0, Math.PI * 2, 48, rotation),
          lineColor,
          {
            fill: colors[index % colors.length],
            width: 6,
          },
        ),
      ),
      ink(
        "flower-center",
        3,
        ellipse(flowerCenter.x, flowerCenter.y, 58, 58),
        lineColor,
        {
          fill: yellow,
          width: 7,
        },
      ),
    ];
  }

  if (kind === "house") {
    return [
      ink(
        "house-body",
        0,
        line(
          { x: 270, y: 280 },
          { x: 730, y: 280 },
          { x: 730, y: 510 },
          { x: 270, y: 510 },
          { x: 270, y: 280 },
        ),
        lineColor,
        { fill: "#FFF4D6", width: 8 },
      ),
      ink(
        "roof",
        1,
        line({ x: 220, y: 285 }, { x: 500, y: 105 }, { x: 780, y: 285 }),
        red,
        { width: 14 },
      ),
      ink(
        "door",
        2,
        line(
          { x: 455, y: 510 },
          { x: 455, y: 365 },
          { x: 545, y: 365 },
          { x: 545, y: 510 },
        ),
        lineColor,
        { fill: blue, width: 7 },
      ),
      ink(
        "window-left",
        2,
        line(
          { x: 305, y: 330 },
          { x: 390, y: 330 },
          { x: 390, y: 415 },
          { x: 305, y: 415 },
          { x: 305, y: 330 },
        ),
        lineColor,
        { fill: "#CDEBFF", width: 6 },
      ),
      ink(
        "window-right",
        2,
        line(
          { x: 610, y: 330 },
          { x: 695, y: 330 },
          { x: 695, y: 415 },
          { x: 610, y: 415 },
          { x: 610, y: 330 },
        ),
        lineColor,
        { fill: "#CDEBFF", width: 6 },
      ),
      ink(
        "tree-trunk",
        3,
        line({ x: 815, y: 510 }, { x: 815, y: 395 }),
        lineColor,
        { width: 12 },
      ),
      ink("tree-crown", 3, ellipse(815, 350, 75, 85), lineColor, {
        fill: green,
        width: 7,
      }),
    ];
  }

  if (kind === "tree") {
    return [
      ink(
        "trunk",
        0,
        line(
          { x: 455, y: 510 },
          { x: 475, y: 350 },
          { x: 465, y: 220 },
          { x: 525, y: 220 },
          { x: 515, y: 350 },
          { x: 545, y: 510 },
        ),
        lineColor,
        { fill: "#B97745", width: 7 },
      ),
      ink(
        "branch-left",
        1,
        line({ x: 490, y: 330 }, { x: 390, y: 240 }),
        lineColor,
        { width: 12 },
      ),
      ink(
        "branch-right",
        1,
        line({ x: 510, y: 330 }, { x: 610, y: 240 }),
        lineColor,
        { width: 12 },
      ),
      ink("crown-left", 2, ellipse(405, 235, 125, 105), lineColor, {
        fill: green,
        width: 7,
      }),
      ink("crown-right", 2, ellipse(595, 235, 125, 105), lineColor, {
        fill: green,
        width: 7,
      }),
      ink("crown-top", 2, ellipse(500, 160, 130, 100), lineColor, {
        fill: green,
        width: 7,
      }),
      ...[
        [420, 210],
        [555, 185],
        [610, 285],
        [470, 290],
      ].map(([cx, cy], index) =>
        ink(`apple-${index}`, 3, ellipse(cx, cy, 25, 27), lineColor, {
          fill: red,
          width: 5,
        }),
      ),
    ];
  }

  if (kind === "fish") {
    return [
      ink("fish-body", 0, ellipse(480, 300, 230, 135), lineColor, {
        fill: blue,
        width: 8,
      }),
      ink(
        "fish-tail",
        1,
        line(
          { x: 690, y: 300 },
          { x: 865, y: 185 },
          { x: 835, y: 300 },
          { x: 865, y: 415 },
          { x: 690, y: 300 },
        ),
        lineColor,
        { fill: yellow, width: 7 },
      ),
      ink(
        "top-fin",
        2,
        line({ x: 430, y: 180 }, { x: 520, y: 95 }, { x: 565, y: 180 }),
        lineColor,
        { fill: yellow, width: 6 },
      ),
      ink(
        "bottom-fin",
        2,
        line({ x: 430, y: 420 }, { x: 520, y: 495 }, { x: 565, y: 420 }),
        lineColor,
        { fill: yellow, width: 6 },
      ),
      ink("fish-eye", 3, ellipse(345, 270, 24, 24), lineColor, {
        fill: "#FFFFFF",
        width: 5,
      }),
      ink("fish-pupil", 3, ellipse(350, 270, 9, 9), lineColor, {
        fill: lineColor,
      }),
      ink("fish-smile", 3, arc(355, 315, 55, 0.25, 1.25, 18), lineColor, {
        width: 5,
      }),
      ...[0, 1, 2].map((index) =>
        ink(
          `bubble-${index}`,
          3,
          ellipse(
            215 - index * 55,
            210 - index * 45,
            16 + index * 4,
            16 + index * 4,
          ),
          blue,
          { width: 4 },
        ),
      ),
    ];
  }

  if (kind === "cat") {
    return [
      ink("cat-head", 0, ellipse(500, 300, 190, 175), lineColor, {
        fill: "#F6C97F",
        width: 8,
      }),
      ink(
        "ear-left",
        1,
        line({ x: 345, y: 205 }, { x: 320, y: 65 }, { x: 450, y: 145 }),
        lineColor,
        { fill: "#F6C97F", width: 8 },
      ),
      ink(
        "ear-right",
        1,
        line({ x: 655, y: 205 }, { x: 680, y: 65 }, { x: 550, y: 145 }),
        lineColor,
        { fill: "#F6C97F", width: 8 },
      ),
      ink("eye-left", 2, ellipse(425, 280, 18, 26), lineColor, {
        fill: lineColor,
      }),
      ink("eye-right", 2, ellipse(575, 280, 18, 26), lineColor, {
        fill: lineColor,
      }),
      ink(
        "nose",
        2,
        line(
          { x: 485, y: 330 },
          { x: 515, y: 330 },
          { x: 500, y: 350 },
          { x: 485, y: 330 },
        ),
        red,
        { fill: red, width: 4 },
      ),
      ink(
        "mouth",
        2,
        line({ x: 500, y: 350 }, { x: 475, y: 375 }, { x: 450, y: 360 }),
        lineColor,
        { width: 5 },
      ),
      ink(
        "mouth-right",
        2,
        line({ x: 500, y: 350 }, { x: 525, y: 375 }, { x: 550, y: 360 }),
        lineColor,
        { width: 5 },
      ),
      ...[-1, 1].flatMap((side) =>
        [0, 1].map((index) =>
          ink(
            `whisker-${side}-${index}`,
            3,
            line(
              { x: 500 + side * 95, y: 340 + index * 28 },
              { x: 500 + side * (235 + index * 15), y: 315 + index * 52 },
            ),
            lineColor,
            { width: 5 },
          ),
        ),
      ),
    ];
  }

  if (kind === "sun") {
    return [
      ink("sun-circle", 0, ellipse(500, 300, 145, 145), lineColor, {
        fill: yellow,
        width: 9,
      }),
      ...Array.from({ length: 12 }, (_, index) => {
        const angle = (index * Math.PI * 2) / 12;
        return ink(
          `ray-${index}`,
          1,
          line(
            { x: 500 + Math.cos(angle) * 185, y: 300 + Math.sin(angle) * 185 },
            { x: 500 + Math.cos(angle) * 245, y: 300 + Math.sin(angle) * 245 },
          ),
          red,
          { width: 12 },
        );
      }),
      ink("sun-eye-left", 2, ellipse(450, 280, 12, 18), lineColor, {
        fill: lineColor,
      }),
      ink("sun-eye-right", 2, ellipse(550, 280, 12, 18), lineColor, {
        fill: lineColor,
      }),
      ink(
        "sun-smile",
        2,
        arc(500, 315, 70, 0.25, Math.PI - 0.25, 24),
        lineColor,
        { width: 7 },
      ),
      ink("cheek-left", 3, ellipse(405, 330, 28, 16), red, {
        fill: red,
        opacity: 0.45,
      }),
      ink("cheek-right", 3, ellipse(595, 330, 28, 16), red, {
        fill: red,
        opacity: 0.45,
      }),
    ];
  }

  if (kind === "butterfly") {
    return [
      ink("butterfly-body", 0, ellipse(500, 310, 28, 145), lineColor, {
        fill: "#8D6E63",
        width: 6,
      }),
      ink(
        "wing-left-top",
        1,
        ellipse(385, 220, 135, 115, 0.1, Math.PI * 2 - 0.1),
        lineColor,
        { fill: blue, width: 7 },
      ),
      ink(
        "wing-right-top",
        1,
        ellipse(615, 220, 135, 115, 0.1, Math.PI * 2 - 0.1),
        lineColor,
        { fill: blue, width: 7 },
      ),
      ink(
        "wing-left-bottom",
        1,
        ellipse(405, 385, 105, 95, 0.1, Math.PI * 2 - 0.1),
        lineColor,
        { fill: green, width: 7 },
      ),
      ink(
        "wing-right-bottom",
        1,
        ellipse(595, 385, 105, 95, 0.1, Math.PI * 2 - 0.1),
        lineColor,
        { fill: green, width: 7 },
      ),
      ink("spot-left", 2, ellipse(375, 215, 42, 48), yellow, {
        fill: yellow,
        opacity: 0.8,
      }),
      ink("spot-right", 2, ellipse(625, 215, 42, 48), yellow, {
        fill: yellow,
        opacity: 0.8,
      }),
      ink(
        "antenna-left",
        3,
        line({ x: 485, y: 175 }, { x: 440, y: 90 }, { x: 410, y: 85 }),
        lineColor,
        { width: 5 },
      ),
      ink(
        "antenna-right",
        3,
        line({ x: 515, y: 175 }, { x: 560, y: 90 }, { x: 590, y: 85 }),
        lineColor,
        { width: 5 },
      ),
    ];
  }

  return [
    ink("generic-circle", 0, ellipse(330, 300, 135, 135), lineColor, {
      fill: red,
      width: 8,
    }),
    ink(
      "generic-triangle",
      1,
      line(
        { x: 500, y: 135 },
        { x: 680, y: 465 },
        { x: 320, y: 465 },
        { x: 500, y: 135 },
      ),
      lineColor,
      { fill: yellow, width: 8 },
    ),
    ink(
      "generic-square",
      2,
      line(
        { x: 565, y: 210 },
        { x: 785, y: 210 },
        { x: 785, y: 430 },
        { x: 565, y: 430 },
        { x: 565, y: 210 },
      ),
      lineColor,
      { fill: blue, width: 8 },
    ),
    ink("generic-star", 3, star(500, 90, 34), green, { fill: green, width: 5 }),
  ];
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

const MarkerTip: React.FC<{ point: Point; rotation: number }> = ({
  point,
  rotation,
}) => (
  <g transform={`translate(${point.x} ${point.y}) rotate(${rotation})`}>
    <path
      d="M0 0 L-10 -58 L10 -58 Z"
      fill="#FFD43B"
      stroke="#8D6E63"
      strokeWidth="3"
    />
    <path
      d="M-10 -58 L10 -58 L8 -72 L-8 -72 Z"
      fill="#FF8A80"
      stroke="#8D6E63"
      strokeWidth="3"
    />
    <path d="M-4 -10 L0 0 L4 -10 Z" fill="#3B3228" />
  </g>
);

export const ArtWhiteboardDemoScene: React.FC<AnimatedSceneProps> = ({
  data,
  width,
  height,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const params = (data.animationTemplate?.params || {}) as ArtWhiteboardParams;
  const subject = toText(
    params.subject,
    toText(data.title, "可爱的小作品"),
  ).slice(0, 14);
  const kind = toText(params.drawingKind, "generic");
  const authoredSteps =
    Array.isArray(params.steps) && params.steps.length >= 4
      ? params.steps.slice(0, 4).map((step) => toText(step))
      : DEFAULT_STEPS;
  const steps =
    DRAWING_STEPS[kind] ||
    (authoredSteps.length === 4 && authoredSteps.every(Boolean)
      ? authoredSteps
      : DEFAULT_STEPS);
  const authoredColors = Array.isArray(params.colors) ? params.colors : [];
  const safeColors = DEFAULT_COLORS.map((fallback, index) => {
    const color = authoredColors[index];
    return typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
      ? color
      : fallback;
  });
  const lineColor = /^#[0-9a-f]{6}$/i.test(toText(params.lineColor))
    ? toText(params.lineColor)
    : "#3B3228";
  const paper = /^#[0-9a-f]{6}$/i.test(toText(params.paper))
    ? toText(params.paper)
    : "#F7F1E3";
  const recipe = buildRecipe(kind, safeColors, lineColor);
  const durationFrames = data.durationFrames || 540;
  const holdFrames = Math.max(15, Math.round(fps * 0.5));
  const drawFrames = Math.max(1, durationFrames - holdFrames);
  const drawProgress = Math.min(1, frame / drawFrames);
  const timelineStageIndex = FULL_DEMO_STAGE_TIMINGS.findIndex(
    (timing) => drawProgress < timing.end,
  );
  const timelineStage = timelineStageIndex >= 0 ? timelineStageIndex : 3;
  const flowerFocus =
    kind === "flower"
      ? (
          {
            center: { stage: 3, context: [0, 1, 2] },
            petals: { stage: 2, context: [0, 1] },
            stem: { stage: 0, context: [] },
            leaves: { stage: 1, context: [0] },
          } as Record<string, { stage: number; context: number[] }>
        )[params.focus || ""]
      : undefined;
  const numericFocus =
    typeof params.focusStage === "number" &&
    params.focusStage >= 0 &&
    params.focusStage <= 3
      ? Math.round(params.focusStage)
      : undefined;
  const focusStage = flowerFocus?.stage ?? numericFocus;
  const contextStages: number[] = flowerFocus
    ? [...flowerFocus.context]
    : numericFocus === undefined
      ? []
      : [0, 1, 2, 3].filter((stage) => stage !== numericFocus);
  const activeStage = focusStage ?? timelineStage;
  const boardScale = Math.min(width / 1180, (height - 90) / 620, 0.92);
  const boardX = (width - BOARD_WIDTH * boardScale) / 2;
  const boardY = 82;
  const focusScale =
    params.focus === "stem"
      ? 1.42
      : params.focus === "leaves"
        ? 1.35
        : params.focus === "center" || params.focus === "petals"
          ? 1.05
          : 1;
  const focusOrigin =
    params.focus === "stem"
      ? { x: 500, y: 510 }
      : params.focus === "leaves"
        ? { x: 500, y: 430 }
        : { x: 500, y: 265 };
  const drawingTransform = `translate(${focusOrigin.x * (1 - focusScale)} ${focusOrigin.y * (1 - focusScale)}) scale(${focusScale})`;
  const growthProgress = interpolate(
    frame,
    [durationFrames * 0.3, durationFrames * 0.85],
    [0, 1],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    },
  );
  const seedProgress = interpolate(
    frame,
    [durationFrames * 0.42, durationFrames * 0.88],
    [0, 1],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    },
  );
  const floatOffset = Math.sin((frame / fps) * Math.PI * 2) * 2;
  const entrance = interpolate(frame, [0, 15], [0, 1], {
    extrapolateRight: "clamp",
  });
  const stageShapes = recipe.filter((shape) => shape.stage === activeStage);

  const renderedShapes = recipe.flatMap((shape) => {
    const isContext = contextStages.includes(shape.stage);
    if (focusStage !== undefined && shape.stage !== focusStage && !isContext) {
      return [];
    }
    if (isContext) return [{ shape, progress: 1 }];

    const siblings = recipe.filter(
      (candidate) => candidate.stage === shape.stage,
    );
    const index = siblings.findIndex((candidate) => candidate.id === shape.id);
    const timing = FULL_DEMO_STAGE_TIMINGS[shape.stage];
    const stageStart =
      focusStage === undefined
        ? timing.start * drawFrames
        : index * (drawFrames / siblings.length);
    const stageDuration =
      focusStage === undefined
        ? (timing.end - timing.start) * drawFrames
        : drawFrames / siblings.length;
    const siblingIndex =
      focusStage === undefined && kind === "flower" && shape.stage === 1
        ? 0
        : index;
    const siblingDuration = stageDuration / siblings.length;
    const start =
      focusStage === undefined
        ? stageStart + siblingIndex * siblingDuration
        : stageStart;
    const end =
      focusStage === undefined
        ? start + siblingDuration * 0.92
        : stageStart + stageDuration * 0.9;
    const progress = interpolate(frame, [start, end], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    return [{ shape, progress }];
  });

  const activePen = renderedShapes.find(
    ({ shape, progress }) =>
      shape.stage === activeStage && progress > 0.02 && progress < 0.98,
  );
  const activeStageShapes = renderedShapes.filter(
    ({ shape, progress }) => shape.stage === activeStage && progress > 0.02,
  );
  const penShape = activePen || activeStageShapes[activeStageShapes.length - 1];
  const penProgress = penShape?.progress || 0;
  const penPoint = penShape
    ? pointAt(penShape.shape.points, penProgress)
    : null;
  const penTangent = penShape
    ? tangentAt(penShape.shape.points, penProgress)
    : { x: 1, y: 0 };
  const penRotation =
    Math.atan2(penTangent.y, penTangent.x) * (180 / Math.PI) - 35;
  const markerOpacity = interpolate(
    frame,
    [drawFrames, durationFrames],
    [1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );

  return (
    <AbsoluteFill
      style={{
        backgroundColor: paper,
        fontFamily: FONT_FAMILY,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          position: "absolute",
          top: 24,
          left: 0,
          right: 0,
          textAlign: "center",
          color: "#3B3228",
          fontSize: Math.max(22, width * 0.025),
          fontWeight: 900,
          letterSpacing: "0.04em",
          opacity: entrance,
        }}
      >
        美术小课堂 · {subject}
      </div>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        style={{ position: "absolute", inset: 0 }}
      >
        <defs>
          <filter
            id="art-board-shadow"
            x="-20%"
            y="-20%"
            width="140%"
            height="150%"
          >
            <feDropShadow
              dx="0"
              dy="10"
              stdDeviation="12"
              floodColor="#5B4636"
              floodOpacity="0.16"
            />
          </filter>
          <pattern
            id="art-board-dots"
            width="28"
            height="28"
            patternUnits="userSpaceOnUse"
          >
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
          filter="url(#art-board-shadow)"
          opacity={entrance}
        />
        <g
          transform={`translate(${boardX} ${boardY + floatOffset}) scale(${boardScale})`}
          opacity={entrance}
        >
          <rect
            width={BOARD_WIDTH}
            height={BOARD_HEIGHT}
            rx="20"
            fill="#FFFDF8"
          />
          <rect
            width={BOARD_WIDTH}
            height={BOARD_HEIGHT}
            rx="20"
            fill="url(#art-board-dots)"
          />
          <text x="42" y="48" fill="#6D4C41" fontSize="22" fontWeight="900">
            {focusStage === undefined
              ? `第 ${activeStage + 1} 步 · ${steps[activeStage]}`
              : toText(
                  data.title,
                  `重点第 ${activeStage + 1} 步 · ${steps[activeStage]}`,
                )}
          </text>
          <g transform={drawingTransform}>
            {kind === "flower" && params.focus === "stem" && (
              <g
                fill="none"
                stroke="#CFC2AE"
                strokeWidth="3"
                strokeDasharray="9 8"
                opacity="0.38"
              >
                {Array.from({ length: 6 }, (_, index) => {
                  const angle = -Math.PI / 2 + (index * Math.PI * 2) / 6;
                  return (
                    <ellipse
                      key={`support-petal-${index}`}
                      cx={500 + Math.cos(angle) * 70}
                      cy={265 + Math.sin(angle) * 70}
                      rx="32"
                      ry="58"
                      transform={`rotate(${((angle + Math.PI / 2) * 180) / Math.PI} ${500 + Math.cos(angle) * 70} ${265 + Math.sin(angle) * 70})`}
                    />
                  );
                })}
                <circle cx="500" cy="265" r="30" />
              </g>
            )}
            {renderedShapes.map(({ shape, progress }) => {
              const fillOpacity = shape.fill
                ? interpolate(progress, [0.7, 1], [0, 1], {
                    extrapolateLeft: "clamp",
                    extrapolateRight: "clamp",
                  })
                : 0;
              const isCurrent = shape.stage === focusStage;
              const pathOpacity =
                (shape.opacity || 1) *
                (focusStage !== undefined && contextStages.includes(shape.stage)
                  ? 0.42
                  : 1);
              return (
                <g key={shape.id}>
                  {isCurrent &&
                    (params.focus === "stem" || params.focus === "leaves") && (
                      <path
                        d={pathData(shape.points)}
                        pathLength="1"
                        fill="none"
                        stroke="#FFD54F"
                        strokeWidth="28"
                        strokeLinecap="round"
                        strokeDasharray="1"
                        strokeDashoffset={1 - progress}
                        opacity={progress * 0.34}
                      />
                    )}
                  <path
                    d={pathData(shape.points)}
                    pathLength="1"
                    fill={shape.fill || "none"}
                    fillOpacity={shape.fill ? fillOpacity * pathOpacity : 0}
                    stroke={shape.color}
                    strokeWidth={
                      shape.id === "stem" && params.focus === "stem"
                        ? 20
                        : shape.width || 7
                    }
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray="1"
                    strokeDashoffset={1 - progress}
                    opacity={pathOpacity}
                  />
                </g>
              );
            })}
            {kind === "flower" && params.focus === "petals" && (
              <>
                <circle cx="500" cy="265" r="34" fill="#FFFDF8" />
                <circle
                  cx="500"
                  cy="265"
                  r="27"
                  fill="#FFD43B"
                  opacity="0.95"
                />
                <ellipse
                  cx="500"
                  cy="265"
                  rx="58"
                  ry="58"
                  fill="none"
                  stroke="#E67E22"
                  strokeWidth="5"
                  strokeDasharray="10 9"
                  opacity={0.55 + Math.sin(frame / 8) * 0.2}
                />
              </>
            )}
            {kind === "flower" && params.focus === "center" && (
              <g opacity={0.9}>
                <ellipse
                  cx="500"
                  cy="265"
                  rx={70 + Math.sin(frame / 7) * 5}
                  ry={70 + Math.sin(frame / 7) * 5}
                  fill="none"
                  stroke="#F4B942"
                  strokeWidth="5"
                />
                {Array.from({ length: 7 }, (_, index) => {
                  const angle = (index * Math.PI * 2) / 7;
                  const reveal = params.showSeed
                    ? interpolate(
                        seedProgress,
                        [index / 9, Math.min(1, index / 9 + 0.28)],
                        [0, 1],
                        { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
                      )
                    : 1;
                  return (
                    <circle
                      key={`seed-${index}`}
                      cx={500 + Math.cos(angle) * 34}
                      cy={265 + Math.sin(angle) * 34}
                      r={4.5 * reveal}
                      fill="#B57A19"
                      opacity={reveal}
                    />
                  );
                })}
                {params.showSeed && (
                  <g opacity={seedProgress}>
                    <line
                      x1="565"
                      y1="230"
                      x2="612"
                      y2="205"
                      stroke="#8D5A16"
                      strokeWidth="3"
                    />
                    <rect
                      x="610"
                      y="180"
                      width="92"
                      height="46"
                      rx="18"
                      fill="#FFFFFF"
                      stroke="#E7C98A"
                      strokeWidth="2"
                    />
                    <text
                      x="656"
                      y="212"
                      textAnchor="middle"
                      fill="#6D3B0A"
                      fontSize="28"
                      fontWeight="900"
                    >
                      种子
                    </text>
                  </g>
                )}
              </g>
            )}
            {penPoint && stageShapes.length > 0 && (
              <g opacity={markerOpacity}>
                <MarkerTip point={penPoint} rotation={penRotation} />
              </g>
            )}
          </g>
          {kind === "flower" &&
            params.focus === "leaves" &&
            params.showGrowth && (
              <g
                opacity={growthProgress}
                transform={`translate(0 ${(1 - growthProgress) * 18})`}
              >
                <rect
                  x="720"
                  y="210"
                  width="245"
                  height="270"
                  rx="24"
                  fill="#F2F8E9"
                  stroke="#A5D6A7"
                  strokeWidth="3"
                />
                <text
                  x="842"
                  y="248"
                  textAnchor="middle"
                  fill="#2E7D32"
                  fontSize="25"
                  fontWeight="900"
                >
                  长大一点
                </text>
                <path
                  d={pathData(
                    cubicBezier(
                      { x: 842, y: 450 },
                      { x: 824, y: 385 },
                      { x: 858, y: 325 },
                      { x: 842, y: 280 },
                    ),
                  )}
                  pathLength="1"
                  fill="none"
                  stroke="#4CAF50"
                  strokeWidth="11"
                  strokeLinecap="round"
                  strokeDasharray="1"
                  strokeDashoffset={1 - growthProgress}
                />
                <path
                  d={pathData(leaf({ x: 844, y: 352 }, { x: 766, y: 320 }, 19))}
                  pathLength="1"
                  fill="#81C784"
                  stroke="#2E7D32"
                  strokeWidth="4"
                  strokeDasharray="1"
                  strokeDashoffset={1 - growthProgress}
                />
                <path
                  d="M842 300 Q816 272 842 260 Q868 272 842 300"
                  fill="#A5D6A7"
                  stroke="#2E7D32"
                  strokeWidth="4"
                  opacity={growthProgress}
                />
              </g>
            )}
          <g transform="translate(650 48)">
            {steps.map((step, index) => {
              const completed =
                contextStages.includes(index) ||
                (focusStage === undefined && index < activeStage) ||
                (frame >= drawFrames && index === activeStage);
              const current = index === activeStage && frame < drawFrames;
              const cx = index * 84 + 18;
              return (
                <g key={`${index}-${step}`}>
                  <circle
                    cx={cx}
                    cy="0"
                    r="17"
                    fill={
                      completed ? "#6BCB77" : current ? "#E67E22" : "#E7DED1"
                    }
                    stroke={current ? "#E67E22" : "#D2C5B4"}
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
          {[0, 1, 2].map((index) => {
            const twinkle =
              0.35 + Math.abs(Math.sin((frame + index * 19) / 17)) * 0.65;
            return (
              <path
                key={`ambient-star-${index}`}
                d={pathData(
                  star(
                    90 + index * 410,
                    105 + (index % 2) * 355,
                    12 + index * 2,
                  ),
                )}
                fill="#FFD43B"
                opacity={twinkle * 0.65}
              />
            );
          })}
        </g>
      </svg>
      <WhiteboardSubtitles
        data={data}
        durationFrames={durationFrames}
        bottom={24}
      />
    </AbsoluteFill>
  );
};
