/**
 * 专用教学舞台的幕级路由数据表。
 *
 * 背景：某些主题（目前是蜗牛壳）有专门的教学舞台，只有在旁白确实在讲该主题的
 * 结构语义时才应该接管画面；练习/总结幕、或同幕并置了外部对比对象的幕，必须
 * 保留原 sceneGraph 渲染。原先这套判定是 `inferSnailShellStudyMode` 里的
 * 主题专有正则，新增第二个主题就要复制一整段。
 *
 * 现在把"主题 → 舞台模式"写成数据：路由只描述三件事——
 *   1. 哪些语义会命中该舞台（`modes` / `overrides`，按顺序取第一个）；
 *   2. 哪些结构化主体属于该舞台（`stageSubjects`，全部命中才接管）；
 *   3. 哪些词意味着"同幕还有别的东西"（`externalObjects`，命中即放弃接管）。
 *
 * 解析行文（固定顺序，与旧实现等价）：
 *   语义门槛 → 排练幕排除 → 结构化主体全在舞台内 → 无外部对象 → 模式表。
 *
 * 新增主题舞台 = 加一条路由数据；不允许再为单个主题在调用点写判断。
 */

export type StudyMode = 'spiral' | 'magnifier' | 'growth' | 'tree-rings' | 'chirality' | 'hatch' | 'count';

export interface StudyModeRule {
  mode: StudyMode;
  pattern: RegExp;
}

export interface StudyModeRoute {
  /** 命中的素材/动物 id，对应 `assetKey`。 */
  subjectIds: string[];
  /** 这些语义出现即说明本幕在讲该主题（`overrides` 命中时可绕过）。 */
  requires: RegExp;
  /** 绕过 `requires` 的强语义（例如"从卵里孵出来"不必再提壳）。 */
  overrides: StudyModeRule[];
  /** 这些 emphasis 的幕是练习/总结，保留原渲染。 */
  rehearsalEmphasis: string[];
  /** 结构化画面允许出现的主体；有任何一个不在其中即视为混入了其他主题。 */
  stageSubjects: RegExp;
  /** 旁白点名了这些外部对比对象时，即使命中专用语义也不接管。 */
  externalObjects: RegExp;
  /** 模式表，按顺序取第一个命中。 */
  modes: StudyModeRule[];
}

export const STUDY_MODE_ROUTES: StudyModeRoute[] = [
  {
    subjectIds: ['snail'],
    requires: /壳|花纹|螺旋/,
    overrides: [{ mode: 'hatch', pattern: /卵|孵出来|出生|hatch|baby\s+snail/i }],
    rehearsalEmphasis: ['summary', 'practice', 'review'],
    // 壳特写舞台允许出现的背景/教具主体。场景里出现牵牛花、树叶等对象时，
    // 说明这一幕在讲"别的东西也螺旋"，不能被替换成纯壳特写。
    stageSubjects:
      /蜗牛|壳口|壳的边缘|新壳|长大|左旋|右旋|年轮|螺旋|花纹|条纹|放大镜|保护|小小科学家|大树|树木|树干|tree|草|云|太阳|森林|地面|房子|房间/i,
    externalObjects: /牵牛花|羊角|晨光花|morning\s+glory|ram(?:'s)?\s+horn/i,
    modes: [
      { mode: 'chirality', pattern: /左旋|右旋|dextral|sinistral/i },
      { mode: 'magnifier', pattern: /放大镜|彩色条纹|深浅不同|magnif|colorful\s+bands/i },
      // “壳口”只是螺旋的终点，不等于生长；只有明确新增/长大语义才进入生长幕。
      { mode: 'growth', pattern: /新壳|壳口边缘|壳的边缘|新的一圈|\bgrows?\b|outer\s+opening\s+edge/i },
      { mode: 'tree-rings', pattern: /年轮|tree\s+rings?/i },
      { mode: 'count', pattern: /数一数|最新|观察|count\s+the\s+rings|outermost/i },
      // “慢慢长大留下的生长线”仍在讲螺旋纹，不要因为一个“长大”就把整幕换成壳口特写。
      { mode: 'spiral', pattern: /螺旋|棒棒糖|spiral|lollipop/i },
      { mode: 'growth', pattern: /长大|生长/i },
    ],
  },
];

export interface StudyModeQuery {
  subjectId: string;
  source: string;
  emphasis: string;
  /** 画面里已经结构化声明的主体名（节点/图标/道具）。 */
  structuredSubjects: string[];
}

export function resolveStudyMode(query: StudyModeQuery): StudyMode | undefined {
  const route = STUDY_MODE_ROUTES.find((entry) => entry.subjectIds.includes(query.subjectId));
  if (!route) return undefined;
  const overridden = route.overrides.some((rule) => rule.pattern.test(query.source));
  if (!overridden && !route.requires.test(query.source)) return undefined;
  if (route.rehearsalEmphasis.includes(query.emphasis.toLowerCase())) return undefined;
  if (!query.structuredSubjects.every((subject) => route.stageSubjects.test(subject))) return undefined;
  if (route.externalObjects.test(query.source)) return undefined;
  const override = route.overrides.find((rule) => rule.pattern.test(query.source));
  if (override) return override.mode;
  const mode = route.modes.find((rule) => rule.pattern.test(query.source));
  return mode?.mode;
}