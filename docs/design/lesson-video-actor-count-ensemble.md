# 演员数量与群像渲染方案（Actor Count / Ensemble）

> 状态：M1–M6 已实施（2026-12-02）。单测、双端类型检查、生成模板编译与 2D 抽帧验收通过。
> 目标：在场景契约里给角色增加“数量”，渲染端把同一形象的多个演员画成群像；
> 契约不成立或渲染器不支持时逐级降级，绝不让群像声明把整幕、整片判死。

## 1. 目标与不变量

目标：

1. 旁白说“三只小兔一起走过来”“五只小鸭拍拍手”时，画面能出现同一形象的多个演员，
   而不是只画一只、也不是画成“一只 + ×3 角标”。
2. 数量是**契约声明**，必须和旁白数字绑定，渲染器不猜、不从文案里数词。
3. 群像布局由渲染层确定性计算：同一份输入，逐帧、逐次渲染结果一致。
4. 任一环节不支持（动词、骨架、舞台、引擎）时，退回“只演主角 + 留下诊断”，
   不新增预检致命项，不把整片判失败。

不变量：

- `count` 只表示**同一形象的演员实例数**；“多个不同角色同框”已经由
  `performance.actors`（最多 3 项）表达，两者不混用。
- 道具的 `props[].count` 表示物体个数，与演员 `count` 是两套语义，各有各的渲染器。
- 渲染层只消费已经归一化、已经通过绑定核对的数据；坐标只由渲染层计算。

## 2. 现状核对（以代码为准）

### 2.1 契约层

- 演员模型只有 `id / label / role`，没有数量：
  `src/backend/src/modules/learning/video/scene-interaction.ts:226`。
- 一幕最多 3 个演员，超过整份 interaction 被丢弃：
  `scene-interaction.ts:418`。
- `performance.actors` 是共享演员表，各 action 继承：
  `scene-interaction.ts:525`。
- 动词能力表 `VERB_AS_MOTION` 把单人动词映射到 2D 动作原语；
  `handover` / `lift-together` 走双人（`PuppetAction.partner`）：
  `scene-interaction.ts:147`、`:181`；装配点的双人判断在
  `video-generation-agent.service.ts:1167`。
- 数字绑定只覆盖道具/模板/轨道：`scene-contract.ts:252` 的 `collectBindings`
  与 `scene-contract.ts:336` 的 `auditSceneContract`；演员数量目前完全不在核对范围内。

### 2.2 装配层（`video-generation-agent.service.ts`）

- 单人动作下沉 Puppet2D 的条件是 `interaction.actors.length === 1`：
  `video-generation-agent.service.ts:1138`。
- 双人幕 `duoPartner` 只识别 `handover` / `lift-together`，第二人固定 `hold`：
  `:1167`。
- 未登记骨架的动物走 `VectorPerformanceStage`，同样只有**一个**演员：
  `:3261`。
- 接触类动词（递给/一起抬/说话/指认/手持）的降级分支 `ActionStage` 最多画 2 人：
  `:3411`。
- 3D 舞台 `ThreeActionStage` 只有单个 `actorId`（`scene.action3d`）。
- 角色舞台能否压过画板/关系图，取决于 `actionCarriesScene`：
  `:6081`。其中 `speak/point/hold/wave/cheer/idle/sit` 不算“承载剧情”，
  因此“三只小兔一起欢呼”这类幕即使有群像也会被画板顶掉——这是本方案必须一并修的点。

### 2.3 渲染层

- `Puppet2D` 支持主角 + 一个 `coStar`（双人接触），共享同一台相机：
  `src/video-remotion/src/character/Puppet2D.tsx:78`（`PuppetCoStar`）、`:110`（`Puppet2DScene`）。
- 双人站位由 `duoStations(world)` 给出两个世界坐标：
  `src/video-remotion/src/character/world.ts:390`。
- 矢量演员舞台是屏幕坐标：`ActorFigure` 单实例 + 行走/呼吸/气泡
  （`video-generation-agent.service.ts:3129`、`:3261`）。
- 已有确定性 N 槽位布局可复用：`src/video-remotion/src/stage/count-layout.ts:24`
  （0..1 屏幕槽位，≤5 单行、>5 两行）。
- 原生模板的演员条最多 3 个 emoji 图标（不是身体）：
  `src/backend/src/modules/learning/video/native-template-arbiter.ts:82`。
- 渲染源码有镜像：`src/video-remotion/src/character/*` 会由
  `npm run sync:three-stage` 生成 `src/backend/src/modules/learning/video/stage-template.ts`。
  改 Puppet2D 后必须重跑同步，否则生成的课程工程仍是旧实现。

## 3. 契约设计

### 3.1 字段

```ts
// scene-interaction.ts
export interface InteractionActor {
  id: string;
  label: string;
  role: ActorRole;
  /** 同形象演员实例数，缺省 1。仅群像动词允许 >1 */
  count?: number;
  /** count>1 时必填：旁白原文片段，恰好含这个数字 */
  quote?: string;
}
```

约束：

1. `count` 必须是 2..`ACTOR_INSTANCE_MAX` 的整数（建议 4）；缺省/1 表示单演员。
2. 一幕**最多一个**演员声明 `count>1`；多个群像主体会让画面变成“人群”，
   超出儿童短视频的识别预算，也让总人数失控。第二条群像声明在归一化时降为 1 并回喂。
3. 一幕演员总人数 = Σ count ≤ `ACTOR_TOTAL_MAX`：
   - 3-4 岁：4；5-6 岁：6（常量可调，不进提示词硬编码）。
4. 只有群像动词允许 `count>1`：

```ts
export const ENSEMBLE_VERBS = [
  'walk', 'cheer', 'sit', 'wave', 'clap', 'hips', 'speak',
] as const;
```

   - `climb` 是终态动作且依赖单个骨架的世界锚点，不群像；
   - `slide` / `dribble` 是三维接触动作，3D 舞台只建一个角色，不群像；
   - `handover` / `lift-together` 的语义就是“两个身体之间的接触”，不群像；
   - `point` / `hold` 对着一个道具，多个身体指同一个东西语义含糊，不群像。
     旁白确实要多主体时，应改写成 `walk + cheer` 等群像动词，或拆幕。
5. `count>1` 必须带 `quote`，且 `quote` 是旁白原文片段、去标点后恰好包含一个
   等于 `count` 的基数。这条规则**不依赖** `SCENE_CONTRACT_V2`：群像本身就是
   数量声明，任何时候都要能核对（与道具 count 在 v2 下的规则对齐，但不把整个
   v2 打开当作前提）。
6. `speech` 仍然只有一个气泡，挂在主角（索引 0）头上；群像一起“说话”时只出一句。

示例：

```json
{
  "performance": {
    "actors": [{ "id": "rabbit", "label": "小兔", "role": "helper", "count": 3, "quote": "三只小兔" }],
    "actions": [{ "verb": "walk" }, { "verb": "cheer" }]
  }
}
```

### 3.2 归一化与失败策略

沿用现有“渲染降级、生成可见”的分工：

- `normalizeSceneInteraction`：`count` 非整数、<2、超过实例上限、动词不在
  `ENSEMBLE_VERBS`、多个演员同时 count>1 → **丢弃 count（按 1 处理）**，不丢整个
  action。一个数量写坏不该抹掉整幕演出。
- 新增纯函数 `ensembleViolations(rawScene): string[]`（与
  `action3dPropViolations` 同款），把原始声明里的违约项吐给分镜工具，
  进入重试回喂，例如：
  - `actor-count-invalid:rabbit=8`
  - `actor-count-verb:handover`
  - `actor-count-quote:rabbit=3`
  - `actor-count-multi:rabbit,bear`
- 总人数超龄组上限同样进回喂；渲染端按上限截断并在 `generationNotes` 留痕。

### 3.3 与能力仲裁的关系

群像是一种新的“声明语义”，必须让不画身体的渲染器让位：

- 扩展 `DeclaredSemantics`：`ensemble?: boolean`
  （`stage-pure/contract-capabilities.ts:22` 与后端镜像同步）。
- 扩展 `RendererCapability.consumes.ensemble`：
  - `dynamic.story-scene`：`true`（推导舞台画演员）；
  - 所有 `action.*`、`language.*`、`science.*`、`art.*`、`social.*` 模板：`false`
    （原生模板的 cast 只是图标条，画不出 N 个身体）。
- 渲染端 `semanticsOfContractView` 从 `performance.actors[].count`（以及兼容的
  `interaction.actors[].count`）推导 `ensemble`。
- 装配层 `actionCarriesScene` 增加 `|| ensemble`：群像本身就是画面要表达的知识，
  不能被画板/关系图静默顶掉（对应 §2.2 最后一颗雷）。

## 4. 渲染设计

### 4.1 布局：确定性站位

同一个形象 N 个演员，站位由渲染层算，契约里不写坐标。

- 世界坐标舞台（Puppet2D）：新增纯函数
  `ensembleStations(count, world)`（放 `character/world.ts` 或新文件
  `character/ensemble-layout.ts`，随 `sync:three-stage` 同步给后端）：
  - 单行等距，步距 = 0.95 身宽，整体在 `OPEN_VENUE_BOUNDS` 内居中；
  - 与滑梯等世界装置冲突时整体平移，不缩进装置里；
  - `count > 4` 时允许两排：后排 1..2 人，`z` 后移、整体缩 8%，避免“一条横排贴满屏幕”；
  - 返回的是**相对主角**的 x 偏移数组（主角 = 0），主角的 `start/end` 路径原样保留，
    同伴跟随同一路径偏移，队形平移而不是各走各的。
- 屏幕坐标舞台（矢量演员）：直接复用 `count-layout.ts` 的单行槽位，
  投影到地面带；行走时整体按主角进度平移，保持队形。

### 4.2 Puppet2D 群像

在 `Puppet2DScene` 增加：

```ts
ensemble?: {
  count: number;
  /** 仅调试/预览用；生产不传，布局由渲染器算 */
  stations?: number[];
};
```

实现要点：

- 主角仍是索引 0：相机取景、`carry`、`overlay`（气泡）、`setpiece` 只跟主角。
- 同伴复用同一 `rig` / `motion` / `sequence`，按索引做**相位偏移**
  （如每人间隔 4–6 帧），避免“复制粘贴”的僵硬感；偏移只依赖索引，确定性。
- 取景包围盒把整个队形算进去：群像 >=3 人时强制 `wide`，缩放与地面线保持与单人幕同一套
  `stage-layout` 定律，不额外写死像素。
- 阴影、描边、层级（后排 `z`）逐个画；不做逐实例换色/换表情（§6 非目标）。
- 群像 + `hold` 等非群像动词根本不会到达这里（契约已拦）；万一到达，只画主角。

### 4.3 矢量演员群像

`VectorPerformanceStage` 增加 `ensembleCount`：

- `ActorFigure` 渲染 N 份，槽位来自 `count-layout`；
- 行走/欢呼等按索引错开相位；
- 气泡只挂主角；道具只挂主角；
- 未登记骨架的动物（蜗牛、企鹅…）因此天然获得群像，优先级高于 Puppet2D 群像。

### 4.4 其他舞台

- `ActionStage`：不新增群像。契约不允许群像动词落到这里；装配层若收到（历史数据、
  第三方分镜），按主角画并在 `generationNotes` 记 `actorCountDropped`。
- 3D 舞台：只建一个角色。`slide/dribble` 的 count>1 在归一化阶段就被拒，
  装配层再兜一层“有 action3d 就不建 ensemble”。
- 原生模板：靠 §3.3 的能力表让位；本阶段不改 cast 图标条。

### 4.5 装配数据流

`buildDynamicSceneProps`（`video-generation-agent.service.ts:940` 起）新增：

```ts
const ensembleCount = interaction?.actors
  .filter((a) => (a.count ?? 1) > 1)
  .reduce((max, a) => Math.max(max, a.count ?? 1), 1);
const ensembleAllowed =
  ensembleCount > 1 &&
  !action3d &&
  ENSEMBLE_VERBS.includes(primaryVerb) &&
  interaction.actors.filter((a) => (a.count ?? 1) > 1).length === 1;
```

- `ensembleAllowed && actorSupportsRig` → 传入 `puppet.ensemble.count`；
- `ensembleAllowed && !actorSupportsRig` → 传入 `vectorPerformance.ensembleCount`；
- 不满足 → 渲染层按 1 演，`generationNotes.actorCountDropped` 记录原因
  （与 `figureDropped` 一样进 QA 证据，见 `collectContractEvidence`）。

## 5. 生成与校验链路

1. 提示词：
   - `generate-video-content.ts:408` 的演员字段说明补 `count` / `quote`；
   - `scene-contract-prompt.ts` 增加群像规则（可用动词、上限、quote 必填、
     与道具 count 的区别），不写任何具体动物/场景词。
2. 分镜工具 `auditContractCoverage`（可复用同一入口）：
   - 调用 `ensembleViolations` + 数字绑定核对；
   - 违约进 `failures` 回喂，最多重试一次（不新增重试预算）；
   - 修不好不丢幕：count 降为 1，写 `generationNotes.actorCountDropped`。
3. 装配闸门 `video/ensemble-gate.ts`（新，纯函数）：
   - 入口与 `figure-gate` 相同：分镜工具 + `enrichPayloadWithStoryboard`；
   - 校验 count 上限、动词、quote 数字绑定；
   - 不合格 → 删除 `count`/`quote`，追加 `generationNotes.actorCountDropped`；
   - 这样课程包、缓存分镜、第三方来源也走同一条口径。
4. 预检：**不**新增群像致命项。群像失效只影响这一幕的表现力，不构成整片无法渲染。

## 6. 非目标（明确不做）

- 不做 3D 群像（滑梯/拍球多人同台）；
- 不做逐实例变体（不同颜色/表情/大小），同形象重复即可；
- 不做“一群人”无数字的模糊数量（“一群小兔”不触发群像，避免猜数）；
- 不做 `handover` / `lift-together` 的“多组同时传递”；
- 不改原生模板的演员条为多身体舞台（靠让位解决）。

## 7. 实施顺序

| 阶段 | 内容 | 主要文件 | 预估 |
| --- | --- | --- | --- |
| M1 | 契约字段 + 归一化 + `ensembleViolations` + 提示词 | `scene-interaction.ts`、`scene-contract-prompt.ts`、`generate-video-content.ts` | 0.5–1 天 |
| M2 | 数字绑定 + 装配闸门 + 诊断透传 | `scene-contract.ts`、新 `ensemble-gate.ts`、`lesson-video-queue.service.ts`、`video-generation-agent.service.ts` | 1 天 |
| M3 | 矢量演员群像（成本最低，先覆盖未登记动物） | 生成模板内 `VectorPerformanceStage` + `count-layout` | 1 天 |
| M4 | Puppet2D 群像（站位、相位、取景、阴影） | `video-remotion/src/character/*`，同步 `stage-template.ts` | 2–3 天 |
| M5 | 能力仲裁 + `actionCarriesScene` + 装配接线 | `contract-capabilities.ts`（两端）、`video-generation-agent.service.ts` | 1 天 |
| M6 | 测试与视觉验收 | 单测 + 预览 fixture + 抽帧 | 1–1.5 天 |

## 8. 测试与验收

单测：

- `scene-interaction.spec.ts`：合法 count、0/负数/小数/超上限、非群像动词、
  多个群像主体、`quote` 保留；
- `scene-contract.spec.ts`：quote 数字匹配/不匹配/非旁白片段/缺 quote；
- 新 `ensemble-gate.spec.ts`：违约摘除并写 `actorCountDropped`，合格保留，幂等；
- `generate-video-content.narration.spec.ts`：提示词包含群像规则；违约回喂
  含问题码；修不好时 count 降 1 但幕保留；
- `video-generation-agent.service.spec.ts`：群像进入 puppet/vector 负载；
  3D / 接触动词兜底为 1；预检不因 count 报错。

渲染验收（必须看画面，不接受“类型通过”）：

- `__preview2d` 加「三只小兔走过来 + 挥手」fixture；
- 抽同一帧两次，像素/结构一致（确定性）；
- 队形不越出场地、不压标题带；主角始终可辨识；
- 群像幕有画板/关系图时，演员舞台仍然胜出（§3.3）。

## 9. 风险与取舍

| 风险 | 处理 |
| --- | --- |
| Puppet2D N 份骨架的渲染开销 | 上限 6 人；SVG 分片复用同一 rig 计算；预览基准帧耗时纳入验收 |
| 队形与滑梯/地面道具重叠 | 站位函数感知 `world`，整体平移而不是缩进装置 |
| 同形象重复显得呆板 | 索引相位偏移 + 后排 z/缩放；不做逐实例变体（§6） |
| 模型把“一群”写成 count | 只认显式数字 + quote 绑定，缺 quote 一律回退单演员 |
| 数字绑定误伤（“三三两两”） | 只要求 quote 覆盖该数字一次；多数字句沿用场景契约的数列规则 |
| 旧分镜/缓存无 count | 字段缺省为 1，行为与今天逐字节一致 |

## 10. 开放默认值（评审可直接改常量）

- `ACTOR_INSTANCE_MAX = 4`（单个形象最多 4 人）
- `ACTOR_TOTAL_MAX = { '3-4': 4, '5-6': 6 }`
- 群像动词集合 = `walk / cheer / sit / wave / clap / hips / speak`
- 相位偏移 = 每实例 5 帧（按动作周期取模）
- 群像 >=3 人强制 `wide` 景别
