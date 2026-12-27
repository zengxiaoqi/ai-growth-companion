# P1-A / P2-A：时间轴单一真源、声明式镜头语法与风格维度实施记录

> 状态：**已完成（2026-12-27）**
> 关联方案：`docs/video/Blender高质量3D视频生成方案.md` §14 P1-A / P2-A。
> 范围：只改时间轴/镜头派生、视觉风格规格、场景契约与缓存键；不改安全区、字幕可读性约束和 3–6 岁镜头幅度上限，不新增视频引擎。

## 1. P1-A：时间轴单一真源 + 声明式镜头语法

### 1.1 两阶段纯函数时间轴

新增 `src/backend/src/modules/learning/video/scene-timeline.ts`（`SCENE_TIMELINE_VERSION = 'scene-timeline-v1'`）：

- **plan 阶段** `planSceneTimeline(input)`：在音频拼接前计算字幕页（复用 `buildSubtitleCues`）与字幕停留方案（复用 `planSubtitleHolds`）。返回 `draft`，不写文件、不依赖 Nest。
- **finalize 阶段** `finalizeSceneTimeline(draft, input)`：拿到最终音频时长与静音拼接结果后，统一收敛：
  - 时长公式（含最小场景时长、末屏停留）；
  - 停留页、词边界位移（`holdApplied=false` 时整条退回原始时间轴并记录降级）；
  - 语义动作锚点 `actionAnchors` / `anchorStats` / `flowDrift`，未命中时不下发并记录 `action-anchors-unmatched`；
  - 拍帧窗按最终词边界重排（对不上句子时整条保留原拍窗并记录 `beat-retime-fallback`）；
  - 从最终拍派生 `cameraCues`。
- `src/backend/src/modules/learning/remotion-render.service.ts` 改为只调用这两阶段，并把 `durationFrames`、`cameraCues`、重排后的 `choreography.beats` 写回场景；不再在渲染服务里另算一套字幕/停留/拍/镜头。

### 1.2 声明式镜头语法

`src/video-remotion/src/stage/camera.ts` 增加：

- `CAMERA_AMPLITUDE_CAPS = { push: 0.12, pan: 0.06, drift: 0.012 }`：与既有 `cameraAt` 共用同一份 3–6 岁幅度上限；
- `CAMERA_GRAMMAR_VERSION = 'camera-grammar-v1'`；
- `CAMERA_MOTION_RULES`：拍动作到镜头运动的唯一映射表，当前仅 `camera-push → { move: 'push-in', base: 0.05, cap: 'push' }`；
- `deriveCameraCues(beats, { ageAmplitude })`：按规则表派生 cue，幅度 = `base × 年龄系数` 并 clamp 到 cap；`activeUntilFrame` 为下一拍开场帧（最后一拍 `Infinity`）；
- `cameraCuePushAt(cues, frame)`：逐帧推近量，行为与旧 `beatProgress` 的 `0.05 × amplitude × progress` 公式一致（含拍间空隙与连续推近）。

`src/backend/src/modules/learning/video-generation-agent.service.ts` 模板串改为 `import { cameraCuePushAt, deriveCameraCues }`，`GeneratedScene.cameraCues` 由时间轴下发，`FigureStage` / `GraphStage` 消费 cue；不再在模板里重复幅度或拍解释逻辑。

### 1.3 同步链路修复

`src/backend/scripts/sync-three-stage.cjs` 的 `SOURCES` 补入 `components/SubtitleBar.tsx`。修复前在 HEAD 上 `npm run sync:three-stage` 因缺失该源文件退出码为 1；修复后成功写出 10 个 `stage-pure/` 文件与 `stage-template.ts`（60 files / 899.0 KB），并输出 `prop-builtin-markup.ts`、`venue-ids.ts`、`svg-item-labels.ts`。镜头语法的后端副本 `video/stage-pure/camera.ts` 由该脚本同步，不手工维护第二份。

真实出片抽帧时发现 `src/video-remotion/scripts/render-3d-lesson.cjs` 的模板还原逻辑已落后于生产模板，导致脚本生成的 `GeneratedLesson.tsx` 无法编译/运行：

- 占位符替换正则 `[A-Z_]+` 漏掉了含数字的 `STAGE_3D_MOTIONS`，且把所有占位符都替换成 `{}`（数组调用 `.includes` 时崩溃）；现按源码读取 `STAGE_3D_MOTIONS` 字面量并注入；
- 任务目录未写入生产清单中的 `character/SnailShellStudyStage.tsx`，已从 `snail-shell-study-source.ts` 补齐。

修复后用该脚本真实渲染 `slide`（0/30/89 帧）与 `dribble`（0/9/18 帧），1920×1080 PNG 均成功输出；首帧为淡入前的纯背景色，后续帧有画面内容且帧间存在像素差异（`slide-30` vs `slide-89` 平均通道差约 3.8/5.3/6.8，`dribble-9` vs `dribble-18` 约 23.2/14.2/18.0），说明模板、3D 舞台与动作在真实 Remotion 渲染链路中可运行。

### 1.4 回归测试

- `src/backend/test/unit/camera-grammar.spec.ts`（7 通过）：规则表派生、年龄系数与上限截断、接管帧、空输入、与旧推近公式逐帧一致、`cameraAt` 共用上限。
- `src/backend/test/unit/scene-timeline.spec.ts`（8 通过）：无词边界降级、停留开关、拼接失败整条退回、拍重排与镜头从重排拍派生、拍对不上整条回退、动作锚点命中/未命中降级、停留生效时锚点与拍使用位移后边界。
- 相邻 8 个 spec（含 asset-gen、scene-contract、prop-resolver、queue、visual-asset）共 **220 通过 / 0 失败**。

## 2. P2-A：儿童向风格规格与 `styleId`

### 2.1 风格规格单一真源

新增 `src/backend/src/modules/learning/video/visual-styles.ts`：

- `VISUAL_STYLE_IDS = ['flat-outline', 'crayon-story', 'paper-cut']`，默认 `flat-outline`，`VISUAL_STYLE_VERSION = 'visual-style-v1'`；
- 每个风格包含 `version`、`label`、SVG 绘制提示词（`svgIntro` / `svgStyleLine`）、文生图提示词（`imageIntro` / `imageStyleLine`）、vision 验收判定句（`visionStyleRule`）；
- 默认风格 `flat-outline` 的提示词与改造前逐字一致；
- `normalizeVisualStyleId` / `resolveVisualStyle` 做 trim/lowercase 归一化，非法值回退默认（契约层另行记录 problem）。

### 2.2 素材生成与缓存

`src/backend/src/modules/learning/asset-gen.service.ts`：

- `GeneratedIcon.styleId`、`cacheKey(subject, styleId?)`、`generateSubjectIcon(subject, { styleId })`、`loadSubjectSvg(..., { styleId })` 全链路透传风格；
- 默认风格缓存键沿用旧公式 `subject-icon:v2:${subject}`；非默认风格使用 `subject-icon:v2:${style.id}@${style.version}:${subject}`；
- SVG 提示词、文生图提示词、vision 验收提示词、manifest（`styleId` / `styleVersion`）均按风格规格生成；默认风格输出不变。

`src/backend/src/modules/learning/visual-asset.service.ts` 透传 `styleId`；未提供 `styleId` 时保持旧调用参数形状（兼容既有测试与调用方）。

`src/backend/src/modules/learning/video/prop-resolver.ts`：

- 道具表键 `propArtKey(styleId, id)`：默认/空风格为 `id`，非默认风格为 `${style}:${id}`；
- 同一课不同幕可声明不同风格，同一风格内同名道具仍只生成一份；
- `attachPropArt` 按场景 `styleId` 取对应几何。

### 2.3 场景契约与声明面

- `video/scene-contract.ts`：`SceneContract.styleId`；非法值丢弃并记录 `{ code: 'style-invalid', detail: 'styleId "x" is not one of [...]' }`；
- `video/scene-contract-prompt.ts`：契约提示词增加 `styleId` 说明（列表从 `VISUAL_STYLE_IDS` 派生），不改变布局/安全区/字幕/镜头约束；
- `agent-framework/tools/impl/generate-video-content.ts`：`StoryboardScene.styleId` 与 sanitize 白名单透传；
- `lesson-scene.ts`：`SceneVisual.styleId`，`sanitizeVisual` 保留并纳入有效性判断，`sanitizeSceneDocument` 从 `entry.styleId` 或 `entry.visual.styleId` 透传，`buildWatchTemplateHint` 透传；
- `agent/tools/generate-course-pack.ts`、`quick-video.service.ts`：schema/prompt 增加 `styleId`（可选，列表派生），未声明时输出不变。

### 2.4 队列缓存键

`src/backend/src/modules/learning/lesson-video-queue.service.ts`：

- 新增 `visualStyleCacheIds(payload)`：从 `payload.__storyboard.scenes` 与 `effectiveWatchScenes(payload)` 收集 `scene.styleId ?? scene.visual.styleId`，归一化后过滤默认/非法，排序去重并带风格版本；
- `computeCacheKey` 仅在存在非默认风格时加入 `visualStyle: { version, ids }`；未声明或仅默认风格时 seed 与旧版逐字一致（旧缓存不失效）；
- 默认/非默认风格的切换会改变缓存 key，保证素材重画而不是复用旧风格图。

### 2.5 回归测试

`src/backend/test/unit/visual-styles.spec.ts`：覆盖风格表与归一化、默认缓存键/提示词逐字兼容、非默认风格缓存键含 `id@version`、提示词与 manifest 风格字段、vision 提示词、契约合法/非法 `styleId`、同道具跨风格分开生成与按幕 attach、队列缓存维度只收非默认风格并随切换失效。

## 3. 验证结果

| 命令 | 结果 |
| --- | --- |
| `cd src/backend && npx jest --testPathPattern="visual-styles.spec.ts|camera-grammar.spec.ts|scene-timeline.spec.ts|asset-gen.service.spec.ts|lesson-video-queue.service.spec.ts|visual-asset.service.spec.ts|prop-resolver.spec.ts|scene-contract.spec.ts"` | 8 suites / 220 tests 全部通过 |
| `cd src/backend && npx tsc --noEmit -p tsconfig.json` | 通过 |
| `cd src/backend && npm run sync:three-stage` | 成功，10 个 stage-pure + stage-template.ts（60 files / 899.0 KB） |
| `cd src/backend && npm run check:lesson-template` | `stage_type_errors=0`、`syntax_errors=0`、`missing_*=none` |
| `cd src/video-remotion && npx tsc -p tsconfig.json --noEmit` | 通过 |
| `cd src/video-remotion && node scripts/render-3d-lesson.cjs slide 0 30 89` / `dribble 0 9 18` | 真实 Remotion 静帧渲染成功，输出 1920×1080 PNG；帧间像素差异确认画面在动 |

另外修正了 `test/unit/lesson-video-queue.service.spec.ts` 中 3 处陈旧断言：`retryTask` 实际会把归一化后的引擎（缺省 `'auto'`）作为第三参传给 `computeCacheKey`，旧测试仍按两参断言，已与当前实现对齐。

### 3.1 真实出片验证（隔离实例）

用独立端口 `3011` + 复制数据库启动编译后的后端，通过真实 `POST /learning/video/quick-generate` 提交 `"小熊滑滑梯"`（`renderEngine=remotion`，`force=true`），队列真实走 `dynamic-remotion` 出片：

- 日志确认 P1-A 路径生效：6/6 场景输出 `subtitleHold`（插入 34–103 帧）、`beatTiming`（拍重排）、`subtitleCues`（平均修正 0.43 s / 最大 1.52 s）与 6/6 旁白音频；随后 `dynamic-remotion` 渲染完成。
- 成片：`src/backend/storage/lesson-videos/9cb6cda1e456298ca579481f62c28512d3b889e6-b9be575c-be89-478f-ae87-81aa8c683d7b-dynamic-remotion.mp4`，24 MB，75.80 s，1920×1080 / 30 fps，H.264 + AAC 48 kHz 立体声（平均音量 -24.3 dB、峰值 -6.0 dB）；抽帧 5/15/30/45/60/70 s 均有画面内容且帧间像素差异显著（如 5 s vs 30 s 平均通道差 26.8/29.6/46.2）。
- 成片 QA 门禁未通过：`score=60, issues=33`（`qaEvidence` 中为分镜内容与图文对应问题，如标签位置、角色动作跳变、缺少重力箭头），任务最终状态 `failed`、`localVideoPath` 未落库；原始成片文件保留在上述路径。该结果不涉及时间轴派生或风格缓存键逻辑。

## 4. 边界与未覆盖项

- P1-A 只收敛了场景内时间轴（字幕/停留/锚点/拍/镜头 cue）；跨幕总时长与成片级声音栈不在本次范围。
- P2-A 风格只影响素材生成提示词、素材缓存键、契约字段与课程缓存键；安全区、字幕排版、镜头幅度、渲染模板布局均未因风格变化。
- 未对真实课程做风格切换的成片 A/B（属于后续验收/人工判断）；未改动默认风格下的既有输出与缓存键。
