/**
 * 状态变化原语（动作层的数据表）。
 *
 * 与 `MOTION_PRESETS` 的分工：那八个是"注意力动效"（焦点、镜头、揭示），
 * 回答"看哪里"；这里的十五个是"状态变化"，回答"发生了什么"。
 * 两者的键都是封闭集——渲染器只按键分派，绝不从旁白文本里猜。
 *
 * 加一个原语 = 加一条渲染实现（`science-stage.tsx` 的 `transformFor`），
 * 加一个词 = 加一条数据（下面的 `VERB_PRIMITIVES`）。两者都不涉及主题分支。
 */

export const TRANSFORM_PRIMITIVES = [
  'grow',
  'shrink',
  'stretch',
  'compress',
  'break',
  'split',
  'merge',
  'flow',
  'fall',
  'rise',
  'rotate',
  'pour',
  'melt',
  'emit',
  'bounce',
] as const;

export type TransformPrimitive = (typeof TRANSFORM_PRIMITIVES)[number];

/**
 * 形变方向：渲染端据此选基线几何，而不是只靠动画进度区分状态。
 * 「拉长」「缩回」是同一主体的两个状态，若两个占位卡都从同一中性形状起步，
 * 任意一帧抽出来都可能长得一样（task 48 scene-4 连续三轮 QA 都命中）。
 */
export const PRIMITIVE_TRENDS: Partial<Record<TransformPrimitive, 'expand' | 'contract'>> = {
  grow: 'expand',
  stretch: 'expand',
  shrink: 'contract',
  compress: 'contract',
};

export type VerbPrimitiveRule = {
  primitive: TransformPrimitive;
  pattern: RegExp;
};

/**
 * 动词 → 原语。顺序有意义：先匹配"终态"类（融化/破/倒），再匹配"过程"类。
 * 例如「胀破」应判 break 而不是 grow——孩子看到的是破掉的那一刻。
 *
 * 这张表只服务编译层（把旁白/标签收敛成原语），渲染层拿到的永远是原语键。
 */
export const VERB_PRIMITIVES: VerbPrimitiveRule[] = [
  { primitive: 'melt', pattern: /融化|熔化|化掉|化成水|melt/i },
  { primitive: 'break', pattern: /破了|胀破|撑破|爆裂|炸开|裂开|碎了|burst|pop(?!s)/i },
  { primitive: 'pour', pattern: /倒进|倒入|浇水|浇灌|灌进|pour/i },
  { primitive: 'split', pattern: /分成|拆成|拆开|切成|分开成|split/i },
  { primitive: 'merge', pattern: /混合|合在一起|搅拌|溶解|融进|mix|dissolve/i },
  { primitive: 'stretch', pattern: /拉长|伸长|变长|拉长成|拉伸|stretch/i },
  { primitive: 'compress', pattern: /压扁|压紧|缩短|压缩|挤扁|compress|squash/i },
  { primitive: 'shrink', pattern: /缩小|变小|缩回|变短|收缩|shrink/i },
  { primitive: 'grow', pattern: /吹大|吹成|变大|长大|膨胀|扩张|鼓起来|越长越大|grow|expand|inflate/i },
  { primitive: 'rise', pattern: /蒸发|升空|升起|飘起来|飞上天|往上飘|rise|evaporat/i },
  { primitive: 'fall', pattern: /落下|掉下|下沉|沉入|降下|fall|sink/i },
  { primitive: 'flow', pattern: /流动|流进|流出|流淌|流向|flow/i },
  { primitive: 'rotate', pattern: /旋转|转动|转圈|自转|rotate|spin/i },
  { primitive: 'emit', pattern: /发出.{0,3}(声音|光)|发光|照亮|响起|照射|emit|shine/i },
  { primitive: 'bounce', pattern: /弹起|弹回|弹跳|回弹|跳起来|bounce/i },
];

/** 体积/形变/相变类动词：出现这些词的句子，分镜必须声明 swell 或 action。 */
export const TRANSFORM_INTENT_PATTERN = new RegExp(
  VERB_PRIMITIVES.map((rule) => rule.pattern.source).join('|'),
  'i',
);

/** 文本 → 原语。找不到返回 undefined：编译层据此记录降级，不猜测。 */
export function primitiveForPhrase(text: unknown): TransformPrimitive | undefined {
  const source = String(text ?? '');
  if (!source) return undefined;
  const hit = VERB_PRIMITIVES.find((rule) => rule.pattern.test(source));
  return hit?.primitive;
}

/** 一段文本里出现的全部原语（去重、按表内顺序）。 */
export function primitivesInText(text: unknown): TransformPrimitive[] {
  const source = String(text ?? '');
  if (!source) return [];
  return VERB_PRIMITIVES.filter((rule) => rule.pattern.test(source)).map((rule) => rule.primitive);
}

/** 体积变化的方向 → 原语。scene-graph 的 swell 只有两个取值。 */
export function primitiveForSwell(swell: string | undefined): TransformPrimitive | undefined {
  if (swell === 'grow') return 'grow';
  if (swell === 'shrink') return 'shrink';
  return undefined;
}