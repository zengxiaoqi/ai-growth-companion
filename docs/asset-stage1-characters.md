# 素材第一期分段 2：动物主角与交互演员

## 范围与消费链

本文件是 `asset-stage0.md` 的增量说明。阶段 0 中“场景主素材不接生成”的盘点不再适用于本分段的动物角色。背景、overlay、非动物 `vector-subject` 的解析顺序不变；不修改任何环境变量的默认值或解释方式。

- 动物主角：明确本课变体 → character 精确矢量匹配 → 本地 manifest → AssetGen 生成缓存 → 现生成（原有 SVG 优先、可选图片层及验收）→ 明确写有“素材缺失”和主体名的 SVG 占位。不再用外部近似搜索结果替代动物身份。
- 交互演员：已有本课变体 → 精确矢量 / 本地同动物素材 → 同一 AssetGen 链 → 同一显式占位。每个演员得到自己的 `assetSrc`，矢量交互舞台的 `ActorFigure` 实际使用它。程序化骨架舞台仍保留原有动作绘制方式。
- 原生 `language.story-scene`：装配层为模板的全部 `characters` 解析素材，按角色身份写入 `characterAssets`；`NativeTemplateStage` → `TeachingSlide` → `StorySceneScene.renderCharacter` → Remotion `Img`。既不是只生成不消费，也不把唯一主角图贴给不同角色。占位 data URI 不经过 `staticFile`。
- 原生模板仲裁只有在调用方承诺为角色提供图片或显式占位时，才放行内置词表外角色；未接素材解析的调用方仍沿用原有可画性约束。道具和动作能力检查不放宽。

## 整课预算

`buildDynamicSceneProps` 为每次整课装配创建独立 `LessonAssetBudget`，不在 singleton 中保存课级状态。该对象传给道具、全部幕的主角、关系图、画板及交互/模板演员，最终由 AssetGen 在启动生成前统一执行预算检查。

- **上限 6 个不同主体/风格的生成流水线**，不是每幕 6 个，也不是 6 次 HTTP 请求。单个流水线仍遵循既有的 SVG 首画 + 至多一次反馈重画，以及可选图片层与验收。
- 库命中、磁盘生成缓存命中不扣预算；预算耗尽仍可读取生成缓存。同课并发和后续相同请求共享结果，失败也保留，不重新占位重试。
- 主体按已有生成键的规范化规则及风格区分；明确动物词典同义词（如“海星”与 `starfish`）共享课级流水线。不合并外观变体、近似词或不同风格，不更改既有磁盘缓存键。
- 道具只允许 SVG。如果道具先请求且 SVG 失败，后续普通角色请求可以在同一预算名额内继续图片层，不重复画 SVG；图片产物不会交给 SVG-only 道具。
- 第 7 个未命中缓存的新主体不会发起生成；角色下发显式占位并记录 `budget-exhausted`。课程间预算相互独立。
- 分配顺序为原有道具装配在前，随后各幕并发解析。预算是上限，不保证某个主体的优先级；不同风格占不同名额。
- `ASSET_GEN=off` 等总开关语义不变。角色在生成有效时先查生成缓存；`assetPolicy=local` 只读缓存、不现生成。道具原有 local/cacheOnly 行为及图标原有 local 策略保持不变。

## 统一观测

仍只写既有 `asset-misses.jsonl`，库正常命中不记 miss。主角与演员在库 miss 后每次解析最终记录一条：

- `outcome=generated-rescued`：缓存或新生成救回，`rescued=true`。
- `outcome=placeholder-final`：显式缺图占位，`rescued=false`，附 `failureReason`。
- `reason` 继续表示库缺失归因；**不挪作生成失败原因**。
- `failureReason` 包括 `budget-exhausted`、`generation-disabled`、`generation-unavailable`、`cache-miss-local-policy`、`generation-error`、`svg-draw-or-admission-rejected: …`、`image-generation-failed`、保存/验收失败等。中止不计 miss。共享预算的图标/道具同样可记录终止原因。
- 同一流水线被多个角色/幕复用时，生成只做一次，但按解析用途分别记录；JSONL 条数不是收费次数。日志写入及归因异常仍隔离，不阻断出片。

## 验证

`src/backend/test/unit/asset-stage1-characters.spec.ts` 使用空库和模拟生成，不下载、不调用真实生成 API，覆盖：

1. 真缺库海星：完整课程装配的主角为生成 SVG，保留原生模板；执行真实 `StorySceneScene` 组件，断言 `Img` 使用生成路径，并检查装配到模板的通道。
2. 多幕同角色只生成一次，装配使用同一预算对象；主角/演员/图标/道具合计最多 6 个主体，超限主角与演员显式占位并记录原因。
3. null、异常、真实 SVG 拒绝流程均记录最终失败；失败不重复生成；占位由模板实际消费。
4. 缓存不扣预算，local 不现生成，总开关关闭不生成；词典同义词、风格、课间隔离与 SVG-only→图片续跑。
5. 不使用弱相关候选；取消不记 miss。

相关回归：

```bash
cd src/backend
npm run test -- --testPathPattern='asset-stage1-characters|asset-stage0-observability|asset-miss-attribution|visual-asset.service|asset-gen.service|prop-resolver|scene-contract|video-generation-agent.service|native-template'
npm run build
```

这是单测级生成与消费验收，不代表真实 provider 可用性或已验收真实模型绘制的海星成片。
