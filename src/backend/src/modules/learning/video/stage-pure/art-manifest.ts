/* eslint-disable */
// 自动生成，请勿手改。来源：src/video-remotion/src/stage/art-manifest.ts
// 重生成：cd src/backend && npm run sync:three-stage
/**
 * 素材清单：名字 → 内置道具 id。
 *
 * 事实来源是渲染端：后端通过 `sync:three-stage` 拿到同一份映射，用于仲裁与预检，
 * 不再维护第二份白名单。这里只登记"内置道具叫什么"，不登记"能不能画"——
 * 能画与否由 `prop-art.ts` 的 PROP_BUILTIN_MARKUP 决定，两者在同步脚本里核对。
 *
 * 纯数据 + 纯函数，无 React/Remotion 依赖。
 */

/** 内置道具 id：必须与 `prop-art.ts` 的 PROP_BUILTIN_MARKUP 完全一致（同步脚本会核对）。 */
export const BUILTIN_PROP_IDS = [
  'ball',
  'cookie',
  'apple',
  'banana',
  'book',
  'block',
  'table',
  'slide',
  'star',
  'heart',
] as const;

/**
 * 中文名/别名 → 道具 id。
 *
 * 只收"分镜里可能写成名字"的叫法；英文 id 自身也登记，便于模型直接写 id。
 * 不在这里做分词或词形推断：命中不了就走占位件，让缺失可见。
 */
const ALIASES: Record<string, readonly string[]> = {
  ball: ['皮球', '足球', '球', 'ball'],
  cookie: ['饼干', '小饼干', 'cookie'],
  apple: ['苹果', 'apple'],
  banana: ['香蕉', 'banana'],
  book: ['书', '书本', '绘本', '图书', 'book'],
  block: ['积木', '积木块', 'block'],
  table: ['桌子', '桌', 'table'],
  slide: ['滑梯', '滑梯架', 'slide'],
  star: ['星星', 'star'],
  heart: ['爱心', 'heart'],
};

export const PROP_LABEL_TO_ID: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  const allowed = new Set<string>(BUILTIN_PROP_IDS);
  for (const [id, names] of Object.entries(ALIASES)) {
    if (!allowed.has(id)) continue;
    for (const name of names) out[name.toLowerCase()] = id;
  }
  return out;
})();

/**
 * 名字 → 内置道具 id。精确命中优先，其次是最长别名被名字包含
 * （「彩色积木」→ block，「一本绘本」→ book）。
 */
export function builtinPropIdFor(label: string): string | null {
  const text = String(label || '').trim().toLowerCase();
  if (!text) return null;
  const exact = PROP_LABEL_TO_ID[text];
  if (exact) return exact;
  let best: { id: string; length: number } | null = null;
  for (const [alias, id] of Object.entries(PROP_LABEL_TO_ID)) {
    if (!alias || !text.includes(alias)) continue;
    if (!best || alias.length > best.length) best = { id, length: alias.length };
  }
  return best ? best.id : null;
}
