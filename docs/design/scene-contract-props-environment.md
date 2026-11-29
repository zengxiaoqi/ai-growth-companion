# 场景契约扩展方案：道具状态、承载关系、数量、时段与编号轨道（不写死版）

> 状态：方案稿 v2，未实施。替代 v1（`15eb4d7`）。
> 依据：第四轮复测（任务 57/58，`b8687d2`）的 QA verdict（`storage/qa/57`、`storage/qa/58`），以及当前代码阅读。
> 关联：`docs/design/ai-course-video-quality-analysis.md` §七（复测记录）。本文处理其中的"F 类"契约缺口，并返工 `b8687d2`。

## 〇、硬约束：不写死

v1 里写死了这些东西：承载物名词表（树、桌子、绘本、篮子、夜空）、按物品列的资产清单、"手"的特例、夜晚关键词正则、"X 上的 Y"句式正则。`b8687d2` 也往模板词表里补了词。v2 全部去掉，并把规则写成可检查的约束：

1. **不新增任何名词表、关键词表、句式表**。代码里不出现"某个具体物品/场景/主题叫什么"的中文字面量。提示词文本不受此限。
2. **只允许两类枚举**：
   - **画法**：渲染器会的几何操作或布局方式，比如 `split`、`container`、`night`。它们和主题无关，和现有的 `GRAPH_SIGNS`、`ACTION_MODES` 是同一种东西。
   - **语法常量**：阿拉伯数字和中文数字的写法。这是数字的书写系统，和课程内容无关。
3. **语义由分镜显式声明，后端只核对引用**。后端不从旁白里"猜"时段、数量和位置；能核对的，只核对分镜声明和旁白原文能否逐字对上。
4. **图形相关的参数从实际画出来的图上计算**。挂点、部位位置从道具图的 alpha 通道计算，不手填坐标，也不按物品名配坐标。

**守卫测试**：新增单测，扫描本方案新增和改动的契约文件（`stage/*`、`video/scene-contract*.ts`、`native-template-fit.ts`），断言除注释外没有中文字面量。白名单只有数字写法常量。这条约束写成测试，是为了让以后的改动也被它约束。

## 一、为什么要做

第四轮复测里，preflight 和 arbiter 都已经在真实链路生效，分数从 37/45 升到 61/56（修复轮 61），离 70 分的门槛还有差距。下面这些 blocker 是分镜写不出来、渲染器也画不出来的，修复轮前后原样保留：

| 任务/幕 | QA blocker（摘要） | 缺的能力 |
| --- | --- | --- |
| 57-5 | 旁白说"苹果切成四份"，画面是一整个苹果 | 道具状态（切分） |
| 57-4 | "绘本里的小鸭子"，小鸭画在绘本外面，绘本是合着的 | 承载关系（在里面）+ 状态（翻开） |
| 58-3 | "树上的苹果"，苹果摆在草地上，画面里没有树 | 承载关系（在上面） |
| 58-5 | "夜晚的天空中有小星星"，画面却是白天 | 时段 |
| 58-6 | "五只小鸭、五个苹果"各只画了 1 个；"五根手指"画成 ☝️ | 数量、部位计数 |
| 58-1 | "一只手有五根手指"，画面里没有手 | 部位计数 |
| 58-4 | "格子上的数字 1、2、3、4、5"，五个格子都是空的 | 编号轨道 |

## 二、现状

| 能力 | 分镜层 | 后端 | 渲染层 |
| --- | --- | --- | --- |
| 道具状态 | `props[]` 只有 `name/place/heightRatio/holder` | `DeclaredProp`（`video/prop-contract.ts` L31-39），认不出的字段直接丢掉 | `prop-glyph.tsx` 只画整个道具 |
| 承载关系 | `place: hand/floor/worn`，提示词写了"暂只支持 hand 与 floor" | `PROP_PLACES` 是封闭集合 | 只能手持或放在地上 |
| 时段 | 无 | 夜晚是 venue 的一种取值，靠 `scene-venue.ts` 的 `SPOKEN_HABITAT` 关键词识别 | 已有零件：`themes.ts` 的 night 主题（moon-stars）、`ParallaxBackground` 的星空、`venue-recipes.ts` 的 night 配方 |
| 数量 | 无 | 无 | 只有 `action.count`、`math.counting-objects` 认数量；`action.recap` 整幕只用一个图标 |
| 部位计数 | 无 | 无 | 只有词表映射 `手指: ☝️` |
| 编号轨道 | 无 | 无 | `math.number-line` 是数轴，不是格子 |

可以直接复用的基础设施：

- **按任意名字生成道具图**：`prop-resolver.ts` 的解析顺序是内置 → 素材库 → 现场生成 → 占位件；`asset-gen.service.ts` 会把生成的 SVG 光栅化。
- **alpha 测量**：`measureContentBox`（`asset-gen.service.ts` L234）从像素里量出内容包围盒。本方案的挂点和部位计算，就是在这一步多算几个几何量。
- **纯 TS 契约同步到后端**：`npm run sync:three-stage` 的 `PURE_STAGE_FILES`。

同步成本（实施时必须一起改）：

- 提示词有三份：`generate-video-content.ts`、`quick-video.service.ts`、`generate-course-pack.ts`。
- `video-generation-agent.service.ts` 里有一份手抄的 `GeneratedScene` 类型。之前漏抄 `point`、`partner` 时，曾让 dynamic-remotion 整条引擎放弃。

## 三、契约设计

### 3.1 时段：`setting`（每幕必填）

```jsonc
"setting": { "timeOfDay": "day | dusk | night" }
```

- **必填，不推断**。分镜缺这个字段或取值非法时，生成阶段把它写进重试反馈（`formatCoverageFeedback`）。三次都没写，就按 `day` 处理并打 warn。后端不读旁白里的任何词。
- **和 venue 无关**。venue 决定"在哪"，timeOfDay 决定"什么时候"，所以"森林里的夜晚"能够表达。
- **渲染**：
  - action.* 路径：`themes.ts` 新增 `applyTimeOfDay(theme, tod)`，输出派生主题。天空换成 moon-stars 或 sunset，各层颜色按统一的明度系数压暗，`ink` 随之调整。这是对颜色的通用变换，不为每个主题手写夜间版本。
  - Puppet2D/WorldLayer：配方的天空层接收 tod 参数。
  - math.* 模板：用同一个变换函数处理 `bgColor` 和文字颜色。
- **兼容老分镜**：没有 `setting` 的老分镜维持现状（venue 关键词识别）。`SPOKEN_HABITAT` 里的 night 词条只保留给老分镜用，不再扩充。新分镜走声明路径，不经过它。

### 3.2 道具状态：`props[].state`

```jsonc
{ "name": "苹果", "state": "split", "pieces": 4, "stateFrom": 1 }
{ "name": "绘本", "state": "open", "shows": "小鸭子" }
```

| state | 参数 | 通用实现（作用在任意道具图上） |
| --- | --- | --- |
| `whole`（缺省） | — | 现状 |
| `split` | `pieces` 2-8 | 以内容包围盒中心为圆心，把道具图切成 N 个扇区。每块用 SVG `clipPath` 裁出来，沿径向拉开缝隙。有 holder 时，切出的块可以分发给不同角色 |
| `open` | `shows`：一个道具名 | **通用"容器 + 内页"拼合**：道具图压暗做底；在内容包围盒中心放一个内页面板（尺寸按包围盒比例计算）；`shows` 按普通道具名走 `prop-resolver` 解析成图，画在面板里 |
| `empty` / `full` | `contents`（`full` 时用，一个道具名） | 和 `open` 同一套拼合，内容物堆在开口区域（见 §3.3 的 container 挂点） |

- `stateFrom`：从第几句旁白开始切换状态（只切换一次）。缺省表示从头就是这个状态。
- **没有按物品准备的素材**。苹果和蛋糕走同一个扇区切分；绘本和礼物盒走同一套容器拼合。代价是切开后看不到果肉这类细节，这是通用方案的上限，在 §六说明。
- **只有 emoji 的道具**没有矢量轮廓，`split` 会降级成"N 个小号同款图标围成一圈"，并记为降级。

### 3.3 承载关系：`place: on | in` + `anchor` + 承载方的 `affords`

```jsonc
"props": [
  { "name": "苹果树", "affords": "canopy" },
  { "name": "苹果", "place": "on", "anchor": "苹果树", "count": 5 },
  { "name": "绘本", "state": "open", "affords": "page" },
  { "name": "小鸭子", "place": "in", "anchor": "绘本" }
]
```

- **任何道具都可以做承载方**，只要声明 `affords`。它的取值是几何类别，不是名词：

| affords | 挂点怎么算（在承载方道具图的 alpha 通道上） |
| --- | --- |
| `surface` | 沿内容包围盒的顶边轮廓（每一列最上方的不透明像素）等距取点，被承载物"站"在这些点上 |
| `container` | 在包围盒上半部的不透明区域里，按行优先网格取点，被承载物"装"在里面 |
| `canopy` | 在上半部最大的连通不透明区域内做泊松盘采样（种子固定，结果确定），被承载物"挂"在这些点上 |
| `page` | 必须配合 `state: open`，挂点就是 §3.2 内页面板的网格 |
| `sky` | 不对应道具，是场景级承载方：只要写 `anchor: "@sky"`，就在天空区域（地平线以上）做泊松盘采样 |

- **计算时机**：装配阶段，和 `measureContentBox` 在同一次光栅化里完成，输出 `art.slots: [{x, y}]`（画布内的归一化坐标）。渲染端只负责摆放，是纯函数，结果确定。
- **校验**（只看结构，不看语义）：
  - `anchor` 必须是本幕另一个道具的 `name`，或者是 `@sky`。
  - 被引用的道具必须声明了 `affords`。
  - 不满足时把 `place` 降为 `floor`，并写入覆盖问题（§四），交给生成阶段重试。
- **降级**：光栅化失败，或者算出的挂点少于 `count`，就按包围盒做均匀网格。日志里记成 `slots-fallback`，让 QA 抽帧可以对上原因。
- 数量上限不变（`MAX_PROPS_PER_SCENE=3`）。承载方也是一个普通道具，计入上限。

### 3.4 数量：`props[].count`

```jsonc
{ "name": "小鸭", "count": 5 }
```

- 整数，1-10，缺省 1。
- **排布**：
  - `floor`：用 `CountLayout` 现有的排布算法（一行或两行）。这段算法抽成 `stage/count-layout.ts`，两端共用。
  - `on/in`：放在承载方前 N 个挂点上。
  - `hand`：最多 3 个，超过时降为 `floor`。
- **回顾页的条目也带数量**：`action.recap` 的 `points` 从 `string[]` 改成 `Array<string | {text, prop?, count?}>`，读的时候兼容老格式。条目里的 `prop` 按道具名解析成图，画 `count` 个。

### 3.5 部位计数：`props[].parts`（取代"手"的特例）

```jsonc
{ "name": "小手", "parts": 5 }
{ "name": "五角星", "parts": 5 }
```

- **含义**：给道具上的 N 个部位依次标号。手指、星星的角、花瓣，都是同一条规则。
- **部位位置从图上计算**：
  1. 在 alpha 通道上取外轮廓，算凸包。
  2. 在凸包顶点里，按"离内容中心的距离"挑出最突出的 N 个尖端，相邻尖端之间要求最小角距。
  3. 按方位角排序。
  4. 输出 `art.parts: [{x, y}]`。
- **渲染**：在每个部位旁画一个编号圆章（1…N），时间点按逐字时间轴对齐：念到第几个数，就亮第几个圆章。没有时间轴时，在本幕时长里均分。
- **生成图的提示**：道具声明了 `parts` 时，`prop-resolver` 生成图片的提示词会要求"部位张开、彼此分离"（比如五指张开），保证凸包算法能找到尖端。这是对所有 `parts` 道具一视同仁的通用要求，不针对手。
- **降级**：找到的尖端少于 N 个时，圆章改为沿轮廓等距排列，记为 `parts-fallback`。
- **"手"不做任何特殊处理**。`emoji-lexicon` 里 `手指 → ☝️` 的映射对新分镜不生效：声明了 `parts` 的道具一律走生成图，不走 emoji。

### 3.6 编号轨道：新动作模式 `action.track`

```jsonc
"animationTemplate": {
  "id": "action.track",
  "params": {
    "cells": ["1", "2", "3", "4", "5"],
    "runner": "青蛙",
    "path": [0, 1, 2, 3, 4],
    "highlight": [3, 4]
  }
}
```

- 格子内容由分镜自由填写，最多 10 格，每格不超过 3 个字。`runner` 按道具名或角色名解析。不写死任何内容。
- 放在 action.* 里，直接复用 2.5D 舞台、主角条、reveal 节拍，以及已经同步到后端的 `normalizeActionParams` 校验。
- 跳格节奏：每跳一格，对应 `cells[i]` 的文字在旁白时间轴上被念到的那一帧。这是在时间轴里逐字定位分镜自己写的字符串，不是关键词表。念不到时均分。
- **实施前要先确认 58-4 实际走的是哪条渲染路径**。如果只是 `math.number-line` 的参数没生效，就先当作小修处理。

## 四、覆盖校验：`scene-contract-coverage.ts`

只做两类检查，都不需要语义词表：

| 检查 | 规则 | 不通过时 |
| --- | --- | --- |
| **结构完整** | `setting.timeOfDay` 必填；`anchor` 能找到对应道具；被引用的承载方声明了 `affords`；`state: open` 的 `shows` 非空；`pieces/count/parts` 在取值范围内 | 生成阶段：作为重试反馈；装配阶段：降级并打日志 |
| **数字闭合** | 旁白里出现的每个基数（阿拉伯数字、中文数字，`2-10`），都必须等于本幕某个道具的 `count`、`pieces`、`parts`，或 `action.track` 的格数，或数量类模板参数（`count`、`targetCount`）之一。序数（"第 N"）和念出来的数数序列（"一、二、三"）不算 | 生成阶段：重试反馈，写明"旁白里的 5 没有对应的声明"；装配阶段：只记录，不修改 |

- 数字识别只用数字书写系统：`0-9`、`零一二两三四五六七八九十`，序数前缀"第"，以及顿号分隔的连续序列。这是语法常量，不涉及量词表和名词表。
- **"X 上的 Y""切成 N 份"这类语义不做正则匹配**。改为在生成重试时，让模型逐条对照自己写的旁白检查契约：重试提示里列出本幕旁白和已声明的契约，要求补全缺失的状态、承载关系和数量。最后由 QA 兜底。
- 校验结果（`contractCoverage`）写进 `qaEvidence` 落盘。QA 失败时可以分清是"契约没写"还是"写了没画出来"。
- **没有致命路径**。上一轮刚修掉"preflight 判死整任务"，这里不重新引入。

## 五、`b8687d2` 返工：模板匹配改为显式引用

### 5.1 问题

`b8687d2` 修好了"整任务判死"，但它判断"模板是否匹配本幕"的依据仍然是每个模板一份的关键词正则（`TEMPLATE_TOPIC_PATTERNS`），再加上 `MATH_DOMAIN_TOPIC` 和 `SOCIAL_DOMAIN_TOPIC` 两张领域词表。那次两个误杀之所以修好，是因为我补了"快乐、数一数、一共"这几个词，下一节课换个说法还会漏。`preflightStoryboard` 里的 `templateCarriesSubject` 也有一组同类的领域正则（`/字|词|故事|…/`、`/数|加减|形状|…/`、`/情绪|朋友|…/`）。

### 5.2 新规则：`templateReason`

```jsonc
"animationTemplate": {
  "id": "science.water-cycle",
  "params": {},
  "templateReason": "水蒸气飞到天上变成了云"
}
```

- 分镜选用**知识模板**（画的是固定内容的模板：science.*、art.*、math.*、social.* 里不靠参数决定主体的那些）时，必须填写 `templateReason`。它是本幕旁白里的一句原文，说明这个模板画的是哪一句。
- 哪些模板算"知识模板"，由模板注册表 `animation-templates.ts` 的元数据字段 `contentBound: true` 标记，不是代码里的一张名单。新增模板时在注册处声明即可。
- **后端只核对引用**：`templateReason` 去掉标点后长度至少 4 个字，并且是本幕 `narration` 去掉标点后的子串。
  - 通过：保留模板。
  - 不通过（缺失、改写、编造）：模板让位，`reason: unquoted`。
- **课程主题不再参与判断**。"彩虹课里的一幕讲水循环"如果旁白真的讲了水循环，模板就能保留；内容是否离题由分镜质量门和 QA 负责，不由模板词表负责。

### 5.3 这条规则能核对什么、不能核对什么

- **能核对**：模型是否把模板挂在本幕真实存在的一句旁白上。它挡住的是"随手挂个模板"和"旁白根本没讲"这两种情况，也就是 54/55/56 那类误配的主要来源。
- **不能核对**：引用的那句话和模板是否真的相关。比如模型在情绪脸模板上引用了"小熊带来一辆小汽车"，这条检查会放行。这类错配交给 QA 抽帧（rubric 第 1 条）兜底。
- 这种"语义检查变弱"是有意的：关键词表会持续漏词、误杀，而且不可维护；引用核对是确定的、可解释的，失败原因能直接写进日志。

### 5.4 改动清单

| 位置 | 改动 |
| --- | --- |
| `video/native-template-fit.ts` | 删除 `TEMPLATE_TOPIC_PATTERNS`、`MATH_DOMAIN_TOPIC`、`SOCIAL_DOMAIN_TOPIC`。`checkNativeTemplateFit` 改为 `checkTemplateReason(templateId, templateReason, narration)`，返回 `ok` 或 `missing-reason`、`unquoted` |
| `animation-templates.ts` | 模板元数据加 `contentBound`，把原词表覆盖的 14 个模板标为 true |
| `generate-video-content.ts` | `sanitizeAnimationTemplate` 保留 `templateReason`，并用同一个函数核对，不通过就丢弃模板；三份提示词都加上 `templateReason` 的说明 |
| `video-generation-agent.service.ts` | `auditNativeTemplateFit` 改为调用新函数。`preflightStoryboard` 里的 `templateCarriesSubject` 删掉全部领域正则，改为"知识模板 + 引用核对通过"即视为承载了主体；`action.*` 和 story-scene 维持原有的参数校验和仲裁 |
| `native-template-arbiter.ts` | `sceneText/topic` 入参换成 `templateReason/narration` |
| `remotion-render.service.ts` | TopicVideo 链路接入同一个函数（`b8687d2` 没覆盖这条链路） |
| 单测 | `native-template-fit.spec.ts` 重写；`video-generation-agent.service.spec.ts` 里"彩虹课配水循环"那条用例改成"旁白没讲水循环 → 引用不到 → 让位"，"旁白讲了水循环 → 保留"另加一条；新增第〇节的守卫测试 |

### 5.5 老分镜

库里的老分镜没有 `templateReason`。处理方式由开关 `TEMPLATE_REASON_REQUIRED` 决定：

- `off`（灰度期默认）：缺 `templateReason` 时保留模板，只打 `unverified` 日志，行为和 `b8687d2` 之前一致，不再读词表。
- `on`：缺 `templateReason` 时让位。老课重新生成分镜后会自动带上。

灰度结束后切到 `on`。两种取值下都不保留任何关键词表。

## 六、实施分期

| 里程碑 | 内容 | 对应 blocker（估计） |
| --- | --- | --- |
| M0 返工 | §五全部内容 + 第〇节守卫测试 | 不直接涨分；去掉写死的词表，并让 TopicVideo 链路用上同一套规则 |
| M1 时段 + 数量 | §3.1、§3.4、§四的数字闭合 | 58-5、58-6 的数量部分 |
| M2 部位 + 轨道 | §3.5 凸包尖端、§3.6 `action.track` | 58-1、58-4、58-6 的手指部分 |
| M3 状态 + 承载 | §3.2 扇区切分与容器拼合；§3.3 `affords` 挂点 | 57-4、57-5、58-3 |
| M4 闭环 | 覆盖校验接入生成重试和 `qaEvidence` | 降低回归 |

建议顺序：M0 → M1 → M2 → M3 → M4。M0 先做，是为了后面每一项都建立在"不写死"的规则上。M3 依赖光栅化挂点计算，风险最高，放在后面。

每期的验收方式：

1. **单测**：归一化的非法值和上限；挂点、凸包在合成像素上的结果（用 `measureContentBox` 现有的测试方式）；数字闭合；缺新字段时逐像素零差异；守卫测试。
2. **离线回归**：用任务 57/58 的库存分镜（补上新字段）抽帧，对照第一节的 blocker 表逐条检查。
3. **契约检查**：`npm run sync:three-stage`；后端和 video-remotion 都跑 `tsc --noEmit`；`npm run check:lesson-template`。
4. **真实复测**：85 分享课和 84 数学课，对比逐幕分数和 blocker 数。

开关：新契约由 `SCENE_CONTRACT_V2`（默认 off）控制，引用核对由 `TEMPLATE_REASON_REQUIRED` 控制。两个都关闭时，渲染结果和现在一致（M0 删掉词表之后，"不读词表"本身就是新行为，没法完全回到旧版）。

## 七、风险与代价

- **挂点和部位可能算偏**。通用几何依赖生成图的质量：树冠不连通、手指没张开，都会导致降级。降级会被记录，QA 抽帧可以对上。准确度不如手工挂点，这是去掉写死的代价。
- **切分效果有上限**。扇区切分不会画出果肉、切面这类细节；容器拼合不会画出真实的书页翻折。风格上限没变，和主文档里的"3D 资产化、IP 角色"是同一个问题。
- **语义检查变弱**。引用核对只证明"旁白里有这句话"，不证明"这句话和模板相关"，相关性交给 QA。
- **模型漏填新字段**。时段是必填项，有重试兜底；承载关系、状态靠重试时的自查补全；数字闭合能稳定抓出"说了五个、画了一个"。
- **生成延迟**。`parts` 和 `affords` 道具都要光栅化测量。现在已经为 `measureContentBox` 光栅化过一次，挂点和部位在同一次里算，不多一次光栅化。图片生成的次数随道具数增加，上限仍然是每幕 3 个。

## 八、待确认

1. 58-4（格子里没有数字）实际走的是哪个模板、哪些参数。
2. `TEMPLATE_REASON_REQUIRED` 的灰度节奏：先开一节课，还是新生成的分镜直接用 `on`。
3. `parts` 生成图的"部位张开"要求，是否会让某些道具的画风变奇怪（比如花瓣全部张开）。需要用 5-10 个样本先在 gallery 里看一遍。
