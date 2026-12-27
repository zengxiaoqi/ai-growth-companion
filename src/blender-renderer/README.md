# Blender 渲染 worker

独立离线渲染链路：受限 CLI 驱动 Blender 生成无声 PNG 序列与 manifest，worker 负责
Job 校验、队列、进度、取消和产物发布。不接入生产链路，不暴露公网。

## 环境

- Blender 5.3.x（worker 启动时强制校验；`BLENDER_WORKER_SUPPORTED_VERSIONS` 可覆盖，
  默认 `5.3.`；`BLENDER_WORKER_ALLOW_ANY_BLENDER=1` 关闭校验，仅用于临时排查）
- Node.js 20+（worker）
- Python 3 + Pillow（Job 预校验与确定性比对工具）
- ffmpeg / ffprobe（预览 MP4 编码与校验）

模板必须由**不高于运行时**的 Blender 构建：模板里写有 `p0_blender_version`，渲染时
若模板版本高于运行时直接失败（`TEMPLATE_TOO_NEW`），因为新版 Blender 打开旧文件会
静默改写数据。

## 目录

```text
blender/    模板构建、动作烘焙、受限渲染 CLI、Job 校验
worker/     HTTP worker（zod schema、路径约束、进程树终止、产物校验）
templates/  五个模板的 .blend（清单见 blender/registry.json；程序化生成，受版本管理）
test/fixtures/  smoke / bench / p0 标准 Job
tools/      PNG 序列比对、预览编码
```

## 构建模板

模板完全由 Blender 原语程序化生成，无外部模型/贴图/字体。修改 `stage.py`、
`motion.py`、`anim.py` 或 `build_templates.py` 后必须重建模板并重新做确定性检查：

```bash
blender -b --factory-startup -P blender/build_templates.py -- --out-dir templates
```

模板内含 `p0_template_id`、`p0_asset_set_version`、`p0_blender_version` 自定义属性，
渲染时分别与 Job 的 `templateId`、`assetSetVersion` 和运行时版本校验。

## 单 Job 渲染

```bash
blender -b --factory-startup --disable-autoexec -noaudio \
  templates/bear-slide.blend -P blender/render_scene.py -- \
  --job test/fixtures/p0-bear-slide-standard.json --output-dir out/example

python3 blender/validate_scene.py test/fixtures/p0-bear-slide-standard.json \
  --templates-dir templates
```

输出 `frame-0001.png …`、`render.json`、`manifest.json`（逐帧大小与 SHA-256、
序列摘要、关键帧、`blenderVersion` / `templateBlenderVersion`、耗时）。
`--max-frames` 与 `--still-frames` 仅用于 QA 抽帧，不写 manifest。

## Worker

worker 只读环境变量，不接受命令行参数：

```bash
npm install && npm run build
BLENDER_WORKER_TOKEN=... \
BLENDER_WORKER_ARTIFACT_ROOT=/data/.../artifacts \
BLENDER_BIN=/opt/blender/blender \
  node dist/server.js
```

- `POST /v1/render-jobs`：提交 Job JSON，返回 `jobId`
- `GET /v1/render-jobs/:jobId`：状态、进度、manifest 或错误
- `DELETE /v1/render-jobs/:jobId`：取消（终止整个 Blender 进程树）
- `GET /v1/health`：worker 版本与 Blender 版本

鉴权为 `Authorization: Bearer <token>`（`BLENDER_WORKER_TOKEN`，至少 16 字符）；
默认监听 `127.0.0.1:3103`（`BLENDER_WORKER_HOST` / `BLENDER_WORKER_PORT`）；并发 1；
Job 路径与输出目录由 worker 生成，Job 内不允许出现任意路径。

## 确定性

同一模板 + 同一 Job 重复渲染应逐像素一致。PNG 文件字节会因写入时间戳不同而不同，
比较需解码像素：

```bash
python3 tools/compare_renders.py out/run-a out/run-b --all
```

## 产物与清理

1080p 序列约 1.5–2 MB/帧，90 帧约 150 MB。人工验收后只保留 manifest、关键帧和
预览 MP4，删除完整序列；worker 发布目录本身是原子重命名，不会读到半写入序列。
