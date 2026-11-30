/* eslint-disable */
// 自动生成，请勿手改。来源：src/video-remotion/src/stage/action-params.ts
// 重生成：cd src/backend && npm run sync:three-stage
/**
 * 教学动作场景（action.*）的参数契约与归一化。纯 TS，无 React/remotion 依赖。
 *
 * 这份文件是契约的**唯一来源**：
 *  - 渲染端（ActionScene）用它把任意 params 收敛成可画的结构；
 *  - 后端用 sync-three-stage 脚本拷贝的副本（video/stage-pure/）做分镜校验：
 *    LLM 给的 params 不合格 → 先归一化补齐；补不齐（fatal）→ 丢弃模板，回退到旧路径，
 *    而不是渲染出一屏空画面。
 *
 * 为什么按"教学动作"而不是按"主题"划分模板：
 * 主题是开放集合，模板永远写不完；教学动作（展示/对比/数数/分类/步骤/因果/变化/
 * 提问/回顾）是有限集合，且几乎所有幼儿知识点都能表达成其中一种。
 */

import { CAMERA_MOVES, isCameraMove, type CameraMove } from "./camera";
import { isThemeId, THEME_IDS, type ThemeId } from "./themes";
import { lookupEmoji } from "./emoji-lexicon";

export const ACTION_MODES = [
  "show",
  "compare",
  "count",
  "classify",
  "steps",
  "cause-effect",
  "change",
  "quiz",
  "recap",
  "track",
] as const;
export type ActionMode = (typeof ACTION_MODES)[number];

export const ACTION_TEMPLATE_PREFIX = "action.";

export const actionTemplateId = (mode: ActionMode): string => `${ACTION_TEMPLATE_PREFIX}${mode}`;

export function actionModeOfTemplate(id: unknown): ActionMode | null {
  if (typeof id !== "string" || !id.startsWith(ACTION_TEMPLATE_PREFIX)) return null;
  const mode = id.slice(ACTION_TEMPLATE_PREFIX.length);
  return (ACTION_MODES as readonly string[]).includes(mode) ? (mode as ActionMode) : null;
}

export type ActionSubject = {
  name: string;
  emoji: string;
};
export type ActionStep = { text: string; emoji: string };
export type ActionRow = { label: string; left: string; right: string };

/**
 * 编号轨道：cells 是画面上的格子文字，path 是走格顺序（缺省按书写顺序），
 * highlight 是要强调的格子。`quote` 不绘制，只用于与旁白数字对账。
 */
export type ActionTrack = {
  cells: string[];
  runner?: string;
  path?: number[];
  highlight?: number[];
  quote?: string;
};

export type ActionParams = {
  theme: ThemeId;
  camera: CameraMove;
  subjects: ActionSubject[];
  /**
   * 主角条：旁白/演出里的角色（小熊、小兔…）不在本幕主体里时，由后端补进来，
   * 渲染在画面左侧。只收有 emoji 的——画不出来的角色交给推导出的演出舞台。
   */
  cast: ActionSubject[];
  /** show：围绕主体的特征标注 */
  features: string[];
  /** compare：对比行 */
  rows: ActionRow[];
  /** compare：左右主体的相对大小 */
  sizes: [number, number];
  /** count */
  count: number;
  unit: string;
  /** classify */
  groups: { label: string; items: ActionSubject[] }[];
  /** steps */
  steps: ActionStep[];
  /** cause-effect */
  cause: ActionStep;
  effect: ActionStep;
  /** change */
  stages: ActionStep[];
  /** quiz */
  question: string;
  options: ActionStep[];
  answerIndex: number;
  /** recap */
  points: string[];
  /** track */
  track?: ActionTrack;
};

export type NormalizeResult = {
  params: ActionParams;
  /** 已自动修正的问题（可记录，不影响渲染） */
  issues: string[];
  /** true = 缺少该动作必需的内容，渲染出来会是空画面，调用方应丢弃模板 */
  fatal: boolean;
};

const MAX_TEXT = 16;

const text = (value: unknown, max = MAX_TEXT): string => {
  const s = typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
  return s.replace(/\s+/g, " ").trim().slice(0, max);
};

const asArray = (value: unknown): any[] => (Array.isArray(value) ? value : []);

/**
 * 数量只来自显式 `count` 参数（数数模板自己按 count 排 N 个）。
 * 不解析名称里的数词/量词——"五只小鸭"要不要画五只，是分镜声明的事实，
 * 不是字符串里猜出来的事实（方案 §一、§4.4）。
 */
const subjectOf = (raw: unknown): ActionSubject | null => {
  const build = (name: string, declaredEmoji: string): ActionSubject => ({
    name,
    emoji: declaredEmoji || lookupEmoji(name),
  });
  if (typeof raw === "string") {
    const name = text(raw, 8);
    return name ? build(name, "") : null;
  }
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    const name = text(r.name ?? r.label ?? r.text, 8);
    if (!name) return null;
    return build(name, text(r.emoji, 8));
  }
  return null;
};

const stepOf = (raw: unknown, max = MAX_TEXT): ActionStep | null => {
  if (typeof raw === "string") {
    const t = text(raw, max);
    return t ? { text: t, emoji: lookupEmoji(t) } : null;
  }
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    const t = text(r.text ?? r.label ?? r.name ?? r.instruction, max);
    if (!t) return null;
    return { text: t, emoji: text(r.emoji, 8) || lookupEmoji(t) };
  }
  return null;
};

const list = <T>(items: unknown, map: (raw: unknown) => T | null, limit: number): T[] =>
  asArray(items)
    .map(map)
    .filter((v): v is T => v !== null)
    .slice(0, limit);

const clampNum = (value: unknown, lo: number, hi: number, fallback: number): number => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

const EMPTY_STEP: ActionStep = { text: "", emoji: "" };

const indexList = (value: unknown, cellCount: number): number[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const out = value
    .map((item) => Math.round(Number(item)))
    .filter((n) => Number.isFinite(n) && n >= 0 && n < cellCount);
  return out.length ? [...new Set(out)] : undefined;
};

/** 轨道参数既可以包在 `track` 里，也可以直接写在 params 顶层（与后端契约同口径） */
const trackOf = (r: Record<string, any>): ActionTrack | undefined => {
  const source = r.track && typeof r.track === "object" ? (r.track as Record<string, any>) : r;
  const cells = asArray(source.cells)
    .map((cell) => text(cell, 12))
    .filter(Boolean)
    .slice(0, 12);
  if (cells.length === 0) return undefined;
  const runner = text(source.runner ?? source.subject, 8);
  const quote = text(source.quote, 40);
  const path = indexList(source.path, cells.length);
  const highlight = indexList(source.highlight, cells.length);
  return {
    cells,
    ...(runner ? { runner } : {}),
    ...(path ? { path } : {}),
    ...(highlight ? { highlight } : {}),
    ...(quote ? { quote } : {}),
  };
};

/**
 * 把任意 params 收敛成 ActionParams，并判断该动作必需的内容是否齐全。
 * `fallbackSubject`：params 里没有 subjects 时用场景标题兜底（title 常常就是主体名）。
 */
export function normalizeActionParams(
  mode: ActionMode,
  raw: unknown,
  ctx: { title?: string; subjectHints?: string[] } = {},
): NormalizeResult {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>;
  const issues: string[] = [];

  const themeRaw = r.theme ?? r.bgType ?? r.background;
  const theme: ThemeId = isThemeId(themeRaw) ? themeRaw : "meadow";
  if (themeRaw !== undefined && !isThemeId(themeRaw)) {
    issues.push(`unknown theme "${String(themeRaw)}", using meadow (allowed: ${THEME_IDS.join("/")})`);
  }
  const cameraRaw = r.camera ?? r.cameraMove;
  const camera: CameraMove = isCameraMove(cameraRaw) ? cameraRaw : "drift";
  if (cameraRaw !== undefined && !isCameraMove(cameraRaw)) {
    issues.push(`unknown camera "${String(cameraRaw)}", using drift (allowed: ${CAMERA_MOVES.join("/")})`);
  }

  let subjects = list(r.subjects ?? r.characters ?? r.items, subjectOf, 6);
  if (subjects.length === 0 && r.subject) {
    const one = subjectOf(r.subject);
    if (one) subjects = [one];
  }
  // 分镜里已有的画面主体（sceneGraph 节点等）：词典认得的才采用，最多 4 个
  if (subjects.length === 0 && ctx.subjectHints?.length) {
    const hinted = list(ctx.subjectHints, subjectOf, 8)
      .filter((s) => s.emoji)
      .slice(0, 4);
    if (hinted.length > 0) {
      subjects = hinted;
      issues.push("subjects missing, derived from scene graph");
    }
  }
  if (subjects.length === 0 && ctx.title) {
    const one = subjectOf(ctx.title.slice(0, 8));
    if (one && one.emoji) {
      subjects = [one];
      issues.push("subjects missing, derived from title");
    }
  }

  const track = mode === "track" ? trackOf(r) : undefined;
  if (subjects.length === 0 && track?.runner) {
    const runner = subjectOf(track.runner);
    if (runner) {
      subjects = [runner];
      issues.push("subjects missing, derived from track runner");
    }
  }

  const sizesRaw = asArray(r.sizes);
  const sizes: [number, number] = [
    clampNum(sizesRaw[0], 0.6, 1.4, 1),
    clampNum(sizesRaw[1], 0.6, 1.4, 1),
  ];

  const groups = asArray(r.groups)
    .map((g) => {
      const label = text(g?.label ?? g?.name, 8);
      const items = list(g?.items, subjectOf, 3);
      return label && items.length > 0 ? { label, items } : null;
    })
    .filter((g): g is { label: string; items: ActionSubject[] } => g !== null)
    .slice(0, 2);

  const steps = list(r.steps, (s) => stepOf(s, 18), 5);
  const stages = list(r.stages, (s) => stepOf(s, 8), 4);
  const options = list(r.options, (s) => stepOf(s, 8), 3);
  const optionCount = options.length;
  const answerIndex = optionCount
    ? Math.min(optionCount - 1, Math.max(0, Math.floor(clampNum(r.answerIndex, 0, 9, 0))))
    : 0;

  const rows = asArray(r.rows)
    .map((row) => {
      const label = text(row?.label, 6);
      const left = text(row?.left, 10);
      const right = text(row?.right, 10);
      return left && right ? { label, left, right } : null;
    })
    .filter((row): row is ActionRow => row !== null)
    .slice(0, 3);

  const count = Math.round(clampNum(r.count, 1, 10, subjects.length ? 3 : 1));

  const params: ActionParams = {
    theme,
    camera,
    subjects,
    cast: list(r.cast, subjectOf, 4).filter((member) => !!member.emoji),
    features: asArray(r.features).map((f) => text(f, 12)).filter(Boolean).slice(0, 4),
    rows,
    sizes,
    count,
    unit: text(r.unit, 3),
    groups,
    steps,
    cause: stepOf(r.cause, 14) ?? EMPTY_STEP,
    effect: stepOf(r.effect, 14) ?? EMPTY_STEP,
    stages,
    question: text(r.question, 24),
    options,
    answerIndex,
    points: asArray(r.points).map((p) => text(p, 20)).filter(Boolean).slice(0, 4),
    ...(track ? { track } : {}),
  };

  let fatal = false;
  const need = (ok: boolean, why: string) => {
    if (!ok) {
      fatal = true;
      issues.push(`action.${mode}: ${why}`);
    }
  };
  switch (mode) {
    case "show":
      need(subjects.length >= 1, "needs at least 1 subject");
      // 单个主体就是整幅画面：没有 emoji 只能画一个"字"徽章，比不用模板还差
      need(!subjects[0] || !!subjects[0].emoji, `subject "${subjects[0]?.name}" needs an emoji`);
      break;
    case "compare":
      need(subjects.length >= 2, "needs 2 subjects");
      // 两张纯文字卡（"一个人玩 / 一起玩"）不是对比画面，是两段字幕
      need(
        subjects.length < 2 || (!!subjects[0].emoji && !!subjects[1].emoji),
        "both compared subjects need an emoji",
      );
      break;
    case "count":
      need(subjects.length >= 1, "needs 1 subject to count");
      need(count >= 1, "needs count 1-10");
      need(!subjects[0] || !!subjects[0].emoji, `subject "${subjects[0]?.name}" needs an emoji`);
      break;
    case "classify":
      need(groups.length === 2, "needs exactly 2 groups with items");
      break;
    case "steps":
      need(steps.length >= 2, "needs at least 2 steps");
      break;
    case "cause-effect":
      need(!!params.cause.text && !!params.effect.text, "needs cause and effect");
      break;
    case "change":
      need(stages.length >= 2, "needs at least 2 stages");
      break;
    case "quiz":
      need(!!params.question && options.length >= 2, "needs question and 2+ options");
      break;
    case "recap":
      need(params.points.length >= 2, "needs at least 2 points");
      break;
    case "track":
      need((track?.cells.length ?? 0) >= 2, "needs at least 2 track cells");
      break;
  }
  return { params, issues, fatal };
}
