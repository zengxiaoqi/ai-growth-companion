import {
  buildPropGeometry,
  decodeAlphaGrid,
  derivePropUsage,
  propGeometryFromRows,
  type PropGeometry,
  type PropPoint,
} from '../../src/modules/learning/video/prop-geometry';
import { PROP_BUILTIN_MARKUP } from '../../src/modules/learning/video/stage-pure/prop-builtin-markup';
import { PROP_BUILTIN_MARKUP as RENDERER_MARKUP } from '../../../video-remotion/src/character/prop-art';

function rowsFrom(size: number, opaque: (x: number, y: number) => boolean): string[] {
  return Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => (opaque(x, y) ? '#' : '.')).join(''),
  );
}

const square = rowsFrom(20, () => true);
const cup = rowsFrom(21, (x, y) => y >= 14 || x <= 1 || x >= 19);
const circle = rowsFrom(21, (x, y) => Math.hypot(x - 10, y - 10) <= 8);
const star = rowsFrom(23, (x, y) => {
  const dx = x - 11;
  const dy = y - 11;
  const angle = Math.atan2(dy, dx);
  const spikes = 5;
  // JS 的 % 对负数取余仍是负数；不归一化的话有一半的角会落进"内半径"分支，
  // 合成出来的就不是五角星（一半的臂根本不存在）。
  const phase = ((((angle / (Math.PI * 2)) * spikes + 0.5) % 1) + 1) % 1;
  const radius = 10.5 - 6 * Math.abs(phase - 0.5) * 2;
  return Math.hypot(dx, dy) <= Math.max(3, radius);
});

function alphaAt(geometry: PropGeometry, point: PropPoint): boolean {
  const cells = decodeAlphaGrid(geometry);
  const size = geometry.grid.size;
  const x = Math.min(size - 1, Math.max(0, Math.floor(point.x * size)));
  const y = Math.min(size - 1, Math.max(0, Math.floor(point.y * size)));
  return cells[y * size + x] === 1;
}

describe('prop geometry（§6 课程级）', () => {
  it('从 RGBA 像素降采样出 alpha 网格、内容盒与凸包', () => {
    const width = 32;
    const height = 32;
    const pixels = Buffer.alloc(width * height * 4);
    for (let y = 8; y < 24; y += 1) {
      for (let x = 8; x < 24; x += 1) pixels[(y * width + x) * 4 + 3] = 255;
    }
    const geometry = buildPropGeometry(pixels, width, height, 256);
    expect(geometry).not.toBeNull();
    expect(geometry!.grid.size).toBe(64);
    expect(geometry!.content.left).toBeCloseTo(0.25, 1);
    expect(geometry!.content.right).toBeCloseTo(0.75, 1);
    expect(geometry!.content.top).toBeCloseTo(0.25, 1);
    expect(geometry!.outline.length).toBeGreaterThanOrEqual(4);
  });

  it('全透明返回 null（画不出来不能当几何）', () => {
    expect(buildPropGeometry(Buffer.alloc(16 * 16 * 4), 16, 16, 256)).toBeNull();
  });

  it('同步产物里的内置 markup 与渲染端逐字一致', () => {
    expect(PROP_BUILTIN_MARKUP).toEqual(RENDERER_MARKUP);
  });

  it('网格合成能被单测直接喂给使用级派生', () => {
    const geometry = propGeometryFromRows(square);
    expect(geometry!.content).toEqual({ left: 0, top: 0, right: 1, bottom: 1 });
  });
});

describe('derivePropUsage（§6.3 使用级）', () => {
  it('surface：沿顶边等距取到 count 个挂点', () => {
    const usage = derivePropUsage({
      place: 'on',
      count: 3,
      anchorAffords: 'surface',
      anchorGeometry: propGeometryFromRows(square),
    });
    expect(usage.fulfilled).toBe(true);
    expect(usage.slots).toHaveLength(3);
    for (const slot of usage.slots!) {
      expect(slot.y).toBeLessThan(0.08);
    }
    expect(usage.slots![2].x).toBeGreaterThan(usage.slots![1].x);
  });

  it('canopy：挂点落在上半部的树冠区域', () => {
    const geometry = propGeometryFromRows(
      rowsFrom(21, (x, y) => Math.hypot(x - 10, y - 7) <= 7 || (y >= 12 && x >= 9 && x <= 11)),
    );
    const usage = derivePropUsage({ place: 'on', count: 4, anchorAffords: 'canopy', anchorGeometry: geometry });
    expect(usage.fulfilled).toBe(true);
    expect(usage.slots).toHaveLength(4);
    for (const slot of usage.slots!) expect(slot.y).toBeLessThan(0.6);
  });

  it('container/in：内容物落在空腔里，不在实心区域', () => {
    const container = propGeometryFromRows(cup);
    const usage = derivePropUsage({
      place: 'in',
      count: 3,
      anchorAffords: 'container',
      anchorGeometry: container,
    });
    expect(usage.issues).toEqual([]);
    expect(usage.slots).toHaveLength(3);
    for (const slot of usage.slots!) {
      // 空腔点必须真的落在透明区域里；开顶容器的空腔可以贴近上沿，
      // 只要求不越出内容盒、不进实心壁（§6.3 不穿模）。
      expect(alphaAt(container, slot)).toBe(false);
      expect(slot.y).toBeLessThan(0.55);
      expect(slot.x).toBeGreaterThan(0.05);
      expect(slot.x).toBeLessThan(0.95);
    }
  });

  it('实心道具找不到空腔时记 cavity-not-found，但仍给落点', () => {
    const solid = propGeometryFromRows(square);
    const usage = derivePropUsage({
      place: 'in',
      count: 2,
      anchorAffords: 'container',
      anchorGeometry: solid,
    });
    expect(usage.issues.map((issue) => issue.code)).toContain('cavity-not-found');
    expect(usage.fulfilled).toBe(false);
    expect(usage.slots).toHaveLength(2);
  });

  it('state=full 用自身几何的空腔放内容物；split/open 不需要几何', () => {
    const full = derivePropUsage({
      state: { kind: 'full', contents: '苹果' },
      count: 2,
      ownGeometry: propGeometryFromRows(cup),
    });
    expect(full.issues).toEqual([]);
    expect(full.slots).toHaveLength(2);

    const split = derivePropUsage({ state: { kind: 'split', pieces: 4 } });
    expect(split.fulfilled).toBe(true);
    expect(split.slots).toBeUndefined();

    const open = derivePropUsage({ state: { kind: 'open', shows: '画' } });
    expect(open.fulfilled).toBe(true);
  });

  it('parts：星形能找到 5 个尖端；圆形不够突出时降级', () => {
    const starTips = derivePropUsage({ parts: 5, ownGeometry: propGeometryFromRows(star) });
    expect(starTips.fulfilled).toBe(true);
    expect(starTips.tips).toHaveLength(5);

    const circleTips = derivePropUsage({ parts: 5, ownGeometry: propGeometryFromRows(circle) });
    expect(circleTips.issues.map((issue) => issue.code)).toContain('parts-degraded');
    expect(circleTips.tips).toBeUndefined();
    expect(circleTips.fulfilled).toBe(false);
  });

  it('@sky 场景级承载方总是兑现', () => {
    const usage = derivePropUsage({ place: 'on', count: 4, anchorAffords: '@sky' });
    expect(usage.fulfilled).toBe(true);
    expect(usage.slots).toHaveLength(4);
  });

  it('缺几何时记 contract 证据但仍给 on/in 落点（不退回地面）', () => {
    const usage = derivePropUsage({ place: 'on', count: 2, anchorAffords: 'surface', anchorGeometry: null });
    expect(usage.issues.map((issue) => issue.code)).toContain('geometry-unavailable');
    expect(usage.fulfilled).toBe(false);
    expect(usage.slots).toHaveLength(2);
    expect(usage.place).toBe('on');
  });
});