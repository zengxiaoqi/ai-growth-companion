# Blender 5.3 基线与 P2 模板扩展（magnet-attract / water-cycle）实施计划

> 状态：**任务 A、§7 机制改造与任务 B 已完成（2026-12-10）；声明面统一已完成（2026-12-12）；契约层通用化已完成（2026-12-15，见 §7.3）；任务 C 已出 A/B 材料，实施或放弃待人工判断**
> 关联方案：`docs/video/Blender高质量3D视频生成方案.md` §6.1（模板清单）、§14 P2（模板扩展与生产化）、§4.1（渲染器与版本锁定）
> 关联记录：`docs/design/video-blender-p0.md`、`docs/design/video-blender-p1.md`、`docs/design/video-regression-samples.md`
> 适用代码：已拉取 `origin/main` `60a8186`（本地已快进，无未提交改动）
> 决策来源：用户 2026-12-10 确认——下一步做「磁铁/水循环模板（先出计划文档）」，Blender 版本基线走「让脚本与 worker 兼容 5.3」

## 1. 目标与范围

### 1.1 目标

1. 让 `src/blender-renderer/` 在 **Blender 5.3** 上可运行，并重新锁定版本基线（本机唯一安装版本是 5.3.0，P0/P1 锁定的 4.2.3 在本机不存在）。
2. 新增 `magnet-attract` 模板并端到端跑通（worker → 后端 → Remotion 合成 → 校验）。
3. `water-cycle` 模板：先做范围决策，再决定是否实施（见 §6）。
4. 把"模板 / 动作"知识从当前 **6 处重复 + `else` 静默兜底** 收敛为单一真源 + 显式 dispatch，避免每加一个模板就复制一遍特例。

### 1.2 不在本次范围

- P0 的 A/B 盲评与"单模板 ≤3 人日"成本门槛（人工决策项，用户此前已明确跳过）。
- GPU / Eevee `standard`、`hero` 档的正式实测（本机 GPU 为 GTX 750 / 2 GB，不足以作为结论）。
- 视觉 QA 真实评分接入与 Blender 任务 `qaGateMode` block/warn 策略。
- 磁盘水位告警（worker 已有 `BLENDER_WORKER_MIN_FREE_MB` 启动前检查，但没有监控与告警）。
- P3 灰度上线。P0-F（Forma）、P1-A / P2-A（时间轴单一真源、风格维度）已在 2026-12-27 另行实施，不在本文档范围。

## 2. 已核实的现状（证据）

### 2.1 方案实施进度

| 阶段 | 状态 | 依据 |
| --- | --- | --- |
| P0-A 声音栈 + 确定性门禁 | 已实施并验收 | `docs/design/video-audio-stack-p0a.md` |
| P0 单场景样片 | 已实施；盲评与成本门槛未做 | `docs/design/video-blender-p0.md` §6 |
| P1 最小可用引擎 | 已实施（CPU Cycles）；真实 worker 24 帧低清 + 103 帧 720p 混合成片已补测 | `docs/design/video-blender-p1.md` §7 |
| P2 | 部分实施：plant-growth 模板、每幕出图来源、渲染指标、回归样片库、成本门禁 | 主方案 §14 P2「实施状态」 |
| P0-F | 已完成（2026-12-27） | `docs/design/video-blender-p0f-forma.md` |
| P1-A / P2-A | 已完成（2026-12-27） | `docs/design/video-blender-p1a-p2a-timeline-style.md` |
| P3 | 未实施 | 主方案状态行 |

本次实跑后端 7 个 Blender 相关 spec：**66 通过 / 1 失败**；失败项是 `blender-worker.client.spec.ts` 的符号链接逃逸用例，Windows 上 `fs.symlink` 报 `EPERM`（环境权限，非代码回归）。

### 2.2 模板 / 动作知识当前重复在 6 处，且都带静默兜底

| # | 位置 | 内容 | 兜底行为 |
| --- | --- | --- | --- |
| 1 | `src/backend/src/modules/learning/video/blender-job.ts:21,30,96,271` | `BLENDER_TEMPLATE_IDS`、`BlenderMotion`、`blenderAssetSetVersion()`、`templateForMotion()` | 未知 motion **静默返回 `bear-dribble`** |
| 2 | `src/backend/src/modules/learning/video/blender-eligibility.ts:51,72` | `SUPPORTED_ACTORS`、`templateForActorAndMotion()`（含 `actorId !== 'plant'` 硬编码） | 未知组合返回 null → preflight 失败（正确） |
| 3 | `src/backend/src/modules/learning/lesson-video-queue.service.ts:4315` | `blenderCacheTemplateIds()` 的 motion→template 映射 | 未知 motion 落 `action-<motion>`（缓存维度不精确） |
| 4 | `src/blender-renderer/blender/scene_registry.py:30,105,198,304` | `TEMPLATES`、`default_action()`、参数键选择、`resolve_action()` | `else` 分支 = **grow** |
| 5 | `src/blender-renderer/blender/anim.py:231,256` / `render_scene.py:101,262` | 动作烘焙与部件发现、相机 | `else` = dribble / plant / bear |
| 6 | `src/blender-renderer/worker/job-schema.ts:112,123` / `worker/server.ts:23` | `TEMPLATE_ACTIONS`、templateId / assetSetVersion 枚举、`TEMPLATE_FILES` | zod 严格（正确），但与 #4 手工同步 |

结论：新增模板不是"加一条记录"，而是**在 6 处各改一次**，且任何一处漏改都会被 `else` 兜底静默掩盖（渲染出错误动作或错误部件，而不是失败）。这是本次必须一起解决的机制问题。

### 2.3 本机 Blender 5.3 兼容面（实测，2026-12-10）

| 项 | 4.2.3（P0/P1 锁定） | 5.3.0（本机） | 影响 |
| --- | --- | --- | --- |
| `Action.fcurves` | 存在 | **不存在**（`is_action_layered=True`，改用 `action.layers / slots`） | `anim.py:190` 直接抛 `AttributeError`，渲染前崩溃（已实测 Traceback） |
| EEVEE 引擎标识 | `BLENDER_EEVEE_NEXT` | **`BLENDER_EEVEE`**（枚举：`BLENDER_EEVEE` / `BLENDER_WORKBENCH` / `CYCLES`） | `render_scene.py:33` 的 `ENGINE_MAP` 在 eevee 档必然失败 |
| `scene.eevee.taa_render_samples` | 存在 | 存在 | 无需改 |
| `view_transform="Standard"` / `look="None"` | 有效 | 有效（`look` 区分大小写，`"NONE"` 无效） | 无需改 |
| Cycles CPU + OIDN 降噪 | 可用 | 可用 | 无需改 |
| 4.2 构建的 `.blend` | — | **可正常打开**（bear-slide：66 objects、`P0Camera`、`p0_template_id` 完好；18 个 legacy action 自动转为 layered） | 现有模板可直接渲染，无需先重建 |
| worker 版本闸门 | `server.ts:545` 强制 `4.2.` | 需 `BLENDER_WORKER_ALLOW_ANY_BLENDER=1` 才能启动 | 必须改 |

**修复方案已实测可行**：在临时副本（未改仓库）中把 `_linearize` 改为经 `bpy_extras.anim_utils.action_get_channelbag_for_slot(action, animation_data.action_slot)` 取 fcurves（保留 legacy `action.fcurves` 分支），并把引擎名改为运行时探测后，`smoke-bear-slide`（640×360 / Cycles 8 samples）成功渲染 3 张静帧，耗时 6.6 s，画面与模板一致（小熊在滑梯上、树/云/太阳正常）。

其它环境事实：

- 后端 `.env` 没有任何 `VIDEO_BLENDER_ENABLED` / `BLENDER_*`，`blender-3d` 本机默认关闭；仓库内 `deploy.sh` / `docker-compose*.yml` / `railway.json` / `.env.example` **均未引用 Blender worker**，即目前没有已部署的 4.2 worker 需要兼容。
- `src/blender-renderer/README.md` 已过期：写的是 `LINGXI_BLENDER_TOKEN` / `--port` / `--artifact-root`，实际 worker 用 `BLENDER_WORKER_TOKEN` / `BLENDER_WORKER_HOST` / `BLENDER_WORKER_PORT`(默认 3103) / `BLENDER_WORKER_ARTIFACT_ROOT`。

## 3. 待确认决策

| # | 决策 | 建议 | 理由 |
| --- | --- | --- | --- |
| D1 | 版本基线：单基线 5.3，还是 4.2 + 5.3 双版本兼容？ | **单基线 5.3.x** | 仓库无已部署 4.2 worker；双版本会让验证矩阵（确定性、耗时、缓存、模板可打开性）翻倍，而当前没有任何消费者需要 4.2 |
| D2 | 是否用 5.3 重建已入库的 3 个 `.blend`？ | **重建，并在模板内记录构建版本** | 5.3 构建的 `.blend` 无法被 4.2 打开；若保留 4.2 模板 + 5.3 运行时，则"模板可打开性"变成运行时才校验的隐式约束。重建 + 显式版本字段更可审计（git 历史仍可回滚） |
| D3 | `water-cycle` 是否实施？ | **先做 `magnet-attract`，跑通后再决策**；默认倾向先出 A/B 材料 | 已有 2D `WaterCycleScene.tsx` 与白板 `water-cycle` kind；多阶段（蒸发/凝结/降水/汇集）部件多、接触关系弱；且 P0 的视觉增益门槛从未验证过，新模板继承同一未验证前提 |

## 4. 任务 A：Blender 5.3 基线（前置，必须先完成）——已完成 2026-12-10

### A1 `anim.py` fcurve 访问版本容忍

- 现状：`anim.py:186-192` 直接遍历 `action.fcurves`。
- 改法：抽出 `_iter_fcurves(obj)`——有 `action.fcurves`（≤4.3）则用；否则用 `bpy_extras.anim_utils.action_get_channelbag_for_slot(action, obj.animation_data.action_slot)`，取不到 channelbag 时返回空列表并**报错而不是静默跳过**（线性化失败会让关键帧变成贝塞尔插值，破坏"每帧显式关键帧"的确定性前提）。
- 已有实测：临时副本验证通过。

### A2 `render_scene.py` 引擎解析

- 现状：`ENGINE_MAP = {"cycles": "CYCLES", "eevee": "BLENDER_EEVEE_NEXT"}`（`render_scene.py:33`）。
- 改法：`resolve_engine(name)` 运行时探测——`cycles` → `CYCLES`；`eevee` 依次尝试 `BLENDER_EEVEE_NEXT`、`BLENDER_EEVEE`，都不可用时抛错（不得静默回落到 Cycles）。manifest 的 `engine` 继续记录**实际**引擎标识。

### A3 模板重建 + 记录构建版本

- 用 5.3 执行 `build_templates.py --template <id> --out-dir templates` 重建 `bear-slide` / `bear-dribble` / `plant-growth`。
- `build_templates.py` 在模板自定义属性中新增 `p0_blender_version`（`bpy.app.version_string`），`render_scene.py` 读取并写入 manifest。
- 重建后必须重跑确定性检查与关键帧人工检查（见 A6），因为 5.3 的 Cycles 采样/降噪实现与 4.2 不同，像素不保证一致。

### A4 worker 版本闸门与模板 / 运行时版本不变量

- `worker/server.ts:545`：把"必须 4.2."改为"必须属于受支持基线集合"（默认 `5.3.`，可用 `BLENDER_WORKER_SUPPORTED_VERSIONS` 覆盖），保留 `BLENDER_WORKER_ALLOW_ANY_BLENDER` 作为显式豁免。
- 新增不变量：模板的 `p0_blender_version` 主次版本 **不得高于** 运行时版本；否则拒绝该 Job（错误码走 `blender_job_invalid` / `preflight_failed`），避免"用旧运行时打开新模板"变成难以定位的渲染异常。

### A5 缓存与 pipeline 版本

- `blender-job.ts` 的 `BLENDER_PIPELINE_VERSION` 由 `blender-pipeline-v1` 升为 `blender-pipeline-v2`（渲染基线变化必须整体失效旧 Blender 缓存）。
- `blenderCacheSeed()` 增加 `blenderVersion`（部署写入 `BLENDER_WORKER_BLENDER_VERSION` 或由 worker health 提供；取不到记 `unset`，与现有 `workerVersion` 一致的口径）。
- 2D / Three.js 任务的缓存 key 不受影响（Blender 维度只在 `engine === 'blender-3d'` 时加入）。

### A6 重新验证与成本模型刷新

- 确定性：同一 Job 连续渲染两次，`tools/compare_renders.py --all` 逐像素一致。
- 关键帧：三模板的首帧 / 接触帧 / 末帧人工检查（滑梯接触、拍球掌球同帧、植物生长连续）。
- manifest 校验：帧数、命名、逐帧 hash、`sequenceSha256`；worker 原子发布与取消路径。
- 耗时重测：720p / 1080p × draft 采样的秒/帧，用实测值替换 `blenderJobEstimateMs()` 的经验系数与 `engineBudgetEstimate('blender-3d')` 的 15 min 保守值，并同步 `docs/design/video-blender-p1.md` §6。
- Eevee 档：仅验证"引擎可解析并能出图"，不作为质量/耗时结论（本机无合适 GPU）。

### A7 文档同步

- `src/blender-renderer/README.md`：版本要求改为 5.3.x；修正过期的环境变量名与端口（`BLENDER_WORKER_*`，默认 3103）。
- `docs/design/video-blender-p0.md` / `video-blender-p1.md`：追加"版本基线变更"记录（不篡改原实测数据）。
- 主方案 §4.1「Blender 具体版本在 P0 锁定」与 §15 配置说明同步新基线。

### A 退出条件

- 三个既有模板在 5.3 上可渲染、manifest 可校验、两次渲染逐像素一致。
- worker 以 5.3 启动并通过健康检查；版本不匹配（模板新于运行时）被明确拒绝。
- 缓存 key 随 Blender 版本失效；未启用 Blender 的任务无回归。
- 成本估算系数有 5.3 实测支撑。

### A 完成记录（2026-12-10）

| 项 | 结果 | 证据 |
| --- | --- | --- |
| A1 | 已改 `anim.py:_iter_fcurves()`；取不到 channelbag 时抛 `RuntimeError`（不静默跳过） | 5.3 下三模板渲染成功且关键帧为线性插值 |
| A2 | 已改 `resolve_engine()`；`eevee` → `BLENDER_EEVEE_NEXT` → `BLENDER_EEVEE`，都不可用即抛错 | 5.3 still 的 `render.json` 记录 `engine BLENDER_EEVEE` |
| A3 | 三模板用 5.3 重建，写入 `p0_blender_version`；`.blend1` 备份已清 | 模板体积 3.4–4.4 MB → 0.33–0.42 MB |
| A4 | worker 默认要求 `5.3.`（`BLENDER_WORKER_SUPPORTED_VERSIONS` 可覆盖，`BLENDER_WORKER_ALLOW_ANY_BLENDER=1` 豁免）；`render_scene.py` 增加模板 ≤ 运行时闸门 | `TEMPLATE_TOO_NEW` / `TEMPLATE_METADATA_INVALID` 均 exit 3；`/v1/health` 返回 `blenderVersion 5.3.0` |
| A5 | `BLENDER_PIPELINE_VERSION=blender-pipeline-v2`；`blenderCacheSeed()` 纳入 `blenderVersion` | `blender-job.spec.ts` 覆盖 env 覆盖路径 |
| A6 | 确定性、manifest、闸门、worker E2E 均通过；耗时重测后**系数不变**（略偏保守） | `compare_renders.py --all` 三模板 24/24 帧 `maxChannelDiff=0`；实测见 `video-blender-p1.md` §6 |
| A7 | README、p0 §12、p1 §6/§7/§9、主方案 §4.1 与修订行已同步 | — |

与计划的两处偏差（都不影响不变量）：

- A4 的闸门落在 **worker 渲染入口**（退出码 3 + stderr 错误码），而不是后端 preflight。原因是模板的构建版本写在 `.blend` 自定义属性里，后端在 worker 打开模板之前无法可信读取；worker 失败会被后端映射为任务失败并保留 stderr 证据。
- A6 的耗时重测结论是"常数不需要改"，因此 `blenderJobEstimateMs` / `engineBudgetEstimate('blender-3d')` 只更新注释与实测出处，不改数值。

## 5. 任务 B：`magnet-attract` 模板

### 5.1 语义与参数（确定性优先）

- `templateId = magnet-attract`，`motion = attract`，`actorId = magnet`（非骨架主体），`propId = magnet`（布景 mesh），`assetSetVersion = magnet-v1`。
- 画面：地台 + 马蹄形磁铁（两极分色）+ 1–3 个铁质小物件（回形针 / 铁钉 / 小铁球），物件初始散落在磁铁一侧。
- 动作：每个物件沿直线从起点**加速**（`u**2`）移动到磁铁极面接触点，到达帧即接触帧，之后吸附保持；不做物理模拟、不做实时碰撞（沿用方案 §6.3：动作数据是唯一真源，接触帧由同一份确定性数据给出）。
- 参数（白名单，越少越好）：
  - `objects`: 整数 1–3（默认 2）
  - `distance`: 0.8–2.5 世界单位（默认 1.6）
  - `staggerFrames`: 0–30，物件依次起动的间隔（默认 12）
- 机位固定在模板内（`medium`），不暴露相机参数，避免重演滑梯那套坐标越界收敛逻辑。
- 越界参数一律拒绝，不静默钳制（方案 §6.3）。

### 5.2 契约落点

| 层 | 文件 | 需要新增 |
| --- | --- | --- |
| 注册表（单一真源） | `blender/registry.json` | `magnet-attract` 一条记录（motion / actorId / propId / assetSetVersion / blend / camera / params / constraints） |
| Blender 侧注册表 | `blender/scene_registry.py` | 无需新增分支：按注册表通用校验（§7.0 已完成） |
| 动作纯函数 | `blender/motion.py` | `attract_pose(...)`（帧 → 物件位置/朝向，纯函数） |
| 烘焙 | `blender/anim.py` | `bake_attract(...)` + `BAKERS['attract']` + 部件清单 |
| 场景几何 | `blender/stage.py`、`blender/build_templates.py` | `MAGNET` 规格、`magnet_bounds()`、`build_magnet()`、`BUILDERS['magnet-attract']` |
| 渲染入口 | `blender/render_scene.py` | `collect_magnet_parts` → `PART_COLLECTORS['magnet']`、`frame_attract` → `CAMERA_FRAMERS['attract']` |
| worker schema | `worker/job-schema.ts` | 无需新增分支：由 registry.json 派生（§7.0 已完成） |
| worker 启动 | `worker/server.ts` | 无需新增分支：模板文件取 registry 的 `blend` |
| 后端契约 | `video/blender-job.ts` | 镜像表加一行（含每个参数的 `source` 路径）；`blender-registry.spec.ts` 对账 |
| 后端资格 | `video/blender-eligibility.ts` | 无需新增分支：查镜像表（`actorId + motion`） |
| 后端动作注册 | `video/action3d-registry.ts` | `PROP_MESHES`、`MOTION_DEFAULTS.attract`、`ResolvedAction3D` 字段 |
| 场景契约 | `video/scene-interaction.ts` | `ACTION3D_MOTIONS`、`ACTION3D_PROP`、`Action3D` 参数、`normalizeAction3D` |
| 队列 | `lesson-video-queue.service.ts` | 无需新增分支：`templateIdsForMotion()` |
| 提示词 | `video/scene-contract-prompt.ts` | 何时声明 `attract`（磁铁吸引铁物），以及与既有白板 magnet kind 的边界 |
| 测试 | 两侧 spec + 一致性测试 | 见 §5.4；注册表加行后 `blender-registry.spec.ts` 与三方语料自动覆盖 |

### 5.3 声明路径与降级语义（必须显式）

现状事实：

- `blender-3d` 路径读**原始分镜** `payload.__storyboard.scenes[].interaction.action3d`（`lesson-video-queue.service.ts:2959` → `BlenderEligibilityPlanner`）。
- 默认引擎路径在组装 Remotion props 时，`actorSupportsRig` 为假会**丢弃**声明的 action3d（`video-generation-agent.service.ts:1029,1165-1175`），因此非骨架主体（`plant` / `magnet` / `water`）在默认引擎下会退回 2D，不会误演 3D 动作。
- 声明了 3D 动作但没有可用模板时，`blender-3d` 直接 `preflight_failed`（`blender-eligibility.ts:127-146`），不用 2D 冒充——这是设计内行为，必须保留。

需要做的：

1. ~~引入 **Blender-only 主体命名空间**~~ —— **已由 §7.0 的注册表查表取代**：`templateForActorAndMotion(actorId, motion)` 查镜像表，非骨架主体（`plant` / `magnet` / `water`）只是表里的一行，不再需要硬编码集合。
2. 明确降级可观测性：声明了 Blender-only motion 但引擎不是 `blender-3d` 时，必须在任务证据里留下降级原因（而不是只靠 agent 静默丢字段）。**这一点需要先验证现状是否已满足**；未满足则补一条显式记录，不改变"永远能出片"的不变量。
3. ~~`isSupportedMotion()`~~ —— **已删除**（`action3d-registry.ts`，全仓无调用方）。若将来 Three.js 舞台需要真实守卫，从注册表派生，不再手写第二份白名单。

### 5.4 测试与验证

- 单测：worker zod ↔ Python `validate_job` ↔ 后端 `validateBlenderJob` 三方等价（含越界拒绝、未知字段拒绝、kind↔template↔assetSet 配对）；eligibility 决策与 reason；队列分支与缓存维度；非骨架主体命名空间。
- 跨语言一致性测试：模板注册表（单一真源）与三处实现的一致性断言，漏改即红。
- 真实渲染：worker 低清 E2E（24–48 帧 / 640×360），manifest 校验、Remotion 混合合成、关键帧人工检查（物件到达帧与磁铁极面接触、无穿模、字幕不遮挡主体）。
- 确定性：同一 Job 两次渲染逐像素一致。
- 回归：默认引擎链与既有三模板无回归（`lesson-video-queue.blender.spec.ts` + 回归样片库）。

### B 退出条件

- API 可显式创建含 `attract` 幕的 `blender-3d` 任务，每幕来源与 templateId 可追踪。
- 接触帧检查通过；越界 / 未知参数被稳定拒绝。
- 默认引擎下声明 `attract` 的分镜仍能出片且降级原因可查。
- 缓存随模板 / 资产集 / 质量 / Blender 版本失效。

### B 完成记录（2026-12-10）

落点与 §5.2 表一致，模板由 Blender 5.3.0 构建（`templates/magnet-attract.blend`）。

| 层 | 改动 | 证据 |
| --- | --- | --- |
| 注册表 | `registry.json` 加 `magnet-attract`（`objects` 1–3 / `distance` 0.8–2.5 / `staggerFrames` 0–30，`constraints` 为空） | 三方语料 24 → 29 例，Python / worker / 后端判定一致 |
| Blender 侧 | `stage.py` 的 `MAGNET` 规格与 `magnet_contact_point` / `magnet_start_point` / `magnet_bounds`；`motion.py` 的 `_attract_timeline` / `attract_pose`；`anim.py` 的 `bake_attract` + `BAKERS['attract']`；`render_scene.py` 的 `PART_COLLECTORS['magnet']` / `CAMERA_FRAMERS['attract']`；`build_templates.py` 的 `build_magnet_set` / `build_magnet_objects`（`join` + `freeze`，动画只写位置与统一缩放） | `validate_scene.py` 通过；模板重建成功 |
| worker | 任务 B 无改动（schema、模板路径、产物校验全部由注册表派生） | `node tools/check-contract-cases.js` 29/29 |
| 后端 | `blender-job.ts` 镜像行（含 `source` 路径）；`scene-interaction.ts` 的 `ACTION3D_MOTIONS` / `ACTION3D_PROP` / `Action3DAttract` / `ACTION3D_ATTRACT_LIMITS` / `toAttract`；`action3d-registry.ts` 的 `PROP_MESHES` / `MOTION_DEFAULTS.attract` / `ResolvedAction3D.attract`；`video-generation-agent.service.ts` 的降级 warn | `blender-registry` / `blender-job` / `blender-eligibility` / `scene-interaction` / `action3d-registry` 5 suites / 119 tests 通过 |
| 测试 | `blender-registry.spec.ts` 新增"`ACTION3D_ATTRACT_LIMITS` 等于镜像表 `magnet-attract` 参数区间"对账；四个 spec 补磁铁用例（整块丢弃、`staggerFrames: 0` 不算缺字段、越界夹紧、缺省不发参数） | 同上 |

真实渲染（worker 低清 E2E，Job = `test/fixtures/smoke-magnet-attract.json`：640×360 / 48 帧 / 8 samples / seed 20261128 / `objects 3, distance 1.6, staggerFrames 12`）：

- worker（Blender 5.3.0，Bearer token，临时产物根）`POST /v1/render-jobs` → `succeeded`，98.0 s、2.04 s/帧；manifest 逐帧字节与 SHA-256、`sequenceSha256`、preview（h264 640×360 / 48 帧）全部通过 worker 校验。
- 接触帧：时间线到达帧（窗口内 0 基）`[17, 29, 41]` → 场景帧 18 / 30 / 42。第 42–48 帧解码像素完全一致（`maxChannelDiff = 0`），即最后一个物件到达后保持；第 1→2 帧开始运动。PNG 文件 hash 逐帧不同是 Blender 写入时间戳所致，比较必须解码像素。
- 人工检查：第 18 帧小球已贴下极面，第 48 帧三件全部贴极面、无穿模；主体在画面中段，底部字幕带不遮挡。
- 确定性：把 worker 发布的 `job.json` 用受限 CLI 再渲一次，`tools/compare_renders.py --all` → `allEqual: true`，48/48 帧 `maxChannelDiff = 0`。

未覆盖（不要当作已验证）：

- **Remotion 混合合成**：`magnet-attract` 的帧序列没有走 `verifyBlenderArtifact` → Remotion 按帧索引合成的完整链路，只验证到 worker 产物；§8 清单留了未勾项跟踪。
- **`sceneId` 缺失**：`render_scene.py` 不写 `sceneId`，manifest 里没有这个字段，后端校验也不检查它。要按幕追踪来源时不能依赖 manifest 的 `sceneId`（Job 侧有，manifest 侧无）。

B 退出条件逐条状态：

| 退出条件 | 状态 | 依据 |
| --- | --- | --- |
| API 可显式创建含 `attract` 幕的 `blender-3d` 任务，来源与 templateId 可追踪 | 单测层达成，未实跑 API 任务 | `blender-eligibility.spec.ts`：`reason: 'action3d:attract:magnet-attract'`；可追踪性依赖 Job 侧字段（manifest 无 `sceneId`） |
| 接触帧检查通过；越界 / 未知参数被稳定拒绝 | 达成（拒绝语义见偏差 2） | 像素比对 + 三方语料 3 例越界 / 未知参数 |
| 默认引擎下声明 `attract` 的分镜仍能出片且降级原因可查 | 实现已落地，无断言 | `video-generation-agent.service.ts` 的 `logger.warn`（3D 舞台未启用 / 无程序化骨架 / 动作与道具不匹配）；全仓无测试覆盖这条 warn |
| 缓存随模板 / 资产集 / 质量 / Blender 版本失效 | 机制达成，磁铁未单独断言 | `blenderCacheTemplateIds` → `templateIdsForMotion('attract')` 由镜像表派生为 `magnet-attract`；seed 维度由既有 `blender-job.spec.ts` 覆盖 |

与原计划的偏差：

1. 第三个物件是**圆环（铁环）**，不是回形针——§5.1 写的"回形针"与实际资产不符，画面读作铁环。
2. 越界参数不是"一律拒绝"：契约层（`normalizeAction3D`，装配路径）整块丢弃、由注册表默认值兜底；Job 层（`buildBlenderJob` → `sanitizeParam`，与 slide / dribble 同一机制）夹紧到注册表区间。手写越界 Job 仍被 worker / Python / 后端一致拒绝（语料 `attract-objects-out-of-range`、`attract-stagger-not-integer`、`attract-unknown-param`）。没有为磁铁单加一套拒绝语义。
3. §5.2 的提示词行**没有做**：`scene-contract-prompt.ts` 保持原样，原因见下。

声明面统一（已完成 2026-12-12）：

- 改前事实：`blender-3d` 只读 `scene.interaction.action3d`，三处读者一致（`BlenderEligibilityPlanner` 资格、`blenderCacheTemplateIds` 缓存 key、`ensureWhiteboardPayload` 白板归一化守卫）；各提示词入口只声明 `performance`，因此 LLM 写出的分镜**无法**声明 `attract`，`magnet-attract` 只能由 API 显式构造 `interaction.action3d` 触发。
- 改法：新增 `declaredAction3D(scene)`（`scene-interaction.ts`）——`performance.actions[]` 里第一个带 `action3d` 的动作优先，找不到再退回 legacy `interaction.action3d`；返回**原始声明**，不做归一化，三处读者各自按原有语义判定。
- 动词面：`ACTION3D_ONLY_VERBS`（由 `ACTION3D_MOTIONS` 减去二维封闭动词表派生，当前为 `grow` / `attract`）与 `STAGE_3D_MOTIONS`（`slide` / `dribble`，默认引擎 three 舞台能演的动作）。三维独占动词只有同时带合法 `action3d` 才被接受；`scene-contract-prompt.ts` 与 `generate-video-content.ts` 改为说明"这类动词必须带 action3d，且只有 blender-3d 能演"。
- 默认引擎：`isDefaultEnginePlayable(action)` 判定装配后的动作演不演得出来；演不出来就退回下一级声明（interaction → 文案提取），不再让 ActionStage 走到 `return null` 演一个空舞台。声明本身仍合法，`blender-3d` 照常读它。
- 行为变更（原先标注需要单独决策的那一项，用户 2026-12-12 决定直接实施）：把 `action3d` 写在 `performance.actions[]` 下的显式 `blender-3d` 任务，从 `preflight_failed` 变成可出片。
- 证据：`test/unit/scene-interaction.spec.ts` 新增四组用例（三维独占动词契约、`declaredAction3D` 的 performance 优先与 legacy 回退、`isDefaultEnginePlayable`、以 `action3d.motion` 为准的动作道具回喂）；`blender-registry` / `blender-job` / `blender-eligibility` / `scene-interaction` 4 suites / 120 tests 通过，`tsc --noEmit` 通过。
- 未覆盖：默认引擎链与既有 2D / Three.js 课程的全链回归仍未做（§8 清单未勾项）。
- 保留的安全网不变：默认引擎下若分镜仍声明了非骨架 `action3d`，`video-generation-agent.service.ts` 会记一条 warn，不再静默降级。

## 6. 任务 C：`water-cycle`（范围决策后再实施）

风险与前置：

- 已有 2D 实现并已接入路由：`src/video-remotion/src/scenes/animated/science/WaterCycleScene.tsx`，注册于 `video/stage-template.ts`（`science.water-cycle`），另有白板 kind `water-cycle`（`teaching-whiteboard.ts`）。3D 版本必须由分镜显式声明 `action3d` 才会走 Blender（`lesson-video-queue.service.ts` 只在存在 `interaction.action3d` 时跳过白板归一化）。
- 多阶段动作（蒸发 → 凝结 → 降水 → 汇集）部件多、接触关系弱，模板复杂度显著高于 `magnet-attract`；参数化后仍需保证"每帧显式关键帧 + 无物理模拟"。
- 视觉增益前提未验证（P0 盲评未做）。

建议路径：

1. `magnet-attract` 跑通后，先用同一课程做 3D 模板 vs 现有 2D 场景的 A/B 材料（静帧对照 + 短片），由人判断是否值得做 3D。
2. 若不值得：记录结论，保留 2D，`water-cycle` 不实施（主方案 §14 P2 第 1 项相应更新）。
3. 若值得：按 §5 的同一套落点实施，`motion = cycle`、`actorId = water`、`propId = water`、`assetSetVersion = water-v1`，参数只暴露阶段帧占比等少量白名单项。

### C 进展：A/B 材料已出（2026-12-12），实施或放弃待人工判断

按建议路径第 1 步执行。3D 草稿建在**注册表机制内**（可复用、可提升），但**契约层刻意不接线**：`blender-job.ts` 的镜像行没有 `source`，`buildActionParams` 不会发参数，`resolveAction3D` 不认 `cycle`，因此分镜声明不出这个 motion，生产链路不会产生 `water-cycle` 的 Blender 任务。

落点（与 §5.2 同一套机制，没有新特例）：

| 层 | 改动 |
| --- | --- |
| 注册表 | `registry.json` 加 `water-cycle`（`motion cycle` / `actorId water` / `propId water` / `assetSetVersion water-v1` / `camera wide` / 240 帧；参数 `drops` 1–8 默认 6、`rain` 1–12 默认 8，`constraints` 为空） |
| Blender 侧 | `stage.py` 的 `WATER` 规格与 `water_land_y()` / `water_bounds()`；`motion.py` 的 `water_cycle_pose()`（蒸发 / 凝结 / 降雨三阶段纯函数）；`anim.py` 的 `apply_cycle` / `bake_cycle` + `BAKERS['cycle']`；`render_scene.py` 的 `PART_COLLECTORS['water']` / `CAMERA_FRAMERS['cycle']`；`build_templates.py` 的 `build_water_parts` / `build_water_set` / `build_water_environment` + `BUILDERS['water-cycle']`（新增 `add_prism()`：陆地是实心楔形，斜板会读成悬空） |
| 模板 | `templates/water-cycle.blend`（Blender 5.3.0 构建） |
| worker | 无改动（schema、模板路径、产物校验全部由注册表派生） |
| 后端 | `blender-job.ts` 镜像行（**无 `source`**，保持惰性）；`blender-registry.spec.ts` 的 id 集合对账要求必须有这一行 |
| 测试 | `test/fixtures/smoke-water-cycle.json`（640×360 / 8 samples）、`test/fixtures/ab-water-cycle-stills.json`（1280×720 / 32 samples） |

A/B 材料（本地 `src/blender-renderer/out/ab-water-cycle/`，该目录被 `.gitignore` 忽略）：

| 产物 | 内容 |
| --- | --- |
| `ab-sheet.png` | 三帧对照：Remotion 2D f39 / f119 / f199 vs Blender f40 / f120 / f200 |
| `remotion-2d.mp4` | 现有 2D 场景 `science.water-cycle`（ActionPreview，1080p / 240 帧） |
| `blender-3d.mp4` | 3D 草稿（640×360 / 8 samples / 240 帧，Cycles） |
| `ab-side-by-side.mp4` | 两者并排（1920×540 / 240 帧） |

复现命令（Git Bash；`--output-dir` 必须给绝对路径——Blender 会把相对路径解析到盘符根）：

```bash
cd src/blender-renderer
BLENDER="/d/Program Files/Blender Foundation/Blender 5.3/blender.exe"
"$BLENDER" -b --factory-startup --disable-autoexec -P blender/build_templates.py -- --out-dir templates --template water-cycle
"$BLENDER" -b --disable-autoexec -P blender/render_scene.py -- --job test/fixtures/ab-water-cycle-stills.json \
  --output-dir "$PWD/out/ab-water-cycle/blender-stills" --still-frames 40,120,200
"$BLENDER" -b --disable-autoexec -P blender/render_scene.py -- --job test/fixtures/smoke-water-cycle.json \
  --output-dir "$PWD/out/ab-water-cycle/blender-clip"
bash tools/encode_preview.sh out/ab-water-cycle/blender-clip out/ab-water-cycle/blender-3d.mp4 30
cd ../video-remotion
npx remotion still ActionPreview --props=../blender-renderer/out/ab-water-cycle/remotion-2d/props.json \
  --frame=39 --output=../blender-renderer/out/ab-water-cycle/remotion-2d/three-0039.png
npx remotion render ActionPreview --props=../blender-renderer/out/ab-water-cycle/remotion-2d/props.json \
  --output=../blender-renderer/out/ab-water-cycle/remotion-2d.mp4 --codec=h264
cd ../blender-renderer
python tools/ab_contact_sheet.py --three-dir out/ab-water-cycle/remotion-2d \
  --blender-dir out/ab-water-cycle/blender-stills --frames 39,119,199 --out out/ab-water-cycle/ab-sheet.png \
  --title "水循环 A/B：现有 2D 场景 vs Blender 3D 草稿" --left-label "Remotion 2D" --right-label "Blender 5.3 Cycles"
```

读材料时必须知道的三件事（否则容易把差异归错因）：

1. **美术方向不同**：3D 草稿有太阳 / 陆地 / 河流 / 山，2D 场景只有天空 + 水面 + 云 + 水滴（没有太阳，也没有陆地）。这张对照量的是"更丰富的 3D 场景 vs 极简 2D 示意"，不是纯渲染器质量差；要严格比渲染器，得先把 2D 场景补到同一内容。
2. **3D 草稿没有文字标签**：2D 场景底部有"蒸发 / 凝结 / 降雨"阶段徽章；3D 走生产时标签由 Remotion 叠加，草稿阶段没有做。
3. **2D 基线自身有缺陷**：三个阶段徽章在 `ActionPreview` 里叠在左下角并被画面边缘截断（`StageBadge` 是绝对定位的 svg，脱离了 flex 容器）。这是现有 2D 的布局问题，判断 3D 增益时应把它算作 2D 侧可修的缺陷。

验证（本轮实跑）：

- `validate_scene.py` 对两个 fixture 均 OK；worker `npm run build` + `node tools/check-contract-cases.js` 29/29；后端 `blender-registry` / `blender-job` / `blender-eligibility` / `scene-interaction` 4 suites / 120 tests 通过；`tsc --noEmit` 通过。
- 确定性：把 640×360 短片的第 40 / 120 / 200 帧用同一 Job 重渲一次，解码像素与短片逐帧一致（`maxChannelDiff = 0`）；全序列 `compare_renders.py --all` 未跑。
- 未做：`water-cycle` 的 worker E2E（草稿只走受限 CLI 直渲）；草稿序列帧在 Remotion 里的混合合成。

与建议路径第 3 项的偏差：参数没有暴露"阶段帧占比"，只暴露 `drops` / `rain` 两个整数（蒸发滴数 / 降雨滴数），三阶段固定等分（`phase_count = 3`）。阶段占比会让 `motion` 的语义依赖调用方时间轴，而当前契约层的动作参数是"画面内容"维度；等分三阶段与 2D 场景的三阶段结构一致。若接线时需要按分镜节奏调阶段，再单独评估。

## 7. 通用机制改造（随 B 一起做，避免继续堆特例）——已完成 2026-12-10

### 7.0 完成记录（2026-12-10）

单一真源落在 `src/blender-renderer/blender/registry.json`（schemaVersion 1），三层全部由它派生：

| 层 | 改动 | 证据 |
| --- | --- | --- |
| Python | `scene_registry.py` 改为读 registry.json，按参数 spec 类型通用校验 + `minAxisDistance` 约束；`anim.py` 改 `BAKERS` 显式分派；`render_scene.py` 改 `PART_COLLECTORS` / `CAMERA_FRAMERS`；`build_templates.py` 改 `BUILDERS` | `py_compile` 通过；`validate_scene.py` 10 个 fixture 全 OK；重构后重渲 slide / dribble / plant 与重构前基线**逐像素一致**（`compare_renders.py --all`：allEqual=true、maxDiff=0，各 24 帧） |
| worker | 新增 `worker/registry.ts`（fs 读 JSON，非 import）；`job-schema.ts` 的参数 schema、templateId / assetSetVersion 枚举、模板↔动作交叉校验与约束全部由注册表生成，删除手写 `TEMPLATE_ACTIONS`；`server.ts` 的模板文件路径改取 registry 的 `blend`，`JOB_ID_PATTERN` 与 schema 共用 | `npm run build` 通过；10 个 fixture 全通过；`node tools/check-contract-cases.js` 24/24；真实 worker E2E（Blender 5.3.0，640×360 / 24 帧 / 8 samples）成功出片，且帧序列与直接渲染基线逐像素一致 |
| 后端 | `blender-job.ts` 改为声明式镜像表 `BLENDER_TEMPLATES`（`as const satisfies`，`BlenderTemplateId` 由表派生）+ `source` 路径把每个参数映射到 `ResolvedAction3D`；`buildBlenderJob` / `validateBlenderJob` 全部按 spec 通用化；未知 actor+motion 直接抛错（`templateForMotion` 的 `bear-dribble` 兜底已删除）；`blender-eligibility.ts` 改查同一张表（`SUPPORTED_ACTORS` / `actorId !== 'plant'` 删除）；队列 `blenderCacheTemplateIds()` 改 `templateIdsForMotion()`，未知 motion 记 `unknown-motion:<motion>`；缓存 seed 的 `assetSetVersion` 改为按模板派生的 `assetSetVersions`（修掉植物任务写死 `bear-v1` 的隐患）；删除无调用方的 `isSupportedMotion()` | `tsc --noEmit` 通过；`blender-job.spec.ts` + `blender-eligibility.spec.ts` + 新增 `blender-registry.spec.ts` 共 3 suites / 34 tests 通过 |

三方等价由共享语料 `src/blender-renderer/test/fixtures/contract-cases.json`（24 例）保证：Python `tools/check_contract_cases.py`、worker `tools/check-contract-cases.js`、后端 `blender-registry.spec.ts` 判定必须一致（措辞不比较）。`blender-registry.spec.ts` 同时把后端镜像表与 registry.json 逐字段对账，漏改即红。

与原计划的偏差：

- §5.3 第 1 项的 `BLENDER_ONLY_ACTORS` 命名空间**没有引入**：非骨架主体已经由注册表的 `actorId + motion` 查表统一表达（`plant` / 未来的 `magnet`、`water` 都只是表里的一行），再加一个硬编码集合只会多一处需要同步的地方。
- 后端仍保留镜像表而不是运行时读 JSON：后端与 worker 分开部署，运行时依赖对方的文件会让部署耦合；对账测试承担"不漂移"的保证。
- `sceneId` 补了 120 字符上限（三层一致），此前 Python 只判非空。

### 7.1 模板注册表单一真源

- 新增一份声明式注册表（建议 `src/blender-renderer/templates/registry.json` 或等价 TS/JSON），字段：`templateId / motion / actorId / propId / assetSetVersion / blend / camera / params(名称、类型、范围、默认值)`。
- Python `scene_registry.py`、worker `job-schema.ts` / `server.ts`、后端 `blender-job.ts` / `blender-eligibility.ts` / 队列缓存 id **全部由它派生**；不再各自维护枚举。
- 加一条一致性测试：注册表与各实现不一致时测试失败（防止"漏改一处被 `else` 兜底掩盖"）。

> 备选（更小改动）：保留现有 6 处，仅新增"六处一致性"测试。代价是每加模板仍要改 6 处；本次建议直接收敛，因为 P2 还要继续加模板。

### 7.2 显式 dispatch 取代 `else` 兜底

- `scene_registry.py`（`default_action` / 参数键 / `resolve_action`）、`anim.py:bake_action`、`render_scene.py`（部件发现、`apply_camera`）、`blender-job.ts:templateForMotion` 全部改为按 `kind`/`templateId` 显式分派；未登记的一律抛错 / 返回失败，绝不落到"最后一个已知分支"。
- 这条同时修掉现有隐患：`templateForMotion()` 对未知 motion 返回 `bear-dribble`。

### 7.3 契约层通用化（2026-12-15）

§7.0 把渲染侧收敛成单一真源后，**后端契约层**仍按 motion 手抄一份（词表、动作→布景、默认几何、时长、参数范围）。
这一层也已改为派生：新增叶子模块 `video/blender-templates.ts`（镜像表 + 纯函数 `deriveMotionCatalog`），
`scene-interaction.ts` / `action3d-registry.ts` / `blender-job.ts` 的 per-motion 知识全部由它产出；
声明面只留意图（`renderer` / `motion` / `actorId` / `propId?` / `clip?`），Job 不再发 `action.params`，
由 worker 注册表默认值兜底。

结果：**新增模板 = `registry.json` 一行 + 后端镜像一行**，不再改契约代码；
`water-cycle` 的"是否接线"变成镜像表里的 `declarable` 数据开关。
验证与遗留见 `docs/design/video-blender-action3d-contract-generalization.md` §10
（含四个模板 `params: {}` 与显式默认值逐像素一致的实渲对照）。

## 8. 验证与验收清单

- [x] 5.3 下三模板可渲染，manifest 与逐帧 hash 可校验，两次渲染逐像素一致。（任务 A）
- [x] worker 以 5.3 启动；模板新于运行时被拒绝；版本进入缓存 key。（任务 A）
- [x] `magnet-attract` worker 端到端出片，接触帧 / 末帧 / 字幕遮挡人工检查通过。（任务 B：worker E2E 640×360 / 48 帧，到达帧 18 / 30 / 42，末 6 帧像素静止，见 §5 完成记录）
- [ ] `magnet-attract` 的帧序列经 `verifyBlenderArtifact` → Remotion 混合合成出片（任务 B 只验证到 worker 产物，见 §5 完成记录"未覆盖"）。
- [x] 三方校验等价（worker zod ↔ Python ↔ 后端），越界与未知字段均被拒绝。（§7.0：共享语料 29 例，三处判定一致）
- [x] 模板注册表一致性测试通过；未知 kind 不再静默落到其他动作。（§7.0：`blender-registry.spec.ts` 对账 + `BAKERS` / `PART_COLLECTORS` / `CAMERA_FRAMERS` / `templateForActorAndMotion` 显式分派）
- [ ] 默认引擎链与既有 2D / Three.js 课程回归通过；未启用 Blender 的任务无变化。（任务 B 只跑了 5 个相关 suite，未做全链回归）
- [x] 成本估算系数有 5.3 实测支撑，文档与配置同步。（任务 A：系数不变，实测见 p1 §6）
- [x] 声明面统一已实施并记录（2026-12-12，见 §5 完成记录"声明面统一"）。
- [x] 契约层不再手抄 per-motion 知识：新增模板只改数据。（2026-12-15，见 §7.3 与 `docs/design/video-blender-action3d-contract-generalization.md` §10）
- [ ] `water-cycle`：A/B 材料已出（§6 "C 进展"），实施或放弃的结论待人工判断后记录到主方案。

## 9. 风险与回滚

| 风险 | 对策 |
| --- | --- |
| 5.3 渲染结果与 4.2 不一致（采样 / 降噪实现差异） | 重建模板后重跑确定性 + 关键帧检查；不把"与 4.2 像素一致"作为验收条件，只要求同版本可复现 |
| 5.3 模板无法被 4.2 打开 | 仓库内无 4.2 worker 部署（已核实）；模板内记录构建版本 + worker 版本不变量；git 可回滚模板 |
| 缓存复用旧渲染 | `BLENDER_PIPELINE_VERSION` 升级 + `blenderVersion` 进入 seed |
| 新增 motion 让 LLM 乱声明，导致 `blender-3d` 任务 preflight 失败率上升 | 提示词明确声明条件；默认引擎不受影响（agent 丢非骨架 action3d）；必要时先只允许 fixture / 指定课程声明 |
| 注册表收敛改动面过大 | 先落一致性测试，再逐步替换实现；每步保持 spec 绿 |
| 本机 GPU 过弱，Eevee / 高档位结论不可靠 | Eevee 仅验证"可解析可出图"，不写性能与质量结论 |

## 10. 实施顺序与工作量（估算）

1. 任务 A（5.3 基线）：0.5–1 人日 + 渲染验证时间（720p/1080p draft 重测）。
2. §7 机制改造（注册表 + 显式 dispatch + 非骨架主体命名空间）：0.5–1 人日。
3. 任务 B（`magnet-attract`）：1–1.5 人日 + 一次真实 worker E2E。
4. 任务 C（`water-cycle`）：范围决策后 1.5–2 人日，或只出 A/B 材料后记录"不做"。

每一步完成后跑：后端 `tsc --noEmit` + 相关 Jest、Remotion `tsc --noEmit`、worker `tsc`、Python `validate_scene.py`、真实渲染冒烟；按 `docs/design/video-blender-p1.md` §9 的复现命令执行。
