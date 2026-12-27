# 三维动作契约通用化：契约层不再手抄注册表

> 状态：已实施并验证（2026-12-15），落地记录见文末「实施记录」。
> 关联：`docs/video/Blender高质量3D视频生成方案.md` §6.1 / §7 / §8.2；
> `docs/design/video-blender-p2-templates.md` §5 / §7
> 决策来源：用户 2026-12-12 —「要做通用解决方案，做特定场景开发就是打地鼠，永远没有止境」

## 1. 问题

今天加一个三维动作（motion）要在**契约层**手写一遍，渲染层才认得：

| 手写位置 | 内容 |
| --- | --- |
| `video/scene-interaction.ts:99` | `ACTION3D_MOTIONS` 动作词表 |
| `video/scene-interaction.ts:114` | `ACTION3D_PROP` 动作→布景 mesh |
| `video/scene-interaction.ts:319-365` | `Action3DBounce` / `Action3DAttract` / `grow` 参数块类型 |
| `video/scene-interaction.ts:340` | `ACTION3D_ATTRACT_LIMITS` 参数范围 |
| `video/scene-interaction.ts:540-588` | `toVec3` / `toBounce` / `toAttract` 归一化 |
| `video/action3d-registry.ts:94-160` | `PROP_MESHES` / `MOTION_DEFAULTS` 数字 |
| `video/action3d-registry.ts:334-411` | `ResolvedAction3D` per-motion 字段 + `resolveAction3D` 分支 |
| `video/blender-job.ts:60,88-147` | 镜像表 `source` 路径（把声明参数搬进 Job） |
| `test/unit/*.spec.ts`、`scripts/dump-poses.ts` | 每个 motion 一组手写用例 / 声明 |

而这些内容**全部是 `src/blender-renderer/blender/registry.json` 的投影**：

- 动作集合、动作→prop 与 registry 的 `motion` / `propId` 完全一致；
- `MOTION_DEFAULTS` 的 `durationFrames`（90/96/120/96）与 registry 的 `defaultDurationFrames` 相同，
  `start` / `end` / `bounce` / `ballRestY` 与 registry 的 `params.*.default` 相同——**唯一的例外是
  dribble 的 `start` / `end`（`[0.9, 0.95, 0.35]`）**：registry 的 `bear-dribble` 根本没有声明
  `start` / `end`，那组数是三维舞台的遗留值，派生后回落 `[0, 0, 0]`。已核实无影响：
  `ThreeActionStage` 只在 `isSlide` 时读 `start` / `end`（`slideGeom`），拍球姿态
  `dribblePose` 只读 `bounce` / `ballRestY`；
- `ACTION3D_ATTRACT_LIMITS` 与 `magnet-attract` 的 `min`/`max` 相同——已经需要一条对账测试
  （`blender-registry.spec.ts:108`）来防止漂移，漂移风险本身就是设计缺陷的证据。

后果：每加一个模板都要在 8 处各改一次，漏一处就是「声明了但演不出来」或「演出来但参数错」；
`water-cycle` 接线会把这套动作再重复一遍，而且它的 `drops` / `rain` 在契约层**没有来源**
（`source` 无处可指），只能靠再写一段 per-motion 代码。

## 2. 已核实的事实（证据）

1. **生产路径没有任何调用方声明参数块。** `bounce` / `grow` / `attract` / `start` / `end`
   只出现在 spec 与开发脚本 `scripts/dump-poses.ts` 里；提示词已经明令禁止
   （`video/scene-contract-prompt.ts:88-89`「Never write coordinates, heights, frame counts」；
   `agent-framework/tools/impl/generate-video-content.ts:431`「填了也会被忽略」）。
2. **提示词已经在派生。** `ACTION3D_MESH_HINT`、`ACTION3D_ONLY_VERBS`、`STAGE_3D_MOTIONS`
   都是从词表推导的，没有手写 per-motion 文案。
3. **三层校验器都允许省略有默认值的参数。** Python `validate_job`（`scene_registry.py:322-331`）、
   worker zod（`job-schema.ts:96-103`）、后端 `validateBlenderJob`（`blender-job.ts:813-820`）
   一致：参数缺省且注册表有 `default` 即通过。registry 现有参数**全部**有默认值。
4. **registry 加载器不拒绝模板级未知字段**（`scene_registry.py:98-100`、`worker/registry.ts:105-107`
   只检查必需键存在），但后端镜像必须与 registry 逐项对账（`blender-registry.spec.ts:59-91`）。
5. **分镜会落库**：`__storyboard` 写回 `requestPayload` 并用于断点续跑
   （`lesson-video-queue.service.ts:988`）。所以声明形状变更必须**容忍读取旧声明**，
   不能要求迁移。
6. **两个渲染器的能力不同源**：默认引擎的 three 舞台只演 `slide` / `dribble`
   （`STAGE_3D_MOTIONS`、`video-remotion/src/three/ThreeActionStage.tsx:69`），
   这不是 Blender 注册表能声明的事实。
7. **默认引擎与二维场地共用滑梯坐标**：`MOTION_DEFAULTS.slide.start/end` 同时喂三维舞台
   mesh、二维场地与爬梯落点（`video-generation-agent.service.ts:7405`、
   `test/unit/scene-venue.spec.ts:27`）。派生后这组数仍必须与 registry 一致。

## 3. 不变量（做完之后必须成立）

1. **声明面 = 渲染能力**：契约能声明的 motion / prop，恰好等于后端镜像表里登记的（可暴露的）那些。
2. **加模板不改契约代码**：新增 motion 只需 `registry.json` 一行 + 后端镜像一行（数据），
   词表、prop 映射、默认值、时长、校验、资格判定、缓存维度、Job 参数全部自动跟随。
3. **单一真源**：motion / prop / 参数 / 时长知识只出现在镜像表一处；镜像表与 `registry.json`
   由既有对账测试保证一致。
4. **跨渲染器边界显式**：three 舞台能演什么仍由它自己声明，不由 Blender 注册表冒充。
5. **行为不变**：未声明参数时，slide / dribble / grow / attract 的默认出片路径与今天一致。

## 4. 方向选择

- **方向 A（选定）：声明面只留意图，数字全部由注册表决定。**
  `action3d` 只保留 `renderer` / `motion` / `actorId` / `propId?` / `clip?`；
  删除参数块类型、`ACTION3D_ATTRACT_LIMITS`、`toVec3`/`toBounce`/`toAttract`、
  `ResolvedAction3D` 的 per-motion 参数字段、`resolveAction3D` 的 per-motion 分支、
  镜像表的 `source` 与 `buildActionParams`；Job 不再发参数，由 worker 注册表默认值兜底。
  依据：§2.1（无人声明）、§2.3（省略合法）、提示词原则「LLM 只选动作，注册表决定数字与资产」。
- **方向 B（放弃）：保留统一 `params` 参数袋，按注册表 spec 通用校验。**
  需要为「整块丢弃 vs 单字段丢弃」定通用语义、把 stage 的 `start`/`end`/`bounce`/`ballRestY`
  也搬进参数袋并在边界映射回 `ThreeStageScene`，并且继续向 LLM 暴露数字面。
  只有出现「API 需要覆盖模板参数」的真实需求时才值得；参数覆盖在 Job 层本来就能做
  （worker fixture 就是这么写的），不需要打开声明面。

## 5. 落点

| 文件 | 改动 |
| --- | --- |
| `video/blender-templates.ts`（新增叶子模块） | 镜像表 `BLENDER_TEMPLATES`（去掉 `source`，新增 `defaultDurationFrames`、可选 `declarable`）+ 模板查询 + 纯函数 `deriveMotionCatalog(templates)`；不 import 契约模块，避免循环依赖 |
| `video/scene-interaction.ts` | `ACTION3D_MOTIONS` / `Action3DMotion` / 动作→props / mesh 集合改为从目录派生；删除参数块类型、`ACTION3D_ATTRACT_LIMITS`、`toVec3`/`toBounce`/`toAttract`/`finiteNumber`；`normalizeAction3D` 只校验意图字段；`action3dPropViolation(s)` 改为「声明的 mesh 不属于该 motion 的 props」 |
| `video/action3d-registry.ts` | `PROP_MESHES` / `MOTION_PROP` / `MOTION_DEFAULTS` 改为派生；`ResolvedAction3D` 去掉 `grow` / `attract`；`resolveAction3D` 去掉 per-motion 分支（`clampVec3` 保留：二维 `resolvePuppet` 仍在用）；`VERB_TO_MOTION` 改为「二维动词表 ∩ 动作集合」的恒等映射 |
| `video/blender-job.ts` | 从叶子模块取镜像表；删除 `source` / `readSource` / `buildActionParams` / `sanitizeParam`；`action.params` 恒为 `{}`；保留 `validateBlenderJob`（仍要校验外部 Job） |
| `video/scene-contract-prompt.ts`、`agent-framework/tools/impl/generate-video-content.ts` | 动作→mesh 提示改用派生函数（文案不变） |
| `modules/learning/video-generation-agent.service.ts` | 跟随 `ResolvedAction3D` 字段变化；`MOTION_DEFAULTS.slide` 读取不变 |
| spec：`video/blender-registry.spec.ts`、`video/blender-job.spec.ts`、`video/blender-eligibility.spec.ts`、`lesson-video-queue.blender.spec.ts`、`test/unit/action3d-registry.spec.ts`、`test/unit/scene-interaction.spec.ts` | per-motion 手写用例改为表驱动（对目录里每个 motion 跑同一组断言）；对账测试扩展到 `defaultDurationFrames`；删除 attract limits 对账，改为「契约层不声明参数范围」 |
| `scripts/dump-poses.ts` | 无需改动：它喂的是 `video-remotion/src/character/pose` 的 `MotionInput`，不是契约声明面（原先的判断有误） |

### 保留手写、且必须写清理由的部分

- `STAGE_3D_MOTIONS` 与 `ThreeStageScene.motion`：three 舞台的能力，只能由它自己声明。
- `contactFrame`（slide = 落地帧，其余 0）：渲染语义，不是注册表数据。
- `renderer` / `clip`（glb 渲染器）：与 Blender 模板无关。
- `actorId` 开放（不绑注册表）：默认引擎的三维舞台按 rig 画任意角色；
  Blender 侧由 `templateForActorAndMotion(actorId, motion)` 判定资格。
- Blender 侧的采样器 / 几何 / 灯光：每个模板必然有专属美术与动作代码，这不是打地鼠。

### `declarable`：契约暴露开关（数据，不是代码）

派生后，registry 里的每个 motion 都会自动进入声明面——包括 `water-cycle`（`cycle`），
而它「是否接线」仍待人工判断（§6 决策）。为了让机制通用、策略留在数据里，
镜像表行增加可选 `declarable`（默认 `true`）；`water-cycle` 暂为 `false`。
它只存在于后端镜像（契约策略），不写进 `registry.json`（渲染事实），
对账测试只比对两侧共有的字段。

## 6. 兼容与迁移

- 旧声明（落库分镜里的 `start` / `end` / `bounce` / `grow` / `attract`）**被忽略而非报错**：
  `normalizeAction3D` / `resolveAction3D` 不再读取这些字段，解析结果落到注册表默认值。
  因为生产从未声明过参数（§2.1），画面不变；不需要数据迁移。
- Job 形状不变（`action.params` 仍存在，只是为空对象），三层校验器都接受。
- 缓存键维度不变（`templateIdsForMotion`）。

## 7. 验证

1. 后端：`blender-registry` / `blender-job` / `blender-eligibility` / `scene-interaction` /
   `action3d-registry` / `lesson-video-queue.blender` / `scene-venue` / `lesson-world` /
   `venue-coverage` / `video-generation-agent.service` 全绿；`npx tsc --noEmit` 干净。
2. worker：`npm run build` + `node tools/check-contract-cases.js`（29/29）；
   `python blender/validate_scene.py` 对现有 fixture 通过。
3. 反打地鼠证明：对**合成模板列表**（含一个 registry 里没有的 motion）跑同一组表驱动断言，
   证明新增一行数据即自动获得声明面、默认值与 Job 构造，无需改代码。
4. 真实渲染：每个模板各渲两遍——`action.params = {}`（改造后后端发的）与
   `action.params = 注册表默认值`（改造前后端会发的）——逐帧比像素，必须完全一致。
   （PNG 字节会因 Blender 写入的 `Date` / `RenderTime` 元数据不同而不同，所以比像素不比字节。）

## 8. 风险与回滚

| 风险 | 缓解 |
| --- | --- |
| 派生后类型比运行时宽（`Action3DMotion` 含未暴露的 `cycle`） | 运行时一律走 `ACTION3D_MOTIONS` / 目录判定；类型仅作编译期提示，并在注释写明 |
| 同一 motion 多个模板的默认值不一致 | 表驱动测试断言「同一 motion 的所有模板共享同一组默认值」，不一致即红 |
| `MOTION_DEFAULTS` 派生后滑梯坐标影响二维场地 | 值不变（对账测试 + `scene-venue` / `lesson-world` / `venue-coverage` 回归） |
| 失去声明面覆盖参数的能力 | 参数覆盖改在 Job 层（运维 / QA），worker 本来支持 |
| 回滚 | 改动集中在 3 个契约模块 + 1 个新叶子模块 + spec；`git checkout` 这几个文件即可 |

## 9. 不在本次范围

- Blender 侧模板的采样器 / 几何 / 灯光。
- 2D 模板与 3D 模板的选用策略（`water-cycle` 与 `science.water-cycle` 的关系）——内容策略。
- `src/video-remotion/src/__preview3d/fixtures.ts` 的手抄默认值：跨包、仅开发预览用，
  无法运行时共享；保留并在文档标注为已知残留。
- 视觉 QA / GPU / P3。

## 10. 实施记录

### 10.1 改动清单（方向 A）

| 文件 | 改动 |
| --- | --- |
| `video/blender-templates.ts`（新增叶子模块） | 镜像表（去 `source`，加 `defaultDurationFrames` 与可选 `declarable`）+ `templateForActorAndMotion` / `templateIdsForMotion` / `isDeclarable` + 纯函数 `deriveMotionCatalog(templates)` + `MOTION_CATALOG` / `BLENDER_PROP_IDS` |
| `video/scene-interaction.ts` | `ACTION3D_MOTIONS` / `Action3DMotion` / `action3dPropsOf` / mesh 集合改为派生；删除参数块类型、`ACTION3D_ATTRACT_LIMITS`、`toVec3` / `toBounce` / `toAttract` / `finiteNumber`；`normalizeAction3D` 只保留意图字段 |
| `video/action3d-registry.ts` | `PropMesh` / `PROP_MESHES` / `MOTION_DEFAULTS` / `VERB_TO_MOTION` 改为派生；`ResolvedAction3D` 去掉 `grow` / `attract`；`resolveAction3D` 不再有 per-motion 分支 |
| `video/blender-job.ts` | 镜像表移入叶子模块；删除 `source` / `readSource` / `buildActionParams` / `sanitizeParam`；`action.params` 恒为 `{}`；`validateBlenderJob` 保留（仍校验外部 Job） |
| `video/blender-eligibility.ts`、`lesson-video-queue.service.ts`、`video/scene-contract-prompt.ts`、`agent-framework/tools/impl/generate-video-content.ts` | 改从叶子模块 / 派生函数取模板与布景 mesh |
| spec | `video/blender-registry.spec.ts`（对账扩展到 `defaultDurationFrames`）、`video/blender-job.spec.ts`、`video/blender-eligibility.spec.ts`、`test/unit/action3d-registry.spec.ts`、`test/unit/scene-interaction.spec.ts` 改为表驱动 / 只断言意图 |

### 10.2 验证结果（2026-12-15）

- 后端：`npx tsc --noEmit` 干净；契约 6 个 suite **158 tests 全绿**；相邻 10 个 suite
  （`video-generation-agent.service` / `scene-venue` / `lesson-world` / `venue-coverage` /
  `character-contrast` / `motion-clip` / `dribble-pose` / `teaching-whiteboard` /
  `generate-video-content.narration` / `blender-worker.client`）201 通过、1 失败：
  `blender-worker.client.spec.ts` 的符号链接逃逸用例，Windows 上 `fs.symlink` 报 `EPERM`
  （环境权限，该文件本次未改动）。
- worker：`npm run build` 通过；`node tools/check-contract-cases.js` 29/29、
  `python tools/check_contract_cases.py` 29/29；`python blender/validate_scene.py`
  对 13 个现有 fixture 全部 OK。
- 跨层：后端 `buildBlenderJob` 生成的 4 个 `params: {}` Job（slide / dribble / grow / attract）
  同时通过 Python `validate_scene.py` 与 worker zod（`dist/job-schema.js`）。
- 反打地鼠：`blender-registry.spec.ts` 喂合成模板 `rocket-launch`，`deriveMotionCatalog`
  直接产出 `launch` 的声明面、默认几何与时长——加一行数据不需要改契约代码。
- 真实渲染（Blender 5.3.0，640×360 / 24 帧 / 8 samples）：四个模板各渲两遍——
  `action.params = {}`（改造后）与 `action.params = 注册表默认值`（改造前等价）——
  24 帧逐像素一致（max delta 0）。PNG 字节不同只来自 Blender 写入的 `Date` / `RenderTime`
  元数据，所以比像素不比字节。

### 10.3 遗留

- `src/video-remotion/src/__preview3d/fixtures.ts` 仍手抄一份默认值（跨包、仅开发预览，§9 已列为范围外）。
- `water-cycle` 仍是 `declarable: false`：接线与否是内容策略决策（`video-blender-p2-templates.md` §6 / §8），
  改成 `true` 只是改一行数据。
- 未跑后端全量测试（仓库有既存失败基线），本次只跑契约相关与相邻 suite。
- 派生的 dribble `start` / `end` 由 `[0.9, 0.95, 0.35]` 变为 `[0, 0, 0]`（registry 未声明这两个参数）；
  已核实三维舞台只在 `isSlide` 时读它们，拍球姿态只读 `bounce` / `ballRestY`。
