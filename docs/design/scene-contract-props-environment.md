# 场景契约扩展方案：道具状态、位置关系、数量、时段与编号轨道

> 状态：方案稿，未实施。
> 依据：第四轮复测（任务 57/58，`b8687d2`）的 QA verdict（`storage/qa/57`、`storage/qa/58`），以及当前代码阅读。
> 关联：`docs/design/ai-course-video-quality-analysis.md` §七（复测记录），本文是其中"F 类问题"的单独方案。

## 一、为什么要做

第四轮复测里，preflight 和 arbiter 都已经在真实链路生效，分数从 37/45 升到 61/56（修复轮 61），但离 70 的门槛还差一截。QA 的 blocker 分成两种：

- 一种是小修能解决的：字形缺失、人物被画成狼、字幕压字、模板和旁白语义不符。这些在主文档里另行处理。
- 另一种是**分镜根本没法表达、渲染器根本没法画**的东西。修复轮对这些无能为力：58 号修复前后，这几条 blocker 原样保留。

第二种就是本方案要解决的问题：

| 任务/幕 | QA blocker（摘要） | 缺的能力 |
| --- | --- | --- |
| 57-5 | 旁白"苹果切成四份，你一块我一块"，画面是一整个苹果 | 道具**状态**（切成 N 份） |
| 57-4 | 旁白"绘本里的小鸭子在游泳"，小鸭被画在绘本外的池塘里，绘本合着 | **位置关系**（在书里）+ 状态（翻开） |
| 58-3 | "树上的苹果"，苹果摆在草地上，没有树 | **位置关系**（在树上） |
| 58-5 | "夜晚的天空中有小星星"，画面是白天、太阳、草地 | **时段**（夜晚） |
| 58-6 | "五只小鸭、五个苹果"各画 1 个；"五根手指"画成 ☝️ | **数量** + 手指手势 |
| 58-1 | "一只手有五根手指"，画面没有手 | 手指计数图形 |
| 58-4 | "格子上的数字 1、2、3、4、5"，五个格子都是空的 | **编号轨道** |

7 个 blocker 中，58 号就占了 6 个，这是数学课过线绕不开的部分。

## 二、现状：契约里没有这些字段

契约分三层：LLM 分镜 → 后端归一化 → 渲染器 props。下表列出现有字段和缺口。

| 能力 | 分镜层 | 后端归一化 | 渲染层 | 结论 |
| --- | --- | --- | --- | --- |
| 道具状态 | `props[]` 只有 `name/place/heightRatio/holder`（提示词见 `generate-video-content.ts` 约 L307） | `DeclaredProp` 只有 `{id,label,heightRatio,place,holder}`（`video/prop-contract.ts` L31-39），不认识的字段直接丢 | `prop-glyph.tsx` 只画单一图形 | 三层都没有 |
| 位置关系 | `place: hand/floor/worn`，提示词写明"暂只支持 hand 与 floor" | `PROP_PLACES` 是封闭集合（L25） | Puppet2D 的 `PuppetCarry`（手持）与 `props[]`（落地） | 没有 on/in/anchor |
| 时段/天空 | 无字段 | 夜晚只是 venue 的一个取值，靠关键词检测（`scene-venue.ts` `SPOKEN_HABITAT` 里的夜晚/月光/星空/天黑），并且和森林、草地互斥 | **已有零件**：`themes.ts` 的 `night` 主题（`moon-stars`）、`ParallaxBackground` 画星星和月亮、`StorySceneScene` 的 `bgType: day/night`、`venue-recipes.ts` 的 night 配方 | 只差契约字段和传递 |
| 数量 | 无字段 | 无 | `action.count` 画 N 个同款 emoji（上限 10）；`math.counting-objects` 有 `targetCount`；`action.recap` 的 `points` 是 `string[]`，整幕只用 `subjects[0]` 一个图标 | 只有专用模板认数量，普通道具和回顾不认 |
| 手指计数 | 无 | 无 | 只有词表映射 `手指: ☝️`（`emoji-lexicon.ts` L32），没有手形渲染 | 没有 |
| 编号轨道 | 无 | 无 | `math.number-line` 是数轴跳跃（`startNum/endNum/highlightNum/character/hopSequence`），不是带数字的格子；action.* 的 9 种模式里没有轨道 | 没有 |

另外有两处同步成本，设计时必须算进去：

1. **提示词有三份**：`generate-video-content.ts`、`quick-video.service.ts`（L234-274）、`generate-course-pack.ts`（L411-467）各写了一份 props 契约。
2. **类型有两份**：`video-generation-agent.service.ts` 约 L1740-1900 用模板字符串手抄了一份 `GeneratedScene`，写进生成的 `GeneratedLesson.tsx`。之前已经出过两次事故：漏抄 `point`（TS2367）和漏抄 `partner`（TS2339），都让 dynamic-remotion 整条引擎放弃。新字段必须两边同时加。

## 三、设计原则

沿用现有契约已经验证过的做法，不另起一套：

1. **只用封闭集合**。状态、位置、时段都是枚举，数量是 1-10 的整数。不让 LLM 写坐标、帧数或比例；理由和 `GRAPH_SWELLS` 只有 grow/shrink 一样：一旦允许自由数值，画面就会失控。
2. **宽容读、严格出**。沿用 `normalizeDeclaredProps` 的风格：中英文别名都接受，非法值丢弃或回落默认值，不猜。
3. **渲染端是唯一来源**。纯 TS 契约写在 `src/video-remotion/src/stage/`，通过 `npm run sync:three-stage` 的 `PURE_STAGE_FILES` 拷贝给后端，保证"后端放行 == 渲染端能画"。
4. **缺字段时行为与旧版逐像素一致**。老分镜和老缓存任务重渲不能变。
5. **有开关可回滚**。新增 `SCENE_CONTRACT_V2`（默认 off，灰度后改 on），关掉后完全回到现有行为。
6. **先改 dynamic-remotion 链路**。TopicVideo 和 agent-remotion 暂不跟进，在第六节列为后续。

## 四、契约设计

### 4.1 场景环境：`setting`

```jsonc
"setting": {
  "timeOfDay": "day | dusk | night",   // 缺省 day
  "sky": "clear | cloudy | rainy"      // 可选，缺省 clear
}
```

- **和 venue 正交**。venue 回答"在哪"，timeOfDay 回答"什么时候"，所以"森林里的夜晚"可以表达。`scene-venue.ts` 里的 `night` venue 保留为兼容读：命中后改写成 `{venue: lessonVenue, timeOfDay: night}`。
- **继承规则和 venue 一致**：没有线索的幕继承上一幕，避免"白天 → 夜晚 → 白天"来回跳。
- **渲染映射**：
  - action.* 路径：`timeOfDay=night` 时用 night 主题的天空和配色，地面层保留本幕 venue 的类型，配色压暗。需要在 `themes.ts` 加 `applyTimeOfDay(theme, tod)`，返回派生主题。
  - Puppet2D/WorldLayer：给 `venue-recipes.ts` 的天空层加 tod 参数，复用 `NIGHT_SKY`。
  - math.* 模板：`counting-objects` 等用的是纯色背景（`data.bgColor`），夜晚时换深色背景并叠星点。文字颜色跟主题的 `ink` 走，保证可读。
- **确定性补全**：旁白或画面描述出现"夜晚/晚上/星空/月亮出来/天黑"，并且分镜没写 setting 时，后端补上 `night`，打 info 日志。这一步只补 night，不从"星星"一词推断，因为"五角星"会误判。

### 4.2 道具状态：`props[].state`

```jsonc
{ "name": "苹果", "place": "floor", "state": "split", "pieces": 4, "stateFrom": 1 }
{ "name": "绘本", "place": "floor", "state": "open", "shows": "小鸭子" }
```

| state | 附加字段 | 画法 | 首批资产 |
| --- | --- | --- | --- |
| `whole`（缺省） | — | 现状 | — |
| `split` | `pieces` 2-8 | 图形按扇区或块切开，块之间留缝，可以分发到 holder | 苹果、蛋糕、饼干、披萨、西瓜（扇区切分适用于所有圆形食物） |
| `open` | `shows`（≤6 字，名词） | 书、盒子、篮子打开，`shows` 的图标画在内页或开口里 | 绘本、礼物盒、篮子 |
| `empty` / `full` | — | 容器内容的有无 | 杯子、篮子、盘子 |

- `stateFrom`：从第几个 beat（句子序号）开始切换状态。比如"先是一整个，切开以后……"就从整个变成切开。缺省为从头就是这个状态。只允许一次切换，不做多段动画。
- **资产策略**：`split` 用通用的扇区或网格切分算法，作用在任意圆形或方形道具的 SVG 上，不需要每种食物各做一套切开图。`open` 需要专门资产（书、盒、篮），首批 3 个，其它道具声明 `open` 时回落到 `whole` 并打 warn。
- **emoji 道具不能切**。道具只有 emoji、没有 SVG 时，`split` 退化为"N 个小号同款图标排成一圈"，并在日志里记为降级。

### 4.3 位置关系：`props[].place` 扩展 + `anchor`

```jsonc
{ "name": "苹果", "place": "on", "anchor": "苹果树", "count": 5 }
{ "name": "小鸭子", "place": "in", "anchor": "绘本" }
```

- `place` 新增 `on`、`in`、`beside`，保留现有的 `hand`、`floor`、`worn`。
- `anchor` 指向同幕另一个道具的 name，或指向一个内置**承载物**：
  - 树（苹果树、大树）：树冠上有 3-8 个挂点。
  - 桌子：桌面有一排放置位。
  - 绘本：只有在 `open` 状态下才有内页插图位。
  - 篮子、盘子、盒子：开口内有堆叠位。
  - 夜空：只在 `timeOfDay=night` 时可用，天空区域有随机但确定的散布位。
- **挂点（slot）由承载物资产定义**，和 `prop-art.ts` 的 `anchorX/anchorY` 同一种做法：每个承载物附带一组归一化坐标，渲染时按 count 取前 N 个。LLM 只写"在哪个承载物上"，不写坐标。
- **校验**：anchor 找不到时，如果它是内置承载物名就自动补一个承载物道具，否则把 place 降为 floor，并写一条 coverage 问题（见 §五）。
- 道具上限 `MAX_PROPS_PER_SCENE=3` 不变，自动补进来的承载物计入上限。

### 4.4 数量：`props[].count`

```jsonc
{ "name": "小鸭", "place": "floor", "count": 5 }
```

- 整数 1-10，缺省 1。
- **普通道具**：floor 按一排或两排排开（复用 `CountLayout` 的排布算法，抽成 `stage/count-layout.ts` 纯函数，两边共用）；on/in 按承载物的挂点排；hand 上限 3，超过时改为 floor，避免一只手里塞五个苹果。
- **action.recap 的 points 升级**：`points: string[]` 改为 `Array<string | {text, emoji?, count?}>`，读的时候兼容字符串。每条回顾带自己的图标和数量，"五只小鸭"画 5 个 🦆（≤5 时单行小号）。这一项改的是 `action-params.ts`，属于纯契约，会自动同步到后端。
- **数量和旁白对齐**：旁白里的"数字/中文数字 + 量词 + 名词"（五只小鸭、5 个苹果、四份）在后端用确定性正则抽出来，和 `count`/`pieces` 比对，见 §五。

### 4.5 手指计数：内置道具 `hand`

- 新增内置矢量道具 `hand`，参数 `fingers: 0-5`，按顺序伸指，支持逐指 reveal：每念一个数伸一根，时间点复用 `actionAnchors` 的逐字时间轴。
- 词表层面：`手指` 不再映射 ☝️，改为映射内置 `hand` 道具；只出现单个"手指"、没有数量时仍然伸 1 根。词表改动属于小修，列在主文档里。
- 分镜写 `{ "name": "手", "count": 5 }` 或 `{ "name": "手指", "count": 5 }` 时，都归一化成 `hand(fingers=5)`。这是 `hand` 唯一的特殊规则。

### 4.6 编号轨道：新动作模式 `action.track`

```jsonc
"animationTemplate": {
  "id": "action.track",
  "params": {
    "cells": ["1", "2", "3", "4", "5"],      // 2-10 格，每格 ≤3 字
    "runner": "青蛙",                          // 可选，跳格的角色
    "path": [0, 1, 2, 3, 4],                  // 可选，缺省顺序跳完
    "highlight": [3, 4]                       // 可选，强调的格子（"4 在 5 前面"）
  }
}
```

- 选择 action.* 的第 10 种模式，而不是给 `math.number-line` 加参数，原因有三：
  1. action.* 已经有 2.5D 舞台、主角条、reveal 节拍和 DSL 校验，加一种布局的边际成本最低。
  2. `normalizeActionParams` 已经同步到后端，arbiter 和 `checkActionTemplate` 都能直接复用。
  3. 格子不只用于数学，语文的"字卡排队"、社会的"排队顺序"也能用。
- 跳格时间轴：每跳一格对应旁白里念到的一个数，没有 TTS 时间轴时均分。
- **58-4 的实际渲染路径还没确认**：QA 说格子是空的，但我没查这一幕最终走的是哪个模板。实施前要先查清楚，如果是 `math.number-line` 某个参数没生效，那属于小修。

## 五、校验与覆盖审计：`scene-contract-coverage.ts`

参考 `scene-subject-coverage.ts`、`auditGraphNarration` 的做法，新增一个纯函数模块，在两个地方用：

```ts
auditSceneContract(scene, { narration, visualDescription, title }): {
  issues: Array<{ kind: 'quantity' | 'state' | 'placement' | 'time-of-day' | 'track'; detail: string }>;
  repairs: Array<{ kind: string; detail: string }>;   // 能确定性补上的
}
```

| 旁白信号（确定性正则） | 期望契约 | 不一致时 |
| --- | --- | --- |
| `[数字/中文数字][只个颗根条朵块份]` + 名词，名词命中某个道具或 recap 条目 | 该道具 `count` 或 `pieces` 等于这个数 | 生成阶段：作为重试反馈；装配阶段：直接改 count（只改已声明的道具） |
| 切成/分成/掰成 N 份/块/半 | 某个道具 `state=split, pieces=N` | 同上 |
| X 上的 Y、Y 挂在 X 上、X 里的 Y、Y 在 X 里 | `Y.place=on/in, anchor=X` | 生成阶段反馈；装配阶段不猜 |
| 夜晚/晚上/星空/天黑/月亮出来 | `setting.timeOfDay=night` | 装配阶段直接补 |
| 格子/跳格子 + 一串数字 | `action.track` 的 cells 含这些数 | 生成阶段反馈 |

- **生成阶段**：接入 `generate-video-content.ts` 现有的覆盖反馈重试（`formatCoverageFeedback`，`MAX_ATTEMPTS=3`）。这条路径成本最低：LLM 改的是自己写的分镜。
- **装配阶段**（`buildDynamicSceneProps`）：只做确定性补全（时段、已声明道具的数量和份数），其余写进日志，并作为 `contractCoverage` 随 `qaEvidence` 一起落盘，QA 失败时可以直接看出是"契约没写"还是"写了没画出来"。
- **不做致命校验**。preflight 上一轮刚把"规则不一致导致整任务判死"的问题修掉，这里不再引入新的致命路径。

## 六、实施分期

| 里程碑 | 内容 | 能消掉的 blocker（估计） | 主要改动 |
| --- | --- | --- | --- |
| M1 时段 + 数量 | §4.1 setting；§4.4 count 与 recap points 升级；§五里的时段和数量审计 | 58-5、58-6 的数量部分 | `themes.ts`（applyTimeOfDay）、`action-params.ts`、`stage/count-layout.ts`、`scene-venue.ts`、`prop-contract.ts`、ActionScene、CountingObjectsScene 背景、三份提示词、模板手抄类型 |
| M2 状态 + 位置 | §4.2 split/open；§4.3 on/in/anchor 与承载物挂点；对应审计 | 57-4、57-5、58-3 | `prop-contract.ts`、`prop-resolver.ts`、`prop-art.ts`（切分算法、承载物资产和挂点）、`prop-glyph.tsx`、Puppet2D 落地道具、ActionScene 的 Glyph |
| M3 手指 + 轨道 | §4.5 hand 道具；§4.6 action.track | 58-1、58-4、58-6 的手指部分 | 新 SVG 资产 `hand`、`action-params.ts` 新模式、ActionScene 新布局、`animation-templates.ts` 注册、提示词模板说明 |
| M4 闭环 | 覆盖审计接入生成重试和 qaEvidence；TopicVideo 链路跟进 | 降低回归 | `scene-contract-coverage.ts`、`generate-video-content.ts`、`lesson-video-queue.service.ts`、`remotion-render.service.ts` |

建议顺序是 M1 → M3 → M2。M1 几乎只是接通现有零件；M3 对数学课收益最大；M2 需要新资产和挂点数据，工作量最大。

**每个里程碑的验收方式**：

1. 单测：归一化（非法值、别名、上限）、审计正则（数量词、切分、方位、时段）、旧分镜零差异（缺字段时 props 输出与改动前一致）。
2. 离线回归：用任务 57/58 的库存分镜（必要时手工补上新字段）跑 `ActionPreview` 和动态合成抽帧，对照上面表里的 blocker 逐条检查。
3. 契约检查：`npm run sync:three-stage`；后端和 video-remotion 都跑 `tsc --noEmit`；`npm run check:lesson-template`，确保手抄类型和渲染端一致。
4. 真实复测：同一组课程（85 分享课、84 数学课），对比逐幕分数和 blocker 数。

## 七、风险与取舍

- **LLM 不写新字段**。提示词变长后，模型可能忽略新字段。缓解：§五的确定性补全兜住时段和数量；位置和状态靠生成重试反馈；同时把三份提示词里的 props 契约抽成一份共享片段，只维护一处。
- **资产工作量**。树冠挂点、摊开的书、礼物盒、手是新的矢量资产，需要手工制作或校对。首批限定 5 个承载物加 1 只手；其余道具声明了 on/in 时回落到 floor。
- **渲染路径多**。同一个道具可能出现在 Puppet2D、ActionScene、math 模板三处。M1/M2 先保证 Puppet2D 和 ActionScene；math 模板只接时段背景，不接通用道具。
- **emoji 的上限**。split、open 在只有 emoji 的道具上做不到，只能降级。这也是主文档里"3D 资产化"和"IP 角色"的同一个上限，本方案不解决风格问题。
- **QA 的评判口径**。QA 是 vision 模型，措辞不稳定。§五把"契约是否覆盖旁白"变成确定性检查，部分目的就是让失败原因可解释，不只依赖 QA 的措辞。
- **新增开关**。`SCENE_CONTRACT_V2=off` 时：分镜里出现的新字段在 sanitize 阶段保留但不读，提示词不加新字段，渲染与现状一致。

## 八、待确认

1. 58-4（格子没有数字）实际走的是哪个模板、哪组参数。如果只是参数没生效，就从 M3 移到小修。
2. 承载物首批清单（树、桌子、绘本、篮子、夜空）是否够用，需要用另外 3-5 节真实课程的分镜统计一下 on/in 的高频名词。
3. `setting.sky` 的 rainy 是否要进首批。现有 `RainOverlay` 可以复用，但目前没有对应的 QA 问题。
4. 资产由谁制作：程序化 SVG（快，但风格偏几何），还是美术出图（慢，统一风格）。
