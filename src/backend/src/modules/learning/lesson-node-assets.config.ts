/**
 * 关系图节点的教学素材规则表。
 *
 * 同一个 subject（蜗牛壳/牵牛花）在不同卡片里要讲不同概念——长大、花纹、缩壳、
 * 裂开——这些差异是数据，不是渲染分支：新增概念只加一行规则，不改服务代码。
 * 匹配顺序固定：节点自己的外部形态变体 → 节点 label 规则 → 整幕上下文规则 → 默认素材。
 */
export type NodeAssetRule = {
  pattern: RegExp;
  asset: string;
};

export type NodeAssetFamily = {
  /** 便于测试与降级归因引用的稳定 id */
  id: string;
  /** 该家族服务哪些节点：对「label subject」合并文本做匹配 */
  subject: RegExp;
  /** 显式外观变体（如白玉/条纹/缩壳蜗牛）优先于概念规则 */
  variantAnimal?: 'snail';
  /** 节点自己点名了与素材无关的形态（如「盛开的牵牛花」）时整体跳过 */
  skipNode?: RegExp;
  /** 节点 label 命中的概念规则，按数组顺序取第一条 */
  node?: NodeAssetRule[];
  /** 节点没点名时，只有整幕上下文在讲这个形态才用 */
  context?: NodeAssetRule[];
  /** 上下文里出现这些词时 context 规则失效（同幕花苞与盛开并存） */
  skipContext?: RegExp;
  /** 主体命中即使用的兜底素材（如羊角恒为螺旋角） */
  defaultAsset?: string;
};

export const LESSON_NODE_ASSET_FAMILIES: NodeAssetFamily[] = [
  {
    id: 'snail-shell-concepts',
    subject: /蜗牛|壳口|壳纹|缩进壳里|snail/i,
    variantAnimal: 'snail',
    node: [
      // 「正在爬」不能被同幕「缩进壳里」的上下文染成缩壳造型
      { pattern: /爬|走|背|探头|伸头|crawl|walk|carry/i, asset: 'assets/lesson/animals/snail-generic.svg' },
      { pattern: /缩|躲|休息|retract|hide|rest/i, asset: 'assets/lesson/animals/snail-retracted.svg' },
      { pattern: /啄裂|裂纹|不安全|crack/i, asset: 'assets/lesson/animals/snail-shell-cracked.svg' },
      { pattern: /长大|新壳|一圈比一圈|壳口.*(?:长|大)|grow|new\s+shell/i, asset: 'assets/lesson/animals/snail-shell-growth.svg' },
      { pattern: /花纹|螺旋|生长线|spiral|growth\s+line/i, asset: 'assets/lesson/animals/snail-shell-pattern.svg' },
    ],
  },
  {
    id: 'morning-glory-bud',
    subject: /牵牛花|晨光花|morning\s+glory/i,
    skipNode: /盛开|开放|open\s+flower/i,
    node: [
      { pattern: /花苞|未开|卷曲|螺旋|bud|spiral/i, asset: 'assets/lesson/objects/morning-glory-bud.svg' },
    ],
    context: [
      { pattern: /花苞|未开|卷曲|螺旋|bud|spiral/i, asset: 'assets/lesson/objects/morning-glory-bud.svg' },
    ],
    skipContext: /盛开|开放|open\s+flower/i,
  },
  {
    id: 'ram-horn-spiral',
    subject: /羊角|ram(?:'s)?\s+horn/i,
    defaultAsset: 'assets/lesson/objects/ram-horn-spiral.svg',
  },
];