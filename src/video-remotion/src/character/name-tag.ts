/**
 * 角色名条的位置仲裁。
 *
 * 名条此前只避开标题带，不知道同一幕还有对话气泡。气泡固定在画面上部，
 * 角色在近景/双人幕里的头顶也在那里——两者重叠时名条被气泡盖住（任务
 * 84/85 连续判 major）。
 *
 * 避让的第一约束是"名条必须挨着它命名的角色"。把名条整体挪到气泡另一侧
 * 能避开气泡，却会把它推到离角色几百像素的地方（任务 87 反过来判 major：
 * 标签飘在画面中上部，与角色失去视觉联系）。所以这里按"贴着角色的三个
 * 位置"依次试：
 *
 *   1. 头顶上方（默认位置，经典排法）；
 *   2. 头侧（耳际高度）：气泡挡住头顶时最常见的可用位置；
 *   3. 头下方（下巴以下）：气泡又高又宽时的兜底。
 *
 * 三个都放不下时宁可与气泡有一点点重叠，也不把名条丢到远处或干脆不画：
 * 它标识的是"这个人是谁"，脱离角色的标签比轻微遮挡更难读。
 *
 * 只依赖角色几何与"气泡占据的矩形"，不认识台词、角色或课程内容。
 */

export type OverlayRect = { x: number; y: number; width: number; height: number };

/** 与名条 JSX 的 fontSize/padding 保持一致 */
export const TAG_FONT_SIZE = 34;
export const TAG_PADDING_X = 26;

/** 名条高度上限：34px 字 + 上下 8px padding，取整后不用测量 DOM */
export const TAG_HEIGHT = 50;
/** 名条中心距画面左右边缘的最小距离（与旧实现同一安全区） */
const TAG_SAFE_X = 140;
/** 名条与气泡之间留的白 */
const TAG_GAP = 12;
/** 侧挂时名条与头部外缘的间距 */
const TAG_SIDE_GAP = 16;
/** 侧挂时名条顶边从头顶往下让出的距离 */
const TAG_HEAD_OFFSET = 8;

/** 全角按 1em、半角与间隔点按约 0.5em 估宽，用于避让而不是排版 */
const charEm = (ch: string): number => {
  if (ch === '·' || ch === ' ') return 0.5;
  const code = ch.codePointAt(0) ?? 0;
  return code > 0x2e7f ? 1 : 0.56;
};

export function estimateNameTagHalfWidth(label: string): number {
  const em = Array.from(label).reduce((sum, ch) => sum + charEm(ch), 0);
  return (em * TAG_FONT_SIZE) / 2 + TAG_PADDING_X;
}

/**
 * 名条落点。返回 { x, y }：x 是名条中心，y 是名条底边（JSX 用
 * translate(-50%, -100%)）。永远贴着角色：三个候选位置都不行时退回
 * 头顶位置，允许与气泡轻微重叠。
 *
 * `obstacles` 是同一幕里别的角色的头部矩形。双人/群像幕两个头常常只隔
 * 一个肩宽，贴头侧的避让会正好落到同伴头顶——"小熊"贴在兔子头上比压着
 * 气泡更误导（任务 89 判 major）。候选位置对气泡和别人的头一视同仁。
 */
export function placeNameTag(input: {
  label: string;
  headX: number;
  /** 角色头顶的屏幕 y（名条底边以此为基准） */
  headTop: number;
  /** 头部横向半径（屏幕像素），决定侧挂位置与头部的间距 */
  headHalfWidth: number;
  stageWidth: number;
  titleBandBottom: number;
  bubble?: OverlayRect;
  /** 其他角色的头部矩形（不能再把标签挂到别人头上） */
  obstacles?: OverlayRect[];
}): { x: number; y: number } {
  const { label, headX, headTop, headHalfWidth, stageWidth, titleBandBottom, bubble } = input;
  const obstacles = input.obstacles ?? [];
  const half = estimateNameTagHalfWidth(label);
  const clampX = (value: number): number =>
    Math.min(stageWidth - TAG_SAFE_X, Math.max(TAG_SAFE_X, value));
  const topLimit = titleBandBottom + 64;

  const overlaps = (x: number, bottom: number, rect: OverlayRect): boolean =>
    bottom > rect.y &&
    bottom - TAG_HEIGHT < rect.y + rect.height &&
    x + half > rect.x &&
    x - half < rect.x + rect.width;
  const blocked = (x: number, bottom: number): boolean =>
    obstacles.some((rect) => overlaps(x, bottom, rect)) ||
    (!!bubble && overlaps(x, bottom, bubble));

  const above = { x: clampX(headX), y: Math.max(topLimit, headTop - 14) };
  if (!blocked(above.x, above.y)) return above;

  // 侧挂：贴在头部左右外缘，竖直位置对齐头顶略下，避开上方的气泡
  const besideY = Math.max(topLimit, headTop + TAG_HEAD_OFFSET + TAG_HEIGHT);
  const rawLeft = headX - headHalfWidth - TAG_SIDE_GAP - half;
  const rawRight = headX + headHalfWidth + TAG_SIDE_GAP + half;
  const inSafe = (x: number): boolean => x >= TAG_SAFE_X && x <= stageWidth - TAG_SAFE_X;
  const bubbleCenter = bubble ? bubble.x + bubble.width / 2 : headX;
  const sides = bubbleCenter > headX ? [rawLeft, rawRight] : [rawRight, rawLeft];
  for (const x of sides) {
    if (inSafe(x) && !blocked(x, besideY)) return { x, y: besideY };
  }

  // 兜底：下巴以下。贴着头，不与气泡争上部空间
  const belowY = Math.max(topLimit, headTop + headHalfWidth * 2 + TAG_GAP + TAG_HEIGHT);
  if (!blocked(clampX(headX), belowY)) return { x: clampX(headX), y: belowY };

  return above;
}
