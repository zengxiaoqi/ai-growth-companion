# Blender / Forma 高质量 3D 视频生成方案

> 状态：方案稿，尚未实施
> 日期：2026-11-28
> 修订：2026-11-30 — 中间片改为 PNG 序列帧；引擎接入按 6 处同步点重估；P0 增加美术成本与视觉增益决策门槛。
> 修订：2026-12-05 — 增加 Forma 能力评估与快速资产编译路线，明确其不能直接替代 Blender 动画视频渲染。
> 适用代码：当前工作区。文中“现有”均对应已读取代码，“拟新增”均为后续改造建议。

## 1. 结论

可以在现有课程视频链路中引入 Blender，但不建议用 Blender 替换 Remotion，也不建议让 LLM 直接生成 Blender 场景或 Python 脚本。

推荐采用混合渲染架构：

1. 后端继续负责分镜、课程计划、TTS、字幕时间轴、任务状态和质量门禁。
2. Blender 作为独立离线渲染 worker，只负责受支持的 3D 场景，输出无声、固定帧数的 PNG 序列帧和 manifest，不输出带音频或带编码损失的 MP4 中间片。
3. Remotion 按帧索引播放序列帧，与现有 2D 场景、旁白、字幕、标题和转场合成为最终 MP4。
4. 未注册的模型、动作和主题不自动建模，而是明确拒绝或按既有规则走 Remotion，不静默伪造 3D 效果。
5. 第一版先做 A/B 对照与成本实测：Blender 版相对现有 Three.js 舞台的视觉增益、以及单模板美术投入达不到 P0 门槛时，退回 Three.js 强化路线，不进入 P1。
6. Forma 作为快速资产编译与静态预览层接入，不新增 Forma 视频引擎，也不把它的静态棚拍 PNG 当作动画成片。

Forma 在其覆盖的参数化建模、拓扑校验、GLB 导出和静态棚拍预览上，仓库自报基准明显快于 Blender，但截至 v0.4.5 不提供骨骼动画、相机时间轴、逐帧动画渲染或视频输出。其 roadmap 明确把 headless PBR/EEVEE 渲染器、角色绑骨和动画列入 core scope 之外的 companion app。因此“比 Blender 快”适用于资产生产和静态校验，不能直接推导为“生成动画视频更快”。

第一版优先验证“小熊滑滑梯”和“小熊拍球”两个已有动作，复用当前 `action3d` 语义与角色注册表，避免另建一套与课程计划脱节的 DSL。刚体、几何和科学道具类场景则并行验证 Forma → GLB → Three.js 的快速路线；角色动画和高质量成片仍由 Blender 负责。

## 2. 现状与依据

### 2.1 已实现的能力

| 能力 | 当前实现 | 对 Blender 方案的意义 |
| --- | --- | --- |
| 异步视频任务 | `LessonVideoQueueService` 负责任务认领、重试、缓存、引擎降级和发布 | 新引擎应接入现有任务生命周期，不另建前端入口 |
| 多渲染引擎 | `VideoRenderEngine` 当前包含 `auto / hyperframes / remotion / dynamic-remotion / dsh / agent-remotion` | 可新增显式 `blender-3d`，但不应改变 `auto` 的既有默认顺序 |
| 场景计划 | `video/scene-plan.ts` 将分镜编译为 `mode / entities / beats / actions / cautions / degradations` | 可作为 Blender 场景编译的上游输入，但需保留现有 Remotion 计划 |
| 3D 动作语义 | `video/action3d-registry.ts` 已登记角色、道具、动作、轨迹和接触帧 | Blender 只消费注册后的动作意图，坐标和模型由模板决定 |
| 实时程序化 3D | `src/video-remotion/src/three/ThreeActionStage.tsx` 使用 Three.js 几何体按帧演出 | 是低成本的快速预览和降级路径，也是 P0 视觉增益 A/B 对照的基线；不等同于离线高质量渲染 |
| 旁白与字幕 | `RemotionRenderService.prepareGeneratedPropsWithAudio()` 生成 TTS，并由 `subtitle-timing.ts` 对齐逐字字幕 | Blender 不生成音频和字幕，避免出现第二套时间轴 |
| 视觉 QA | `VisualQaService` 支持抽帧、分镜评审、分数和 blocker 门禁 | Blender 成片继续进入同一 QA 流程，并补充 3D 专项检查 |
| 状态与预算 | 当前工作区已有 `VideoBudget`、阶段状态、`attemptToken`、取消信号和最终输出预留 | Blender 必须复用预算、取消和过期写回保护 |

主要代码位置：

- `src/backend/src/modules/learning/lesson-video-queue.service.ts`
- `src/backend/src/modules/learning/remotion-render.service.ts`
- `src/backend/src/modules/learning/video-generation-agent.service.ts`
- `src/backend/src/modules/learning/video/scene-plan.ts`
- `src/backend/src/modules/learning/video/action3d-registry.ts`
- `src/backend/src/modules/learning/video-reliability.ts`
- `src/backend/src/database/entities/video-generation-task.entity.ts`
- `src/video-remotion/src/three/ThreeActionStage.tsx`

### 2.2 当前缺口

1. 仓库没有 Blender 渲染脚本、场景模板、渲染 worker 或 Blender 引擎枚举。
2. 旧文档 `docs/video/3D动画效果实现设计.md` 只在“方案 B 的资产生产管线”中提到用 Blender 修网格和导出 GLB，没有实现 Blender 出片。
3. 现有 Three.js 3D 舞台面向快速、确定性、低面数演出，不能直接提供离线路径追踪、高质量材质和复杂灯光。
4. 当前生产 Compose 中后端容器只有 1 GB 内存限制，不适合把 Blender 塞进后端容器。
5. 当前队列是单 worker 串行处理，Blender 渲染可能明显长于 Remotion，必须先验证耗时，不能直接放大全局超时。
6. 仓库没有接入 Forma。Forma 当前是建模与静态预览引擎，不是动画或视频渲染器，不能因为其建模速度快就直接新增为视频引擎。

## 3. 目标与非目标

### 3.1 目标

- 为受支持的科学、数学和动作类课程提供稳定的高质量 3D 画面。
- 复用现有分镜、动作 DSL、旁白、字幕、审批、缓存和 QA，不改变儿童端使用方式。
- 同一场景模板、动作参数、资产版本和渲染配置可以重复出片。
- 3D 渲染失败、超时或资源不足时，任务状态真实可查，不把失败标成成功。
- 控制 GPU、磁盘和任务预算，避免一个 Blender 任务长期阻塞所有课程。
- 支持“3D 场景 + 2D 课程卡片”的混合成片，逐步替换重点场景，而不是一次性重做全部内容。

### 3.2 非目标

- 不让 LLM 直接生成 `.blend`、Python、材质节点图或任意模型。
- 第一版不支持任意主题自动建模、任意角色自动绑骨和影视级写实人物。
- 不把 Blender 当作实时渲染器接入 App 页面。
- 不取代现有 TTS、字幕、白板、关系图和课程步骤卡。
- 不在第一版承诺 4K、电影级毛发、流体或大规模人群模拟。
- 不把 Forma 的静态 4-view PNG 或 SVG 当作动画视频；它不是当前可用的视频渲染后端。
- 不为了“看起来更高级”而牺牲教学内容准确性和儿童界面可读性。

## 4. 方案选型

| 方案 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- |
| 只用 Blender 加工 GLB，仍由 Three.js 实时渲染 | 改动小，能提升模型质量 | 最终画面仍受无头 WebGL、灯光和性能限制 | 可单独作为资产优化，不作为本方案主线 |
| Blender 渲染整节课，再做 FFmpeg 后期 | 3D 质量上限高 | 标题、字幕、TTS 和课程 UI 需要重复实现，回归面大 | 不推荐 |
| Blender 按场景渲染，Remotion 负责合成 | 兼顾 3D 质量与现有课程能力，支持混合场景 | 需要 worker、序列帧管理和额外预算 | **推荐（角色/复杂场景）** |
| Forma 直接作为视频引擎出片 | 建模、校验、导出和静态预览很快 | 当前无骨骼动画、相机时间轴、逐帧渲染和视频输出 | **不可行** |
| Forma 生成 GLB，Three.js 按现有舞台演出 | 资产生产快、零 GPU、可复用现有 Remotion/Three.js 链路 | 仍受无头 WebGL、程序化动画和灯光上限约束 | 刚体/科学道具**快速路线** |
| Forma 生成 GLB，Blender 做动画和高质量渲染 | 资产迭代快，保留 Blender 的动画、材质和光影上限 | 最终视频耗时仍由 Blender 决定 | 角色/复杂场景**混合路线** |
| 在 NestJS 进程内直接启动 Blender | 初期链路最短 | 内存争用、容器部署困难、取消和故障隔离差 | 仅允许本机 POC，不作为生产形态 |

### 4.1 渲染器选择

- P0 样片：使用 Eevee 验证构图、动作、材质和合成链路。
- P1 默认质量：仍以 Eevee 为稳定基线，避免首版被不可控的 Cycles 耗时拖垮。
- P2 精品课程：对少量英雄场景启用 Cycles，比较实际耗时和视觉收益后决定默认值。
- Blender 具体版本在 P0 锁定，worker 镜像和场景模板记录版本；不在生产环境自动升级 Blender。

### 4.2 Forma 能力快照

以下事实基于 `wrong-nebula/forma` main 提交 `91b530c3827dd2c85edc5704e29312062acdf361`（2026-12-05 读取）及其 v0.4.5 roadmap；实施必须固定 v0.4.5 tag `afa9ca56b33616542f741b6ebda256ad27cc92d1` 或明确登记所用的新提交：

| 维度 | 事实 | 对本项目的影响 |
| --- | --- | --- |
| 定位 | 纯 Rust 的多面体建模、CSG、校验和导出引擎，面向 AI agent 的 CLI/WASM/MCP | 适合生成和验证结构化模型，不是动画软件 |
| 体积与部署 | 原生约 1.7–1.8 MB，WASM 约 0.8 MB，零 GPU 依赖 | 可离线构建、CI 校验，部署成本远低于 Blender |
| 输出 | GLB、OBJ、STL、STEP、3MF、SVG、PNG，可选 Blender bridge 导出 `.blend` | 可作为 Three.js 或 Blender 的上游资产源 |
| 渲染 | 内置 4-view/single-view 棚拍 PNG 和工程图 SVG | 只能做静态构图与视觉检查，不能生成连续动画视频 |
| 动画能力 | roadmap 将 headless PBR/EEVEE 渲染器、角色绑骨、蒙皮、shape keys、动画重定向列为 core scope 之外的 companion app | **当前不能替代 Blender 的动画视频渲染** |
| 速度基准 | 仓库报告的 15.3 ms 冷启动建模与 GLB 导出、约 2.8 ms 静态 4-view PNG，覆盖建模、导出和静态预览 | 不能外推为视频逐帧渲染或最终合成速度 |
| 输入安全 | 声明式 `Forma-Pipe`、语义选择器、严格流形校验、事务回滚 | 比 LLM 直接写 `bpy` 更可控，但仍需模板、白名单和资源限制 |
| 许可证 | GPL-3.0-or-later | 运行方式、分发方式和修改方式需在上线前完成许可证审查 |

结论：Forma 的“快”成立在**模型生成、校验、GLB 导出和静态预览**这一段，不等于“动画视频生成比 Blender 快”。当前版本不应新增 `forma-video` 渲染引擎。

理论上可以逐帧改变 Forma 模型参数并导出 PNG 序列后编码成视频，但这只能表达简单的参数变化，不支持骨骼蒙皮、角色表演、相机运动和复杂灯光动画；逐帧重复调用还会抵消冷启动优势。因此该做法不作为课程动画路线，仅可用于少量确定性几何渐变实验。

### 4.3 推荐组合路线

#### F1：Forma → GLB → Three.js（快速路线）

适用对象：磁铁、齿轮、滑梯支架、几何体、简单科学装置等刚体或参数化模型。

- 在开发机或 CI 中用受控 `.forma` 源生成 GLB，并把源文件、生成命令、版本和 GLB 一起入库。
- 现有 Three.js 舞台负责材质、灯光、动画和视频帧驱动，Remotion 继续负责课程视频。
- 不为 Forma 新增视频引擎；它只是资产编译器。
- 优点：无需 GPU、无需 Blender worker，迭代速度接近现有 Remotion。
- 限制：不适合小熊等有机角色、绑骨动画和复杂写实光影。

#### F2：Forma → GLB → Blender（高质量混合路线）

适用对象：需要真实材质、灯光、阴影和角色动画的重点场景。

- 用 Forma 快速生成或迭代道具与场景几何，导出 GLB 后导入 Blender。
- Blender 负责角色、骨骼、相机、灯光、材质和逐帧渲染。
- 适合把“道具建模时间”从 Blender 人工流程中剥离，但最终出片速度仍取决于 Blender。

#### F3：Forma 静态预览（辅助路线）

- 4-view PNG 和工程图 SVG 可用于内部审核、素材预览、缩略图和教师端说明。
- 不进入儿童课程动画成片，不参与“视频是否生成成功”的判定。

集成原则：

1. 第一阶段采用构建期资产生成，不在后端进程内运行 Forma。
2. 若后续需要按课程实时生成，必须使用独立 worker、固定二进制版本和资源配额，并重新评估 GPL 义务。
3. 任何 LLM 生成 `.forma` 文本的尝试都必须经过语法白名单、尺寸约束、路径禁用和产物校验，不能直接执行任意导入或文件操作。

## 5. 目标架构

```text
儿童/家长创建教学视频任务
  └─ LessonVideoQueueService
      ├─ 复用分镜、scenePlan、action3d 和现有预检
      ├─ 生成 TTS 与字幕时间轴
      ├─ (可选) FormaAssetCompiler
      │    ├─ 受控 .forma → GLB / 静态 4-view PNG
      │    └─ 版本化产物供 Three.js 或 Blender 使用
      └─ engine = blender-3d
          ├─ BlenderEligibilityPlanner
          │    ├─ 3D 必需场景 → 已注册 Blender 模板
          │    └─ 普通课程场景 → Remotion
          ├─ BlenderRenderService
          │    └─ 私有 Render Worker
          │        ├─ 校验受限 Job JSON
          │        ├─ 加载受信任的 .blend 模板和资产
          │        ├─ 按固定帧范围渲染无声 PNG 序列
          │        └─ 返回序列帧、manifest、hash 和耗时
          ├─ RemotionRenderService
          │    ├─ 按帧索引播放 Blender 序列帧
          │    ├─ 合成现有 2D 场景、TTS、字幕、标题和转场
          │    └─ 输出浏览器兼容 MP4
          ├─ VisualQaService + 3D 专项检查
          └─ 现有缓存发布、审批和下载链路
```

### 5.1 为什么使用独立 worker

- Blender 与后端分离，避免 GPU/CPU 峰值直接影响 API、数据库和聊天服务。
- worker 可以独立重启、限流、升级和扩容。
- 后端只处理结构化任务，不直接执行模型生成的脚本。
- 生产环境可以把 worker 部署在独立 GPU 主机，后端容器保持不变。

P1 建议采用“同机独立服务 + 共享产物目录”的最小部署；P2 再按规模决定是否改为对象存储和异步任务队列。

Forma 不进入上面的视频渲染 worker 协议。F1 路线在构建期或独立资产 worker 中生成 GLB，现有 Three.js 舞台直接消费；F2 路线把 GLB 交给 Blender 模板。两条路线都不把 Forma 的静态 PNG 当作最终视频。

## 6. Blender 场景与资产生成

### 6.1 模板优先，不自由建模

每个 Blender 场景必须来自受版本控制的模板，例如：

- `bear-slide`：小熊沿滑梯下滑。
- `bear-dribble`：小熊拍球。
- `plant-growth`：植物发芽、生长和开花。
- `magnet-attract`：磁铁吸引铁制物体。
- `water-cycle`：水循环示意。

模板包含模型、材质、灯光、相机、动作关键帧和可覆盖参数。业务层只能传模板 ID 和白名单参数，不能传任意文件路径、Python 代码或节点图。

### 6.2 资产来源

- 第一版优先使用项目自制或可证明授权的低多边形卡通资产。
- 刚体、几何和科学道具可优先尝试 Forma 生成 GLB；生成源 `.forma`、工具版本和导出命令必须与 GLB 一同入库，禁止只保留不可复现的二进制产物。
- AI 生成模型只能作为候选，必须经过人工/自动检查拓扑、比例、朝向、原点和许可证后才能入库。
- Blender 中统一完成 remesh、减面、UV、材质和原点整理，再发布带版本号的资产包。
- 角色、道具和动画片段登记到现有注册表或新的 Blender 资产注册表，名称与 `action3d` 保持一致。

### 6.3 动作与接触关系

- 滑梯接触点、球的反弹轨迹、手球接触帧必须来自同一份确定性动作数据。
- 不在渲染过程中实时运行物理模拟；需要物理时先离线烘焙并纳入资产版本。
- LLM 只描述“谁对什么做什么”，不提供世界坐标、关键帧或模型路径。
- Blender 模板对动作参数做范围校验，超范围值拒绝执行，不做静默钳制后继续出片。

## 7. 数据契约

### 7.1 渲染 Job

拟新增 `src/backend/src/modules/learning/video/blender-job.ts`，使用 Zod 定义并输出 TypeScript 类型。

```ts
{
  schemaVersion: 1,
  jobId: "task-123-attempt-token-scene-2",
  sceneId: "scene-2",
  templateId: "bear-slide",
  assetSetVersion: "bear-v1",
  action: {
    kind: "slide",
    actorId: "bear",
    propId: "slide",
    startFrame: 1,
    endFrame: 120
  },
  output: {
    width: 1920,
    height: 1080,
    fps: 30,
    durationFrames: 120,
    format: "png",
    bitDepth: 8,
    framePattern: "frame-%04d.png",
    colorSpace: "srgb"
  },
  render: {
    quality: "standard",
    engine: "eevee",
    seed: 20261128,
    samples: 64
  }
}
```

约束：

- `jobId` 由后端生成，worker 用它做幂等，不接受调用方指定输出路径。
- 时间统一使用帧号，场景内从 1 开始，避免秒数换算造成累积误差。
- `fps / width / height / durationFrames` 必须与 Remotion composition 完全一致。
- 第一版只输出不透明背景的无声 PNG 序列，不处理透明通道和 HDR；不使用 MP4 作中间片，避免 Blender → Remotion → 终局转码的多代编码损失和 H.264 seek 漂移。
- `templateId / actorId / propId / assetSetVersion` 必须在白名单中。

### 7.2 渲染 manifest

每个序列帧目录旁生成 `manifest.json`，至少记录：

- `jobId / sceneId / templateId / assetSetVersion`。
- Blender 版本、渲染器、采样数、随机种子和质量档位。
- 模板、资产和 Job 的 hash。
- 实际输出宽高、帧率、帧数和时长。
- 序列帧命名规范、实际帧数、总字节数、整体 hash（可选逐帧 hash）和渲染耗时。
- 警告、降级和失败原因。

manifest 与序列帧（合成后为最终 MP4）一起进入任务证据，便于复现和审计。

## 8. 后端接入设计

### 8.1 引擎与 API

- 在 `VideoRenderEngine` 中新增 `blender-3d`。引擎不是一个枚举开关：落地需同步 6 处，漏掉任一处都会造成入口校验、降级顺序或统计口径不一致。

| # | 同步点 | 位置 | 改动 |
| --- | --- | --- | --- |
| 1 | 引擎联合类型 | `video-generation-task.entity.ts:23` | 增加 `blender-3d` |
| 2 | 队列归一化与引擎顺序 | `lesson-video-queue.service.ts:73 / :3301 / :3352` | `RenderAttemptEngine`、`normalizeRenderEngine()`、`baseEngineOrder()` 三处 |
| 3 | 创建任务入口校验 | `learning.controller.ts:500 / :806` | `CreateVideoTaskDto.engine` 从任意字符串改为枚举校验 |
| 4 | Agent 入队工具 | `modules/ai/agent/tools/enqueue-teaching-video.ts`；`agent-framework/tools/impl/enqueue-teaching-video.ts` | 两处 `normalizeEngine()` 白名单 |
| 5 | 快捷出片路径 | `quick-video.service.ts:445` | 引擎透传与默认值 |
| 6 | 预算登记 | `video-reliability.ts:93` | `engineBudgetEstimate()` 增加保守估计 |

- `engine=blender-3d` 为显式入口；`auto` 在试点稳定前不自动选择 Blender，既有引擎的默认顺序保持不变。
- Forma 是资产编译与校验工具，不新增 `VideoRenderEngine` 枚举；F1 路线继续使用现有 `dynamic-remotion` / Three.js，F2 路线复用 `blender-3d`。
- 响应和任务记录继续使用现有 `provider / actualEngine / stage / progress / errorCode`。
- `actualEngine=blender-3d` 表示该任务使用 Blender 混合管线，不代表每一幕都由 Blender 渲染；每幕实际来源写入 QA evidence。

### 8.2 场景资格判定

拟新增 `BlenderEligibilityPlanner`，输入现有分镜、`ScenePlan` 和 `action3d`，输出：

```ts
type BlenderSceneDecision =
  | { sceneId: string; source: "blender"; templateId: string; job: BlenderJobInput }
  | { sceneId: string; source: "remotion"; reason: string };
```

规则：

- 只有注册表明确支持的动作才能进入 Blender。
- 3D 必需但无模板的场景属于 preflight 失败，不能用 2D 卡片冒充完成。
- 普通文字、关系图、白板等场景继续由 Remotion 渲染，这是设计内的混合成片，不算静默降级。
- 所有选择都记录 reason，不能在渲染器内重新猜测主题。

### 8.3 队列与预算

- 在 `generateVideoBufferWithEngines()` 增加 `blender-3d` 分支。
- 新增 `generateByBlender3D()`，顺序为：资格判定 → Job 校验 → worker 渲染 → 序列帧校验 → Remotion 合成 → 现有 QA。
- 在 `engineBudgetEstimate()` 中登记 Blender 的保守预算；P0 实测前不给出性能承诺。
- 保留 `FINAL_OUTPUT_RESERVE_MS`，先为 Remotion 合成、终检 QA 和入库留出时间，再决定是否启动 Blender。
- P1 只接受短课程和有限 3D 场景。若实测超出当前 30 分钟总预算，P2 将 Blender 改为可持久化的异步 worker job，不直接放宽所有任务的全局超时。
- worker 超时、取消和失败必须映射为稳定错误码，例如 `blender_unavailable / blender_render_failed / blender_budget_exhausted`。

### 8.4 失败与回退

- `engine=blender-3d` 时，worker 不可用默认直接失败，不静默回退 2D。
- 如需回退，必须显式配置 `BLENDER_FALLBACK=remotion`，并在任务结果和 QA evidence 中记录 `degradedTo` 与原因。
- 回退前仍检查剩余预算和 Remotion 自身预检，不能因为 Blender 耗尽预算后无条件启动另一个重渲染。
- 显式 3D 任务的失败不得自动审批，也不得用低质兜底片冒充 Blender 成功。

### 8.5 缓存

缓存 key 必须新增以下维度：

- `blender-v1` 渲染 schema 版本。
- `templateId + assetSetVersion`。
- 动作参数和帧范围。
- Blender worker 版本、渲染器和质量档位。
- 输出分辨率、帧率、采样数和色彩空间。

修改模板、资产、材质、灯光或动作后必须整体失效相关缓存。`force=true` 继续绕过已有任务，避免用户看到旧 MP4。

## 9. Remotion 合成设计

- Blender 只输出无声 PNG 序列，音频仍由现有 `prepareGeneratedPropsWithAudio()` 生成。
- 在动态 Remotion 场景 props 中增加可选的 `blenderFrames`（序列目录 + 帧命名模式）。
- `GeneratedLesson` 对含该字段的场景用 `<Img>` 按 `useCurrentFrame()` 索引序列帧播放，其他场景保持现有模板。序列帧逐帧对应，不依赖视频解码 seek，不受 GOP 结构影响。
- 序列帧按场景帧范围索引，不使用墙上时钟或实时播放速度。
- 标题、字幕、安全区、转场和 TTS 继续复用现有组件，不复制到 Blender 中。
- 合成后的 MP4 继续经过浏览器兼容转码，确保 `yuv420p` 和音频流符合现有播放要求。

实施时应基于当前 Remotion `4.0.261` API 增加序列帧播放组件和预览用例，验证首帧、末帧、音画同步和字幕遮挡。

## 10. 渲染确定性与输出规格

### 10.1 确定性要求

- 固定帧范围、帧率、采样数、种子和渲染器版本。
- 禁止依赖 `Date.now()`、未固定随机种子或渲染机本地时间。
- 物理、粒子和复杂动画必须预先烘焙。
- 相机、灯光和材质参数全部来自 Job 与模板，不使用交互式操作。
- P0 在同一 worker 环境中对同一 Job 重复渲染，比较关键帧 hash；跨 GPU 的逐字节一致不作为首版硬承诺。

### 10.2 质量档位

以下是 P0 的起始配置，不是最终性能承诺：

| 档位 | 分辨率 | 渲染器 | 起始采样 | 用途 |
| --- | --- | --- | --- | --- |
| `draft` | 1280×720 | Eevee | 16 | 构图、动作和快速内部检查 |
| `standard` | 1920×1080 | Eevee | 64 | 第一阶段正式课程 |
| `hero` | 1920×1080 | Cycles | 128 + denoise | 少量重点场景，需单独预算 |

统一要求：

- 30 fps，帧数与分镜一致。
- 中间片：PNG 8-bit sRGB，按 `frame-%04d.png` 连续命名；最终合成片仍由 Remotion 输出 H.264 / `yuv420p` / Rec.709 SDR。
- 不输出 MP4 中间片、HDR 或带 Alpha 的素材；序列帧背景不透明。
- 第一版不启用 4K；3D 细节优先来自模型、材质、灯光和构图，而不是单纯提高分辨率。

选用 PNG 序列而非 MP4 中间片：避免多代编码损失，并让合成侧按帧号索引而不是依赖 H.264 seek；代价是磁盘占用上升，由 §11.3 的清理策略和 §12 的配额约束兜底。

## 11. Worker 设计

### 11.1 目录建议

拟新增独立目录，不放入后端容器：

```text
src/blender-renderer/
  package.json
  worker/
    server.ts
    job-store.ts
    process-runner.ts
  blender/
    render_scene.py
    validate_scene.py
    scene_registry.py
  templates/
    bear-slide.blend
    bear-dribble.blend
  assets/
  test/
    fixtures/
```

`.blend` 是受信任的二进制模板，必须和代码一起评审。Job JSON 与渲染脚本分离，业务输入不能改变脚本逻辑。

### 11.2 内部 API

- `POST /v1/render-jobs`：创建渲染任务，返回 `jobId`。
- `GET /v1/render-jobs/:jobId`：查询状态、进度、manifest 或错误。
- `DELETE /v1/render-jobs/:jobId`：取消任务。
- 使用共享密钥认证，只绑定内网或本机地址，不暴露公网。
- 单 worker 初始并发为 1，限制请求体大小、渲染时长、内存和磁盘使用。
- Blender 进度写入受控进度文件，由 worker 转发，避免解析任意日志作为状态。

### 11.3 产物管理

- P1 使用共享产物根目录，worker 只能返回根目录内的相对路径。
- 后端再次校验路径，拒绝 `..`、绝对路径和符号链接逃逸。
- 每个 `attemptToken` 使用独立目录，取消或失败后清理未采用产物。
- 成功 manifest 和序列帧原子发布，避免后端读到半写入文件。
- 序列帧磁盘放大系数：1080p PNG 约 1.5–4 MB/帧，120 帧场景约 200–500 MB。合成成功后立即清理序列帧目录，只保留 manifest、关键帧样张和最终 MP4。
- P2 如需对象存储，只替换 ArtifactStore 实现，不改变 Job 契约。

## 12. 安全与资源约束

1. **脚本安全**：worker 启动 Blender 时禁用自动执行不受信任脚本（`--disable-autoexec`），只运行仓库内固定入口脚本。
2. **输入安全**：Job 严格 schema 校验；模型、模板、动作和资产全部走白名单。
3. **路径安全**：输入和输出路径由 worker 生成，不接受 LLM 或用户提供的任意路径。
4. **资源隔离**：限制 GPU、内存、磁盘、渲染时长和并发；超限终止整个 Blender 进程树。
5. **磁盘配额**：PNG 序列体积比 MP4 中间片大一个数量级以上，按“单任务序列帧上限 + 合成后清理 + 磁盘水位告警”控制；渲染盘写满必须使任务失败，而不是产出缺帧的序列被当成成功。
6. **取消语义**：取消必须传到真实子进程，清理临时文件，并阻止过期结果写回任务。
7. **内容安全**：模型和贴图许可证可追溯，禁止未经授权下载外部资产。
8. **儿童内容**：3D 场景仍受现有安全规则、家长审批和视觉 QA 约束。
9. **密钥管理**：worker token 只放服务端环境变量，不写入 Job、manifest 或日志。

## 13. 质量与验收

### 13.1 渲染前

- Job schema、模板、资产、动作和帧范围全部有效。
- 3D 必需场景均有受支持模板。
- 剩余预算足够完成 Blender、Remotion 合成、QA 和入库。
- 标题、字幕和主体处于共享安全区。

### 13.2 渲染后技术检查

序列帧用文件校验，最终合成片用 `ffprobe` 校验：

- 序列目录存在，帧数等于 `durationFrames`，`frame-%04d.png` 连续无缺口。
- 宽高、帧率和命名符合 Job；整体 hash（或逐帧 hash）已记录。
- 首帧、末帧和动作关键帧可解码，无黑帧、花屏或 NaN 导致的缺图。
- 序列帧天然无音轨；最终合成片的编码、像素格式（`yuv420p`）、色彩空间和音轨由 `ffprobe` 确认。

### 13.3 3D 专项检查

- 滑梯：角色沿斜面移动，接触帧可见，末帧不穿模。
- 拍球：球的最低点与熊掌接触帧对齐，轨迹连续。
- 通用：模型完整、比例正确、材质无异常、灯光不过曝、字幕不遮挡主体。
- 图文一致：画面主体与当前旁白对应，不能只展示漂亮但无关的 3D 装饰。
- Forma 路线：检查 GLB 流形、尺寸、朝向和材质；4-view PNG 仅作为静态验收证据，不能用它证明动画或视频通过。

### 13.4 端到端验收

- 实际生成 MP4 并播放，不以接口返回 `completed` 或存在文件作为成功依据。
- 最终成片继续通过现有 `VisualQaService`，无 blocker 且达到当前质量阈值。
- 音画同步、字幕分页、转场和课程步骤卡不回归。
- 失败任务真实展示原因，重试不会复用过期产物。
- 未启用 Blender 的课程输出与改造前一致。

## 14. 分阶段实施

### P0：单场景样片，不改生产链路

工作：

1. 锁定 Blender 版本和一台渲染机。
2. 制作 `bear-slide.blend` 模板和受限 CLI 渲染脚本。
3. 生成 3–5 秒、1080p、30 fps 无声 PNG 序列，并编码预览 MP4 仅供人工查看。
4. 用现有 `ThreeActionStage` 输出同动作、同机位的对照版，与 Blender 版组成 A/B 材料。
5. 在 Remotion 预览工程中与真实 TTS、字幕合成。
6. 测量渲染耗时、显存、序列帧磁盘占用和关键帧质量。

退出条件：

- 实际得到可播放合成片，首帧、接触帧和末帧均通过人工检查。
- 序列帧数量、命名和 hash 可校验，清理策略可执行。
- 同一 Job 在相同环境重复渲染，关键帧一致。
- 证明合成链路不需要重写现有 TTS 和字幕逻辑。
- 形成 Eevee/Cycles 的耗时与质量对比，决定 P1 默认档位。

决策门槛（全部满足才进入 P1）：

- 视觉增益：同一动作、同机位的 A/B 盲评中，至少 2/3 评审认为 Blender 版明显更优；评审至少包含内容、美术、家长代表各 1 人。
- 成本上限：单模板美术投入（建模、绑骨、材质、动作、灯光）实测或报价不超过 3 人日；单场景渲染耗时和序列帧磁盘占用落在预算内。
- 任一不达标：不进入 P1，改走 Three.js 舞台强化路线（PBR 材质、软阴影、灯光分层），并把结论记录到本文档。

估算：3–4 个工作日（含 A/B 对照与评审材料），不含资产精修。

#### P0-F：Forma 快速资产路线对照

工作：

1. 固定 Forma v0.4.5 tag `afa9ca56b33616542f741b6ebda256ad27cc92d1`，记录原生或 WASM 运行方式；若改用其他提交必须单独登记。
2. 为滑梯支架、斜坡、磁铁等刚体道具编写受控 `.forma` 源，导出 GLB 和 4-view PNG。
3. 在现有 Three.js 预览中加载 GLB，验证比例、朝向、材质和现有动作能否驱动。
4. 记录“Forma 源文件 → 校验 → GLB”的建模耗时，与同质量 Blender 手工建模耗时对比；不与 Blender 视频渲染耗时混为一谈。
5. 若走 F2，尝试将 GLB 导入 Blender 模板，验证材质和坐标是否稳定。

退出条件：

- `.forma` 源、工具版本、导出命令和 GLB 可重复生成，GLB 通过流形、尺寸和朝向检查。
- GLB 能被现有 Three.js 或 Blender 直接消费，不要求新增视频服务。
- 4-view PNG 只用于模型验收，不计为动画视频产物。
- 明确 Forma 适合的刚体场景清单，以及不适合的有机角色/复杂动作场景。

决策门槛：

- 许可证审查完成，尤其是 GPL-3.0-or-later 在离线资产生成、后端运行和分发场景下的义务。
- 视觉风格与现有课程一致，且刚体资产建模耗时或可维护性优于 Blender 手工流程。
- 达标则采用 F1 或 F2；不达标只保留 Forma 作为内部静态预览工具，不进入课程链路。

估算：1–2 个工作日，不含正式美术资产。

### P1：最小可用引擎

工作：

1. 新增 Job schema、manifest 和白名单校验。
2. 实现独立 worker、私有 API、共享产物目录和取消。
3. 新增 `blender-3d` 引擎（按 §8.1 的 6 处同步点）、资格判定、队列分支、预算和错误码。
4. 增加 Remotion 序列帧合成。
5. 接入缓存版本、技术校验、现有 QA 和显式回退开关。
6. 支持 `bear-slide`、`bear-dribble` 两个模板。
7. 若 P0-F 选择 F1，增加 `.forma → GLB` 的构建期生成与 CI 校验；不得新增 `forma-video` 视频引擎或让后端直接执行任意 `.forma` 文本。

退出条件：

- API 可显式创建 `blender-3d` 任务，实际引擎和每幕来源可追踪。
- 6 处引擎同步点均有单测，既有引擎的默认顺序和统计口径不变。
- 两个动作的接触关系通过关键帧检查。
- worker 不可用、超时、取消和非法 Job 均有稳定失败语义。
- 缓存能随模板、资产和质量档位失效。
- 现有 2D/Three.js 课程回归通过。

估算：5–7 个工作日（引擎枚举接入与回归约 1–1.5 人日，覆盖 6 处同步点），需要 1 名后端和 1 名 Blender/技术美术协作。

### P2：模板扩展与生产化

工作：

1. 增加植物生长、磁铁、水循环等 3–5 个高频模板。
2. 完善混合场景编排和每幕来源标记。
3. 增加长期任务支持、监控、队列指标和失败证据保留。
4. 对 Cycles 英雄场景做成本门禁。
5. 建立资产授权、模板版本和回归样片库。

退出条件：

- 至少三类课程完成真实 E2E，最终成片通过质量门禁。
- Blender 故障不影响后端 API 和其他渲染任务。
- 有可查询的渲染耗时 p50/p75/p95、失败率和降级率。
- 单任务成本可估算，超预算任务有明确策略。

估算：1–2 周，主要取决于资产数量与美术质量。

### P3：灰度上线

- 先对内部家长账号和指定课程开放。
- 观察真实任务成功率、耗时、QA 分数和人工退回原因。
- 稳定后扩大模板和课程范围。
- 回滚时关闭 `VIDEO_BLENDER_ENABLED`，旧任务与已有 MP4 不受影响。

## 15. 配置建议

拟新增环境变量：

```dotenv
VIDEO_BLENDER_ENABLED=false
BLENDER_WORKER_URL=http://127.0.0.1:3101
BLENDER_WORKER_TOKEN=
BLENDER_ARTIFACT_ROOT=./storage/blender-renders
BLENDER_JOB_TIMEOUT_MS=900000
BLENDER_RENDER_QUALITY=standard
BLENDER_FALLBACK=off
```

说明：

- 默认关闭，部署完成并通过 P0/P1 验收后再开启。
- worker URL 只允许内网或本机地址，防止 SSRF 和未授权调用。
- `BLENDER_FALLBACK=off` 是显式高质量任务的默认值。
- 配置变更必须体现在缓存 key 或触发缓存失效。
- 第一阶段不新增 Forma 后端运行配置；采用构建期资产生成。若未来改为运行时生成，必须新增独立 worker、固定版本、资源配额和许可证审查，不能复用 Blender 的 secret 或产物目录。

## 16. 主要风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| Blender 渲染远超当前任务预算 | 队列积压、用户等待过长 | 先短样片；限制场景数；P2 改异步 job，不盲目放大全局超时 |
| GPU 不可用或驱动不稳定 | 渲染失败、花屏 | 启动自检、固定版本、清晰错误码、显式回退策略 |
| LLM 生成不可控场景参数 | 穿模、图文不符、安全风险 | LLM 只给动作意图，模板和注册表决定模型与坐标 |
| 字幕和 TTS 与片段不同步 | 教学质量下降 | Blender 不碰音频；统一帧时间轴；Remotion 负责合成 |
| 素材版权不清晰 | 上线风险 | 资产许可证和来源登记，未授权资产不得入库 |
| 缓存复用旧画面 | 用户看到过期模型或动作 | 模板、资产、worker、质量档位全部进入缓存 key |
| worker 半写入产物 | 后端读取半写入的序列帧 | attempt 隔离、帧数与 hash 校验、manifest 原子发布 |
| 3D 漂亮但教学内容错误 | QA 无法发现全部问题 | 保留图文一致 blocker，并加入学科动作专项检查 |
| 美术成本超预期或视觉增益不足 | 模板无法扩张，前期投入沉没 | P0 执行 A/B 盲评与单模板 ≤ 3 人日门槛；不达标回退 Three.js 强化路线 |
| Forma 被误当作视频引擎 | 计划建立在错误的性能结论上，最终仍缺动画/视频输出 | 明确 Forma 只生成 GLB 与静态 PNG；视频继续由 Three.js 或 Blender 渲染 |
| Forma GPL-3.0-or-later 许可证 | 运行、修改或分发方式不当产生合规风险 | 首选构建期资产生成；嵌入后端或对外分发前完成法务审查 |
| LLM 生成不受控的 `.forma` | 读取非预期文件、生成不可用或风格不一致的几何 | 仅使用审核模板与白名单；禁用任意导入和路径；CI 校验流形、尺寸和导出产物 |
| Forma 静态预览与动画成片质量脱节 | 模型预览通过但放到 Three.js/Blender 后光照、材质或比例不合格 | P0-F 必须验证实际引擎中的 GLB，不以 4-view PNG 代替动画验收 |
| PNG 序列磁盘占用大 | 渲染盘写满，任务产出缺帧 | 单任务配额、合成后立即清理、磁盘水位告警 |
| 后端容器内存不足 | API 与渲染互相拖垮 | Blender 独立 worker，不放入 1 GB 后端容器 |
| 静默回退 | 用户误以为得到高质量 3D | 默认不回退，记录降级来源和原因 |

## 17. 待 P0 决策项

1. 生产 Blender 版本与 GPU 型号。
2. `bear-slide` 和 `bear-dribble` 的最终美术风格。
3. Eevee 与 Cycles 在标准质量下的实际耗时和视觉差异。
4. worker 采用同机共享目录还是对象存储。
5. 首批模板清单和资产授权来源。
6. 长渲染任务是否在 P1 就引入持久化异步 job。
7. 单模板美术成本上限与 A/B 盲评阈值（沿用 §14 P0 决策门槛）。
8. Forma 采用 F1（GLB → Three.js）、F2（GLB → Blender）还是仅 F3（内部静态预览）。
9. Forma 采用构建期生成还是独立运行时 worker。
10. Forma 版本固定、产物复现和 GPL-3.0-or-later 合规结论。

## 18. 最终验收清单

- [ ] Blender 版本、worker 版本和资产版本可追踪。
- [ ] 至少两个现有 `action3d` 动作由 Blender 正确演出。
- [ ] Blender 序列帧与真实 TTS、字幕、标题和转场成功合成。
- [ ] PNG 序列帧数、命名和 hash 可校验，最终合成片编码和音轨符合播放要求。
- [ ] 关键帧无穿模、黑帧、主体缺失和字幕遮挡。
- [ ] 同一环境重复渲染结果稳定。
- [ ] 显式 3D 任务失败时不会静默变成 2D 成功。
- [ ] 引擎 6 处同步点均有测试，既有引擎默认顺序不变。
- [ ] P0 A/B 盲评与单模板美术成本达到门槛，或已记录回退 Three.js 强化路线的决策。
- [ ] 取消、超时、重试和过期写回保护真实生效。
- [ ] 模板、资产、质量和 worker 版本变化会使旧缓存失效。
- [ ] 未启用 Blender 的既有课程无回归。
- [ ] 至少三类课程完成真实 E2E 并通过最终 QA。
- [ ] Forma 路线的 `.forma` 源、工具版本和 GLB 可复现，且没有把 4-view PNG 当作动画视频验收。
- [ ] Forma 的使用方式已完成 GPL-3.0-or-later 合规审查。
- [ ] 上线开关可立即关闭 Blender，已有视频仍可播放。

## 19. 外部方案依据

- Forma 仓库：<https://github.com/wrong-nebula/forma>
- 能力读取提交：main `91b530c3827dd2c85edc5704e29312062acdf361`（2026-12-05）
- 建议固定版本：v0.4.5 tag `afa9ca56b33616542f741b6ebda256ad27cc92d1`
- `ROADMAP.md` 明确 core scope 之外的 companion app 包含 headless PBR/EEVEE 渲染器，以及角色绑骨、蒙皮、shape keys 和动画重定向。
- README 的 15.3 ms 冷启动建模与 GLB 导出、约 2.8 ms 静态 4-view PNG 是仓库自报基准，覆盖建模/导出/静态预览，不代表动画视频渲染速度。
- 许可证：GPL-3.0-or-later。
