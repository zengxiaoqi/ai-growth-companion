# 场景契约扩展方案：道具状态、承载关系、数量、时段与编号轨道

> 状态：方案稿 v3，未实施。v1（`15eb4d7`）写死了词表；v2（`e47e0a2`）去掉了词表，但设计评审发现贯通、缓存、校验和降级四方面存在缺陷。v3 逐条修正，修订记录见 §十。
> 依据：第四轮复测（任务 57/58）的 QA verdict（`storage/qa/57`、`storage/qa/58`），以及对当前代码的逐处核对。文中的行号以下文"代码基线"为准。
> 关联：`docs/design/ai-course-video-quality-analysis.md` §七。本文处理该文中的 F 类契约缺口，并返工 `b8687d2`。

## 〇、硬约束

### 0.1 不写死

1. **不新增名词表、关键词表、句式表**。代码里不出现"某个具体物品、场景、主题叫什么"的中文字面量。提示词文本不受此限。
2. **只允许两类枚举**：
   - **画法**：渲染器支持的几何操作或布局，例如 `split`、`container`、`night`。和现有的 `GRAPH_SIGNS`、`ACTION_MODES` 是同一类东西。
   - **数字的书写语法**：`0-9`、`零一二两三四五六七八九十`、序数前缀"第"、顿号或逗号分隔的数列、`+ - = ×` 运算符号。不包含量词表。
3. **语义由分镜显式声明，后端只做核对**。后端不从旁白里猜时段、数量、位置；核对手段只有两种：引用片段在旁白里逐字出现，以及结构是否完整。
4. **几何从实际画出来的图上计算**。不手填坐标，不按物品名配置坐标。

### 0.2 声明的语义必须被兑现，否则让位

**一幕声明了契约语义（道具的 state/place/count/parts、setting）时，渲染这一幕的组件要么显式实现这些语义，要么不能用来渲染这一幕。** 不允许出现"契约写了、渲染器没读、画面照旧"的情况。机制见 §三。

### 0.3 失败必须可见

契约在几何上满足不了时（挂点不够、承载关系画不出），**不能静默降级成另一种语义**。例如把"书里"画成"地上"，等于把 blocker 原样留在成片里。能做的只有三件事：

- 做不改变语义的坐标修正；
- 让位给能实现这些语义的渲染路径；
- 标记 `contract-unfulfilled` 写进证据，交给生成重试或 QA。

### 0.4 守卫测试（范围明确）

- **新模块零中文字面量**：只扫描本方案**新增**的模块——`video/scene-contract*.ts`、`video/prop-geometry*.ts`、`video/template-capabilities.ts`、`video/native-template-fit.ts`（返工后）、`stage/contract-*.ts`。断言除注释和数字语法常量外，没有中文字面量。`stage/*` 现有文件里本来就有中文词典和预览文案，不纳入扫描。
- **历史词表冻结**：`emoji-lexicon.ts`、`prop-lexicon.ts`、`scene-venue.ts` 的关键词表、`visual-keywords.config.ts` 都是历史词表。新契约不读它们，只有老分镜路径会读。冻结方式是给条目数做快照测试，条目一增加，测试就失败。B 类修复和这条规则有冲突，见 §一。

## 一、代码基线

本方案以 **HEAD `e47e0a2` 加上工作区里未提交的 B 类修复** 为基线。B 类修复不是这个方案的一部分，目前由另一条工作线进行中。涉及的文件有：`stage/action-params.ts`、`stage/emoji-lexicon.ts`、`ActionScene.tsx`、`native-template-arbiter.ts`、`video-generation-agent.service.ts`、`lesson-video-queue.service.ts`、5 个 animated 场景，以及新文件 `stage/SceneCaption.tsx`。

和本方案的关系：

| B 类改动 | 和本方案的关系 | 需要的决定 |
| --- | --- | --- |
| `parseQuantityPrefix`：带 `CN_QUANTITY` 数字表和 `MEASURE_WORDS` 量词表，从名称里拆出数量，生成 `copies` | 和 §4.4 的 `count` 功能重叠；量词表违反 0.1 | **已定（2026-11-28）：不采用。** B 类修复提交前删掉 `parseQuantityPrefix`、`CN_QUANTITY`、`MEASURE_WORDS` 和 `copies` 的推导逻辑；数量只读分镜显式写的 `count`（附 `quote` 绑定，§五）。老分镜没有 `count`，仍然只画 1 个，要靠重新生成分镜补上，不做兜底 |
| `emoji-lexicon` 新增男孩、女孩、爷爷、奶奶、婴儿，`手指 → ✋` | 修的是字形问题（A 类），不属于本方案；但会让词表继续增长 | 冻结快照在 B 类合入**之后**再建立 |
| 仲裁器和 queue 的改动 | M0 返工会改同样的文件 | M0 在 B 类提交后才开始，避免冲突 |

**结论：本方案的实施（M0 起）以 B 类修复已提交为前提，而且提交前要先删掉量词表那一段。** 删掉之后，"五只小鸭画 5 只"要等到 M1 落地（显式 `count`）才生效。

## 二、为什么要做

第四轮复测里，preflight 和 arbiter 已经在真实链路生效，分数是 61/56（修复轮 61），离 70 分还差一截。下面这些 blocker 是分镜写不出、渲染器也画不出的，修复轮前后原样保留：

| 任务/幕 | QA blocker（摘要） | 缺的能力 |
| --- | --- | --- |
| 57-5 | "苹果切成四份"，画面是一整个苹果 | 道具状态 |
| 57-4 | "绘本里的小鸭子"，小鸭画在绘本外，绘本合着 | 承载关系 + 状态 |
| 58-3 | "树上的苹果"，苹果在草地上，没有树 | 承载关系 |
| 58-5 | "夜晚的天空"，画面是白天 | 时段 |
| 58-6 | "五只小鸭、五个苹果"各画 1 个；"五根手指"画成 ☝️ | 数量、部位计数 |
| 58-1 | "一只手有五根手指"，画面没有手 | 部位计数 |
| 58-4 | "格子上的数字 1-5"，格子里是空的 | 编号轨道 |

## 三、贯通设计：字段从哪里进、在哪里会丢

### 3.1 入口和中转点清单

新字段必须**每一个点都放行**，任何一处遗漏，字段都会在那里被静默丢掉：

| # | 位置 | 现状 | 要改什么 |
| --- | --- | --- | --- |
| 1 | `generate-video-content.ts` 的 `sanitizeScene`（L577） | 白名单里没有 `setting` | 放行 `setting` |
| 2 | 同文件的 `sanitizeAnimationTemplate`（L654） | 只输出 `{id, params}` | 放行 `templateReason` |
| 3 | 旧路径 `ai/agent/tools/generate-video-data.ts` 的 `sanitizeAnimationTemplate`（L386） | 只输出 `{id, params}` | 同 #2；它的提示词也要同步 |
| 4 | `quick-video.service.ts`、`generate-course-pack.ts` 的提示词，再加上 #1、#3 | 一共四份提示词 | 抽出一份共享提示片段（`video/scene-contract-prompt.ts`），四处统一引用 |
| 5 | `generate-course-pack.ts` 把课程包转成 `watchScene`，以及 `buildDynamicSceneProps` 里按 `payload.watchScene` 兜底读取 | 只取模板和参数 | 新字段也按同样的兜底规则读取 |
| 6 | `prop-contract.ts` 的 `normalizeDeclaredProps`（L94） | 输出 `{id,label,heightRatio,place,holder}`，`state/count/parts/anchor/affords` 被丢掉 | `DeclaredProp` 扩展字段，归一化规则见 §5 |
| 7 | `prop-resolver.ts` 的 `ScenePropEntry` / `attachPropArt` | 同上 | 同步扩展；几何的挂接方式见 §6 |
| 8 | `video-generation-agent.service.ts` 里 `buildDynamicSceneProps` 的输出，以及模板中手抄的 `GeneratedScene` 类型（约 L1740-1900） | 没有这些字段 | 两处同时加。`check:lesson-template` 必须覆盖新字段，因为之前漏抄 `point`、`partner` 时都曾让整条引擎放弃 |
| 9 | QA 参数修复轮 `paramRepair.repair` 改写分镜，再经过 `enrichPayloadWithStoryboard` 和 `persistStoryboardToContent` | **待核实**修复轮会不会保留新字段 | M0 先加一条回归测试：分镜经过修复轮后，新字段原样保留 |
| 10 | TopicVideo（`remotion-render.service.ts` 的 `buildSlideFromScene`） | 模板仲裁时不传旁白（L1084 只传了从旁白里认出的动物主角） | 见 §8 |

### 3.2 开关

当前已有开关 `PROP_GEN`：关闭时 `isPropDeclarationEnabled()` 直接不读 `props`（`video-generation-agent.service.ts` L878）。v3 把两个开关合并成**一个读取入口**：

```ts
// video/scene-contract-mode.ts
sceneContractMode(env): 'off' | 'props' | 'v2'
//  PROP_GEN!=on                       → 'off'   （完全是旧行为）
//  PROP_GEN=on, SCENE_CONTRACT_V2!=on → 'props' （现状：只读 name/place/heightRatio/holder）
//  PROP_GEN=on, SCENE_CONTRACT_V2=on  → 'v2'
//  SCENE_CONTRACT_V2=on 但 PROP_GEN 没开 → 'off'，启动时打 warn 说明原因
```

所有读取点只调用 `sceneContractMode()`，不再各自读环境变量。

### 3.3 渲染组件的能力元数据：`template-capabilities.ts`

这是 0.2 的落地机制，也是审核意见第 2 条的修正。

**现状**：动态合成里只要 `hasNativeTemplate` 为真，就不画带道具的场地和 Puppet 舞台（生成代码约 L5490、L5615）。`AnimatedSceneRouter` 只给模板传 `TeachingSlide`，不传 `props`、`setting`。所以原生模板会完全忽略新契约。

**设计**：每个渲染组件（原生模板、各个 action.* 模式、Puppet 舞台、ActionStage）在一处登记它的能力。这份元数据放在渲染端的 `stage/contract-capabilities.ts`，同步到后端：

```ts
type RendererCapability = {
  /** 能兑现的契约语义 */
  consumes: {
    count?: boolean;
    state?: Array<'split' | 'open' | 'empty' | 'full'>;
    place?: Array<'on' | 'in'>;
    parts?: boolean;
    setting?: 'apply' | 'agnostic';   // agnostic：背景是抽象的（白板、纯色），时段对它没有意义
  };
  /** 主体来源：fixed = 画固定内容；params = 主体由参数决定 */
  subjectSource: 'fixed' | 'params';
  /** fixed 模板画面上实际出现的文字标签，从组件自身导出，不另外维护（见 §7） */
  renderedLabels?: readonly string[];
  /** 颜色本身就是知识内容（混色、彩虹）：不允许被时段变换压暗 */
  colorSemantic?: boolean;
};
```

**仲裁规则**（扩展 `native-template-arbiter.ts`）：本幕声明的语义集合，减去候选渲染组件的 `consumes`，如果结果不为空，就让位。让位按固定顺序找下一个候选：Puppet/道具舞台 → action.* → 关系图 → 标准页。如果一个都兑现不了，就标记 `contract-unfulfilled`（0.3），然后用"兑现最多"的那个渲染。

**传参**：`AnimatedSceneRouter` 给 `consumes` 非空的组件额外传一个 `contract` 对象（setting 和本幕道具的归一化结果）。没有声明能力的组件拿不到这个对象，也不会被选中去渲染声明了语义的幕。

**和现有仲裁的关系**：现在 story-scene/action.* 的"主角覆盖"仲裁保持不变，契约仲裁排在它前面执行。两者都记录 `decision/reason`，写进证据（§9）。

## 四、契约字段

### 4.1 时段：`setting`

```jsonc
"setting": { "timeOfDay": "day | dusk | night" }
```

- v2 分镜每幕必填。缺了就作为生成重试的反馈；重试 3 次仍没有，按 `day` 处理并记 `setting-missing`。
- **和 venue 的关系**（修正审核意见中"时段和 venue 冲突"一条）：
  - v2 分镜里 venue **不再取值 `night`**。`scene-venue.ts` 新增一步：命中 `night` 时，venue 改为继承值或课程默认值，同时 `timeOfDay` 以分镜声明为准。分镜写的是 day，就是 day，night 配方不会覆盖它。
  - venue 的"没有线索就继承上一幕"规则保持不变；timeOfDay 是必填字段，不需要继承。
  - 老分镜（没有 `setting`）走原有逻辑，night 配方照旧生效。
- **渲染**：
  - 只有 `consumes.setting = 'apply'` 的组件做时段变换：`applyTimeOfDay(theme, tod)` 换天空（moon-stars、sunset），各层按明度系数压暗，`ink` 跟着调整。
  - `colorSemantic` 的组件**不压暗**。它们的 `consumes.setting` 登记为 `'agnostic'`（自带背景）或者不登记；不登记时，night 幕会按 §3.3 让位，不会用压暗的方式去改变颜色本身承载的知识。

### 4.2 道具状态：`state`

| state | 参数 | 实现 |
| --- | --- | --- |
| `whole`（缺省） | — | 现状 |
| `split` | `pieces` 2-8 | 以内容中心为圆心做扇区 `clipPath`，各扇区沿径向拉开 |
| `open` | `shows`：一个道具名 | 通用的"容器 + 内页"拼合：底图压暗，内页面板放在包围盒中心，`shows` 解析成图后画在面板里 |
| `empty` / `full` | `contents`：一个道具名 | 内容物堆在 cavity 挂点上（§6.3） |

`stateFrom`：从第几句旁白开始切换状态，只切换一次，缺省表示一开始就是该状态。

### 4.3 承载关系：`place: on | in` + `anchor` + `affords`

```jsonc
{ "name": "苹果树", "affords": "canopy" }
{ "name": "苹果", "place": "on", "anchor": "苹果树", "count": 5 }
```

`affords` 只能取几何类别：`surface`、`container`、`canopy`、`page`，以及场景级的 `@sky`。挂点怎么算见 §6。

### 4.4 数量：`count`

整数 1-10。**缺省值 1 只是渲染默认值，不算显式声明**，不参与 §5 的绑定检查。

### 4.5 部位计数：`parts`

`parts: N` 表示给道具上的 N 个部位依次标号（手指、星角、花瓣都适用）。不对"手"做任何特判。

### 4.6 编号轨道：`action.track`

```jsonc
{ "id": "action.track", "params": { "cells": ["1","2","3","4","5"], "runner": "青蛙", "path": [0,1,2,3,4], "highlight": [3,4], "quote": "1、2、3、4、5" } }
```

`cells.length` 只是格子数，**不当作旁白里的基数**。轨道和旁白的对应关系靠 `quote` 绑定（§5）。实施前要先确认 58-4 实际走的是哪个模板；如果只是 `math.number-line` 的参数没生效，就当小修处理。

### 4.7 组合规则

| 组合 | 规则 |
| --- | --- |
| `split` + `count` | 互斥。`split` 是一个物体切成几块；要"N 个切开的苹果"，就写 N 个道具，或者用 `count` 不用 `split`。同时出现时，归一化保留 `split`，丢弃 `count` 并记一条问题 |
| `split` + `holder` | 允许，切块分发给持有者。没有 holder 时，切块留在原地拉开 |
| `place: in` + 承载方 `state: open` + `shows` | `shows` 是"内页上画的东西"，不属于承载关系。如果分镜还另写了一个 `place: in, anchor: 绘本` 的道具，两者都画在内页上，`shows` 排在前面 |
| `holder` + `anchor` | 互斥。`holder` 表示拿在手里，`anchor` 表示放在别的东西上或里面。同时出现时 `anchor` 优先，`holder` 丢弃并记一条问题 |
| `worn` | 保留现有语义，不和 `anchor`、`state` 组合；同时出现时，后两者丢弃 |
| anchor 自引用、循环、嵌套 | 自引用和循环直接拒绝；嵌套深度只允许 1 层（A 在 B 上，B 不能再在 C 上） |
| 道具预算 | `MAX_PROPS_PER_SCENE = 3` 只计**独立道具**；`shows`、`contents` 各计 1 个，计入预算 |

## 五、数量和数字：绑定检查

审核意见第 4 条指出，v2 的"数字闭合"规则只看数值是否等于任意一个声明值，会误判通过。v3 改成**位置绑定**。

### 5.1 正向：每个显式数量都要绑定到旁白原文

道具的 `count`、`pieces`、`parts`，`action.track`，以及数量类模板的参数（`count`、`targetCount`），都要带 `quote` 字段，填旁白里的一个原文片段：

```jsonc
{ "name": "小鸭", "count": 5, "quote": "五只小鸭" }
```

核对规则：

- `quote` 去掉标点后，是本幕旁白（同样去掉标点）的子串；
- `quote` 里**恰好有一个基数**（按 0.1 的数字语法识别），并且这个数等于声明值。

两条都满足才算绑定成功。缺省的 `count = 1` 不参与核对。

### 5.2 反向：旁白里的数字要么被绑定，要么属于豁免的语法类别

先按数字语法给旁白里的每个数字分类：

| 类别 | 识别方式（只用书写语法） | 是否要求绑定 |
| --- | --- | --- |
| 数列 | 3 个及以上数字，以顿号或逗号相连（`一、二、三`，`3、2、1`，倒数也算） | 不要求逐个绑定；如果本幕有 `action.track` 或数量模板，这一整串应落在某个 `quote` 里 |
| 算式 | 数字和 `+ - = ×` 相邻 | 不要求 |
| 序数 | 前缀是"第" | 不要求 |
| 其余数字 | — | **必须落在某个声明的 `quote` 区间内** |

"5 个苹果和 8 只鸭子"只声明了一个 `count: 5`：`8` 不在任何 `quote` 区间里，检查不通过，反馈"旁白里的 8 没有对应的声明"。

### 5.3 这条规则的边界

- 它能发现两种问题：**说了没画**（数字没有绑定），**画了没说**（`quote` 不在旁白里，或者数值对不上）。
- 它发现不了：`quote` 绑定对了，但道具名指错了东西（比如 `"五只小鸭"` 绑在 `name: 苹果` 上）。这类问题交给 QA。为了降低这种情况，生成反馈里会把"`quote` 里是否包含道具名"作为**提示**列出来，但不当作硬校验，因为写硬校验就要做同义词匹配，又回到词表了。

## 六、几何：缓存层级、来源和失败语义

### 6.1 两层缓存（修正审核意见第 3 条）

- **课程级，按道具 id 缓存**：原始几何——`markup`、`canvas`、包围盒、锚点，再加上新增的 **alpha 占用网格**（64×64 降采样位图）和**外轮廓多边形**。它们由 `measureContentBox` 所在的光栅化流程一并产出（扩展成 `measurePropGeometry`），一节课里同一个 id 只算一次。
- **使用级，按幕 + 道具 id + affords/parts/count/state 派生**：挂点（`slots`）、部位（`parts`）、切块布局。由纯函数 `derivePropUsage(geometry, usage)` 计算，结果挂在**这一幕这个道具的条目上**，不写回课程级的共享 art。

同一棵树，第 1 幕当 `canopy`、第 2 幕当 `surface`，各自派生，互不覆盖。

### 6.2 内置道具和本地素材策略

- **内置道具**：现在 `resolveLessonPropArt` 会跳过内置道具（L131），渲染端自带它们的 markup，后端没有它们的几何。v3 在 `sync:three-stage` 里增加一步：从 `prop-art.ts` 取出内置 markup，后端启动时光栅化一次并缓存，得到和生成道具同样格式的原始几何。
- **`assetPolicy: 'local'`**：现在这种策略下不解析道具图（L1489），离线回归和 local 渲染都拿不到几何。v3 规定：local 策略下**只读已有缓存**（内置几何 + 已生成道具的磁盘缓存）。缓存里没有的道具，声明了 v2 语义就标记 `contract-unfulfilled: geometry-unavailable`，不做猜测。离线回归要先用 full 策略跑一遍来预热缓存。

### 6.3 挂点、空腔和部位怎么算

| 用途 | 算法 | 能否判定"已兑现" |
| --- | --- | --- |
| `surface` | 外轮廓每一列最上方的不透明点，沿顶边等距取点 | 取到的点数 ≥ count 即兑现 |
| `canopy` | 取上半部最大连通的不透明区域，在里面做固定种子的泊松盘采样 | 同上 |
| `container` / `full` 的内容物 | **空腔** = 凸包 ∩ 透明区域，取包围盒上半部里最大的连通区域，在其中取网格点。**不在实心区域里取点**，避免穿模 | 空腔面积和点数都达到阈值才算兑现；否则标记 `cavity-not-found` |
| `page` | 来自 §4.2 open 拼合时的内页面板网格（由代码绘制，几何是确定的） | 总是兑现 |
| `@sky` | 地平线以上的区域做泊松盘采样 | 总是兑现 |
| `parts` | 在凸包顶点里，按"离中心的突出度"和"相邻尖端的最小角距"选出 N 个 | **只有在找到 N 个满足突出度阈值的尖端时才算兑现**。尖端可能落在手腕、叶柄这类部位上，所以这只是启发式算法 |

生成图片时，提示词会加入通用要求：container 类道具要求"开口朝上、正视、能看到内部"；parts 类道具要求"各部位张开分离"。这两条对所有道具一视同仁，不针对任何具体物品。

### 6.4 失败语义（修正审核意见第 5 条）

| 情况 | 处理 |
| --- | --- |
| 几何误差在可恢复范围（挂点比 count 少 1-2 个，或某个点离边缘太近） | 只在承载区域内做坐标修正：缩小间距、整体内收，**语义不变** |
| 承载方的几何不满足关系（找不到空腔、canopy 区域太小） | 先换个种子重新生成一次承载方的图；仍不满足就按 §3.3 让位给能兑现的渲染路径；没有可让位的，就标记 `contract-unfulfilled` 写进证据，并作为下一次分镜生成的反馈 |
| `parts` 尖端数量不够 | 改成沿轮廓标注编号，同时标记 `parts-degraded`。这种情况**不算 parts 已实现**，验收时不计入通过 |
| 不允许 | 把 `on/in` 降级成 `floor`，或者在用户看不到的地方改变语义 |

## 七、`b8687d2` 返工：引用核对 + 模板能力核对（修正审核意见第 6 条）

### 7.1 拆成两项独立检查

v2 打算"引用核对通过，就视为模板承载了主体"，这样做会削弱模板能力校验。v3 拆成两项，都通过才保留模板：

1. **引用真实（`templateReason`）**：知识模板必须带 `templateReason`，它是本幕旁白里的一句原文（去掉标点后至少 4 个字，并且是旁白的子串）。这一项只证明"模型引用的是真实存在的一句旁白"。
2. **能力匹配（来自 §3.3 的元数据）**：
   - `subjectSource: 'fixed'` 的模板：`templateReason` 里必须包含它的 `renderedLabels` 中至少一个。`renderedLabels` 是**模板组件实际画在画面上的文字**，由组件自己导出同一个常量，组件渲染时用它，后端校验时也用它。它是渲染器输出的事实，不是另外维护的同义词表。`renderedLabels` 为空的 fixed 模板（画面上没有文字）不能被选用：一个画面不说明自己画了什么的知识模板，后端没有办法确定性地核对它，只能交给 QA，因此不允许作为原生模板保留。
   - `subjectSource: 'params'` 的模板：主体由参数决定，沿用现有的 `checkActionTemplate` 和主角覆盖仲裁；`templateReason` 里必须包含至少一个参数里的主体文字。
   - 本幕声明的契约语义必须被模板的 `consumes` 覆盖（§3.3）。

能力匹配用的是"引用片段 ∩ 模板实际画出的文字"，和 QA 的 rubric（"画面主体必须是旁白在讲的东西"）口径一致。代价是：旁白和模板标签用了不同说法时（比如旁白说"降水"，模板写"下雨"），模板会让位。这是在"可能误让位"和"维护同义词表"之间做的取舍，前者的后果是换一种渲染方式，可以接受。

### 7.2 删除

- `native-template-fit.ts` 里的 `TEMPLATE_TOPIC_PATTERNS`、`MATH_DOMAIN_TOPIC`、`SOCIAL_DOMAIN_TOPIC`。
- `preflightStoryboard` 的 `templateCarriesSubject` 里那组按领域写的正则。改为：知识模板通过 §7.1 的两项检查，就算承载了主体。
- 课程主题不再参与模板判断。

### 7.3 改动清单

| 位置 | 改动 |
| --- | --- |
| `native-template-fit.ts` | 改写为 `checkTemplateFit(templateId, { templateReason, narration, params, declaredSemantics })`，返回 `ok`，或者 `missing-reason`、`unquoted`、`label-mismatch`、`semantics-unconsumed` 之一 |
| `stage/contract-capabilities.ts` + 各模板组件 | 登记能力，导出 `renderedLabels` 常量，组件渲染时引用同一个常量 |
| §3.1 的 #2、#3、#4 | 放行 `templateReason`，提示词同步更新 |
| `native-template-arbiter.ts`、`video-generation-agent.service.ts` | 用新函数替换 `sceneText/topic` 入参 |
| `remotion-render.service.ts` | 见 §8 |
| 单测 | 重写 `native-template-fit.spec.ts`。"彩虹课配水循环"一例拆成三条：旁白没讲 → `unquoted`；引用了旁白但没提到模板标签 → `label-mismatch`；都满足 → 保留。另外加上 0.4 的守卫测试 |

### 7.4 老分镜和兼容说明（修正审核意见中守卫测试与兼容承诺矛盾的一条）

返工之后，**没有任何一种开关组合能和某个历史版本逐像素一致**，因为词表已经删掉了。准确的说法是：

| `TEMPLATE_REASON_REQUIRED` | 没有 `templateReason` 的知识模板 |
| --- | --- |
| `off`（灰度期默认） | 不做内容检查，保留模板，日志记 `unverified`。效果等于"没有模板内容检查"，和任何历史版本都不完全相同 |
| `on` | 让位 |

能力匹配里的 `semantics-unconsumed` 这一项不受这个开关影响：老分镜不声明 v2 语义，所以永远不会触发它。

## 八、TopicVideo 链路

`remotion-render.service.ts` 里的 `buildSlideFromScene` → `arbitrateTopicTemplate`（L1070），目前只传了从旁白中认出的动物主角，**没有旁白全文**。接入时要补齐以下上下文，再调用同一个 `checkTemplateFit`：

- `narration`
- `templateReason`
- `params`
- 本幕声明的语义（如果 TopicVideo 不支持 v2 契约，就固定为空集）

M0 只接入模板检查。TopicVideo 是否支持 v2 契约，放到 M4 再决定。

### 8.1 M4 决定：TopicVideo 固定 v1

`buildSlideFromScene` 不构建场景契约，因此 TopicVideo 链路**不支持 v2**：`arbitrateTopicTemplate` 显式传 `declaredSemantics: {}`，让 §3.3 的语义兑现检查对这条链路恒为通过。模板检查本身仍按 §7.1 执行：传入旁白全文、`templateReason` 与 `params`，所以"彩虹课配水循环"这类内容错配在 TopicVideo 上照样让位。未来若要接入 v2，需要先让 `buildSlideFromScene` 产出契约，而不是在仲裁处补语义。

## 九、QA 闭环

审核意见指出，QA 闭环在现有代码里没有落地的地方。v3 补上两件事：

1. **动态路径写入 `qaEvidence`**：现在只有 agent-remotion 路径写（`lesson-video-queue.service.ts` L1911），dynamic 路径只写分数和轮数。v3 在 dynamic 路径也写入 `{ verdict, contractCoverage, arbitration[], degradations[] }`：
   - `arbitration` 来自 §3.3 和 §7 的每幕决定；
   - `degradations` 来自 §6.4 的标记；
   - QA 判失败时，可以分清问题出在哪一层：契约没写、写了被丢、让位了，还是画了但几何降级。
2. **按契约补充抽帧**：现在普通场景每幕均匀抽 2 帧，容易漏掉状态切换、部位逐个亮起、跳格。装配阶段为每幕算出契约关键时刻，跟着时间轴一起下发；`reviewRenderedVideo` 像 agent-remotion 的 `beatSamplesSec` 那样补采。关键时刻包括：
   - `stateFrom` 切换后 0.5 秒；
   - parts 最后一个编号亮起时；
   - track 跳到最后一格时；
   - 承载物全部入场后。

   每幕最多补 3 帧。

## 十、实施分期

| 里程碑 | 内容 | 前置条件 |
| --- | --- | --- |
| M0 贯通 + 返工 | §3 全部（入口清单、开关、能力元数据、Router 传参）；§7；§八的模板检查；§九第 1 点；0.4 的守卫测试；修复轮保留字段的回归测试 | B 类修复已提交（§一） |
| M1 时段 + 数量 | §4.1、§4.4、§5；`CountLayout` 抽出**布局参数**纯函数，输出单位空间里的槽位，ActionScene 按屏幕坐标、Puppet2D 按世界坐标各自投影，**不共享 JSX**。数量只有这一条来源（B 类的名称拆数量已不采用），M1 是数量问题的唯一修复点 | M0 |
| M2 部位 + 轨道 | §4.5、§4.6、§6.3 的 parts；§九第 2 点 | M1 |
| M3 状态 + 承载 | §4.2、§4.3、§4.7、§6 全部 | M2 |
| M4 收尾 | TopicVideo 是否支持 v2；把覆盖反馈接进生成重试；灰度和开关默认值 | M3 |

每期都要验收：

1. **单测**：归一化；§4.7 的组合规则；§5 的绑定检查（包括"5 个苹果和 8 只鸭子"、倒数、算式、序数、缺省 1）；§6 的几何（用合成像素：顶边、空腔、尖端，以及找不到时的标记）；使用级缓存互不覆盖；缺新字段时逐像素零差异；0.4 的守卫测试。
2. **离线回归**：用 full 策略预热几何缓存后，用 57/58 的分镜（补上新字段）抽帧，对照 §二的 blocker 表，并检查 `qaEvidence` 里的仲裁和降级记录。
3. **契约检查**：`sync:three-stage`；后端和 video-remotion 都跑 `tsc --noEmit`；`check:lesson-template` 覆盖新字段。
4. **真实复测**：85 号和 84 号课程，看逐幕分数、blocker 数，以及 `contract-unfulfilled` 的数量。

### 10.1 M4 落地结论

- **TopicVideo**：固定 v1，语义声明为空集（§8.1）。
- **覆盖反馈进生成重试**：`GenerateVideoContentTool` 的既有重试环路（`MAX_ATTEMPTS`、`retryNote`、best-of）在 v2 模式下追加 `auditSceneContract` 的问题与建议：时段缺失、数量引用绑定、承载/挂点、轨道。`props`/`off` 模式不启用，避免下游不读的字段消耗重试预算。任务级重试（`retryTask`）复用已持久化分镜，不在那里做分镜再生成。
- **开关默认值**：`PROP_GEN`、`SCENE_CONTRACT_V2`、`TEMPLATE_REASON_REQUIRED` 默认全关；`sceneContractMode()` 是唯一读入口，`SCENE_CONTRACT_V2=on` 而 `PROP_GEN` 未开时启动告警（`sceneContractConfigWarning`）。灰度节奏：先开 `PROP_GEN`（只声明不改变渲染），再开 `SCENE_CONTRACT_V2`，最后按 §7.4 评估 `TEMPLATE_REASON_REQUIRED`。
- **QA 证据**：dynamic 路径 `qaEvidence` 含每幕契约覆盖、仲裁决定，以及 `contract.degradations`（§6.4 的几何降级逐幕带出）。
- **守卫**：§0.4 的零中文字面量与历史词表冻结快照落在 `contract-guards.spec.ts`。

## 十一、风险与代价

- **语义检查的边界**：引用核对加标签匹配，抓不到"绑对了数字、绑错了名词"这类问题；同义说法可能导致模板误让位。这两种情况都交给 QA。
- **几何启发式的边界**：parts 尖端算法和空腔检测依赖生成图的质量。验收时以"已兑现"的标记为准，降级不计入通过。
- **工作量集中在 M0**：要改的点有十处，加上能力元数据和 Router 传参。M0 不直接涨分，但不做 M0，后面每一期都可能在某个入口被静默丢掉。
- **风格上限不变**：扇区切分、内页拼合、编号圆章都是几何化的表达；画风问题属于主文档里"3D 资产化、IP 角色"那一类。

## 十二、待确认

1. ~~B 类修复里的量词表怎么处理~~ 已定：不采用，数量只读显式 `count`（§一）。
2. ~~QA 修复轮是否保留新字段（§3.1 #9），M0 第一步用测试确认~~ 已确认：`video-param-repair.spec.ts` 钉住修复轮只改 beats/背景/强调色，`setting`/`props`/`track`/`animationTemplate` 原样保留。
3. 58-4 实际走的是哪条渲染路径（§4.6）。
4. ~~`TEMPLATE_REASON_REQUIRED` 的灰度节奏~~ 已定：默认 `off`（缺引用则保留并记 `unverified`）；灰度顺序见 §10.1，`on` 之前先观察 `auditNativeTemplateFit` 的让位日志。
5. ~~"fixed 模板画面上没有文字就不允许作为原生模板"会影响哪些模板~~ 已核对：所有 `subjectSource: 'fixed'` 的模板都从 `SCENE_LABELS` 导出了非空 `renderedLabels`，没有模板因此被禁用；未登记渲染能力的 id 一律 `unknown-template` 让位。

## 十三、修订记录

| 版本 | 提交 | 变化 |
| --- | --- | --- |
| v1 | `15eb4d7` | 初稿。承载物名词表、按物品列的资产清单、"手"的特例、关键词和句式正则都是写死的 |
| v2 | `e47e0a2` | 去掉写死：改为几何类别、通用图形操作、parts、显式声明、`templateReason` |
| v3 | 本次 | 按设计评审修正：补全贯通清单和基线（含旧路径 `generateVideoData`、修复轮、`PROP_GEN` 开关）；新增渲染组件能力元数据和"未兑现就让位"原则；几何改为两层缓存，补上内置道具和 local 策略；数字检查从"数值闭合"改为"位置绑定"并区分语法类别；承载关系失败时不降级成 floor，空腔另行计算；`templateReason` 和模板能力拆成两项检查；parts 降级不计入兑现；`CountLayout` 只共享布局参数；补充组合规则、时段和 venue 的优先级、颜色语义豁免；dynamic 路径写入 `qaEvidence` 并按契约补充抽帧；收窄守卫测试范围，修正兼容说明 |
| v3 落地 | 本次 | M0–M4 全部实施：TopicVideo 固定 v1（§8.1）；契约问题进生成重试；开关默认值与灰度（§10.1）；`qaEvidence` 带逐幕几何降级；修复轮字段保留、零中文字面量与词表冻结守卫；`isPropDeclarationEnabled` 删除，`sceneContractMode()` 成为唯一开关入口 |
