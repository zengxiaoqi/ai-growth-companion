# Blender P1 最小可用引擎实施记录

> 状态：已实施（2026-12-06）。CPU Cycles 路径可运行并通过低分辨率合成验证；GPU/Eevee、全分辨率正式片和真实 worker 端到端仍待补测。
> 关联方案：`docs/video/Blender高质量3D视频生成方案.md` §8、§14 P1。
> 关联前序：`docs/design/video-blender-p0.md`（P0 单场景样片与实测数据）。

## 1. 完成范围

| P1 工作项 | 状态 | 主要落点 |
| --- | --- | --- |
| Job schema、manifest、白名单校验 | 完成 | `src/backend/src/modules/learning/video/blender-job.ts`；worker 侧 `src/blender-renderer/worker/job-schema.ts` |
| 独立 worker、私有 API、共享产物目录、取消 | 完成（P0 已有 worker，P1 接入后端） | `src/blender-renderer/worker/*`、`blender-worker.client.ts` |
| `blender-3d` 引擎 6 处同步点、资格判定、队列分支、预算、错误码 | 完成 | `render-engines.ts`、`blender-eligibility.ts`、`lesson-video-queue.service.ts`、`learning.dto.ts`、`video-generation-task.entity.ts`、`enqueue-teaching-video.ts` |
| Remotion 序列帧合成 | 完成 | `BlenderFrameScene.tsx`、`TopicVideo.tsx`、`topic-video.ts` |
| 缓存版本、技术校验、现有 QA、显式回退开关 | 完成 | `blenderCacheSeed()`、`verifyBlenderArtifact()`、`reviewRenderedVideo()`、`BLENDER_FALLBACK` |
| `bear-slide`、`bear-dribble` 两模板 | 完成 | P0 worker 模板 + 后端模板白名单 |
| P0-F 选择 F1 时增加 `.forma → GLB` | 待实施（P0-F 决策已选 F1） | 2026-12-27 P0-F 决策采用 F1 离线构建期路线；本表记录 P1 实施时尚未接入，构建期生成与 CI 校验待按主方案 P1 第 7 项补做；不新增 `forma-video` 引擎，也不让后端执行任意 `.forma` 文本 |

对应退出条件：

- API 可显式创建 `blender-3d` 任务：`CreateVideoTaskDto.engine`、`QuickVideoGenerateDto.renderEngine`、agent 工具 `engine` 枚举均接受 `blender-3d`；`auto` 默认链不包含它。
- 实际引擎和每幕来源可追踪：`qaEvidence.blender.decisions[]` 记录每幕 `source/reason/templateId`，`scenes[]` 记录 jobId、manifest hash、关键帧、worker/Blender 版本；任务 `actualEngine` 在成功后写 `blender-3d`。
- 6 处同步点有单测：见 `render-engines.spec.ts`。
- 两个动作的接触关系：沿用 P0 worker 模板与注册表坐标；P1 构造 Job 时再把越界坐标收敛到舞台范围，见 `blender-job.spec.ts`。
- worker 不可用、超时、取消、非法 Job：均由 `BlenderWorkerError` / `VideoStageError` 映射为稳定错误码，见 §5。
- 缓存随模板、资产、质量档位失效：`blenderCacheSeed()` 覆盖 schema、pipeline、资产集、模板集合、质量、引擎、采样、分辨率、fps、色彩空间、帧命名、最大幕数、worker 版本。
- 2D/Three.js 回归：默认引擎链未变；仅显式 `blender-3d` 任务进入新分支。

## 2. 运行链路

```text
API / agent 显式 engine=blender-3d
  → 队列检查 VIDEO_BLENDER_ENABLED
  → 分镜资格判定（bear + slide/dribble 才进 Blender）
  → 真实 TTS 得到每幕时长
  → 按幕构造 Blender Job（帧数 clamp 24–240）
  → worker POST /v1/render-jobs → 轮询 GET → 成功/失败/取消
  → 后端读取 manifest，逐帧校验 SHA-256、字节数、序列 hash
  → 序列帧复制到 Remotion public/blender/<jobId>
  → TopicVideo 按帧索引播放 BlenderFrameScene
  → Remotion 合成 H.264/yuv420p/bt709 + AAC
  → 现有视觉 QA（配置时）→ 发布
```

不支持的幕（普通文字、关系图、白板等）继续由 `SlideScene` 渲染，形成混合成片。声明了 3D 动作但模板/角色不支持时，preflight 直接失败，不用 2D 卡片冒充 3D。

## 3. 关键实现

### 3.1 Job 与校验

- `BLENDER_JOB_SCHEMA_VERSION=1`、`BLENDER_FRAME_PATTERN=frame-%04d.png`；资产集版本按模板从注册表派生（`bear-slide`/`bear-dribble` → `bear-v1`，`plant-growth` → `plant-v1`），不再有全局常量。
- `validateBlenderJob()` 与 worker zod schema 等价：顶层、`output`、`render`、`action` 全部白名单，未知字段拒绝。
- 约束：jobId 文件名安全；分辨率 320–1920 / 180–1080、偶数、16:9；fps=30；PNG 8-bit sRGB；duration 24–240；动作帧范围落在输出内；slide 坐标在舞台范围且水平位移 ≥1；dribble 弹跳周期 6–48、高度 0.2–1、球静置高度 0.1–0.45。
- `verifyBlenderArtifact()` 不信任 HTTP 响应：逐帧检查命名、文件存在、字节数、SHA-256，并复核 `totalBytes` 与 `sequenceSha256`；`partial=true` 直接拒绝。

### 3.2 worker 客户端

`BlenderWorkerClient`：

- URL 只允许 loopback / 私网；可显式 `BLENDER_WORKER_ALLOW_REMOTE` 或 `BLENDER_WORKER_ALLOWED_HOSTS` 放行。
- URL 不允许内嵌凭据；token 只来自环境变量，至少 16 字符。
- `health()`、`createJob()`、`getJob()`、`waitForJob()`、`cancelJob()`、`readManifest()`。
- 同一 `jobId` 重入返回 409 时，改为查询已有任务，避免把已成功产物当失败。
- 超时主动 DELETE；取消通过 `AbortSignal` 传播。
- 产物路径只接受相对路径，拒绝绝对路径、`..`、NUL、符号链接逃逸；`manifest.jobId` 必须与请求一致。

### 3.3 Remotion 合成

- `TeachingSlide.blenderFrames` 新增可选字段：`dir/frameCount/framePattern/fps/templateId/jobId/sequenceSha256`。
- `BlenderFrameScene` 全屏播放 `public/<dir>/frame-XXXX.png`，顶部标题胶囊、底部复用 `SubtitleBar`；帧号按 `fps` 换算，超出序列长度时保持最后一帧，避免 TTS 较长时黑屏或音画漂移。
- `TopicVideo` 只在幻灯片带 `blenderFrames` 时切换组件，其余路径不变；过渡、旁白、字幕和 QA 时间轴继续共用。
- 后端 `stageBlenderFrames()` 只复制到 `public/blender/<jobId>`，结束后清理；`cleanupStagedBlenderFrames()` 限制在 `public/blender` 下。

### 3.4 缓存

`computeCacheKey()` 只在 `engine === blender-3d` 时追加 `blenderCacheSeed()`，避免让既有 2D/Three.js 缓存整体失效。Blender 维度包括：

- schema / pipeline / composition / assetSetVersion
- 模板集合（slide/dribble 或其他 motion 的 `action-*`）
- quality / engine / samples / width / height
- fps=30 / colorSpace=srgb / framePattern
- maxScenes / workerVersion（取不到记 `unset`）

质量档位默认：`draft=1280×720/16/cycles`、`standard=1920×1080/64/eevee`、`hero=1920×1080/128/cycles`。可用 `BLENDER_RENDER_QUALITY`、`BLENDER_RENDER_ENGINE`、`BLENDER_RENDER_SAMPLES`、`BLENDER_RENDER_WIDTH/HEIGHT` 覆盖；覆盖值进入 Job 与缓存 key。

### 3.5 QA 与回退

- 现有 `visualQa.reviewRenderedVideo()` 在配置且 `qaGateMode() !== off` 时执行；分数和 `verdict` 写入 `qaEvidence.blender`。
- 默认 `BLENDER_FALLBACK=off`：Blender 失败就是失败，不进入第三方或本地 2D 通用兜底。
- 只有 `BLENDER_FALLBACK=remotion` 时，worker 失败/超时/取消才显式回退到 `generateByRemotion()`，并写 `degradedTo=remotion`、`degradeReason`、`degradedFrom=blender-3d`；`actualEngine` 改为 `remotion`。
- `VIDEO_BLENDER_ENABLED` 默认关闭；未开启时显式请求 `blender-3d` 以 `blender_unavailable` 快速失败，避免部署未就绪时把任务送进分钟级等待。

## 4. 接口与配置

worker 私有 API（P0 已实现，P1 使用）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v1/health` | 返回 `status/version/blenderVersion/queue/running` |
| POST | `/v1/render-jobs` | 创建 Job；同 jobId 已存在返回 409 |
| GET | `/v1/render-jobs/:id` | 查询状态、进度、结果 |
| DELETE | `/v1/render-jobs/:id` | 取消；用于超时/用户取消 |

后端环境变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `VIDEO_BLENDER_ENABLED` | `false` | 部署总开关；`1/true/on` 开启 |
| `BLENDER_WORKER_URL` | 空 | 只允许本机/私网；可配 allowlist |
| `BLENDER_WORKER_TOKEN` | 空 | ≥16 字符，不写入 Job/日志/证据 |
| `BLENDER_ARTIFACT_ROOT` | 空 | worker 产物根，后端只读 |
| `BLENDER_WORKER_ALLOW_REMOTE` | `false` | `1/true` 放行公网 host |
| `BLENDER_WORKER_ALLOWED_HOSTS` | 空 | 逗号分隔 host allowlist |
| `BLENDER_WORKER_REQUEST_TIMEOUT_MS` | `20000` | 单请求超时 |
| `BLENDER_WORKER_POLL_MS` | `2000` | 轮询间隔 |
| `BLENDER_JOB_TIMEOUT_MS` / `BLENDER_WORKER_TIMEOUT_MS` | `900000` | 客户端默认 Job 超时；队列实际按剩余预算覆盖 |
| `BLENDER_RENDER_QUALITY` | `draft` | `draft/standard/hero` |
| `BLENDER_RENDER_ENGINE` | 档位默认 | `cycles/eevee` |
| `BLENDER_RENDER_SAMPLES` | 档位默认 | 1–256 |
| `BLENDER_RENDER_WIDTH/HEIGHT` | 档位默认 | 宽 320–1920、高 180–1080 |
| `BLENDER_MAX_SCENES` | `2` | 单个 Storyboard 允许的 Blender 幕数 |
| `BLENDER_MAX_ARTIFACT_MB` | `1536` | 单个产物序列上限 50–8192 MB |
| `BLENDER_FALLBACK` | `off` | 仅 `remotion` 开启显式回退 |
| `BLENDER_WORKER_VERSION` | `unset` | 进入缓存 key；部署时写入 worker 版本 |
| `VIDEO_TASK_DEADLINE_MS` | `1800000` | 任务总预算；Blender 需要为单 Job 预留 `FINAL_OUTPUT_RESERVE_MS=9min` |

worker 侧使用同名 `BLENDER_WORKER_TOKEN`，但产物根变量名为 `BLENDER_WORKER_ARTIFACT_ROOT`（后端为 `BLENDER_ARTIFACT_ROOT`）；两者必须指向同一目录，token 也必须同值。其余 worker 变量：`BLENDER_WORKER_HOST`、`BLENDER_WORKER_PORT`、`BLENDER_BIN`、`BLENDER_WORKER_MAX_QUEUE`、`BLENDER_WORKER_TIMEOUT_MS`、`BLENDER_WORKER_THREADS`、`BLENDER_WORKER_VERIFY_HASHES`。

## 5. 失败语义

| 错误码 | 触发 | retryable | 默认行为 |
| --- | --- | --- | --- |
| `blender_unavailable` | 开关关闭、URL/token/产物根缺失、worker 不可达/认证失败、健康检查超时 | 视来源 | 显式任务失败；`BLENDER_FALLBACK=remotion` 时可回退 |
| `blender_render_failed` | worker 返回 failed/cancelled、结果与 manifest 不一致、帧缺失/hash 不符、合成失败 | 视来源 | 同上 |
| `blender_budget_exhausted` | 单 Job 估算超出剩余预算、轮询超时、产物超限、取消 | 否 | 同上；超时先 DELETE worker job |
| `blender_job_invalid` | worker 400/413 拒绝 Job | 否 | 映射为 `preflight_failed`，不重试 |
| `preflight_failed` | 无 topic、无 Blender 幕、角色/动作无模板、Job 校验失败 | 否 | 不进入通用兜底 |

`generateVideoBufferWithEngines()` 在 `requestedEngine === blender-3d` 时直接抛出捕获到的错误，不遍历 `engineOrder` 的后续引擎，也不进入第三方/本地兜底。

## 6. 性能与成本

P0 实测（CPU llvmpipe）：

- 1080p / Cycles / 16 samples ≈ 28.5 s/帧；90 帧约 43 min。
- 720p 估算约 19 min / 90 帧。

P1 用 `blenderJobEstimateMs(frames, samples, width)` 做启动前预算闸门：

```text
frames * samples * 0.8 * (width / 1280)^2 * 1000 ms
```

示例：90 帧 / 16 samples / 1280 宽 ≈ 19.2 min；1920 宽 ≈ 43.2 min。`engineBudgetEstimate('blender-3d')` 取 15 min 作为保守起点；默认 30 min 任务预算只适合 draft 短样片，正式 standard/hero 必须显式提高 `VIDEO_TASK_DEADLINE_MS`。

### P2 成本门禁（估算值）

启动首个 Blender Job 前，按全部 Blender 幕的总帧数、采样数和宽度做一次任务级估算，写入 `qaEvidence.blender.costEstimate`；超过任一上限直接以 `blender_budget_exhausted` 失败，不创建 worker Job。

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `BLENDER_COST_USD_PER_SECOND` | `0.0004` | GPU 等价单价；0 表示金额不计价，只保留时长门禁 |
| `BLENDER_MAX_TASK_COST_USD` | `1` | 单任务估算金额上限；0 表示不限制金额 |
| `BLENDER_MAX_TASK_RENDER_SEC` | `2400` | 单任务估算渲染时长上限；0 表示不限制时长 |

假设与边界：

- 当前环境是 CPU Cycles，没有真实 GPU 单价；默认金额按 GPU 实例 $1.44/小时折算，仅用于拦截明显超预算的 standard/hero 场景，**不是账单**。
- 估算公式沿用 P0 实测外推（上方 `blenderJobEstimateMs`），对 720p draft 偏保守；103 帧 / 16 samples / 720p 实测约 712s，估算约 1319s。
- 接入真实 GPU 计费后，用上述环境变量覆盖单价与上限；金额与时长任一为 0 表示关闭该维度门禁。
- 现有 `VIDEO_TASK_DEADLINE_MS` 的单 Job 剩余预算检查仍然保留，成本门禁是额外的任务级前置检查。

人日估算（无法在本环境实测，按方案 P1 5–7 人日口径）：

- 引擎枚举接入与 6 处同步点：1–1.5 人日。
- Job schema/校验/worker 客户端/队列分支/Remotion 合成：2.5–3.5 人日。
- 两个模板接入、缓存/QA/回退与测试：1.5–2 人日。
- 未计入：GPU 机器复测、正式美术资产、全分辨率批量回归。

### Blender 5.3.0 复测（2026-12-10，CPU Cycles）

版本基线从 4.2.3 切到 5.3.0 后重测了同一组场景（模板已用 5.3 重建，见
`docs/design/video-blender-p0.md` §12）：

| 模板 | 分辨率 / 采样 | 实测秒/帧 | `blenderJobEstimateMs` 估算 |
| --- | --- | --- | --- |
| bear-slide | 1280×720 / 16 | 12.7 | 12.8 |
| bear-dribble | 1280×720 / 16 | 11.4 | 12.8 |
| plant-growth | 1280×720 / 16 | 10.3 | 12.8 |
| bear-slide | 1920×1080 / 16 | 26.7 | 28.8 |

结论：0.8 系数在 5.3 上仍然成立且略偏保守，**常数不改**；4.2 的 1080p/16 为 28.5 s/帧，
5.3 为 26.7 s/帧。Eevee 只验证到“引擎 id 可解析且能出图”（`BLENDER_EEVEE`，640×360
单帧 8.5 s 含启动），不作为质量或耗时结论，GPU 复测仍属待办。

## 7. 验证记录

已执行：

- 后端类型检查：`cd src/backend && npx tsc --noEmit -p tsconfig.json` 通过。
- Remotion 类型检查：`cd src/video-remotion && npx tsc -p tsconfig.json --noEmit` 通过。
- 新增 Jest：`blender-job.spec.ts`、`blender-eligibility.spec.ts`、`blender-worker.client.spec.ts`、`render-engines.spec.ts`、`lesson-video-queue.blender.spec.ts`，共 53 个用例通过。
- 低分辨率合成：`out/p1/p1-topic-640x360-bt709.mp4`，384 帧 / 12.8s / 640×360 / H.264 `yuv420p` / `color_space=bt709` / AAC，含真实 TTS 与 Blender 序列帧 + 普通二维场景混合。
- 关键帧：`out/p1/frames/frame-{0,40,89,100,119,180,249,300,340,370,383}.png`；确认标题胶囊、字幕条、Blender 末帧保持、二维场景和 outro 正常。
- `WhiteboardDemo` 仍可渲染：`out/p1/whiteboard-demo-frame-430.png`。

未验证：

- 本次没有重新启动 worker 跑完整 P1 E2E；合成验证复用 P0 `out/official/bear-slide` 的 24 帧，避免重复分钟级渲染。worker HTTP 客户端、manifest 校验、队列分支已由 mock 单测覆盖。
- 未做 1080p 正式片；未在有 GPU 的机器复测 Eevee `standard` 档位。
- 视觉 QA gate 的真实视觉模型评分未触发；仅验证代码路径与证据结构。
- 用户已明确跳过 P0 A/B 盲评与成本门槛，因此“视觉增益达标”仍是无数据的人工决策项。

P2 期间补测（2026-12-06）：

- 真实 worker 低分辨率：`e2e-low-24`（640×360，Cycles 4 samples，24 帧）成功，manifest 校验 5,715,921 B / `sequenceSha256=9b6a7704…`，elapsed 28.247s。
- 真实 worker 720p 混合成片：task 8（直接写任务表）与 task 23（真实 API enqueue，修复 action3d 白板归一化后）均成功。task 23：1280×720 / 30fps / H.264+AAC，18.1s，1.78MB，103 帧，`sequenceSha256=36f50d6d…`，Blender 单幕 elapsed 706.946s，Remotion 合成完成，`decisions` 为 scene-1=blender/plant-growth、scene-2=remotion/no-action3d。
- 成本门禁：阈值调到 1s 时 task 22 在 3s 内以 `blender_budget_exhausted` 失败并落库 `costEstimate`（1319s / $0.5276）与 failure；默认阈值下 task 23 门禁通过。
- 真实 API enqueue 暴露并修复了 `ensureTeachingWhiteboards` 丢弃 `interaction.action3d` 的问题（提交 `11222d5d`）。
- 仍未做：1080p 正式片、GPU/Eevee 实测、视觉 QA 模型评分。

版本基线切 5.3 的补测（2026-12-10）：

- 三个模板在 5.3 下两次渲染逐像素一致（`tools/compare_renders.py --all`，24/24 帧，
  `maxChannelDiff=0`），manifest 与逐帧 SHA-256 可校验。
- 版本闸门按设计生效：模板由更新版本构建时以 `TEMPLATE_TOO_NEW` exit 3 拒绝；模板缺少
  `p0_blender_version` 时以 `TEMPLATE_METADATA_INVALID` exit 3 拒绝。
- 真实 worker 以 5.3.0 启动并通过 `/v1/health`，提交 `smoke-bear-slide` 成功，产物含
  `blenderVersion=5.3.0` / `templateBlenderVersion=5.3.0`。
- 缓存键加入 `blenderVersion`（`BLENDER_PIPELINE_VERSION=blender-pipeline-v2`），
  换版本不会复用旧像素。

## 8. 偏差与待办

偏差：

- 没有新建独立 `BlenderLessonVideo` composition，而是扩展 `TopicVideo`。原因是现有旁白、字幕、转场、QA 时间轴都绑定在 `TopicVideo` 上；新建 composition 会复制一整套时间轴并增加漂移风险。代价是 `TopicVideo` 多了一个可选分支，已用 2D/Blender 混合小样覆盖。
- `whiteboard-demo.ts` 在上游 main 缺失但被 `Root.tsx` 引用，导致整个 Remotion 入口无法编译。按 `docs/integration/srt-whiteboard-animation-plan.md` 附录 B 的固定样例（`shapes-flat.png`、840 帧）重建了最小 props，并验证 `WhiteboardDemo` 可渲染。该文件属于上游缺失修复，不是 P1 功能。
- Remotion 默认输出原为 `yuvj420p/bt470bg`，与方案要求的 `yuv420p/Rec.709` 不符；已在 `remotion.config.ts` 显式设置 `setPixelFormat("yuv420p")` 与 `setColorSpace("bt709")`。

待办：

1. 在有 GPU 的机器复测 `standard`/`eevee`，用实测值替换预算估算（5.3 下 Eevee 已确认可解析出图，但无 GPU 耗时/质量数据）。
2. ~~用真实 worker 跑一次 24–48 帧低分辨率 E2E（含 TTS、manifest 校验、Remotion 合成），再跑 90 帧 720p。~~ 已完成：24 帧低分辨率与 103 帧 720p 均通过，见 §7 补测。
3. 正式 1080p 样片与人工验收；明确 CPU 下是否只开放 draft。
4. 视觉 QA gate 接入真实评分；确认 `qaGateMode` 对 Blender 任务的 block/warn 策略。
5. 增加 P2 所需的任务耗时/失败率/降级率指标与磁盘水位告警。

## 9. 复现命令

```bash
# 后端类型检查与单测
cd src/backend
npx tsc --noEmit -p tsconfig.json
npx jest --runInBand --forceExit \
  src/modules/learning/video/blender-job.spec.ts \
  src/modules/learning/video/blender-eligibility.spec.ts \
  src/modules/learning/video/blender-worker.client.spec.ts \
  src/modules/learning/video/render-engines.spec.ts \
  src/modules/learning/lesson-video-queue.blender.spec.ts

# Remotion 类型检查
cd ../video-remotion
npx tsc -p tsconfig.json --noEmit

# 低分辨率合成（需先把 P0 帧复制到 public/blender/<jobId>）
npx remotion render TopicVideo out/p1/p1-topic-640x360-bt709.mp4 \
  --scale=0.5 --props=out/p1/p1-topic-props.json \
  --codec=h264 --crf=28 --concurrency=1

# 启动 worker（示例）
cd ../../blender-renderer
npm ci && npm run build
BLENDER_WORKER_HOST=127.0.0.1 \
BLENDER_WORKER_PORT=3101 \
BLENDER_WORKER_TOKEN=change-me-16chars \
BLENDER_WORKER_ARTIFACT_ROOT=/data/shared/ai-growth-companion/src/blender-renderer/out \
BLENDER_BIN=/opt/blender/blender \
BLENDER_WORKER_SUPPORTED_VERSIONS=5.3. \
node dist/server.js
```
