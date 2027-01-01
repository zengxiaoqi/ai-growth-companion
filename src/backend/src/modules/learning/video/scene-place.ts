/**
 * 场景地点名推断。
 *
 * 素材第二期的背景生成链只在场景**声明了具体地点名**时才工作
 * （`visual-asset.service` 的 `buildEnvironmentRequests` 不声明就不发请求）。
 * 但分镜长期只写 `background.type`（day/night/indoor/seasonal）——那是"什么时候、
 * 室内还是户外"，不是"在哪儿"。于是旁白说着"海边沙滩上"，画面还是渲染器的
 * 默认公园：背景生成链在真实课程里永远不触发。
 *
 * 地点名因此必须从文本里读出来，而不是指望每篇课程的分镜恰好多写一个 name。
 * 这里只放**通用领域规则**：一张"幼儿课程里会出现的具体地点"词表，按具体程度
 * 排序（一句话里说了两个地点时取更具体的那个——和 `video/scene-venue.ts`
 * 里"森林 > 草地"是同一条理由：草地可以是森林的一部分）。词表是数据不是映射：
 * 加一个地点只加一行，任何调用方都不用改。
 *
 * 词表按"这个地点归谁画"分三类，这条边界是刻意的：
 *
 *  1. **已有素材库场景图**（森林/草原/河边，`ownedBy: 'library'`）：作者画好的
 *     本地场景图就是它的正确画面，再生成一张是浪费，画风还会跟其它课不一致；
 *  2. **已有场地世界**（公园/教室，`ownedBy: 'venue'`）：渲染层的 WorldLayer
 *     配方画出了带滑梯、课桌、树木的完整世界，角色也按那个世界的坐标站位；
 *     用一张静态生成图（或缺图占位）顶掉它，比没有背景素材更糟；
 *  3. **没有任何机制负责**（沙滩、海底、雪地、沙漠、农场、太空、厨房…）：
 *     这才是 #168 背景链真正要补的洞——按名字生成，失败给带原名的占位。
 *
 * 第 1、2 类仍然留在词表里（`findScenePlaceRule` 能反查到），因为**显式声明**
 * 的地点名（分镜自己写了 `background.name`）依旧该按那条路解析；只有"从文本
 * 推出来的隐含地点"不接管它们——推断存在的意义是补缺，不是抢别人的地盘。
 *
 * 明确不猜的东西：
 *  - 时段（白天/夜晚/室内）不是地点，由 `background.type` 负责；
 *  - 单字（海/山/河/床）可能是人名或词的一部分（"小海"），一律不收；
 *  - 泛称（家/外面/这里）不够具体，不收——没有明确地点就不生成，
 *    不占位、不烧预算。
 *
 * 纯函数、无依赖、不碰渲染层：词表和优先级可以用单测钉死。
 */

export type ScenePlaceRule = {
  /** 进入生成链的地点名，也是失败占位上显示的名字 */
  name: string;
  /** 通用领域词（中英混排，英文按小写比较） */
  keywords: readonly string[];
  /**
   * 这个地点已经由谁的画面负责。有它就**不会**被文本推断成新声明，
   * 但仍然可以按显式声明的名字反查到（见 `findScenePlaceRule`）。
   */
  ownedBy?: 'library' | 'venue';
  /**
   * 素材库（本地场景图）覆盖这个地点时，对应的既有环境档位。
   * 显式声明这个地点名时用它复用现成场景图，不新画一张。
   */
  habitat?: 'forest' | 'grassland' | 'river' | 'night';
};

/**
 * 地点词表，**顺序即优先级**（最具体的在前）。
 *
 * 只收"孩子能指认的地方"，不收角色、道具、天气和时段：一旦收进来，
 * 讲数数、讲情绪的课也会被配上一张风景图。
 */
export const SCENE_PLACES: readonly ScenePlaceRule[] = [
  {
    name: '海底',
    keywords: [
      '海底', '深海', '水下', '珊瑚礁', '海底世界',
      'seabed', 'underwater', 'coral reef', 'ocean floor',
    ],
  },
  {
    name: '海边沙滩',
    keywords: ['海边', '沙滩', '海滩', '海岸', '椰林', 'seaside', 'beach', 'seashore', 'shore'],
  },
  {
    name: '海洋',
    keywords: ['海洋', '大海', '海里', 'ocean', 'open sea'],
  },
  {
    name: '河边',
    ownedBy: 'library',
    habitat: 'river',
    keywords: [
      '河边', '河岸', '河畔', '小河', '溪边', '小溪',
      '湖边', '湖畔', '池塘', 'riverside', 'river', 'lakeside', 'pond',
    ],
  },
  {
    name: '森林',
    ownedBy: 'library',
    habitat: 'forest',
    keywords: ['森林', '树林', '丛林', '林子', '林间', '树丛', '灌木丛', 'forest', 'jungle', 'woods'],
  },
  {
    name: '草原',
    ownedBy: 'library',
    habitat: 'grassland',
    keywords: [
      '草原', '草地', '草坪', '牧场', '田野', '麦田', '花田',
      'meadow', 'grassland', 'prairie',
    ],
  },
  {
    name: '雪地',
    keywords: [
      '雪地', '雪原', '雪山', '下雪', '雪花', '堆雪人', '冰面', '冰川',
      'snowy', 'snowfield', 'glacier',
    ],
  },
  {
    name: '沙漠',
    keywords: ['沙漠', '沙丘', '绿洲', 'desert', 'dune'],
  },
  {
    name: '农场',
    keywords: ['农场', '农田', '菜地', '果园', '谷仓', 'farm', 'barn', 'orchard'],
  },
  {
    name: '公园',
    ownedBy: 'venue',
    keywords: ['公园', '游乐场', 'playground', 'park'],
  },
  {
    name: '教室',
    ownedBy: 'venue',
    keywords: ['教室', '课堂', '课桌', '黑板', 'classroom', 'schoolyard'],
  },
  {
    name: '太空',
    keywords: ['太空', '宇宙', '月球', '火星', '星球', 'outer space', 'spaceship', 'planet'],
  },
  {
    name: '厨房',
    keywords: ['厨房', '灶台', 'kitchen'],
  },
  {
    name: '卧室',
    keywords: ['卧室', '客厅', '浴室', '洗手间', 'bedroom', 'living room', 'bathroom'],
  },
  {
    name: '街道',
    keywords: ['街道', '马路', '路口', 'street', 'road'],
  },
];

function normalizeText(texts: string | readonly (string | null | undefined)[]): string {
  const list = typeof texts === 'string' ? [texts] : texts;
  return list
    .filter((text): text is string => typeof text === 'string' && text.length > 0)
    .join(' ')
    .toLowerCase();
}

const ASCII_KEYWORD = /^[\x20-\x7e]+$/;

/**
 * 关键词命中。
 *
 * 中文按子串（中文没有词边界，且"海边沙滩"这种复合词必须能被"沙滩"命中）；
 * 英文按词边界——`pond` 不能命中 `respond`，`shore` 不能命中 `underscore`。
 * 画面描述里的英文常是整句，子串匹配会凭空多出地点。
 */
function matchesKeyword(text: string, keyword: string): boolean {
  const needle = keyword.toLowerCase();
  if (!ASCII_KEYWORD.test(needle)) return text.includes(needle);
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`).test(text);
}

/**
 * 从幕的文本里读出**需要新画面**的具体地点名。读不到返回 null —— **不是**默认地点：
 * 调用方必须保持"没有声明就不生成"。
 *
 * 已有归属的地点（素材库/场地世界，见 `ownedBy`）返回 null：推断只补缺，
 * 不去抢已经有更好画法的地方。
 *
 * @param texts 这一幕的全部文本（标题/旁白/屏幕字/画面描述…），按任意顺序拼起来
 */
export function inferScenePlaceName(
  texts: string | readonly (string | null | undefined)[],
): string | null {
  const text = normalizeText(texts);
  if (!text.trim()) return null;
  for (const place of SCENE_PLACES) {
    if (place.ownedBy) continue;
    if (place.keywords.some((keyword) => matchesKeyword(text, keyword))) {
      return place.name;
    }
  }
  return null;
}

/** 按地点名反查词表条目（显式声明的 name 也走这条，才能复用库里已有的场景图）。 */
export function findScenePlaceRule(name: string): ScenePlaceRule | undefined {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return undefined;
  return SCENE_PLACES.find((place) => place.name.toLowerCase() === key);
}
