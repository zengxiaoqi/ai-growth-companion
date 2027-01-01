/**
 * 场景环境声明：把"这一幕发生在哪里"从**声明**变成画面事实。
 *
 * 两条来源，优先级固定，和道具/演员的规则一致（先声明，再兜底）：
 *
 *   1. 分镜声明的环境名（`background`）——由写分镜的模型给，自由字符串。
 *      它是**唯一开放的路**：加一片海、一条街，不需要改代码；名字会进素材解析链
 *      （库命中 → AssetGen 生成 → 带原名的显式占位），命中的图**整幅铺满**画面。
 *   2. 没有声明时的关键词兜底——只服务老分镜，随老任务淘汰。
 *
 * 这一层单独抽出来的原因是它曾经在路上蒸发了：`generate-video-content` 的
 * `sanitizeScene` 是分镜进入下游的**唯一白名单**，而它没有 `background` 字段，
 * 于是模型即使写了"海边沙滩"，到装配层 `scene.background` 永远是 undefined：
 * 声明没传 → 素材链不跑 → 渲染退回关键词 → `HABITAT_KEYWORDS` 里又没有"海"，
 * 最终 world 落到 forest/meadow。成片就是"旁白说沙滩，画面是公园"。
 *
 * 所以这里做两件事，都只认数据、不认主题：
 *  - 读声明（字符串或 {name}）；
 *  - 判定"环境是否已经从声明里定下来"（定了就不该再被关键词改判）。
 */

import { matchKeyword, HABITAT_KEYWORDS } from '../visual-keywords.config';

export type DeclaredEnvironment = {
  /** 声明里的环境名（自由字符串），没有声明时为空 */
  background?: string;
  /** 装饰层（水面反光、沙粒这类），可以小，不影响主体构图 */
  overlays: string[];
};

const textOf = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

/**
 * 从场景（或课程包同名幕）里读环境声明。
 *
 * 只认显式字段：不从旁白猜"应该是海边"——猜出来的环境会把"讲海星"的抽象课
 * 也塞进沙子里。声明是事实，关键词只负责没声明的幕。
 */
export function declaredEnvironmentOf(scene: any): DeclaredEnvironment {
  const props = scene?.props ?? scene?.visual?.props;
  const rawBackground = scene?.background ?? scene?.visual?.background;
  const background =
    textOf(rawBackground) ||
    textOf(rawBackground?.name) ||
    textOf(rawBackground?.label);
  const rawOverlays = scene?.overlays ?? scene?.visual?.overlays;
  const overlays = [
    ...(Array.isArray(rawOverlays) ? rawOverlays : []).map((item: any) =>
      textOf(item) || textOf(item?.name) || textOf(item?.label),
    ),
    ...(Array.isArray(props)
      ? props
          .filter((prop: any) => ['overlay', 'decoration'].includes(prop?.kind))
          .map((prop: any) => textOf(prop?.name) || textOf(prop?.label))
      : []),
  ].filter(Boolean);
  return {
    ...(background ? { background } : {}),
    overlays: Array.from(new Set(overlays)),
  };
}

/**
 * 文本里的环境线索（老分镜兜底）。
 *
 * 与 `HABITAT_KEYWORDS` 同源：不在这里另写一份词表，否则"加一个环境"就要改两处，
 * 而两处总有一处会漏——漏的那次表现为"声明了却还是草地"。
 */
export function environmentCue(text: string): string | null {
  return matchKeyword(String(text || ''), HABITAT_KEYWORDS);
}

/**
 * 环境是否已由声明定下。
 *
 * 声明了具体环境名时，关键词不许再改判：旁白提到"草地"不能把已声明的海边
 * 换成草原（这正是"绿色草地上…"把地点判错的同一类事故）。
 */
export function hasDeclaredEnvironment(env: DeclaredEnvironment | undefined): boolean {
  return !!env?.background;
}
