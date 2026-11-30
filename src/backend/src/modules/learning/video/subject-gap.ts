import { quoteRange, stripPunctuation } from './scene-contract';

/**
 * 旁白主体缺口：旁白点名了、分镜却没有声明承载的主体。
 *
 * 机制与契约的 quote 绑定同构，遵守方案 §0.1：
 *  - 「旁白里点了谁」由模型抽取，**必须是旁白里逐字出现的片段**（quoteRange 核对）；
 *  - 「分镜声明了谁」只读结构化字段（props / performance.actors / sceneGraph /
 *    figure / 模板参数里的字符串），不做任何同义词、量词、名词匹配；
 *  - 覆盖判定只比较字符串包含关系。
 * 本文件不出现任何物品、动物、场景的名字（contract-guards.spec 守卫）。
 */

type Rec = Record<string, unknown>;

const asRec = (value: unknown): Rec | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : null;

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const textOf = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim();

/** 单个主体片段的长度上限：超过它多半是整句话，不是"一个主体" */
export const SUBJECT_QUOTE_MAX_LENGTH = 8;
/** 单幕最多追踪的主体数：与一幕能承载的道具 + 角色容量同量级 */
export const SUBJECT_MAX_PER_SCENE = 6;

/** 一幕里所有「声明了要画出来」的名字 */
export function declaredSubjectLabels(scene: unknown): string[] {
  const s = asRec(scene);
  if (!s) return [];
  const out: string[] = [];
  const push = (value: unknown) => {
    const text = textOf(value);
    if (text) out.push(text);
  };

  for (const prop of asList(s.props)) {
    if (typeof prop === 'string') push(prop);
    else {
      const p = asRec(prop);
      if (p) {
        push(p.name);
        push(p.label);
      }
    }
  }
  const performance = asRec(s.performance);
  for (const actor of asList(performance?.actors)) {
    const a = asRec(actor);
    if (a) push(a.label);
  }
  for (const action of asList(performance?.actions)) {
    const a = asRec(action);
    for (const actor of asList(a?.actors)) push(asRec(actor)?.label);
  }
  for (const actor of asList(asRec(s.interaction)?.actors)) push(asRec(actor)?.label);
  for (const node of asList(asRec(s.sceneGraph)?.nodes)) {
    const n = asRec(node);
    if (n) {
      push(n.label);
      push(n.subject);
    }
  }
  const figure = asRec(s.figure);
  for (const label of asList(figure?.labels)) push(asRec(label)?.text);
  for (const shape of asList(figure?.shapes)) push(asRec(shape)?.subject);

  // 原生模板的参数里也会点名主体（characters / items 一类的字符串数组）
  const params = asRec(asRec(s.animationTemplate)?.params);
  if (params) {
    for (const value of Object.values(params)) {
      if (typeof value === 'string') push(value);
      else for (const item of asList(value)) if (typeof item === 'string') push(item);
    }
  }
  return out;
}

/**
 * 把模型抽取的主体清单收敛成"旁白里真实存在的片段"。
 * 不在旁白里的（模型自己编的、改写过的）一律丢弃——它们没法被核对。
 */
export function normalizeSubjectQuotes(raw: unknown, narration: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of asList(raw)) {
    const quote = textOf(typeof item === 'string' ? item : asRec(item)?.quote);
    const stripped = stripPunctuation(quote);
    if (!stripped || stripped.length > SUBJECT_QUOTE_MAX_LENGTH) continue;
    if (!quoteRange(narration, quote)) continue;
    if (seen.has(stripped)) continue;
    seen.add(stripped);
    out.push(quote);
    if (out.length >= SUBJECT_MAX_PER_SCENE) break;
  }
  return out;
}

/** 旁白点名、但没有任何声明承载的主体（包含关系，任一方向） */
export function findSubjectGaps(scene: unknown, quotes: string[]): string[] {
  const labels = declaredSubjectLabels(scene)
    .map((label) => stripPunctuation(label))
    .filter(Boolean);
  return quotes.filter((quote) => {
    const q = stripPunctuation(quote);
    if (!q) return false;
    return !labels.some((label) => label.includes(q) || q.includes(label));
  });
}
