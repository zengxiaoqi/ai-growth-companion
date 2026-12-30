# 素材阶段 0：开关与 miss 观测

## 范围与边界

本阶段只增加观测，不改变匹配、生成、验收、缓存、预算、provider 顺序或默认开关，不新增生成入口。结论来自仓库代码与部署文件静态核查，**不代表已核实线上 `.env` 或容器状态**。

职责：`VisualAssetService` 负责场景/关系图/画板/道具解析与缺失归因；`AssetGenService` 负责原有 SVG→文生图链、活动图片入口及启动状态；`asset-miss-log.ts` 将原有 JSONL 写入操作提取为共享写入器，不引入第二套日志。归因与日志失败均不得影响返回值，取消不计 miss。

## 开关盘点（代码实际语义）

| 环境变量 | 未设置时 | 启用条件 / 注意事项 |
| --- | --- | --- |
| `ASSET_GEN` | 允许 | 只有精确小写 `off` 禁用；还要求 `LlmClientService.isConfigured`。`OFF`、`false` 不等于禁用。配置状态不是远端可达性探测。 |
| `PROP_GEN` | off | 忽略大小写等于 `on`（不 trim）；由 `sceneContractMode()` 统一解释。开启读取声明式道具，不意味着允许网络生成。 |
| `SCENE_CONTRACT_V2` | off | 同样要求 `on`，且 `PROP_GEN` 必须开启；单开会有原有启动告警。 |
| `IMAGE_GEN_API_URL` / `IMAGE_GEN_API_KEY` | 层 2 关闭 | 两者均 truthy 才算 configured，不 trim；仍受 ASSET_GEN/LLM 总开关、SVG 优先和调用方策略控制。 |
| `IMAGE_GEN_MODEL` | `gpt-image-1` | 文生图请求模型，空串也回默认。 |
| `IMAGE_GEN_SIZE` | `1024x1024` | 请求尺寸，空串也回默认。 |
| `IMAGE_GEN_TRANSPARENT` | on | 仅 `/^gpt-image/i` 模型有效；忽略大小写为 `off` 才关，不 trim。其他模型仍白底。 |
| `LLM_AUTHOR_MODEL` | 不覆盖 | SVG 绘制传入此模型覆盖；不构成独立生成开关。 |
| `LLM_VISION_MODEL` | 未配置 / 关闭 | trim 后非空启用素材视觉验收与 VisualQa 配置状态；不配置时素材走结构校验，不调用视觉模型。 |
| `LLM_VISION_PROVIDER` | `${primaryId}-vision` | 独立视觉 provider ID。 |
| `LLM_VISION_BASE_URL` / `LLM_VISION_API_KEY` | 继承主 LLM | 视觉模型若复用已注册模型 ID，不另建 provider；原有该 ID 的配置会被复用。 |
| `LLM_VISION_MAX_TOKENS` / `LLM_VISION_TEMPERATURE` | `4096` / `0.2` | provider 默认；素材验收调用显式覆盖为 8192 / 0，并非完全由这两个 env 决定。 |
| `VIDEO_QA_GATE` | block | trim + 小写；仅 off/warn 为特殊值，其余 block；队列实际评审还需 VisualQa 已配置。与素材 admission 是不同用途。 |
| `VIDEO_QA_PASS_SCORE` | 70 | 有限且 >0、≤100 才接受。 |
| `VIDEO_QA_CONCURRENCY` | 3 | 有限且 ≥1，向下取整，最大 8。 |
| `VIDEO_QA_FRAME_CONCURRENCY` | 2 | 队列抽帧并发，范围 1–4。 |
| `VIDEO_QA_REPAIR_MIN_BUDGET_MS` | 120000 | 修复所需最小剩余预算，下限 30000，上限任务 deadline。 |

主 LLM 默认 `LLM_BASE_URL=http://localhost:11434/v1`、`LLM_MODEL=qwen2.5:7b`、`LLM_API_KEY=unused`。`isConfigured` 为 pi-ai 已启用或 baseUrl/model 均非空；因此不设置真实 API key **不意味着 ASSET_GEN 自动关闭**。

启动时 `AssetGenService.onApplicationBootstrap()` 输出一行 JSON（`event=asset-switch-status`），其余字段仅 `on/off/configured`。`assetGen/imageGen/propGen/sceneContractV2/videoQa` 为有效开关状态，`imageEndpoint/imageCredential/imageModel/imageSize/llm/vision` 为配置状态，`imageTransparency` 为模型支持下的透明选项。不会输出地址、模型名或凭据；on/configured 不保证请求成功，也不代表每条解析路径都会调用该层。

## 原有解析路径（保持不变）

- 场景主素材：明确本课外观变体 → character 矢量库 → 本地 manifest → 原有外部 provider / Kenney。非动物 `vector-subject` 库 miss 直接返回 null，**不接生成**。
- 背景 / overlay：本地 manifest → 对应 kind 矢量库 → Openverse → Wikimedia → Kenney；本地策略只允许本地/矢量/Kenney。
- 关系图：教学语义专用图 / 明确变体 / 本地变体 → character/overlay 精确矢量匹配 → 既有生成链；单次共享生成预算 6。
- 画板 `subjectIcon`：明确/本地变体 → 相同精确检索与生成链；按主体去重，共享预算 6。
- 道具：本地变体 / character、overlay 矢量 → 读取并内联 SVG → 原有 `loadSubjectSvg`（svgOnly）。内置道具直接使用渲染端事实源。`allowExternalAssets=false` 时道具仍可 cacheOnly；图标链则不调用生成层或生成缓存。这是既有差异，本阶段不修正。
- 活动图片：`learning.controller.ts` → `loadActivityImage()` → 既有 `generateSubjectIcon()`；本来就不查矢量库，不应将其计为 library-missing。

## 统一 JSONL 合约

仍写入原有 `asset-misses.jsonl`，没有额外文件/服务。一次解析最终缺失或救回写一条，不对每个 provider 的 null 重复记录。正常本地/矢量命中不记；关系图按节点、画板按去重主体、道具按调用计数，不是唯一课程/用户统计。

字段：`at, category, outcome, subject, role, kind, sourceLayer, topic, rescued`；库查找保留原有 `reason, nearest, nearestAlias, overlap`。活动图片没有库查找，因此不伪造旧归因字段。

- `category=library-missing`：原 `not-in-library`；当前候选清单无足够相关项（不等于证明物理文件绝对不存在）。
- `category=match-missing`：原 `no-match`；有强相关候选但未被解析接受，也可能受尺寸、许可或 kind 约束影响，不直接证明匹配算法 bug。
- `category=degraded-candidate`：仅弱相关，不自动替换。
- `category=generation-only`：既有活动图片入口，未查询库。
- `outcome=generated-rescued`：生成层或其缓存救回；`rescued=true` 保持原含义。
- `outcome=provider-rescued`：场景素材由 Openverse/Wikimedia/Kenney 补充；`rescued=false`（不是生成救回）。
- `outcome=placeholder-final`：解析返回 null，调用方最终使用代码图、占位、emoji 或省略元素；不代表一定画首字占位。
- `role` 保留场景请求角色，图标为 `graph-node/figure-subject`，道具 `prop/builtin-prop`，活动图片 `activity-image`；`kind` 区分 character/background/overlay。
- `sourceLayer` 表示来源/终止边界：`scene-providers` 为场景链耗尽；`vector` 为图标/道具无生成结果的边界；`generated-svg/generated-image` 可包括缓存命中；道具明确 cacheOnly 为 `generated-cache-svg`；另有具体外部 provider、`builtin`、`generated`。不推测缓存是否命中，不改变生成 API 返回契约。

归因候选按 kind 限制（图标/道具同时允许 character/overlay），并加入同 kind 本地 role。它是诊断启发式，不参与解析决策。manifest 缺失、别名缺失与 provision 缺失需要结合线上目录核实，不能仅凭 category 下结论。归因/序列化/mkdir/append 失败均被隔离；日志尽力写入，无轮转/持久化保证，需运维管理。subject/topic 可能来自课程文本，应限制日志访问和留存。

## 路径与部署证据

| 数据 | 仓库运行路径 | Docker 预期路径 |
| --- | --- | --- |
| 矢量库 | `src/video-remotion/public/assets/vector/manifest.json` 及分类 SVG | `/video-remotion/public/assets/vector/` |
| 本地课程素材 | `src/video-remotion/public/assets/lesson/manifest.json` | `/video-remotion/public/assets/lesson/` |
| 生成图标缓存 | `src/video-remotion/public/.generated/assets/generated/` | `/video-remotion/public/.generated/assets/generated/` |
| 共用生成 manifest / 下载缓存 | `src/video-remotion/public/.generated/assets/asset-manifest.json` 及同目录缓存 | `/video-remotion/public/.generated/assets/` |
| miss 日志（源码/ts-jest） | `src/backend/src/storage/asset-misses.jsonl` | 不适用 |
| miss 日志（build 后） | `src/backend/storage/asset-misses.jsonl` | `/app/storage/asset-misses.jsonl` |

miss 路径保留原有 `__dirname + ../../../storage`，所以源码与 dist 启动不同，**不要只查一个目录**。VisualAssetService 通过相对目录找 sibling Remotion public；AssetGenService 通过 `remotion-paths.ts` 优先 backend 下 symlink/project，再找 sibling。

`src/backend/Dockerfile`：renderer stage `COPY src/video-remotion/ ./`，production 复制到 `/video-remotion`；只创建 `/app/data /app/public /app/storage`，没有声明 VOLUME，也没有执行 `fetch-vector-assets`。根 `.dockerignore` 排除了 `.generated`、storage，所以生成缓存不会被烘入镜像；vector 仅在构建上下文实际存在时随 COPY 带入。干净检出不能假定已有 vector manifest。

`docker-compose.instabox.yml`：仅 `backend-data:/app/data`、`./src/backend/public:/app/public` 两个 backend mount；**没有** `/video-remotion/public/assets/vector`、`/video-remotion/public/.generated`、`/app/storage` 的 volume。后两者写容器可写层时普通 restart 尚在，但容器删除/recreate/换镜像不保证保留；`/app/public` 挂载不是 Remotion public。compose 设置 `user: root`；Dockerfile 默认 `USER node`，实际权限需按运行容器核实。

`src/backend/scripts/fetch-vector-assets.js`：手动 `npm run assets:vector`（在 backend 执行）或 `node scripts/fetch-vector-assets.js [--force]`，输出 sibling renderer 的 `public/assets/vector`、manifest、CREDITS。仓库未发现 Dockerfile、compose、启动/build 脚本自动调用；它是显式 provision，不是服务启动任务。本阶段不运行下载、不修改挂载。

## 线上核实清单（不输出密钥）

- [ ] 确认实际 compose 文件、image digest、容器用户、工作目录、运行命令与 mount；不要把仓库文件当成线上事实。
- [ ] 核对实际加载的 `.env`（instabox `env_file: .env`）、进程 env 覆盖与配置版本。只记录键是否配置及开关状态，不粘贴原始 env / `docker inspect` 敏感输出。
- [ ] 查键：`ASSET_GEN`、`PROP_GEN`、`SCENE_CONTRACT_V2`；全部 `IMAGE_GEN_API_URL/API_KEY/MODEL/SIZE/TRANSPARENT`；`LLM_BASE_URL/API_KEY/MODEL/AUTHOR_MODEL`；全部 `LLM_VISION_PROVIDER/BASE_URL/API_KEY/MODEL/MAX_TOKENS/TEMPERATURE`；`VIDEO_QA_GATE/PASS_SCORE/CONCURRENCY/FRAME_CONCURRENCY/REPAIR_MIN_BUDGET_MS`。
- [ ] 对照启动 `asset-switch-status` 一行确认有效状态，特别留意 ASSET_GEN 精确 off 与 PROP_GEN on 的不同语义；不将 configured 当可达性。
- [ ] 在实际容器确认 vector manifest 非空、数量、版本/来源、别名和引用 SVG 文件存在且可读；确认 fetch 脚本最后执行时间、执行位置，是宿主机 provision、镜像预置还是人工容器内执行。
- [ ] 检查生成目录、asset-manifest 的真实路径、所有者、写权限、大小、备份/留存；确认是否另有未入库 mount，明确 recreate 后恢复方式。
- [ ] 检查 `/app/storage/asset-misses.jsonl`（源码模式另查 `src/storage`）；用已存在任务或单元测试验证，不为验证而开启生成。
- [ ] 核实 vector、generated、miss 日志各自持久化挂载，至少评估滚动升级/recreate 的丢失风险；本阶段不擅自新增 volume。
- [ ] 聚合时同时按 category、outcome、role、sourceLayer，区分库不足、匹配约束、生成/缓存救回及最终降级；设置权限、轮转和保留期限。

## 验证

backend：`npm run test -- --testPathPattern='asset-stage0-observability|asset-miss-attribution|visual-asset.service|asset-gen.service|prop-resolver|scene-contract'`，以及 `npm run build`。测试使用 mock，不下载素材、不调用真实生成 API。新增用例覆盖分类映射、所有主要用途、缓存道具救回、画板去重、归因/写盘异常隔离、取消与启动日志脱敏。
