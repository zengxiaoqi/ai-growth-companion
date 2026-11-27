# SRT 白板手绘动画集成方案

> 版本: v0.4
> 日期: 2026-11-27
> 状态: P1/P2 与 P3 第 1/3/4 项已落地；美术 draw-intro 替换未实施（当前采用 Watch 示范方案）
> 实施范围: Watch + 语言/数学/科学/美术白板模板 + Remotion 原生渲染 + 可选 Agent 人工创作
> 关联试跑: `.workbuddy/samples/whiteboard-demo/`（28 秒「形状王国」样例，已验收）
> 关联 Skill: `skills/srt-whiteboard-animation/`（MIT，已提交 `9a565b7`）

---

## 1. 目标与结论

把 `srt-whiteboard-animation` 的「字幕叙事分区 + 连续笔迹落墨」能力引入灵犀伴学，用来**增加课程内容的表现维度**：现有 Watch 步骤主要靠 `word-reveal` / `story-scene` 做静态图文揭示，缺少「一个概念/动作如何一步步形成」的过程演示。白板手绘擅长把叙事拆成有序事件，让孩子跟着笔尖看形状、变化、关系和步骤，适合 3-6 岁认知特点。

**一句话结论：插在课程第 1 步 Watch（看/观察）最合适；美术课的 draw-intro 是明确次选；不要放进 practice / roleplay / experiment。**

产品化路径建议：**目标态做成 Remotion 原生模板**（无 Python 依赖、可自动出片、复用现有 TTS 时间轴）；**当前已装的 Skill 作为离线创作/效果验证工具**，不进后端运行时。

### 1.1 可行性与收益评估

| 维度 | 结论 | 依据 |
|---|---|---|
| 技术可行性 | 高 | Watch 已有显式模板透传、TTS WordBoundary、逐字字幕、Remotion 渲染、缓存和播放链路；本次未新增生产运行时 |
| 实现成本 | 中 | 主要工作在源图契约校验、分区时间编排、Remotion 组件和回归测试；不需要改课程四步结构 |
| 内容成本 | 中 | 每幕仍需一张无文字完整彩图和 1–8 个叙事分区；当前不自动做主体分割 |
| 收益 | 中高 | 适合「形状、动作、变化、关系、步骤」类镜头，能把静态结论变成可跟随的形成过程；对识字、练习、实验无增益 |
| 主要边界 | 明确 | 只接入 Watch；只提供语言白板模板；Python Skill 仍仅用于离线创作；React Web 暂无白板实时 fallback |

因此按 P1/P2 落地是合理的：先用一个模板验证真实课程链路，再决定是否为数学、科学、美术扩展，不建议一开始就引入 Agent/Python 生产运行时。

---

## 2. 它在课程的哪一步加入

课程固定四步由 `assembleLesson` 组装（`src/backend/src/modules/learning/lesson-content.service.ts:1334-1372`）：

| 步骤 | id | 领域决定 | 是否接入白板动画 | 说明 |
|---|---|---|---|---|
| 1. 看 | `watch` | 固定，`module.type = video` | **✅ 首选** | 原生消费 `visualStory.scenes`，已有 `narration` / `durationSec` / `animationTemplate` |
| 2. 读 | `read` | 固定，`module.type = reading` | ❌ | 文字/描红，白板源图禁止出现文字 |
| 3. 写/画/做/演 | 由 `getDomainStepPlan` 决定 | language·math→写，art→画，science→做，social→演 | **⚠️ 次选：仅 art 的 draw-intro** | 其余步骤是互动，不是观看 |
| 4. 练 | `practice` | 固定，`module.type = game` | ❌ | 需要真实交互，视频无法替代 |

### 2.1 为什么是 Watch

1. Watch 步骤直接由 `resolveWatchScene` 消费 `visualStory` + `videoLesson`（`lesson-content.service.ts:1321,1640-1656`），`deriveWatchSceneDocument` 逐字段读取 `narration`、`onScreenText`、`durationSec`、`animationTemplate`（`lesson-scene.ts:806-869`），白板动画所需输入已存在。
2. 模板选择保留了「显式 `animationTemplate` 优先」的钩子（`lesson-scene.ts:580-589`），新增模板 ID 即可切入，不必新增步骤或改数据结构。
3. Watch 已有 TTS + 逐字字幕时间轴（`subtitle-timing.ts:122-220`），可直接充当白板区的 `startMs` / `durationMs` 来源。

### 2.2 哪些镜头适合换成白板

按 `narrativeRole` 筛选，不按位置硬套：

| 镜头语义 | 例子 | 建议模板 |
|---|---|---|
| 场景铺垫 / 关键物体 | 「住着三个好朋友」 | `language.whiteboard-story` |
| 动作或变化 | 「圆形宝宝滚来滚去」 | `language.whiteboard-story` |
| 关系 / 数量 / 图形 | 形状、数数、昼夜、水的循环 | `math.whiteboard-explain` / `science.whiteboard-process`（P3） |
| 绘画示范引入 | 美术课 `draw-intro`（`lesson-scene.ts:1222-1231`） | `art.whiteboard-demo`（P3） |
| 字词识读、描红 | 识字、笔画 | 保持 `language.word-reveal` / `language.character-stroke` |
| 互动练习、角色扮演、实验操作 | practice / roleplay / experiment | 保持原样 |

**内容侧规则**：课程 JSON 只有在 `scene.animationTemplate` 显式写白板模板时才走白板；未写的镜头继续走现有启发式推断。这样是「丰富」而不是「替换」，也不会让所有课突然变成同一种画风。

---

## 3. 数据流与架构

```mermaid
flowchart LR
  A[visualStory.scenes<br/>narration / durationSec / onScreenText] --> B[显式 animationTemplate<br/>whiteboard-story]
  B --> C[Edge TTS 合成 + WordBoundary]
  C --> D[buildSubtitleCues<br/>subtitlePages / wordBoundaries]
  D --> E[白板分区编排<br/>sequence / startMs / region / protectedRegions]
  E --> F{渲染路径}
  F -->|P1 目标态| G[Remotion 内置模板<br/>whiteboard-story]
  F -->|P0 离线验证| H[Skill render_stream_whiteboard.py]
  G --> I[storage/lesson-videos/&lt;cacheKey&gt;.mp4]
  H --> J[离线素材 → public/uploads/videos/]
  I --> K[GET teaching-video → 前端 video 播放]
```

### 3.1 时间轴必须单一来源

这是最容易出错的地方。Skill 的 SRT 和项目已有的 `subtitlePages` 是两套时间源，**同一幕不能混用**。

- 项目已有链路：`voice.service.ts:83-145` 取 Edge TTS WordBoundary → `subtitle-timing.ts:122-220` 产出逐字 `subtitlePages` → `remotion-render.service.ts:1845-1859` 注入 `scene.subtitlePages`。覆盖率 <60% 时整条回退「按字数估算」，不做部分下发。
- 接入方案：**白板区的帧时间从 `subtitlePages` 派生**（一屏字幕对应一个绘制区域），不落 SRT 文件。若整条字幕时间轴不可用，则按「所有区域都有 authored `startMs/durationMs` → 按区域字幕字数加权估算」回退，同一幕始终只使用一种时间源。
- 区域串行间隔约 120ms（30fps 下 4 帧）；约 62% 时间落墨，其余时间添彩；末尾至少保留 0.5 秒完整画面凝视。
- 若必须吃外部 SRT（例如老师手写旁白），新增 `buildSrtFromSubtitleCues()` 适配函数，把 `subtitlePages` 合成标准 SRT 再交给 Skill；此时 `sceneDurationMs = endMs - startMs`（试跑实测：字幕尾 28.5s、首 0.5s，脚本给出 28000ms）。
- Skill 建议 25–35 秒/幕是创作建议，不是硬约束。项目镜头常见 8–12 秒（`durationSec` 安全范围 3–120，`lesson-scene.ts:831`）：短镜头做 1–2 个区域，或把相邻短镜头合并成一幕 ≤30 秒。

### 3.2 白板分区数据契约

生产链路直接在 `animationParams` 下放白板配置，不额外套 `whiteboard` 对象；规范化后的 Watch 则放在 `scene.visual.templateParams`。两种入口都会进入同一校验器：

```json
{
  "scene": "形状朋友们",
  "narration": "圆形宝宝滚来滚去，我是圆形，像球一样。",
  "durationSec": 11,
  "animationTemplate": "language.whiteboard-story",
  "animationParams": {
    "sourceImage": "assets/lesson/whiteboard/shapes-flat.png",
    "paper": "#F6F1E3",
    "inkPath": "grid",
    "colorFill": "contour-wipe",
    "canvas": { "width": 1536, "height": 864 },
    "regions": [
      {
        "id": "circle",
        "label": "圆形宝宝",
        "sequence": 1,
        "narrativeRole": "关键物体",
        "subtitle": "圆形宝宝滚来滚去，我是圆形，像球一样。",
        "region": { "x": 220, "y": 250, "width": 280, "height": 210 },
        "startMs": 5000,
        "durationMs": 6500,
        "protectedRegions": [],
        "reveal": { "direction": "left_to_right", "maskPaddingPx": 20 }
      }
    ]
  }
}
```

约束：
- `sequence` 从 1 连续，按字幕叙事顺序，不按从左到右/从上到下；最多 8 个区域。
- `region` 用原图整数像素，原点左上；`canvas` 必须等于源图像素尺寸。
- `sourceImage` 只接受 Remotion `public/` 或后端 `public/uploads/` 下的 PNG/JPEG；拒绝远程 URL、绝对路径和目录穿越，最大 16MB。渲染前会校验真实尺寸并复制为临时资产，结束后清理；服务启动时也会清理历史遗留的运行时副本，但不会删除 authored/demo 图片。
- 重叠主体在先画区域的 `protectedRegions` 里标出，避免后续内容提前露线；后续区域本身也会被遮挡。
- 同一幕区域**时间串行**，下一区域从上一区域结束约 120ms 后开始。
- 全部画完后凝视至少 0.5 秒完整画面。
- 原生 Remotion 只支持 `inkPath: grid`；`skeleton` 仍属于离线 Skill。`colorFill` 支持 `contour-wipe` 和 `brush`。
- 源图禁止任何文字/数字/标签；要显示的词句继续用现有字幕层叠加。

---

## 4. 两条接入路径

### 路径 A：离线 Skill 生产素材（已验证，立即可用）

把白板 MP4 作为预处理素材生成好，放到 `public/uploads/videos/`，课程内容通过 URL 引用。

- 优点：零后端改动；可人工审片；适合示范课、公开课、少量精品课。
- 缺点：不能随课程 JSON 自动生成；7 个确认关卡；服务器不装 Python 环境。
- 适用：P0 效果验证、美术/古诗等精制作场景。

### 路径 B：Remotion 原生模板（已落地，推荐目标态）

把「分区揭示 + ink→color」实现成 `ANIMATION_TEMPLATES` 里的内置模板，走现有 `remotion-render.service.ts` 渲染。

- 优点：复用 TTS 时间轴、引擎回退链、缓存、审批和前端播放器；无 Python 依赖；可批量自动出片。
- 已实现：语言、数学、科学、美术白板模板；Watch 显式字段透传、源图校验与临时复制、WordBoundary 字幕对齐、区域串行编排、未来区域遮挡、逐字字幕、完整画面凝视、白板专用缓存版本。
- 已加固：白板检测只检查有效 Watch 场景，避免旧 `visualStory.__storyboard` 元数据误判；SVG mask/filter ID 按组件实例隔离，避免转场重叠时跨场景串用；同一字幕页可拆分给多个连续区域；启动清理崩溃残留的运行时图片副本。
- 已修复：Edge TTS V2 补丁改为拦截库实际调用的 protocol 函数，并同步旧端点、`Sec-MS-GEC` 版本与 Chromium 143 UA；真实中文合成恢复 WordBoundary，不再依赖无词边界的 HTTP 兜底。
- 未实现：自动主体分割、React Web 白板实时渲染 fallback。
- 适用：P1/P2 主线与 P3 领域扩展。

### 路径 C：把 Skill 接入后端 Agent 框架（可选，已接入创作侧）

`skill-registry` 从 `SKILL.md` frontmatter 加载 `id`、`triggers`、`variables`、`requiredTools`、`ageGroups` 与 `chainTo`。Skill 已移至项目根目录 `skills/srt-whiteboard-animation/`，通过现有 `SKILLS_DIR=../../skills` 发现，不再依赖 `.workbuddy`；SRT Skill 已补齐这些元数据。

`renderWhiteboardVideo` 工具已注册并加入 `course-designer` 的 `allowedTools` / `allowedSkills`，但默认关闭，必须同时满足：

1. 创作机显式配置 `SRT_WHITEBOARD_AGENT_ENABLED=true`、`SRT_WHITEBOARD_WORK_DIR`，并按需配置 Skill/Python 路径。
2. 用户已明确确认最终标注与时序，模型传入 `confirmed: true`；Skill 自身仍保留七道人工确认关卡。
3. 源图与标注位于工作目录内，通过 `realpath` 约束；输出目录也校验不可越界。源图限 PNG/JPEG 16MB，标注限 JSON 1MB，并校验画布、1–8 个区域、连续序号、整数坐标和有效时间窗。
4. 仅调用固定 Python 脚本，`shell: false`，5 分钟超时；输出文件名受限，拒绝覆盖已有 MP4。

该能力仅服务人工精品课创作，不进入自动出课主链路；生产课程继续走无 Python 的 Remotion 原生模板。

---

## 5. 落地计划

### P0 — 效果验证（已完成）

- 安装 Skill 到 `skills/srt-whiteboard-animation/`，建好隔离 `.venv`。
- 用「形状王国」旁白产出 28 秒 SRT + 线稿 + 三区域标注 + 成片，关键帧验收通过。
- 产物路径见附录 A。

### P1 — 模板入口与 Watch 分支（已完成）

1. 在 `ANIMATION_TEMPLATES` 增加 `language.whiteboard-story`，`engine=remotion`；`KNOWN_TEMPLATE_IDS` 自动纳入白名单，课程包校验无需另改。
2. 确认显式模板透传链路已存在：`scene.animationTemplate` / `scene.animationParams` 会进入规范化 Watch 的 `scene.visual.templateId` / `templateParams`；渲染服务同时兼容规范化字段和顶层字段。
3. 在标准 `TopicVideo` 链路增加白板分支：带时间戳 TTS → `subtitlePages` → 区域帧时间 → 源图校验/复制 → resolved `whiteboard` props。配置无效、缺图或尺寸不符时回退标准 slide，并记录 warning。
4. Remotion 实现连续蛇形落墨、笔尖跟随、墨线后添彩、未来区域与 `protectedRegions` 遮挡、`maskPaddingPx`、逐字字幕和完整原图末帧。
5. 保持 `steps[].id`、`module.type`、`type`、`version` 不变。dynamic/agent 的 `GeneratedLesson` 不是白板目标链路。

### P2 — 引擎与缓存（已完成）

1. 白板在 `auto` / `remotion` 模式下优先原生 `remotion`；显式 `agent-remotion`、`dsh`、`hyperframes` 仍尊重调用方。
2. 缓存 key 原本已包含完整 payload，因此模板 ID 和 regions 变化天然会失效；白板额外混入 `whiteboard-v1` renderer 版本和源图字节 SHA-1，源图同路径换图也会重新出片；非白板视频不受影响。
3. 学生端播放仍受 `approvalStatus === 'approved'` 限制；自动生成需配置 `autoApprove`，或走家长确认，本次未改变审批策略。
4. 「整课模板参数相同则重派生」逻辑对显式白板模板豁免，避免多幕复用同一白板配置时被启发式覆盖。

### P3 — 丰富度扩展（第 1/3/4 项已完成）

1. **已完成：按领域拆模板。** `math.whiteboard-explain`、`science.whiteboard-process`、`art.whiteboard-demo` 已注册到 `ANIMATION_TEMPLATES`、`KNOWN_TEMPLATE_IDS` 和 Remotion `AnimationTemplateId` / Router。数学与科学通过 `ensureTeachingWhiteboards` 注入确定性过程参数并对齐 `visualStory` / `videoLesson.shots` / `watchScene`；美术通过 `ensureArtWhiteboardDemo` 在 Watch 中插入静态说明与分步绘画示范。另提供 `science.concept-card` 与 `art.explanation-card` 作为静态知识卡。美术固定配方使用规范阶段标签；三类模板按语义色槽独立回退并校验十六进制颜色；减法自动约束为非负结果，显式算式优先于形状关键词。对应渲染缓存版本已升级为 `teaching-whiteboard-v10`、`art-whiteboard-v7`。
2. **未实施：直接替换 `draw-intro`。** 当前美术方案作用于 Watch，不修改 `deriveDrawingSceneDocument` 的静态 `draw-intro`，也不改变后续 `free_draw`。若后续要求绘画步骤内嵌示范，再单独实现，避免把 Watch 出片与互动绘画两种职责混在一起。
3. **已完成：离线阈值可调。** 两个 Skill 脚本均暴露 `--match-bg-threshold 0-765`，默认仍为 28；`0` 关闭背景替换。渲染入口增加标注画布与源图实际尺寸一致性检查。
4. **已完成：可选 Agent 创作接入。** 按路径 C 完成 Skill 元数据、仓库内发现、工具注册、课程设计师白名单、显式开关与人工确认门禁；实现与边界见路径 C。

---

## 6. 关键坑与风险

| 编号 | 风险 | 证据 | 规避 |
|---|---|---|---|
| R1 | 背景纹理导致结尾帧斑驳 | 原 Skill 的 `match_bg_threshold=28` 写死且未暴露 CLI | 两个离线入口已支持 `--match-bg-threshold 0-765`；默认 28，纹理重时提高，`0` 保留原背景。真实 320×180 样例中，0 保留灰白底、28 替换暖米黄底 |
| R2 | 双字幕时间源 | `subtitlePages` 有覆盖率回退机制（`subtitle-timing.ts:187`） | 同一幕只用一种口径；优先 WordBoundary 派生，回退时整条回退 |
| R3 | agent 自写 TSX 被丢弃 | `video-generation-agent.service.ts:259-267` | 白板必须走内置模板/独立引擎 |
| R4 | 模板参数被重派生覆盖 | `remotion-render.service.ts` 的旧 pack 兜底逻辑 | 显式白板模板豁免重派生；多幕可复用同一配置 |
| R5 | 生成图水印与笔杆品牌字 | 试跑发现 ImageGen 右下角水印；`drawing-hand.png` 笔杆有作者标识 | 出图后裁补右下角；纯净画面用 `--bare-tip` |
| R6 | 步骤结构被改导致前端异常 | `lesson-content.service.ts:1002` | 只加模板与渲染分支，不改步骤 ID / 模块类型 / 版本号 |
| R7 | 白板图禁止文字 vs 识字课需求 | Skill 视觉规范 | 源图无字，词句用现有字幕层叠加；识字镜头继续用 `word-reveal` |
| R8 | Python 依赖进生产环境 | Skill 自建 `.venv` | 目标态走 Remotion，Skill 只驻留创作侧 |
| R9 | 源图路径或尺寸不可信 | 课程 JSON 可引用静态资源 | 拒绝远程/绝对/穿越路径，限制 16MB，校验 PNG/JPEG 实际尺寸，临时复制并清理 |
| R10 | React Web 无白板实时 fallback | 前端动画 registry 只支持 `p5` / `three` | 视频不可用时保留文本 fallback；白板实时渲染只覆盖 Remotion 出片，不在本轮扩展前端 registry |
| R11 | 样例彩色信息不足 | 形状样例以黑白线稿为主 | 已用高饱和重叠双鱼复核结构、遮挡、两种添彩和完整原图恢复；新增课程仍应避免源图自带文字 |

---

## 7. 验收清单

### 7.1 本轮已验证

- [x] 首帧是干净的暖米黄纸底，没有提前露出的线条
- [x] `canvas` 与源图像素尺寸一致，所有 `region` 为画布内整数像素（契约单测 + 实际图片尺寸校验）
- [x] `sequence` / 时间窗按叙事顺序串行；未来区域保持遮挡（单测 + 关键帧）
- [x] 开场、绘制中段、结尾：未绘制模块不可见，末帧是完整原图
- [x] 每幕画完后凝视 ≥0.5 秒（时间编排单测）
- [x] 无效配置、缺图、尺寸不符会回退标准 slide，并清理临时资产
- [x] 不改动 `steps[].id` / `module.type` / `type` / `version`
- [x] 无 Python 依赖进入生产渲染链路
- [x] 后端 5 个定向测试文件共 75 项测试通过，生产构建通过，Remotion 类型检查通过
- [x] 最新 `WhiteboardDemo` 输出 H.264 1280×720 / 30fps / 840 帧 / 28.053s MP4，并复查第 430 帧确认唯一 SVG ID 下遮罩与笔尖正常
- [x] 真实「形状王国」三幕使用 Edge TTS WordBoundary 出片前置校验：字幕覆盖率 100%，逐字与区域起点最大误差均为 0ms（阈值 300ms），禁用 HTTP 无词边界兜底
- [x] 高饱和重叠双鱼样例复核：未来主体与 `protectedRegions` 提前遮挡，墨线阶段保持灰度；`contour-wipe` / `brush` 均能恢复原图高饱和颜色，末帧恢复完整原图
- [x] P3 三个领域真实 Remotion 抽帧：数学 `5 + 3 = 8` 的数量与结果、科学磁铁/铁钉/木块对比、美术花朵轮廓到彩色末帧均正常
- [x] 2026-11-27 扩展真实渲染：数学/科学各 8 种、美术 9 种配方的最终定格均正常；花朵中间阶段的规范标签与实际绘制一致；单色调色板按语义色槽回退；非法减法 `3减5` 自动显示 `3减3=0`
- [x] P3 离线真实 MP4 对比：阈值 0 与 28 均成功输出 20 帧 H.264；末帧背景均值分别为 BGR `[241,244,242]` 与 `[224,238,243]`，验证保留原背景和替换纸底两种效果
- [x] 2026-11-27 阈值端到端复验：集成/独立脚本分别生成 120/180 帧、60fps、1080×600 H.264 MP4；末帧角落 BGR 与上述阈值差异一致，越界阈值 `766`/`-1` 均以退出码 2 拒绝
- [x] 2026-11-27 Agent 工具真实执行：`render_whiteboard_video(confirmed=true, matchBgThreshold=28)` 成功生成 120 帧、60fps、1080×600 MP4
- [x] P3 Agent 工具 5 项单测：默认关闭、人工确认、路径穿越、标注校验、无 shell 参数传递与 Skill/Agent 注册
- [x] 后端生产构建与 Remotion 类型检查通过

### 7.2 上线前补验

- [x] 真实「形状王国」三幕使用 Edge TTS 出片：WordBoundary 覆盖率 100%，逐字字幕帧号与区域起点误差均为 0ms（阈值 300ms），且禁用 HTTP 无词边界兜底
- [x] 重叠主体样例复核 `protectedRegions`：先画主体完成前，重叠区与未来主体均保持遮挡
- [x] 高饱和彩图复核 `contour-wipe` / `brush`：两者均从灰度墨线进入添彩，末帧恢复完整高饱和原图
- [x] 完整「生成 → 缓存命中 → 审批 → 学生端播放」链路：二次请求复用同一 taskId；审批前学生端 403，审批后 Range 206；`Content-Range` / `Accept-Ranges` 正确，前 1024 字节与完整响应一致；H.264 1280×720 / 30fps / 22.4s MP4 全量解码通过
- [x] React Web 文本 fallback 的实际展示回归：结构化白板草稿在家长预览与儿童端均进入未知模板文本卡片；三幕文案、上一幕/下一幕、暂停/播放正常；1424×905 与 390×844 视口无横向溢出、无 canvas/video、控制台无错误
- [x] React Web 生产构建通过；21 个测试文件、147 项测试全部通过

注：本轮验证的是真实音频、词边界、字幕帧号和成片抽帧的数值/视觉一致性，未替代人工听测。2026-11-27 最终 P3 扩展回归为 11 个测试文件、179 项测试全部通过，后端生产构建、Remotion 类型检查与 `git diff --check` 均通过。此前全量回归中的语音握手与 Skill 白名单失败属于仓库既有问题，相关定义本次未修改。

---

## 8. 参考资料（关键代码位置）

| 主题 | 文件:行号 |
|---|---|
| 课程四步组装 | `src/backend/src/modules/learning/lesson-content.service.ts:1334-1372` |
| Watch 场景消费 visualStory | `src/backend/src/modules/learning/lesson-scene.ts:806-869` |
| 模板显式优先 / 启发式 | `src/backend/src/modules/learning/lesson-scene.ts:559-782` |
| 模板白名单 | `src/backend/src/animations/animation-templates.ts:99,443` |
| 白板契约 / 校验 / 时间编排 | `src/backend/src/modules/learning/whiteboard.ts` |
| 白板 TTS 与源图准备 | `src/backend/src/modules/learning/remotion-render.service.ts:1525-1665` |
| 白板缓存与引擎顺序 | `src/backend/src/modules/learning/lesson-video-queue.service.ts:2237-2361` |
| Remotion 白板场景 | `src/video-remotion/src/scenes/animated/language/WhiteboardStoryScene.tsx` |
| Remotion 类型契约 | `src/video-remotion/src/data/topic-video.ts` |
| 可视化 Demo | `src/video-remotion/src/data/whiteboard-demo.ts`、`src/video-remotion/src/compositions/WhiteboardDemo.tsx` |
| 模板校验 | `src/backend/src/modules/ai/agent/tools/generate-course-pack.ts:1089-1103` |
| 领域步骤映射 | `src/backend/src/modules/learning/domain-step-plan.ts:10-31` |
| TTS WordBoundary | `src/backend/src/modules/voice/voice.service.ts:83-145` |
| 字幕时间轴 | `src/backend/src/modules/learning/subtitle-timing.ts:122-220` |
| 渲染 props 注入 | `src/backend/src/modules/learning/remotion-render.service.ts:1806-1973` |
| 引擎回退与缓存 | `src/backend/src/modules/learning/lesson-video-queue.service.ts:885-990,1740-1760` |
| 播放与审批 | `src/backend/src/modules/learning/learning.controller.ts:572-657,599-602` |
| Skill 加载规则 | `src/backend/src/agent-framework/skills/markdown-skill-loader.ts:59-85` |
| P3 领域模板注册 | `src/backend/src/animations/animation-templates.ts:237,399,463` |
| P3 数学/科学参数与场景对齐 | `src/backend/src/modules/learning/teaching-whiteboard.ts` |
| P3 美术参数与 Watch 示范 | `src/backend/src/modules/learning/art-whiteboard-demo.ts` |
| P3 离线背景阈值 | `skills/srt-whiteboard-animation/scripts/stream_render.py:110,1712`、`render_stream_whiteboard.py:475` |
| P3 Agent 白板工具 | `src/backend/src/agent-framework/tools/impl/render-whiteboard-video.ts` |

---

## 附录 A：已验证样例

- 输入字幕：`.workbuddy/samples/whiteboard-demo/shapes.srt`
- 线稿与标注：`.workbuddy/samples/whiteboard-demo/assets/whiteboard/shapes/scene-01-shapes-flat.png`、`scene-01-shapes.annotation.json`
- 成片：`scene-01-shapes-whiteboard.mp4`（1080×600 / 60fps / 28s / 0.93MB）
- 验收拼图：`scene-01-shapes-frames.png`（0.2s / 8s / 15s / 22s / 27.9s）

复现命令：

```bash
SK=skills/srt-whiteboard-animation
SC=.workbuddy/samples/whiteboard-demo/assets/whiteboard/shapes
ENV_PY="$SK/.venv/Scripts/python.exe"

python "$SK/scripts/parse_srt.py" .workbuddy/samples/whiteboard-demo/shapes.srt --target-sec 30 --min-sec 25 --max-sec 35
"$ENV_PY" "$SK/scripts/render_stream_whiteboard.py" "$SC/scene-01-shapes-flat.png" "$SC/scene-01-shapes.annotation.json" "$SC/scene-01-shapes-whiteboard.mp4" "$SK/assets/drawing-hand.png" --ink-path grid --color-fill contour-wipe
```

---

## 附录 B：Remotion 原生 Demo

- 样例图：`src/video-remotion/public/assets/lesson/whiteboard/shapes-flat.png`（1536×864）
- 固定 props：`src/video-remotion/src/data/whiteboard-demo.ts`
- Composition：`WhiteboardDemo`（1280×720 / 30fps / 840 帧）
- 本机成片：`src/video-remotion/out/whiteboard-qa/whiteboard-demo.mp4`（H.264，28.053s，1.4MB；构建产物不入库）
- 最新复核成片：`src/video-remotion/out/whiteboard-qa/whiteboard-demo-verified.mp4`；关键帧 `frame-430-verified.png`（构建产物不入库）
- 关键帧：`src/video-remotion/out/whiteboard-qa/frame-{060,210,320,430,610,800}.png`
- 重叠/高饱和样例图：`src/video-remotion/public/assets/lesson/whiteboard/overlap-color.png`
- 上线前补验产物（本机 `out/`，不入库）：`tts-sync-report.json`、`overlap-contact-sheet.png`、`e2e-report.json`、`whiteboard-real-lesson.mp4`、`real-lesson-scene-*.png`
- React Web 文本兜底截图（本机 `out/`，不入库）：`react-whiteboard-fallback-scene{1,2,3}.png`、`react-whiteboard-fallback-mobile.png`

复现命令：

```bash
cd src/video-remotion
node node_modules/@remotion/cli/remotion-cli.js still WhiteboardDemo out/whiteboard-qa/frame-430.png --frame=430
node node_modules/@remotion/cli/remotion-cli.js render WhiteboardDemo out/whiteboard-qa/whiteboard-demo.mp4 --codec=h264
```

说明：此前本机 Remotion 存在 `@remotion/three` 4.0.261 与其余包 4.0.446 的版本不一致警告；本次已将该依赖固定为 4.0.446，普通类型检查与 3D 类型检查均通过。

---

## 附录 C：P3 验证产物（本机，不入库）

- 领域抽帧：`.workbuddy/samples/p3-whiteboard-visual/{math,science,art}.png`
- 扩展复验抽帧：`.workbuddy/samples/p3-reverify/`（全部领域配方末帧、花朵中间阶段、单色回退与非法减法）
- 离线阈值样例：`.workbuddy/samples/p3-threshold-check/{threshold-0,threshold-28}.mp4` 与 `final-{0,28}.png`；扩展复验视频与 Agent 输出位于同目录
- Agent 工具回归：`src/backend/test/unit/render-whiteboard-video.tool.spec.ts`

领域抽帧复现（在 `src/video-remotion` 下执行）：

```bash
npx remotion still TopicVideo ../../.workbuddy/samples/p3-whiteboard-visual/math.png --props=../../.workbuddy/samples/p3-whiteboard-visual/math.json --frame=270
npx remotion still TopicVideo ../../.workbuddy/samples/p3-whiteboard-visual/science.png --props=../../.workbuddy/samples/p3-whiteboard-visual/science.json --frame=270
npx remotion still TopicVideo ../../.workbuddy/samples/p3-whiteboard-visual/art.png --props=../../.workbuddy/samples/p3-whiteboard-visual/art.json --frame=270
```
