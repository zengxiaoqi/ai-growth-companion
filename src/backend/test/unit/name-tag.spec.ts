/**
 * 名条避让对话气泡。
 *
 * 任务 84/85 连续判 major：气泡固定在画面上部，近景/双人幕的头顶也在那里，
 * 名条被气泡压住。任务 87 换到另一个极端——把名条推到气泡另一侧，离角色
 * 几百像素。两条约束要同时成立：不压字，也不离家。几何是算得出来的。
 */
import {
  TAG_HEIGHT,
  estimateNameTagHalfWidth,
  placeNameTag,
  type OverlayRect,
} from '../../../video-remotion/src/character/name-tag';

const STAGE = {
  headX: 1160,
  headTop: 320,
  headHalfWidth: 90,
  stageWidth: 1920,
  titleBandBottom: 120,
};

const bubble = (x: number, width: number, height = 160): OverlayRect => ({
  x,
  y: 120,
  width,
  height,
});

const overlaps = (
  tag: { x: number; y: number },
  half: number,
  rect: OverlayRect,
): boolean =>
  tag.y > rect.y &&
  tag.y - TAG_HEIGHT < rect.y + rect.height &&
  tag.x + half > rect.x &&
  tag.x - half < rect.x + rect.width;

describe('name-tag / 无气泡时与旧行为一致', () => {
  it('底边贴头顶，横向夹在安全区', () => {
    expect(placeNameTag({ label: '小熊', ...STAGE })).toEqual({ x: 1160, y: 306 });
    expect(placeNameTag({ label: '小熊', ...STAGE, headX: 20 })).toEqual({ x: 140, y: 306 });
  });

  it('头顶太高时底边不低于标题带', () => {
    expect(placeNameTag({ label: '小熊', ...STAGE, headTop: 100 }).y).toBe(184);
  });
});

describe('name-tag / 气泡挡住头顶时保持贴着头', () => {
  const half = estimateNameTagHalfWidth('小熊');

  it('气泡在右侧盖住头顶：名条挂到头部左侧，且不压气泡', () => {
    const rect = bubble(950, 600); // 右气泡 [950, 1550]，headX=1160 在气泡下方
    const tag = placeNameTag({ label: '小熊', ...STAGE, bubble: rect });
    expect(overlaps(tag, half, rect)).toBe(false);
    // 贴着头：与头部中心的横向距离不超过"头半径 + 侧边间距 + 半个名条"
    expect(Math.abs(tag.x - STAGE.headX)).toBeLessThanOrEqual(
      STAGE.headHalfWidth + 16 + half + 1,
    );
    expect(tag.x).toBeLessThan(STAGE.headX);
  });

  it('气泡在左侧：名条挂到头部右侧', () => {
    const rect = bubble(380, 900); // 左气泡 [380, 1280]，盖住 headX=1160
    const tag = placeNameTag({ label: '小熊', ...STAGE, bubble: rect });
    expect(overlaps(tag, half, rect)).toBe(false);
    expect(tag.x).toBeGreaterThan(STAGE.headX);
  });

  it('气泡很高（两行台词）时挂到下巴以下，仍以头为中心', () => {
    const rect = bubble(950, 600, 230);
    const tag = placeNameTag({ label: '小熊', ...STAGE, bubble: rect });
    expect(overlaps(tag, half, rect)).toBe(false);
    expect(tag.x).toBe(STAGE.headX);
    expect(tag.y).toBeGreaterThan(STAGE.headTop + STAGE.headHalfWidth * 2);
  });

  it('角色贴着左边界时，名条不越出安全区', () => {
    const rect = bubble(120, 1200);
    const tag = placeNameTag({ label: '小熊', ...STAGE, headX: 200, bubble: rect });
    expect(tag.x - half).toBeGreaterThanOrEqual(0);
  });

  it('气泡铺满上部无处可避时，名条仍守在头顶（允许轻微重叠）', () => {
    const rect = bubble(0, 1920, 800);
    const tag = placeNameTag({ label: '小熊', ...STAGE, bubble: rect });
    expect(tag.x).toBe(STAGE.headX);
    expect(tag.y).toBe(306);
  });

  it('气泡在竖直方向够不到名条时不动', () => {
    const rect = bubble(950, 600);
    const tag = placeNameTag({ label: '小熊', ...STAGE, headTop: 700, bubble: rect });
    expect(tag).toEqual({ x: 1160, y: 686 });
  });

  it('偏好的一侧站着同伴：名条换到另一侧，不挂到别人头上', () => {
    const rect = bubble(950, 600);
    // 左侧头侧位置被同伴占据
    const partnerHead = { x: 900, y: 300, width: 140, height: 140 };
    const tag = placeNameTag({
      label: '小熊',
      ...STAGE,
      bubble: rect,
      obstacles: [partnerHead],
    });
    expect(overlaps(tag, half, rect)).toBe(false);
    expect(overlaps(tag, half, partnerHead)).toBe(false);
    expect(tag.x).toBeGreaterThan(STAGE.headX);
  });

  it('两侧头侧都被占：退到下巴以下', () => {
    const rect = bubble(950, 600);
    const obstacles = [
      { x: 900, y: 300, width: 140, height: 140 },
      { x: 1230, y: 300, width: 140, height: 140 },
    ];
    const tag = placeNameTag({ label: '小熊', ...STAGE, bubble: rect, obstacles });
    for (const rect of obstacles) expect(overlaps(tag, half, rect)).toBe(false);
    expect(tag.y).toBeGreaterThan(STAGE.headTop + STAGE.headHalfWidth * 2);
  });
});

describe('name-tag / 宽度估算', () => {
  it('双人名条比单人宽，宽标签要留出更多位移', () => {
    expect(estimateNameTagHalfWidth('小熊 · 小兔')).toBeGreaterThan(
      estimateNameTagHalfWidth('小熊'),
    );
  });
});
