/**
 * 道具几何（纯函数）：把光栅化后的 alpha 变成可推导的挂点/空腔/部位。
 *
 * 方案 §6 把几何分成两层：
 *  - 课程级：alpha 占用网格 + 外轮廓（这里 `buildPropGeometry`，一课同一 id 只算一次）；
 *  - 使用级：按幕 + 道具 + affords/parts/count/state 派生挂点（这里 `derivePropUsage`，
 *    结果挂回这一幕的条目，不写回共享几何）。
 *
 * 坐标系：所有点都归一化到绘图盒 `0..1`（y 向下）。渲染层拿到后按道具盒边长投影，
 * 不关心这是 64 格还是 256 画布。
 *
 * 失败语义（§6.4）：几何不够用时**不猜**——给出可用的降级点并记录问题码，由装配层
 * 写进证据。唯一不允许的是把 `on/in` 悄悄改成 `floor`，所以这里永远返回挂点。
 */

import type { PropAfford, PropPlace, PropState } from './prop-contract';

export type PropPoint = { x: number; y: number };

/** alpha 降采样网格：size×size 的 0/1 字节，base64 后随 props JSON 下发 */
export type PropAlphaGrid = { size: number; cells: string };

export type PropGeometry = {
  canvas: number;
  grid: PropAlphaGrid;
  /** 内容包围盒（网格坐标归一化后的 0..1） */
  content: { left: number; top: number; right: number; bottom: number };
  /** 外轮廓（凸包），归一化 0..1 */
  outline: PropPoint[];
};

export type PropUsageIssueCode =
  | 'geometry-unavailable'
  | 'surface-slots-short'
  | 'canopy-too-small'
  | 'cavity-not-found'
  | 'parts-degraded';

export type PropUsageIssue = { code: PropUsageIssueCode; detail: string };

export type PropUsage = {
  place?: PropPlace;
  affords?: PropAfford;
  /** 承载挂点：place=on/in 时子道具的落点，state=empty/full 时内容物的落点 */
  slots?: PropPoint[];
  /** parts 的真实尖端；数量不足时为空（渲染层退回沿轮廓标号） */
  tips?: PropPoint[];
  /** 内容中心（split 的扇区圆心） */
  contentCenter?: PropPoint;
  issues: PropUsageIssue[];
  /** 声明的语义是否被兑现（零件不足/找不到空腔都不算兑现） */
  fulfilled: boolean;
};

export type PropUsageInput = {
  place?: PropPlace;
  affords?: PropAfford;
  count?: number;
  parts?: number;
  state?: PropState;
  /** 承载方声明的几何类别（surface/container/canopy/page/@sky） */
  anchorAffords?: PropAfford;
  anchorGeometry?: PropGeometry | null;
  ownGeometry?: PropGeometry | null;
};

const ALPHA_THRESHOLD = 16;
export const PROP_GRID_SIZE = 64;
/** 几何类别要求的最小连通面积（格），低于它视为"没有这个区域" */
const MIN_REGION_CELLS = 4;
/** 部位尖端相对平均半径的突出度下限 */
const TIP_PROMINENCE = 1.1;

const cellKey = (x: number, y: number, size: number): number => y * size + x;

/**
 * 从 RGBA 像素构建课程级几何。
 *
 * 只保留 alpha 占用与凸包轮廓：挂点为什么这么取（§6.3）在使用级现算，
 * 这样同一棵树当 canopy / surface 时互不覆盖。
 */
export function buildPropGeometry(
  pixels: Uint8Array | Buffer,
  width: number,
  height: number,
  canvas: number,
  gridSize = PROP_GRID_SIZE,
): PropGeometry | null {
  if (!pixels || !pixels.length || width <= 0 || height <= 0 || canvas <= 0) return null;
  const size = Math.max(8, Math.min(128, Math.round(gridSize)));
  if (pixels.length < width * height * 4) return null;
  const cells = new Uint8Array(size * size);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    const gy = Math.min(size - 1, Math.floor((y * size) / height));
    for (let x = 0; x < width; x += 1) {
      if (pixels[(row + x) * 4 + 3] > ALPHA_THRESHOLD) {
        const gx = Math.min(size - 1, Math.floor((x * size) / width));
        cells[cellKey(gx, gy, size)] = 1;
      }
    }
  }
  let left = size;
  let right = -1;
  let top = size;
  let bottom = -1;
  const points: PropPoint[] = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!cells[cellKey(x, y, size)]) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      points.push({ x: (x + 0.5) / size, y: (y + 0.5) / size });
    }
  }
  if (bottom < 0) return null;
  return {
    canvas,
    grid: { size, cells: Buffer.from(cells).toString('base64') },
    content: {
      left: left / size,
      top: top / size,
      right: (right + 1) / size,
      bottom: (bottom + 1) / size,
    },
    outline: convexHull(points),
  };
}

/** 解码 alpha 网格（用于推导；同一个 geometry 只解一次） */
const decoded = new WeakMap<PropGeometry, Uint8Array>();
export function decodeAlphaGrid(geometry: PropGeometry): Uint8Array {
  const cached = decoded.get(geometry);
  if (cached) return cached;
  const buf = Buffer.from(geometry.grid.cells, 'base64');
  const out = new Uint8Array(geometry.grid.size * geometry.grid.size);
  out.set(buf.subarray(0, out.length));
  decoded.set(geometry, out);
  return out;
}

/**
 * 合成网格 → 几何（测试与内置道具预热共用；不经过光栅化）。
 * `rows` 用 `#` 表示不透明，其余为透明。
 */
export function propGeometryFromRows(rows: string[], canvas = 256): PropGeometry | null {
  const size = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (!size) return null;
  const grid = new Uint8Array(size * size);
  let left = size;
  let right = -1;
  let top = size;
  let bottom = -1;
  const points: PropPoint[] = [];
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      if (row[x] !== '#') continue;
      grid[cellKey(x, y, size)] = 1;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      points.push({ x: (x + 0.5) / size, y: (y + 0.5) / size });
    }
  });
  if (bottom < 0) return null;
  return {
    canvas,
    grid: { size, cells: Buffer.from(grid).toString('base64') },
    content: {
      left: left / size,
      top: top / size,
      right: (right + 1) / size,
      bottom: (bottom + 1) / size,
    },
    outline: convexHull(points),
  };
}

function convexHull(points: PropPoint[]): PropPoint[] {
  if (points.length <= 2) return points.slice();
  const sorted = points.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (o: PropPoint, a: PropPoint, b: PropPoint): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: PropPoint[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-9) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: PropPoint[] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-9) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

const gridSize = (geometry: PropGeometry): number => geometry.grid.size;

/** 每列最上方的不透明点（surface 的原料） */
function columnTops(geometry: PropGeometry): Array<{ x: number; y: number } | null> {
  const cells = decodeAlphaGrid(geometry);
  const size = gridSize(geometry);
  const tops: Array<{ x: number; y: number } | null> = [];
  for (let x = 0; x < size; x += 1) {
    let top = -1;
    for (let y = 0; y < size; y += 1) {
      if (cells[cellKey(x, y, size)]) {
        top = y;
        break;
      }
    }
    tops.push(top >= 0 ? { x: (x + 0.5) / size, y: (top + 0.5) / size } : null);
  }
  return tops;
}

/** 顶边等距取点；列不足时向内容宽度收拢间距（§6.4 可恢复误差） */
function surfaceSlots(geometry: PropGeometry, count: number): PropPoint[] {
  const n = Math.max(1, Math.min(10, Math.round(count) || 1));
  const tops = columnTops(geometry);
  const available = tops.filter((top): top is PropPoint => !!top);
  if (!available.length) return [{ x: 0.5, y: geometry.content.top }];
  const out: PropPoint[] = [];
  for (let i = 0; i < n; i += 1) {
    const frac = n === 1 ? 0.5 : i / (n - 1);
    const targetX = geometry.content.left + (geometry.content.right - geometry.content.left) * frac;
    let best = available[0];
    let bestDist = Infinity;
    for (const top of available) {
      const dist = Math.abs(top.x - targetX);
      if (dist < bestDist) {
        best = top;
        bestDist = dist;
      }
    }
    out.push(best);
  }
  return out;
}

/** 最大连通区域（4 邻域）。返回格坐标列表，按面积从大到小。 */
function connectedRegions(
  geometry: PropGeometry,
  predicate: (x: number, y: number) => boolean,
  requireOpaque = true,
): Array<Array<{ x: number; y: number; ix: number; iy: number }>> {
  const cells = decodeAlphaGrid(geometry);
  const size = gridSize(geometry);
  const seen = new Uint8Array(size * size);
  const regions: Array<Array<{ x: number; y: number; ix: number; iy: number }>> = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const key = y * size + x;
      if (seen[key] || !predicate(x, y) || (requireOpaque && !cells[key])) continue;
      const region: Array<{ x: number; y: number; ix: number; iy: number }> = [];
      const queue = [[x, y]];
      seen[key] = 1;
      while (queue.length) {
        const [cx, cy] = queue.pop() as [number, number];
        region.push({ x: (cx + 0.5) / size, y: (cy + 0.5) / size, ix: cx, iy: cy });
        const neighbors: Array<[number, number]> = [
          [cx + 1, cy],
          [cx - 1, cy],
          [cx, cy + 1],
          [cx, cy - 1],
        ];
        for (const [nx, ny] of neighbors) {
          if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
          const nk = ny * size + nx;
          if (seen[nk] || !predicate(nx, ny) || (requireOpaque && !cells[nk])) continue;
          seen[nk] = 1;
          queue.push([nx, ny]);
        }
      }
      regions.push(region);
    }
  }
  regions.sort((a, b) => b.length - a.length);
  return regions;
}

/**
 * 最远点采样：固定种子、确定性，点之间尽量散开（泊松盘的等价物）。
 */
function spreadPoints(
  cells: Array<{ x: number; y: number }>,
  count: number,
  seed: { x: number; y: number },
): PropPoint[] {
  const n = Math.min(count, cells.length);
  if (!n) return [];
  const picked: PropPoint[] = [];
  let first = cells[0];
  let bestDist = Infinity;
  for (const cell of cells) {
    const dist = (cell.x - seed.x) ** 2 + (cell.y - seed.y) ** 2;
    if (dist < bestDist) {
      bestDist = dist;
      first = cell;
    }
  }
  picked.push({ x: first.x, y: first.y });
  while (picked.length < n) {
    let candidate = cells[0];
    let candidateDist = -1;
    for (const cell of cells) {
      let minDist = Infinity;
      for (const p of picked) {
        const dist = (cell.x - p.x) ** 2 + (cell.y - p.y) ** 2;
        if (dist < minDist) minDist = dist;
      }
      if (minDist > candidateDist) {
        candidateDist = minDist;
        candidate = cell;
      }
    }
    picked.push({ x: candidate.x, y: candidate.y });
  }
  return picked;
}

function canopySlots(
  geometry: PropGeometry,
  count: number,
): { slots: PropPoint[]; issue?: PropUsageIssue } {
  const mid = (geometry.content.top + geometry.content.bottom) / 2;
  const regions = connectedRegions(geometry, (_x, y) => y <= Math.ceil(mid * gridSize(geometry)));
  const region = regions[0];
  if (!region || region.length < Math.max(MIN_REGION_CELLS, count * 2)) {
    return {
      slots: surfaceSlots(geometry, count),
      issue: { code: 'canopy-too-small', detail: `canopy region ${region ? region.length : 0} cells` },
    };
  }
  const seed = {
    x: (geometry.content.left + geometry.content.right) / 2,
    y: geometry.content.top + (mid - geometry.content.top) / 2,
  };
  return { slots: spreadPoints(region, count, seed) };
}

function pointInPolygon(point: PropPoint, polygon: PropPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** 空腔 = 凸包 ∩ 透明区；上半部最大连通区域（§6.3） */
function cavitySlots(
  geometry: PropGeometry,
  count: number,
): { slots: PropPoint[]; issues: PropUsageIssue[] } {
  const cells = decodeAlphaGrid(geometry);
  const size = gridSize(geometry);
  const outline = geometry.outline;
  if (outline.length < 3) {
    return {
      slots: cavityFallbackSlots(geometry, count),
      issues: [{ code: 'cavity-not-found', detail: 'no outline for cavity' }],
    };
  }
  const top = geometry.content.top;
  const bottom = geometry.content.bottom;
  const mid = (top + bottom) / 2;
  const inside = (x: number, y: number): boolean => {
    if (cells[y * size + x]) return false;
    return pointInPolygon({ x: (x + 0.5) / size, y: (y + 0.5) / size }, outline);
  };
  const upper = connectedRegions(geometry, (x, y) => (y + 0.5) / size <= mid && inside(x, y), false);
  const any = upper[0] || connectedRegions(geometry, inside, false)[0];
  const threshold = Math.max(MIN_REGION_CELLS, Math.round(size * size * 0.004));
  if (!any || any.length < threshold) {
    return {
      slots: cavityFallbackSlots(geometry, count),
      issues: [
        { code: 'cavity-not-found', detail: `transparent cavity ${any ? any.length : 0} cells under hull` },
      ],
    };
  }
  const seed = {
    x: (geometry.content.left + geometry.content.right) / 2,
    y: top + (mid - top) / 2,
  };
  return { slots: spreadPoints(any, count, seed), issues: [] };
}

/**
 * 部位尖端：沿径向轮廓找局部凸出（§6.3）。
 *
 * 不能只看凸包顶点：像素化的尖端会裂成两三个相邻顶点（实测星形的每个角
 * 都会分叉），按角距合并时反而被当成"同一个角的重复点"整片丢掉。所以这里
 * 对每个角度分箱取最远的不透明格，得到半径轮廓，再在轮廓上找同时高于
 * 平均半径 `TIP_PROMINENCE` 倍的局部极大值。圆形的分箱半径几乎相等，
 * 量化起伏达不到这个比例，仍然降级。
 */
function partsTips(geometry: PropGeometry, parts: number): { tips: PropPoint[]; issue?: PropUsageIssue } {
  const n = Math.max(1, Math.min(10, Math.round(parts) || 1));
  const cells = decodeAlphaGrid(geometry);
  const size = gridSize(geometry);
  const center = contentCenterOf(geometry);
  const BINS = Math.min(72, Math.max(24, n * 8));
  const radii = new Array<number>(BINS).fill(0);
  const points = new Array<PropPoint | null>(BINS).fill(null);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!cells[cellKey(x, y, size)]) continue;
      const px = (x + 0.5) / size - center.x;
      const py = (y + 0.5) / size - center.y;
      const angle = Math.atan2(py, px);
      const bin = Math.min(BINS - 1, Math.floor(((angle + Math.PI) / (Math.PI * 2)) * BINS));
      const radius = Math.hypot(px, py);
      if (radius > radii[bin]) {
        radii[bin] = radius;
        points[bin] = { x: (x + 0.5) / size, y: (y + 0.5) / size };
      }
    }
  }
  const filled = radii.filter((r) => r > 0);
  const mean = filled.reduce((sum, r) => sum + r, 0) / Math.max(1, filled.length);
  if (!mean) return { tips: [], issue: { code: 'parts-degraded', detail: 'no opaque cells' } };
  const threshold = mean * TIP_PROMINENCE;
  const candidates: Array<{ point: PropPoint; radius: number; angle: number }> = [];
  for (let i = 0; i < BINS; i += 1) {
    const point = points[i];
    if (!point || radii[i] < threshold) continue;
    const prev = radii[(i + BINS - 1) % BINS];
    const next = radii[(i + 1) % BINS];
    if (radii[i] < prev || radii[i] < next) continue;
    candidates.push({
      point,
      radius: radii[i],
      angle: -Math.PI + ((i + 0.5) * Math.PI * 2) / BINS,
    });
  }
  candidates.sort((a, b) => b.radius - a.radius);
  const picked: typeof candidates = [];
  const minGap = Math.min(Math.PI / 2, (Math.PI * 2) / (n * 1.5));
  for (const candidate of candidates) {
    if (picked.length >= n) break;
    if (picked.every((p) => Math.abs(normalizeAngle(p.angle - candidate.angle)) >= minGap)) {
      picked.push(candidate);
    }
  }
  if (picked.length < n) {
    return {
      tips: [],
      issue: { code: 'parts-degraded', detail: `only ${picked.length}/${n} prominent tips` },
    };
  }
  // 按角度排序，编号沿轮廓顺序绕一圈，孩子读得出"1、2、3…"
  picked.sort((a, b) => a.angle - b.angle);
  return { tips: picked.map((p) => p.point) };
}

function normalizeAngle(value: number): number {
  let angle = value;
  while (angle > Math.PI) angle -= Math.PI * 2;
  while (angle < -Math.PI) angle += Math.PI * 2;
  return angle;
}

const contentCenterOf = (geometry: PropGeometry): PropPoint => {
  const { content } = geometry;
  return { x: (content.left + content.right) / 2, y: (content.top + content.bottom) / 2 };
};

/**
 * 使用级派生：几何 + 本幕用法 → 挂点/部位/降级证据。
 *
 * 不论几何是否够用都返回可摆放的点（§6.4 不允许 on/in 悄悄退成 floor），
 * 但 `fulfilled=false` + issues 让调用方知道这不是兑现的声明。
 */
export function derivePropUsage(input: PropUsageInput): PropUsage {
  const issues: PropUsageIssue[] = [];
  const usage: PropUsage = { issues, fulfilled: true };
  if (input.place) usage.place = input.place;
  if (input.affords) usage.affords = input.affords;
  const own = input.ownGeometry || null;
  if (own) usage.contentCenter = contentCenterOf(own);

  const count = Math.max(1, Math.min(10, Math.round(Number(input.count) || 1)));
  const needsOwnGeometry =
    (!!input.parts && input.parts > 0) ||
    (!!input.state && input.state.kind !== 'split' && input.state.kind !== 'open');
  if (needsOwnGeometry && !own) {
    issues.push({ code: 'geometry-unavailable', detail: 'geometry missing for declared prop semantics' });
    usage.fulfilled = false;
  }

  if (input.parts && input.parts > 0 && own) {
    const { tips, issue } = partsTips(own, input.parts);
    if (issue) {
      issues.push(issue);
      usage.fulfilled = false;
    } else {
      usage.tips = tips;
    }
  }

  if (input.state) {
    if (input.state.kind === 'empty' || input.state.kind === 'full') {
      if (own) {
        const { slots, issues: cavityIssues } = cavitySlots(own, count);
        usage.slots = slots;
        if (cavityIssues.length) {
          issues.push(...cavityIssues);
          usage.fulfilled = false;
        }
      } else {
        usage.slots = fallbackSlots(count);
      }
    }
    // split/open 由代码绘制（扇区/内页面板），几何只提供圆心
  }

  if (input.place === 'on' || input.place === 'in') {
    const anchorAffords = input.anchorAffords;
    if (anchorAffords === '@sky') {
      usage.slots = skySlots(count);
    } else if (anchorAffords === 'page') {
      usage.slots = panelSlots(count);
    } else if (!input.anchorGeometry) {
      issues.push({ code: 'geometry-unavailable', detail: 'anchor geometry missing' });
      usage.fulfilled = false;
      // 仍给一个"贴着承载方上方"的落点：画面不能因此丢掉 on/in，只是证据里记一笔
      usage.slots = fallbackSlots(count);
    } else if (input.place === 'in' || anchorAffords === 'container') {
      const { slots, issues: cavityIssues } = cavitySlots(input.anchorGeometry, count);
      usage.slots = slots;
      if (cavityIssues.length) {
        issues.push(...cavityIssues);
        usage.fulfilled = false;
      }
    } else if (anchorAffords === 'canopy') {
      const { slots, issue } = canopySlots(input.anchorGeometry, count);
      usage.slots = slots;
      if (issue) {
        issues.push(issue);
        usage.fulfilled = false;
      }
    } else {
      const slots = surfaceSlots(input.anchorGeometry, count);
      usage.slots = slots;
      if (slots.length < count) {
        issues.push({ code: 'surface-slots-short', detail: `${slots.length}/${count} surface points` });
        usage.fulfilled = false;
      }
    }
  }

  return usage;
}

function fallbackSlots(count: number): PropPoint[] {
  const n = Math.max(1, Math.min(10, count));
  return Array.from({ length: n }, (_, i) => ({
    x: n === 1 ? 0.5 : 0.18 + (0.64 * i) / (n - 1),
    y: 0.14,
  }));
}

/** 找不到空腔时的落点：内容物仍摆在承载方的上半部，不改成 floor（§6.4） */
function cavityFallbackSlots(geometry: PropGeometry, count: number): PropPoint[] {
  const n = Math.max(1, Math.min(10, count));
  const { left, right, top, bottom } = geometry.content;
  const width = Math.max(0.2, right - left);
  const inset = width * 0.2;
  const y = top + Math.max(0.08, (bottom - top) * 0.18);
  return Array.from({ length: n }, (_, i) => ({
    x: n === 1 ? (left + right) / 2 : left + inset + ((width - inset * 2) * i) / (n - 1),
    y,
  }));
}

function skySlots(count: number): PropPoint[] {
  return fallbackSlots(count);
}

function panelSlots(count: number): PropPoint[] {
  return fallbackSlots(count);
}