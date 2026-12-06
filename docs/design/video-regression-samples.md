# 真实出片回归样片库

> 状态：已实施（2026-12-06）。覆盖语言、数学、科学、社会、艺术五类 seeder 课程；
> Blender 混合场景样片作为 optional 项单独保留。验证命令与最近一次结果见下文。

关联方案：`docs/video/Blender高质量3D视频生成方案.md` §14 P2 第 5 项。

## 1. 目的

- 用固定样片验证“课程内容 → 分镜 → TTS → Remotion 合成 → MP4”整条真实链路，而不是只跑单测或 mock。
- 对回归结果做可重复的机器校验：任务完成、实际引擎、下载成功、H.264/AAC、720p/30fps、时长与文件大小。
- 为新模板、混合场景和引擎改动提供跨领域回归基线；Blender 样片单独标记，避免默认回归依赖分钟级 3D 渲染。

## 2. 样片清单

清单文件：`src/backend/test/fixtures/video-regression/samples.json`。

| id | contentId | 领域 | 课程 | 引擎 | 时长区间 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| `language-colors` | 1 | 语言 | 颜色宝宝 | auto | 70–110s | seeder 第 1 课，8 个 watch 场景 |
| `math-counting` | 2 | 数学 | 数数1-5 | auto | 60–95s | seeder 第 2 课，8 个 watch 场景 |
| `science-water` | 12 | 科学 | 水的世界 | auto | 45–80s | seeder 第 12 课，6 个 watch 场景 |
| `social-emotions` | 16 | 社会 | 开心与难过 | auto | 40–75s | seeder 第 16 课 |
| `art-rhythm` | 14 | 艺术 | 节奏游戏 | auto | 30–60s | seeder 第 14 课 |
| `science-plant-blender` | 51 | 科学 | 植物生长 | blender-3d | 15–30s | optional；混合 Blender+Remotion，需 worker 与 content 51 fixture |

`auto` 会按 `dynamic-remotion → remotion` 的既有顺序选路，回归只要求最终落在 `remotion` 或 `dynamic-remotion`，不把正常选路差异当失败。

## 3. 运行方式

前提：

1. 后端已启动并连到 E2E 数据库（seeder 已写入 content 1–46）。
2. Remotion 渲染依赖可用（ffmpeg、Chromium/Node）。
3. 运行 Blender optional 样片时，另需启动 Blender worker，并确保 content 51 已由 E2E fixture 写入。

```bash
cd src/backend
npm run build
E2E_PASSWORD=password123 node scripts/video-regression.cjs
# 或
E2E_PASSWORD=password123 npm run test:video-regression -- --samples math-counting,science-water
```

常用参数：

```text
--base-url <url>       默认 http://127.0.0.1:3999
--samples <a,b>        只跑指定样片
--include-optional     追加 Blender 样片
--no-force             允许复用已有缓存任务（默认每次强制重跑）
--skip-ffprobe         跳过编码/分辨率校验（仅紧急排查用）
--list                 只打印清单
```

运行报告默认写到 `src/backend/storage/video-regression/report.json`（已在 `.gitignore` 的 `storage/` 下，不入库）。

每项校验：

- 入队响应有 `taskId`，轮询到 `completed`；
- 状态接口返回的 `actualEngine` 在期望列表内；
- 通过 `GET /learning/lessons/:id/teaching-video` 真实下载 MP4；
- 文件大小达到下限；
- ffprobe：H.264、1280×720、30fps、AAC 48kHz 双声道；
- 成片时长落在样片区间；
- 记录 SHA-256、耗时和任务 id，便于对比。

## 4. 最近一次结果

2026-12-06 12:30–12:41 全量运行（`auto` 5 项 + optional 跳过）：

| 样片 | taskId | 实际引擎 | 时长 | 大小 | 任务耗时 | SHA-256（前 16 位） |
| --- | --- | --- | --- | --- | --- | --- |
| language-colors | 16 | remotion | 87.834s | 9,014,119 B | 170s | `f39f772a859e519b` |
| math-counting | 17 | remotion | 76.967s | 7,449,149 B | 150s | `91eb7f27f27d15f6` |
| science-water | 18 | remotion | 60.434s | 4,630,842 B | 115s | `da160c21a4639ee6` |
| social-emotions | 19 | remotion | 57.667s | 5,494,911 B | 110s | `c12b8e0a61d2bdb6` |
| art-rhythm | 20 | remotion | 44.300s | 5,729,828 B | 90s | `85f2c226d8812f01` |

结果：`passed=5 failed=0 skipped=1`。五条成片均通过 ffprobe 校验：H.264 / 1280×720 / 30fps / AAC 48kHz 双声道，时长与大小均在样片区间内。报告在 `src/backend/storage/video-regression/report.json`（未入库）。

Blender optional 样片此前已单独验证：task 8（content 51，直接写入任务表）实际引擎 `blender-3d`，成片 20.067s / 2,183,818 B，103 帧序列 `sequenceSha256=ffe6fc1065f6f1d9a5b3b916d58f8740bd82848bd7bbafc6c292e227cb4519b0`。2026-12-06 又通过真实 API enqueue 跑通 task 23（修复 action3d 白板归一化后）：18.1s / 1,782,084 B，103 帧，`sequenceSha256=36f50d6da5d4cfcbe0fd17d08e62df9ac4be07a74f50fe8df80d1a5c5f370236`，成本门禁估算 1319s / $0.5276 通过。默认回归不重复分钟级渲染。

## 5. 已知限制

- 样片来自 seeder 自带课程，contentId 与 seeder 顺序绑定；重置数据库后需确认 id 未变化。
- 当前环境未配置视觉 QA 模型，`qaPassed` 为 `null`；本回归只覆盖技术质量门禁，不替代 P2 的视觉质量门禁。
- 默认 CPU Remotion 渲染，单样片约 1–3 分钟；Blender 样片约 13 分钟，默认跳过。
- 未接入 CI：需要后端、浏览器与 GPU/CPU 渲染环境，后续可做成独立 job。
