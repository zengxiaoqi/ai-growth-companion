# P0 实施记录：Blender 单场景样片

> 状态：已实施（2026-12-06）；P0 退出条件中的人工盲评与美术成本门槛未完成，因此未进入 P1
> 适用代码：`src/blender-renderer/`、`src/video-remotion/src/__preview3d/`
> 上游方案：`docs/video/Blender高质量3D视频生成方案.md` §14 P0

## 1. 结果摘要

P0 的六项工作均已完成，生产链路未改动：

1. 锁定 Blender 4.2.3 LTS，记录宿主机规格与无 GPU 约束。
2. 程序化生成 `bear-slide.blend`、`bear-dribble.blend` 两个模板，并提供受限 CLI 渲染脚本。
3. 输出 3.0 s 滑梯与 3.2 s 拍球的 1080p / 30 fps 无声 PNG 序列，附 manifest，并编码仅供人工查看的预览 MP4。
4. 用现有 `ThreeActionStage` 输出同动作、同机位、同时长的对照版，形成 A/B 静帧与视频材料。
5. 在 Remotion 预览工程中用 `OffthreadVideo` + 真实 Edge TTS + 定时字幕合成 3 s 成片。
6. 实测渲染耗时、内存、序列帧磁盘占用、确定性、关键帧质量，并校验 manifest 与预览编码。

未完成的是必须由人给出的决策：A/B 盲评、单模板美术成本评估，以及据此决定是否进入 P1。
P0-F（Forma 路线）在本记录时点尚未实施，已于 2026-12-27 另行完成（见 `docs/design/video-blender-p0f-forma.md`）；P1 生产接入按方案要求先通过 P0 决策门槛。

## 2. 环境与版本

| 项 | 值 |
| --- | --- |
| 宿主机 | Linux x86_64 容器，4 vCPU（Intel Xeon），7 GB RAM，30 GB 根盘 |
| GPU | 无；Cycles 走 CPU，Eevee 只能走 llvmpipe 软件渲染 |
| Blender | 4.2.3 LTS（build 2024-10-14，来自清华镜像） |
| Node / npm | 22.23.2 / 10.9.8 |
| Python | 3.12.16（Pillow 用于逐像素比对） |
| ffmpeg / ffprobe | 4.4.2-0ubuntu0.22.04.1 |
| Remotion | 4.0.261，系统 Chromium + `--gl=swangle` |
| TTS | Edge TTS `zh-CN-XiaoxiaoNeural`，与后端 teacher 默认音色一致 |

## 3. 实现

### 3.1 模板与动作

两个模板完全由 Blender 原语程序化生成，不使用外部模型、贴图、字体或采样，许可证可控：

- 角色、滑梯、球、地台、树木、云、太阳均由 cube / uv_sphere / cylinder / cone 组合。
- 坐标按 Three.js `(x, y, z) → Blender (x, -z, y)` 映射，Three 的 Z 轴旋转映射为 Blender 的
  Y 轴负角度。
- 相机直接移植 `stage-layout.ts` 的 `framingFor`：垂直 FOV 40°、`groundY=856`、标题带 121 px、
  左右安全区 72 px、`ppu` 上限与 `shot` 填充系数一致。
- 动作由 `motion.py` 按 `frame / durationFrames` 纯函数烘焙：滑梯的 `u**1.5` 位移、座位抬升、
  站起阈值，拍球的 18 帧周期与 0.62 高度均与 `action3d-registry.ts` 对齐。
- `anim.py` 逐帧写入位置/欧拉角关键帧并线性化，不启用物理、约束或随机数。
- 模板内写 `p0_template_id` 自定义属性；渲染脚本打开 `.blend` 后再次核对，防止模板与 Job 串用。

### 3.2 Job、manifest 与受限 CLI

- `scene_registry.py` 定义 schema v1、模板白名单、`draft / standard / hero` 三档（16 / 32 / 96 samples）、
  帧范围 24–240、横版偶数分辨率、30 fps、PNG 8-bit sRGB。
- `validate_job` 做严格白名单校验：未知字段、模板-动作不匹配、滑梯起终点距离、拍球周期/高度越界
  都会拒绝；损坏的向量不会让校验器崩溃。
- `render_scene.py` 是唯一渲染入口，只接受 `--job`、`--output-dir`、`--templates-dir`、`--progress`
  以及 QA 专用 `--max-frames` / `--still-frames`；不接受任意 Python、资产路径或输出路径。
- 输出 `frame-%04d.png`、`render.json`、`manifest.json`。manifest 记录逐帧字节数与 SHA-256、
  序列摘要、首/中/末关键帧、引擎、采样、种子、模板与 Job 的 SHA-256、耗时和每秒帧耗时。
- 2026-12-06 补上 manifest 中的 `jobSha256` / `templateSha256`，与 worker 发布字段一致。

### 3.3 独立 worker（P1 预研，不接生产）

`worker/` 实现方案 §11.2 的内部 API，用于验证 Job 契约和失败语义，不接入后端队列：

- `POST /v1/render-jobs`、`GET /v1/render-jobs/:jobId`、`DELETE /v1/render-jobs/:jobId`；
  Bearer token 鉴权，默认并发 1。
- Zod schema 与 Blender 侧校验互为镜像；路径只能由 worker 生成，拒绝绝对路径、`..` 与符号链接逃逸。
- Blender 子进程禁用自动执行，超时/取消会终止整个进程树；stdout/stderr 有上限。
- 先写 staging，校验 Blender manifest（重新计算每一帧 hash、连续性、帧数、分辨率）后再原子
  rename 发布；失败与取消清理 staging。
- 用 ffmpeg 编码 `preview.mp4`（libx264 / veryfast / crf18 / yuv420p / faststart），
  再用 ffprobe 校验编码、像素格式、帧数和时长后写入 manifest。
- 冒烟任务 `smoke-bear-slide-v2` 通过：24 帧 640×360、8 samples、34.4 s，manifest 校验、预览编码、
  鉴权/非法请求/取消测试均符合预期。

### 3.4 Remotion 预览合成

- `ThreeStageRaw` 去掉标题和字幕，只保留渐变天空与 `ThreeActionStage`，用于同机位 A/B。
- `BlenderLessonPreview` 以 `OffthreadVideo` 播放 Blender 预览 MP4，`Audio` 播放真实 Edge TTS，
  按 VTT 对齐的字幕时间（0.1–2.84 s）显示；时长 90 帧 / 30 fps。
- 合成工程没有修改现有 TTS 或字幕代码；它只消费既有声音产物与时间轴，生产接入留给 P1。

## 4. A/B 方法

- 动作参数与相机参数同源：滑梯 `start [0.66, 2.6, 0]`、`end [4.26, 0.3, 0]`、90 帧；
  拍球 `periodFrames 18`、`height 0.62`、`ballRestY 0.27`、96 帧。
- Three.js 侧用 `BlenderABSlide` / `BlenderABDribble` composition（1920×1080、30 fps、无叠加层），
  Blender 侧用对应标准 Job。
- A/B 材料：两条 Three.js 对照视频、两条 Blender 预览视频、按同一帧号拼合的静帧对照图。
- Blender 场景额外加入了树木、云、太阳和前景灌木，因此 A/B 同时包含“渲染质量”和“场景丰富度”
  两个变量；动作与机位保持同源。

## 5. 实测

### 5.1 渲染耗时与资源

| 任务 | 分辨率 | 引擎/采样 | 帧数 | 总耗时 | 秒/帧 | 峰值内存 | 序列大小 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| smoke-bear-slide-v2（worker） | 640×360 | Cycles / 8 | 24 | 34.4 s | 1.43 | — | 5.7 MB |
| bench-slide-1080-16 | 1920×1080 | Cycles / 16 | 1 | 17.5 s | 17.5 | — | 1.7 MB |
| bench-slide-1080-32 | 1920×1080 | Cycles / 32 | 1 | 27.4 s | 27.4 | — | 1.7 MB |
| p0-bear-slide-standard | 1920×1080 | Cycles / 32 | 90 | 2818.3 s（47.0 min） | 31.32（稳定段约 28.4） | VmHWM 2.0 GB | 162.3 MB |
| p0-bear-dribble-standard | 1920×1080 | Cycles / 32 | 96 | 2653.5 s（44.2 min） | 27.64 | VmHWM 2.0 GB | 165.7 MB |
| bench-slide-1080-eevee | 1920×1080 | Eevee Next / 32 | 1 | 57.5 s | 57.5 | 1.66 GB | 1.8 MB |

- 无 GPU，显存占用为 0；Cycles CPU 使用全部 4 线程。Blender 自报峰值内存约 333 MB，
  进程 `VmHWM` 约 2.0 GB（含 denoiser 与 PNG 编码缓冲）。
- 官方滑梯前 25 帧与 worker/Remotion 测试并行，约 39 s/帧；独占后稳定在约 28–29 s/帧，
  因此 31.3 s/帧的平均值包含前期争用，不代表稳态成本。拍球全程独占，27.6 s/帧。
- 滑梯预览 MP4：265,362 B，3.000 s，707.6 kbps，H.264 `yuv420p`，90 帧。
- 拍球预览 MP4：328,715 B，3.200 s，821.8 kbps，H.264 `yuv420p`，96 帧。
- Remotion 合成片：447,108 B，3.051 s，1.17 Mbps，H.264 `yuv420p` / bt709 + AAC 48 kHz 立体声。
- Eevee/Cycles 同帧（第 45 帧）对比：Eevee Next 57.4 s，Cycles 32 samples 约 28.5 s；本机无 GPU，
  Eevee 走 llvmpipe 软件 OpenGL，反而慢约 2 倍，且阴影更硬、环境光更平。该结果只说明无 GPU
  环境不适合 Eevee，不能外推到目标 GPU 渲染机。

### 5.2 磁盘与清理

- 1080p PNG 约 1.7–1.8 MB/帧；滑梯 90 帧 162.3 MB，拍球 96 帧 165.7 MB。
- 序列、manifest、预览 MP4 全部位于 `out/official/<template>/`；人工验收后可只保留 manifest、
  首/中/末关键帧与预览 MP4。worker 在失败/取消时自动清理 staging。

### 5.3 确定性

- 同一模板、同一 Job（640×360、24 帧、8 samples）连续渲染两次，`compare_renders.py --all`
  报告 24/24 帧逐像素一致（最大通道差 0）。
- PNG 文件字节不同，原因是写入时间戳进入 PNG 元数据；因此确定性校验必须比较解码像素，
  manifest 的逐帧 SHA-256 只能用于同一次渲染的完整性校验，不能直接比较两次渲染的文件字节。

### 5.4 关键帧质量

- 滑梯：首帧坐姿在平台，接触帧沿斜面、身体与滑梯无穿模，末帧站立在坡底。
- 拍球：球最低点与熊掌接触帧对齐，球轨迹连续，末帧回到站立持球姿态。
- 背景物体均在主体之后，没有被相机裁切或遮挡主体。
- 以上为人工查看 1080p 抽帧的结论，未做自动视觉评分或盲评。

## 6. 与 P0 退出条件对照

| 退出条件 | 状态 | 证据/说明 |
| --- | --- | --- |
| 可播放合成片，首帧、接触帧、末帧通过人工检查 | 部分完成 | 预览 MP4 与 Remotion 合成片可播放；抽帧已检查，正式盲评未做 |
| 帧数、命名、hash 可校验，清理策略可执行 | 完成 | manifest 逐帧 hash + 序列摘要；worker 失败/取消自动清理 staging；成功产物保留策略见 §5.2 |
| 同一 Job 重复渲染关键帧一致 | 完成 | 24/24 帧逐像素一致 |
| 合成链路不重写现有 TTS 与字幕逻辑 | 完成（预览级） | 只消费既有 TTS/VTT；生产级接入留 P1 |
| Eevee/Cycles 耗时与质量对比 | 完成（CPU 环境） | 同帧 1080p/32 samples：Eevee 57.4 s、Cycles 约 28.5 s；Cycles 阴影与 GI 更柔和 |
| A/B 盲评 ≥2/3 认为 Blender 明显更优 | 未完成 | 需内容、美术、家长代表各 1 人 |
| 单模板美术投入 ≤3 人日 | 未评估 | 程序化模板自建，未做外包报价或人日结算 |

## 7. 偏差与限制

1. **引擎选择**：方案默认 Eevee，但本机无 GPU，Eevee Next 在 llvmpipe 下过慢；P0 正式渲染改用
   Cycles CPU。P1 默认档位需在目标渲染机（有 GPU）上复测。
2. **ffmpeg 版本**：环境为 4.4.2，低于 P0-A 文档提到的 7；本 P0 只用 libx264 编码预览，
   不涉及 loudnorm/ebur128，未受影响。生产 worker 仍应自带新版本 ffmpeg。
3. **场景丰富度**：Blender 模板加入了 Three.js 舞台没有的树木、云和太阳，A/B 不是纯渲染器对照。
4. **TTS 来源**：预览音频用 Edge TTS CLI 生成，音色与后端默认一致，但没有走后端任务队列；
   Remotion 合成验证的是播放与字幕时间轴，不是后端 TTS 服务。
5. **仓库来源**：GitHub git 端点在本环境被阻断，仓库以 codeload tarball 解压，没有 `.git` 历史，
   `gh` 未登录；因此本轮所有改动只在工作区，未提交、未推送。
6. **worker 范围**：worker 只用于验证契约与失败语义，没有接入 `LessonVideoQueueService`，
   没有新增 `blender-3d` 引擎或 6 处同步点。

## 8. 待人工决策

- **A/B 盲评**：组织内容、美术、家长代表各至少 1 人，同动作同机位盲评；≥2/3 认为 Blender 版
  明显更优才进入 P1。
- **成本门槛**：确认单模板（建模、绑骨、材质、动作、灯光）≤3 人日；若走外包，需要报价。
- **P1 默认档位**：在目标 GPU 渲染机上复测 Eevee 与 Cycles 的耗时/质量，再定默认引擎与采样档。
- **P0-F**：本记录时点尚未开始；2026-12-27 已完成许可证审查、刚体场景清单与建模耗时对比，结论采用 F1 离线构建期路线（见 `docs/design/video-blender-p0f-forma.md`）。

## 9. 复现命令

```bash
cd /data/shared/ai-growth-companion/src/blender-renderer

# 重建模板（修改 stage/motion/build_templates 后必须执行）
/opt/blender/blender -b --factory-startup -P blender/build_templates.py -- --out-dir templates

# 校验 Job
python3 blender/validate_scene.py test/fixtures/p0-bear-slide-standard.json --templates-dir templates

# 渲染滑梯 / 拍球（3.0 s / 3.2 s，1080p，30 fps）
/opt/blender/blender -b --factory-startup --disable-autoexec -noaudio \
  templates/bear-slide.blend -P blender/render_scene.py -- \
  --job test/fixtures/p0-bear-slide-standard.json --output-dir out/official/bear-slide
/opt/blender/blender -b --factory-startup --disable-autoexec -noaudio \
  templates/bear-dribble.blend -P blender/render_scene.py -- \
  --job test/fixtures/p0-bear-dribble-standard.json --output-dir out/official/bear-dribble

# 编码预览并探测
tools/encode_preview.sh out/official/bear-slide out/official/bear-slide/preview.mp4 30

# 逐像素确定性检查
python3 tools/compare_renders.py out/determinism-a out/determinism-b --all

# Eevee 同帧对比（无 GPU，llvmpipe）
timeout 600 xvfb-run -a /opt/blender/blender -b --factory-startup --disable-autoexec -noaudio \
  templates/bear-slide.blend -P blender/render_scene.py -- \
  --job test/fixtures/bench-slide-1080-eevee.json --output-dir out/eevee-1080 --still-frames 45

# A/B 静帧对照图
python3 tools/ab_contact_sheet.py \
  --three-dir ../video-remotion/out/ab-slide-three --blender-dir out/official/bear-slide \
  --frames 0,44,89 --out out/ab-slide-sheet.png \
  --title "小熊滑滑梯 A/B" --left-label "Three.js" --right-label "Blender 4.2"
python3 tools/ab_contact_sheet.py \
  --three-dir ../video-remotion/out/ab-dribble-three --blender-dir out/official/bear-dribble \
  --frames 0,47,95 --out out/ab-dribble-sheet.png \
  --title "小熊拍球 A/B" --left-label "Three.js" --right-label "Blender 4.2"

# Remotion 合成（在 src/video-remotion 下）
cd ../video-remotion
REMOTION_ENTRY=src/__preview3d/index.ts npx remotion render BlenderLessonPreview \
  out/blender-lesson-preview.mp4 --codec=h264 --pixel-format=yuv420p --color-space=bt709 \
  --browser-executable=/usr/bin/chromium --gl=swangle --concurrency=2
```

## 10. 产物清单

| 产物 | 路径 |
| --- | --- |
| 滑梯序列 + manifest + 预览 | `src/blender-renderer/out/official/bear-slide/` |
| 拍球序列 + manifest + 预览 | `src/blender-renderer/out/official/bear-dribble/` |
| 模板 | `src/blender-renderer/templates/bear-slide.blend`、`bear-dribble.blend` |
| 受限 CLI / 动作 / 校验 | `src/blender-renderer/blender/` |
| worker | `src/blender-renderer/worker/`、`dist/` |
| A/B 对照图 | `src/blender-renderer/out/ab-slide-sheet.png`、`ab-dribble-sheet.png` |
| Eevee 对比帧 | `src/blender-renderer/out/eevee-1080/frame-0045.png` |
| A/B 视频 | `src/video-remotion/out/ab-slide.mp4`、`ab-dribble.mp4` |
| Remotion 合成片 | `src/video-remotion/out/blender-lesson-preview.mp4` |
| TTS 与字幕 | `src/video-remotion/public/blender/tts-slide.mp3`、`tts-slide.vtt` |
| 确定性报告 | `src/blender-renderer/out/determinism-report.json` |
| worker 冒烟产物 | `src/blender-renderer/out/worker-artifacts/smoke-bear-slide-v2/` |
| 本文档 | `docs/design/video-blender-p0.md` |

## 11. 后续（P1，需先过 P0 门槛）

1. 在目标 GPU 机器复测 Eevee/Cycles，锁定 P1 默认引擎与采样档。
2. 新增 `blender-3d` 引擎的 6 处同步点、资格判定、队列分支、预算与错误码。
3. 把 P0 的 worker 接入生产队列与共享产物目录，补 attemptToken 隔离与缓存失效。
4. Remotion 以序列帧或代理视频接入现有 `SlideScene`，复用现有字幕条与转场。
5. 补两模板的接触关系自动检查、黑帧/哈希门禁和视觉 QA 回归。
6. 若 P0-F 达标，再加 `.forma → GLB` 的构建期生成与 CI 校验。

## 12. 版本基线变更（2026-12-10：4.2.3 → 5.3.0）

背景：Blender 5.x 移除了 `Action.fcurves`（改为 layered action / channelbag），并把 EEVEE 引擎 id
由 `BLENDER_EEVEE_NEXT` 改为 `BLENDER_EEVEE`，P0 锁定的 4.2 脚本在 5.3 上直接崩在 `anim.py`。
仓库内没有任何已部署的 4.2 worker（`deploy.sh` / `docker-compose*.yml` / `railway.json` /
`.env.example` 均未引用），因此采用**单基线 5.3.x**，不做双版本兼容。

改动：

- `blender/anim.py`：fcurve 访问兼容两种 API；取不到 channelbag 时报错，不再静默跳过线性化
  （跳过会让关键帧退回贝塞尔插值，破坏“每帧显式关键帧”的确定性前提）。
- `blender/render_scene.py`：引擎按候选列表运行时解析（`cycles` → `CYCLES`；`eevee` 依次尝试
  `BLENDER_EEVEE_NEXT` / `BLENDER_EEVEE`，都不可用则报错，不回落 Cycles）；新增模板构建版本校验；
  manifest / `render.json` 记录 `templateBlenderVersion`。
- `blender/build_templates.py`：模板写入 `p0_blender_version`；三个模板已用 5.3.0 重建。
- `worker/server.ts`：版本闸门由“必须 4.2.”改为受支持基线集合（默认 `5.3.`，
  `BLENDER_WORKER_SUPPORTED_VERSIONS` 覆盖，`BLENDER_WORKER_ALLOW_ANY_BLENDER=1` 仍为显式豁免）。
- 后端：`BLENDER_PIPELINE_VERSION` 升为 `blender-pipeline-v2`；`blenderCacheSeed()` 增加
  `blenderVersion`（`BLENDER_WORKER_BLENDER_VERSION`，取不到记 `unset`）。

新增不变量：**模板必须由不高于运行时的 Blender 构建**。模板缺构建版本戳 →
`TEMPLATE_METADATA_INVALID`；高于运行时 → `TEMPLATE_TOO_NEW`（退出码 3）。

验证（Blender 5.3.0，CPU Cycles）：

- 确定性：`smoke-bear-slide` / `smoke-bear-dribble` / `plant-growth`（640×360、8 samples、24 帧）
  各渲染两次，`tools/compare_renders.py --all` 全部 `allEqual: true`、最大通道差 0。
- 版本闸门：模板戳改为 `9.9.0` → `TEMPLATE_TOO_NEW`（exit 3）；改造前的 4.2 模板 →
  `TEMPLATE_METADATA_INVALID`（exit 3）。
- 耗时与成本系数重测见 `docs/design/video-blender-p1.md` §6。

说明：本文档 §5 起的 4.2 实测数据（28.5 s/帧、A/B 对照等）保留为历史记录，不代表 5.3；
5.3 只要求“同版本可复现”，不要求与 4.2 像素一致。
