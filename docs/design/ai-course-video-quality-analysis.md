# AI 课程生成与高质量视频：现状分析与优化方案

> 日期：2026-11-28
> 依据：对后端生成链路与 `src/video-remotion` 的代码阅读；未实际跑出片、未看成片。

## 结论

现有架构能做出合格的"讲解型教学动画"，如数数、笔顺、水循环这类白板或示意动画；做不出高质量的"故事型动画"。

瓶颈不在渲染引擎，在两处：

- 素材层：画面靠代码画出来，素材又极少。
- 分镜到画面的映射：模板按主题写死，画面没法跟着旁白走。

Remotion 路线本身可以保留。

---

## 一、课程生成现状

### 1.1 链路

| 链路 | 入口 | 方式 | 产物 |
| --- | --- | --- | --- |
| A 四步课（主链路） | `POST /api/learning/lessons/generate` → `LessonContentService.startGeneration` | 异步（fire-and-forget + 状态轮询） | `structured_lesson`（存 Content） |
| B 课程包（旧链路） | `POST /api/ai/course-pack` → `AiService.generateCoursePack` | 同步 | `course_pack`（存 StudyPlanRecord） |

两条链路共用核心工具 `modules/ai/agent/tools/generate-course-pack.ts`，执行顺序为：

1. 知识卡
2. 可选联网搜索
3. LLM 生成，最多 3 次重试
4. 清洗
5. 补全媒体
6. 全部失败时用模板兜底

### 1.2 年龄与领域适配

- **年龄**：`outputModuleRequirements` 用 `isYoung` 区分卡片数量、句长、问题类型、对话轮数、实验步数、笔画数。`difficultyPromptLines` 注入难度约束。
- **领域**：`domain-step-plan.ts` 决定第 2、3 步的内容：

| 领域 | 第 2 步 | 第 3 步 |
| --- | --- | --- |
| language | 读 | 写（writing） |
| math | 读 | 写（writing） |
| science | 观察 | 做（experiment） |
| art | 赏 | 画（drawing） |
| social | 听说 | 演（roleplay） |

### 1.3 多维模块覆盖

| 维度 | 状态 | 说明 |
| --- | --- | --- |
| 看 | 已实现 | `visualStory` 和 `videoLesson` 进入视频队列渲染；旁白 TTS 只合成前 2 幕 |
| 读 / 赏 / 观察 | 已实现，但结构单一 | 所有领域共用 `modules.reading`（句子卡 + 选择题），没有绘本、古诗、名画欣赏的专用结构 |
| 说 | **基本缺失** | prompt 要求输出 `speaking` 和 `listening`，但 `lesson-assembler.ts` 组装时丢弃；只有 social 领域能通过 roleplay 体现 |
| 演 / 做 / 画 / 写 | 已实现 | 每个领域固定只出其中一种 |
| 练 | 已实现 | `GenerateActivityTool` 并行生成，失败时用确定性兜底 |

### 1.4 课程侧问题

1. **"说"缺失，四步结构写死**：做不到看、读、说、演、练的自由组合。
2. **冗余 agent 层**：`CourseGenerationAgentService` 只是让 LLM 转调一个工具。这一层多一次 LLM 调用、增加延迟，还可能改写参数。
3. **两套 schema 并存**：course_pack 和 structured_lesson，前端要分别解析；Flutter、React 两端的默认参数也不一致。
4. **质量门只警告不拦截**：LLM 评审分数低于 70、规则门禁不通过，课程照样进入 draft。
5. **没有内容安全过滤**：课程链路没有调用 `ContentSafetyService`，联网搜索结果直接注入 prompt。
6. **兜底文案泛化**：例如"写下你最喜欢的知识点"，这正是 prompt 自己禁止的写法。
7. **异步任务不可靠**：fire-and-forget，没有持久化队列，也没有并发限制。

---

## 二、视频生成现状

### 2.1 流程

1. 课程包的 4 个 scenes。
2. 分镜：优先走课程包快路径，否则走 video-generator agent，再失败用 fallback storyboard。
3. 素材：本地 manifest，然后 LLM 画 SVG，最后可选文生图。
4. 逐幕 Edge TTS。MP3 时长决定场景时长。
5. 引擎降级链：agent-remotion → dynamic-remotion → remotion → hyperframes，之后是第三方、本地兜底。
6. 渲染后做 vision QA。
7. 缓存到 `storage/lesson-videos/<cacheKey>.mp4`，TTL 72 小时，需家长审批。

关键文件：

- `modules/learning/lesson-video-queue.service.ts`：编排、队列、降级、期限。
- `modules/learning/remotion-render.service.ts`：CLI 渲染、TTS、时长估算。
- `src/video-remotion/src/scenes/animated/AnimatedSceneRouter.tsx`：23 个模板路由。
- `modules/learning/asset-gen.service.ts`：SVG 和文生图素材生成。
- `agent-framework/agents/definitions/video-generator.agent.ts`：分镜 prompt。

### 2.2 能力边界

| 项 | 现状 |
| --- | --- |
| 场景模板 | 23 个，大多绑定具体主题（water-cycle、rainbow 等）；匹配不上时回退到 `HeroLayout`（emoji 加标题） |
| 本地插画 | 约 25 个（兔、蜗牛、老虎、4 张背景等） |
| LLM SVG | ≤60 个元素，禁文字、禁滤镜，只能出简笔图标 |
| 文生图 | 需要 `IMAGE_GEN_API_URL/KEY` 才启用，**默认关闭** |
| 文生视频 | 只有通用第三方适配层，默认未启用 |
| 角色 | `Puppet2D` 2D 骨架木偶，有角色层，但缺少成套的角色资产 |
| 分辨率 | 模板路径 1280×720，agent 路径 1920×1080，两者不一致 |
| 转场 / 音乐 | 全片固定 fade + slide，linear；背景音乐默认关闭，没有音效 |
| TTS | Edge TTS，单一音色 XiaoyiNeural，语速 +12% |
| 字幕 | 只有白板模板有逐字字幕，其他场景没有词级对齐 |
| 调度 | 单 worker 串行；每个任务总期限 30 分钟；单次渲染硬超时 15 分钟 |

---

## 三、视频质量卡点（按影响排序）

1. **素材贫乏（最大卡点）**
   - 没有固定主角，也没有成套场景。
   - 主题不在现有素材里时，画面退化为几何图形、emoji 或首字占位。
   - 代码注释中有"旁白讲蜗牛、画面只有小兔""苹果和桌子一样高"等记录。
2. **模板按主题划分，无法扩展**
   - "一个主题一个模板"永远覆盖不全。
   - LLM 只能从固定列表里挑模板再填参数，画面跟不上旁白内容。
3. **管线复杂度远高于质量收益**
   - agent-remotion 让 LLM 现写 TSX，再走"截图 → vision QA → 补丁"循环，慢且结果不可控。
   - 课程包与 video agent 存在双重分镜 LLM。
   - 降级链长，最多 2 个引擎就终止；30 分钟期限里还要预留 9 分钟给最终输出。时间都消耗在重试上，而不是质量上。
4. **质量检查太晚**
   - 素材缺失、模板不匹配这类问题，渲染前就能用规则查出来。
   - 现在要等渲染完再交给 vision 判定，失败就整片作废。
5. **音画粗糙**
   - MP3 时长按首帧估算，VBR 下有偏差。
   - 多数场景没有逐字字幕。
   - TTS 失败时静默出无声片。
   - 没有背景音乐和音效，转场单一，两条路径分辨率不一致。
6. **教学设计偏薄**
   - 总共 4 幕、每幕 8–18 秒，全片约 1 分钟。
   - 分镜里没有"教学动作"这一层：展示、对比、计数、因果、提问停顿。
7. **环境脆弱**
   - Windows 上 `src/backend/video-remotion` 是失效的 symlink（检出为 48 字节文本），`remotionDir` 解析失败。
   - Chrome 需手动设置 `CHROME_PATH`。
   - 启动时会自动改写 Remotion TS。
   - 每次升级 `RENDERER_SCHEMA_VERSION` 都会让全部缓存失效。

---

## 四、优化方案

**核心思路**：LLM 只产出结构化分镜 DSL，渲染完全确定；画面质量依赖风格统一的素材资产库，而不是在线即兴生成。

### P0（1–2 周，低风险、见效快）

1. **收敛引擎**
   - 默认只走 remotion 模板确定性路径。
   - agent-remotion 降为实验开关；hyperframes 和 dsh 先下线。
   - 课程包已有合格分镜时，强制跳过 video agent。
   - 去掉 course-designer agent 中转，直接调用 `GenerateCoursePackTool`。
2. **开启文生图并锁定风格**
   - 风格靠固定的风格 prompt 和参考图锁定。
   - 使用透明背景输出（gpt-image-1 支持 `background: "transparent"`），解决"白方块贴在草地上"的问题，让道具也能用位图。
3. **音画对齐**
   - 用 ffprobe 读取真实音频时长，替代首帧估算。
   - 所有场景都使用 WordBoundary 逐字字幕。
   - TTS 失败就重试，重试仍失败则任务失败，不再静默出无声片。
   - 默认开启轻量背景音乐。
   - 统一输出 1080p。
4. **渲染前 preflight**
   - 检查项：素材全部命中、模板匹配、时长合理、旁白与画面主体一致。
   - 不通过时先补素材或换模板，而不是渲染完再判失败。
5. **修环境**：修复 Windows 下的 symlink 问题，或在启动时检测并给出明确报错。

### P1（3–6 周，决定质量上限）

1. **素材资产库（最关键投入）**
   - 2–3 个固定 IP 角色：分层 rig 接入 `Puppet2D`，具备多姿态和表情。
   - 30–50 张场景背景：家、幼儿园、森林、海边、夜空、超市等。
   - 道具：按知识卡高频名词离线批量生成，人工审核后入库。
   - 运行时先查库；没有命中再在线生成，生成结果回填入库。
2. **模板改为"教学动作"划分**：约 10 个通用模板，主体从素材库取，适用于任何主题。
   - 展示主体
   - 对比
   - 计数
   - 分类
   - 过程 / 步骤
   - 因果
   - 变化
   - 问答停顿
   - 总结回顾
3. **分镜 DSL**
   - 每幕声明 `teachingAction`、`subjects[]`、`beats[]`（与旁白句子对齐，驱动动画节奏）。
   - 用 schema 校验，不合格时打回 LLM 重写。
4. **提速**
   - 渲染 worker 独立进程，可多开。
   - 分镜完成后，TTS 与素材并行。
   - 按场景缓存渲染结果再拼接；家长修改某一幕时只重渲那一幕。

### P2（锦上添花）

1. 关键 1–2 幕用图生视频（可灵、即梦、Veo 等），以资产库角色图作首帧保证一致性；生成片段作为 Remotion `OffthreadVideo` 层，叠加字幕和旁白。异步、可选。
2. 多音色角色配音（CosyVoice、火山等），加音效库。
3. 家长评分和完播率反哺模板与素材选择。

---

## 五、专题：agent-remotion 定位与"模板死板、只有二维"

### 5.1 为什么 agent-remotion 降为实验开关

agent-remotion 的方向没有错，问题是它目前投入产出比最差，又被排在默认引擎链的第一位，失败时会拖垮整个任务。

1. **耗时最长，挤掉后备引擎的时间。**
   - `video-reliability.ts` 的预算预估：agent-remotion 15 分钟，dynamic-remotion 8 分钟，remotion 7 分钟。
   - 任务总期限 30 分钟，其中 9 分钟预留给最终输出。
   - agent-remotion 一旦失败，剩下的时间不够后备引擎跑完。可靠性文档中的任务 43 就是这样：渲染已完成，但期限先到，任务被判失败。
2. **流程长，结果不确定。**
   - `agent-remotion.service.ts` 的流程：LLM 写 `GeneratedLesson.tsx` → 契约校验 → 抽帧 → vision QA → patch → 服务端驱动修复轮 → 终检。
   - 这条路径上的失败码有 `authoring_no_valid_candidate`、`authoring_timeout_with_candidate`、`authoring_failed`、`budget_exhausted`，都不会自动重试。
   - 同样的输入每次写出的代码都不一样。为了控住这种不确定性，代码里堆了 lease、checkpoint、candidate、语法签名哈希等机制。
3. **写代码不能让画面更丰富。**
   - `AUTHOR_ASSET_POLICY = 'local'`，素材仍然只有那约 25 个本地插画。
   - prompt 要求必须使用 SceneChrome、ScienceStage 等预置组件。
   - 结果是 LLM 写 TSX 只是换一种方式摆放同一批素材，画面上限没有变化。
4. **反而丢掉已有能力。**
   - 3D 动作幕（滑梯、拍球）只有内置模板能演，agent 写的代码不知道 `action3d` 的存在。
   - 队列里为此专门写了 `shouldPreferBuiltInTemplate`，在这种情况下绕开 agent。
5. **依赖重。** 需要 32K 输出的长上下文模型加上 vision 模型，每轮都要截图和质检，token 成本高，可能失败的环节多。

**建议**：从默认首位撤下，保留开关供实验。等素材库和场景 DSL 建好后，再评估是否还需要 LLM 直接写代码。

### 5.2 模板是不是太死板、只有二维

**死板：基本属实，根源在模板的切分方式，不在"用模板"本身。**

- 23 个模板大多按主题划分（water-cycle、rainbow、plant-growth 等），参数很薄，只能换标签、数量、颜色。
- 主题匹配不上时回退到 HeroLayout（emoji 加标题）。
- 全片只有 fade 和 slide 两种转场；镜头基本不动，没有景深、推拉、跟拍。
- 打个比方：现在是在拼一张张"成品画"，而不是用"积木"去搭画面。

**只有二维：不完全是。3D 已有，但非常初级。**

- `src/video-remotion/src/three/ThreeActionStage.tsx` 基于 @remotion/three，`VIDEO_3D_STAGE` 默认开启。
- 只支持 slide（滑梯）和 dribble（拍球）两个动作，由 `hasThreeMotionCue` 用正则识别，能触发的场景很窄。
- 角色是圆柱、球加关节拼出来的，文件头注释写明"不加载模型"。它的目标是接触关系正确，不是好看。
- 结论：3D 管线已经打通，但内容资产等于零。

### 5.3 改进方向：组合式场景 DSL（灵活但可控）

在"写死的模板"和"LLM 写代码"之间取中间路线：LLM 负责编排，渲染保持确定。

**1. 模板拆成可组合的图层原语。** LLM 输出的不再是"选哪个模板"，而是一份场景描述，例如：

```json
{
  "background": "forest-day",
  "camera": { "move": "push-in", "from": 1.0, "to": 1.15 },
  "actors": [{ "id": "xiaoxiong", "pose": "point", "at": "left", "expression": "happy" }],
  "props": [{ "name": "苹果", "count": 3, "layout": "row", "reveal": "one-by-one" }],
  "teachingAction": "count",
  "beats": [
    { "sentence": 1, "do": "reveal:props[0]" },
    { "sentence": 2, "do": "actor:nod" }
  ]
}
```

- 渲染器按固定规则组装画面。同一套原语可以覆盖任何主题，同样的输入每次渲染结果一致。
- 现有的 `sceneGraph`、`beats`、`Puppet2D`、`WorldLayer` 已有雏形，需要统一成主路径。

**2. 先做 2.5D：成本最低、观感提升最大。**

- 背景拆成前景、中景、远景三层，做视差滚动。
- 镜头支持推拉、平移、跟拍，加景深虚化。
- 角色用分层素材加骨骼（Puppet2D 已有），做呼吸、眨眼、口型等待机动作。
- 这些全靠 Remotion 原生能力，不加新依赖，能让画面从"PPT 动画"变成"动画片"。

**3. 3D 走资产化，不走几何体。**

- `ThreeActionStage` 改为加载带骨骼的 GLB 角色，配一套通用动作：走、跑、指、挥手、坐、跳、拿取。
- 动作库按"动词"组织，不按"滑梯、拍球"这种具体场景组织；镜头和光照做成预设。
- 准备 2–3 个固定 IP 角色。成本主要在美术资产，可以外包或购买商用模型；渲染链路已经打通。

**4. 关键幕用 AI 图生视频补"电影感"。**

- 以资产库中的角色图作首帧，生成 3–5 秒片段，作为视频层嵌入 Remotion，字幕和旁白照常叠加。
- 只用于开场、高潮等 1–2 幕，异步生成，可选开启。

**落地顺序**：

1. 2.5D 视差与运镜，同时统一场景 DSL
2. 素材库（角色与背景）
3. 3D 资产化
4. AI 片段

前两步完成后，"死板"的问题会明显缓解。

---

## 六、课程侧配套优化

1. **步骤可组合**：把固定四步改为可组合的模块清单（看 / 读·赏 / 说 / 演 / 做·画·写 / 练），按年龄和领域给出默认组合，家长可增删。
2. **补"说"**：assembler 保留 `speaking`；前端增加跟读组件（TTS 示范 → 录音 → ASR 比对 → 鼓励反馈）。
3. **读 / 赏专用结构**：复用已有的 poetry 模块和 `GenerateBookLessonTool`，接入绘本翻页、古诗赏析、名画欣赏。
4. **质量与安全**
   - 质量门不通过时自动再生成，仍不通过则标记"需家长确认"。
   - 课程内容统一经过 `ContentSafetyService`。
5. **统一 schema**：B 链路逐步迁移到 structured_lesson；前后端默认参数统一，年龄组从孩子资料推断。
6. **职责划分**：视频只负责"看"这一步，讲清一个概念就够；读、说、练交给 App 内的互动组件，不追求用长视频承载全部教学。

---

## 七、实施进展（持续更新）

### 已完成

**P0**（commit `03ed320`）：引擎链收敛（agent-remotion 与 hyperframes 退出默认链，`VIDEO_AGENT_REMOTION=on` 才启用）、course-designer agent 默认绕过（`COURSE_DESIGNER_AGENT=on` 恢复）、gpt-image 透明背景、ffprobe 真实音频时长、所有场景取 TTS 词边界、TTS 失败不再静默出无声片（`VIDEO_TTS_ALLOW_SILENT=on` 恢复）。

**P1 第一批**：教学动作通用模板 + 2.5D 舞台 + 场景 DSL 校验。

- 9 个 `action.*` 模板：show / compare / count / classify / steps / cause-effect / change / quiz / recap。按教学动作而不是按主题划分，任何主题都能套用。
- `src/video-remotion/src/stage/`：
  - `camera.ts`：镜头（推拉、平移、漂移），幅度克制。
  - `themes.ts` + `ParallaxBackground.tsx`：7 个程序化背景主题（草地、森林、室内、海边、夜晚、教室、素色），5 层以不同速度跟随镜头，形成视差。这部分取代了"只有 4 张背景 PNG"的限制，背景不再受素材数量限制。
  - `reveal.ts`：元素出现时刻优先对齐 TTS 词边界里的句子起点，没有时间戳时均匀铺开。
  - `emoji-lexicon.ts`：LLM 漏给 emoji 时按名词兜底，查不到画首字徽章。
  - `action-params.ts`：参数契约与归一化，是渲染端与后端校验共用的唯一来源。
- 后端校验：`sync-three-stage` 把上述纯 TS 文件拷到 `video/stage-pure/`；分镜里的 `action.*` 参数先归一化，补不齐就丢弃该模板、回退旧路径，不会渲染空画面。单测断言副本与源文件一致，防止忘记同步。
- 课程包 prompt 增加了何时选用 `action.*` 的指引。
- 验收：9 个模板在 1080p（`ActionPreview` 合成）逐一抽帧目检；`TopicVideo` 的 720p 路径抽帧验证；后端全量测试通过（2 个无关的既有失败：`tool-risk`、`ai.controller`）；`check:lesson-template` 通过。

### 实测（2026-11-29，真实模型 + 真实渲染）

环境：sensenova-6.8-flash、真实 Edge TTS、本机 Chrome + Remotion、720p。原始记录在 `src/backend/storage/action-measure/`（gitignored）。

**1. 课程生成阶段的 `action.*` 选用**（7 次真实生成）

| 主题 | 场景数 | 选中 `action.*` | 结果 |
| --- | --- | --- | --- |
| 小兔子找妈妈（language #1） | 4 | 2 | 整组被内容闸门替换 |
| 彩虹是怎么形成的（science #1） | 4 | 1 | 整组被内容闸门替换 |
| 画一只小乌龟（art） | 4 | 2 | 整组被内容闸门替换 |
| 小兔子找妈妈（#2） | 4 | 3 | 保留 |
| 彩虹是怎么形成的（#2） | 4 | 2 | 保留 |
| 在幼儿园学会分享（social） | 4 | 3 | 保留 |
| 认识数字5和数数（math） | 4 | 2 | 保留 |

- 选用率 15/28 ≈ 54%：prompt 对模板选择的引导有效，`action.*` 不是被模型无视的选项。
- 参数归一化只拒绝了 1 次（不在上表：另一门数学课的课程包，`action.compare` 的 theme "balls" 不在允许列表、缺对比主体）；上表 7 次里 0 次拒绝。
- 真正的丢损失在内容闸门：`shouldUseFallbackScenes` 在 3/7 次生成里整组替换 `visualStory`，连带丢掉 5 个已选中的 `action.*`，最终 10/15 进入课程包。
- 误伤可复现：数学课的课程包 5 个场景里 4 个是 `action.*`，仅因单元覆盖检查 `units=[手指,五角星,数字,数数] missing=[数数]` 被整组替换。调 prompt 无法解决这类丢弃，需要改闸门（例如缺单元时只补该单元的幕，不整组重写）。

**2. 分镜 agent**

- `GenerateVideoContentTool` 独立为这条数学课选了 6 个场景，其中 3 个是 `action.show / action.count / action.recap`，另 3 个是 `math.whiteboard-explain / math.shape-builder / math.number-line`；自评审 82–93 分通过。
- 这 3 个 `action.*` 确实进入了 TopicVideo 成片（对应"小手数一数"、"五根胡萝卜"、"今天学到了"三幕），说明分镜 → 渲染的传递是通的。

**3. 成片（TopicVideo / remotion）**

- 产物：1280×720、30fps、117s、H.264 + AAC；TTS 9/9 段（Edge TTS TLS 握手失败后自动走 HTTP 兜底）；字幕烧录在底部（整段旁白、最多两行、深色渐变条 + 左侧色条，未做逐句高亮）；slide / fade / wipe / zoom 转场均正常。
- 节奏：9 页 117s，平均 13s/页。讲解页约 7–8s/页，补充页 10s 左右。
- 质检未通过：任务 49 score=56（18 issues），同题重跑任务 50 score=52（19 issues），`VIDEO_QA_GATE` 默认 block，两次都被拦下。
- 抽帧目检与 QA 判定一致，问题集中在 `action.*` 渲染端：
  - `action.show`（"小手数一数"）：subject emoji 为空、`emoji-lexicon` 没有"小手"词条，退化成画"小"字的圆形徽章；旁白讲手和数字 5，画面两者都没有（blocker）。
  - `math.shape-builder`（"五角星"）：templateParams 为空，渲染成圆形/三角形/正方形，画面里没有五角星（blocker）。
  - `action.recap`（"今天学到了"）：`sceneGraph` 里的手指/五角星/苹果没有进画面，只剩文字勾选条（blocker）。
  - `action.count`（"五根胡萝卜"）：计数节奏与旁白一致，但 `performance.actors` 的小兔子没有出现；字幕"五根"与画面标签"5 个"体例混用（minor）。
  - reading / writing / practice 三个补充页是纯文字 + emoji 网格：长标题在 720p 下超出右边界；reading 的 keyword 是对象时直接渲染成 `[object Object]`。
- QA 自身的覆盖缺口：`reviewRenderedVideo` 以分镜场景数（6）为循环上限，TopicVideo 实际有 9 页，最后 3 个补充页（正是标题溢出和 `[object Object]` 所在的页）从未被抽帧审查。

**4. 动态引擎（dynamic-remotion）首次实跑**

- 未出片：preflight 直接失败 `scene-4: template math.shape-builder does not match topic "认识数字5和数数"`。`TEMPLATE_TOPIC_PATTERNS` 要求模板模式同时命中分镜场景文本和主题，而 `math.shape-builder` 的模式（形状/圆形/三角形/正方形/图形）既不含"五角星"，主题本身也不含形状词。
- 结论：动态引擎的卡点在 preflight 的模式表与分镜用词的匹配上，早于渲染；分镜合理（五角星场景配 shape-builder）也可能被拦。

### 仍未验证

- 队列的长时间稳定性：重试、缓存命中、并发与断点续跑只跑了单条链路。
- 有美术资产的路径（固定 IP 角色、透明背景主体、配乐）未接入；本轮 QA blocker 里有相当一部分（手、五角星、兔子等主体缺失）只能靠资产根治，emoji 词表只能缓解。
- agent-remotion 引擎未实跑。（dynamic-remotion 已在第二轮复测中成功出片，见下节。）

### 暂缓项（以及原因）

| 项 | 原因 | 建议 |
| --- | --- | --- |
| 固定 IP 角色（分层 rig、多姿态表情） | 需要美术资产，代码无法凭空产出 | 先确定角色形象与版权来源 |
| 3D 资产化（GLB 角色 + 动作库） | 同上，且需要选型与授权 | 在 IP 角色确定后一并做 |
| 渲染 worker 独立进程、按场景缓存渲染 | 架构改动大，需要先量出实际瓶颈 | 先用真实任务的分阶段耗时数据决定 |
| TTS 并行 | 原代码注释记录过并行会耗尽 TLS 连接池 | 需要在目标网络环境实测后再放开 |
| 背景音乐 | `public/bg-music.mp3` 只有 4KB，不是真正的音乐 | 需要一份可商用配乐 |
| 1080p 统一 | 模板路径 720p，需逐个核对场景里的硬编码尺寸 | 单独做 |

### 建议的下一步

> 下面 1–4 项已在 2026-11-29 第二批修复中处理，见下一节；第 5 项仍待定。

1. 放宽 preflight 的模板-主题匹配：分镜场景文本命中即可（或补齐"五角星"等词），否则 dynamic-remotion 永远启动不了。
2. 补 `action.*` 渲染端缺口：show 无 emoji 时用完整名词或词表兜底、recap 消费 `sceneGraph`、shape-builder 接参数画实际图形。
3. 修内容闸门的整组替换：缺单元时只补缺的那一幕，别丢弃模型已选的 `action.*`。
4. QA 抽帧按实际渲染页数而不是分镜场景数，补充页也要审；补充页标题改自适应字号，keyword 对象先规整，消除 `[object Object]`。
5. 确定 IP 角色和配乐来源，再进入素材库和 3D 阶段。

### 第二批修复（2026-11-29，针对实测问题）

| 实测问题 | 处理 | 验证 |
| --- | --- | --- |
| dynamic-remotion 被 preflight 拦下（`math.shape-builder` vs "认识数字5和数数"） | 场景文本必须命中模板；主题匹配对科学类仍严格（彩虹课不能配水循环），对 `math.*` 只要求主题属于数学领域；`shape-builder` 词表补五角星等 | 新增回归用例；原"彩虹配水循环必须拦下"用例仍通过 |
| 内容闸门整组替换，丢掉已选 `action.*` | 新增 `repairSceneCoverage`：缺单元时只替换"它覆盖的单元别处也覆盖"的那一幕（优先换非 `action.*` 的），幕数不足 4、内容空泛、缺一半以上单元时仍整组回退 | 新增用例：按实测的 units=[手指,五角星,数字,数数] 缺"数数"，修复后 5 幕保留 4 幕 `action.*` |
| `action.show`"小手"退化成"小"字徽章 | 词典去掉修饰前缀（小/大/一只…）后再查，补身体部位、形状、数字键帽；单字词条只整词命中（避免"手工"→✋）；show/count 的主体无 emoji 时直接拒绝该模板 | 单测覆盖 |
| `action.recap` 没画出 sceneGraph 里的主体 | `normalizeActionParams` 接收 `subjectHints`（分镜 sceneGraph 节点标签），缺 subjects 时取词典认得的前 4 个；recap 多主体时 2 列排开、依次弹入 | 单测 + 1080p 抽帧目检 |
| 补充页长标题右溢出 | `SlideScene` 的 hero/grid/list 标题按字数缩字号并限宽换行，条目可换行 | 720p 抽帧目检（长标题 + 8 个条目） |
| keyword 是对象时显示 `[object Object]` | `remotion-render.service` 的 `toText` 对对象取 text/word/keyword/label/question 等字段，取不到用兜底值 | 相关单测通过 |
| QA 只审分镜场景数，漏审补充页 | `reviewRenderedVideo` 在时间轴页数多于分镜时，把多出的页按其旁白/标题补成审查对象；`RENDERED_QA_VERSION` 2→3，使旧结论失效 | 相关单测通过 |

未处理：`math.shape-builder` 参数为空时画成圆/三角/方形。这是该模板自身的参数推导问题，与 `action.*` 无关，留作下一步。

另外两个与本批修复无关、但在验证中发现的问题（均已在 2026-11-29 提交修复）：

- 已提交的 `remotion-render.service.ts`（来自 `ee56bb3`）调用 `textToSpeechWithTiming` 时传了 4 个参数，只有工作区里尚未提交的 `voice.service.ts` 支持第 4 个参数。干净检出时后端编译不过，需要尽快提交或回退这两个 voice 文件。（已提交 voice 改动，`tsc --noEmit` 通过。）
- `test/smoke.spec.ts` 在 Windows 上稳定失败于 `afterAll` 删除临时数据库（EBUSY，文件仍被占用），2 个用例本身通过。在干净的 HEAD 上同样复现，与本批改动无关。（已改为 `rmSync` 重试并容忍 EBUSY/EPERM，`npm run test:smoke` 2/2 通过。）

### 复测（2026-11-29 第二轮，真实 LLM + 真实渲染）

环境：sensenova-6.8-flash、真实 Edge TTS、本机 Remotion 720p，代码为 `89dbcb9` 之后的 HEAD。用一节新生成的社交课「在幼儿园学会分享」（content 85，6 幕分镜，自评审 89 分）跑了两条链路：任务 52（engine=auto，引擎顺序 `dynamic-remotion → remotion`）与任务 53（强制 `dynamic-remotion`）。

| 环节 | 任务 52 | 任务 53 |
| --- | --- | --- |
| preflight | 通过（0 错误） | 通过（0 错误）——**第二批修复生效** |
| 渲染 | 完成，6 幕，产出 mp4 | 完成，6 幕，产出 mp4——**dynamic-remotion 能出片了** |
| QA 首轮 | 37 分 / 25 issues / 7 blocker | 45 分 / 21 issues / 7 blocker |
| 参数修复轮 | 重渲 34 分，低于原片被弃 | 未触发 |
| 门禁 | block（未交付） | block（未交付） |

结论：**「能不能出片」= 能；「质检能不能过线」= 还不能。** 两片失败点高度一致，且与主题无关：

| 模板 | 出现幕数（52/53） | 得分 | 现象 |
| --- | --- | --- | --- |
| `language.story-scene` | 5/2 | 20–38 | 画面只有默认蓝色圆脸 + 树 + 房子，旁白讲的小熊/小兔/积木/小汽车/滑梯全部缺席（blocker） |
| `action.compare` | 0/1 | 35 | 两张"一个人玩 / 一起玩"纯文字对比卡，无角色无道具（blocker） |
| `action.steps` | 0/1 | 35 | 四张步骤卡只有编号和动词，无滑梯、无小兔小熊（blocker） |
| `action.classify` | 0/1 | 55 | 苹果/饼干分篮正确，但旁白里的小狗/小熊/小兔未出现 |
| `action.recap` | 1/1 | 68/82 | 小熊 + 勾选清单正常；"指定屏幕文字"未显示、条目无图形（major） |

**根因 1（主因）：原生模板遮蔽了已经推导出的舞台演出。** `buildDynamicSceneProps` 确实为这些幕推导出了 interaction/props/sceneGraph（日志：场景 2–5「演出有 N 个动作无法串演…只播 handover/slide」，说明动作模型存在），但 `SceneLayer` 的渲染顺序是 `hasNativeTemplate ? NativeTemplateStage : figure/3d/vector/puppet/ActionStage/graph`（`video-generation-agent.service.ts` 约 5480 行），只要分镜给了任何已知模板 ID，Puppet2D/VectorPerformanceStage/SceneGraphStage 一律不执行。推导层与渲染层各自完整，但从未接通。

**根因 2：`language.story-scene` 的参数无人补。** 该模板的三个参数（`bgType/characters/items`）全部 `required: false`，分镜模型给了 `params: {}` 也能通过 sanitize（只有 `action.*` 做了参数校验）；渲染端 `params.characters ?? [data.emoji || "boy"]`、`params.items ?? ["tree","house"]`，于是必然落到"默认圆脸 + 树 + 房子"。抽帧证据：`storage/qa/53/round-0/scene-1/frame-01.png`。

**根因 3：`action.*` 的主体推导只看 sceneGraph，不看演员。** `normalizeActionParams` 的 `subjectHints` 取 sceneGraph 节点标签：compare 拿到概念词"一个人玩/一起玩"（无 emoji），steps 拿到动词（无 emoji），classify 拿到"苹果/饼干"而 `performance.actors` 里的小狗/小熊/小兔没有进入 params。质检 prompt 要求"旁白主体必须在画面里"，这些幕就整片变成 blocker。

本批已确认生效：preflight 放行（两个任务均无 preflight 错误）、recap 的 sceneGraph 主体派生（任务 53 第 6 幕画出小熊，82 分）、`RENDERED_QA_VERSION` 失效旧结论。本轮**未覆盖**：补充页相关修复（两条链路都只渲染了 6 幕分镜，没有走 TopicVideo 的补充页）、`action.show/count` 的 emoji 词表（本节未选用这两个模板）。

建议的下一步（按最小改动优先）：

1. **模板无有效参数时不要走原生模板**：`language.story-scene` 参数为空（或只有 `bgType`）时退回 interaction/world 舞台。判定只加在 `hasNativeTemplate` 一处，可开关回滚；本课日志已证明 5 幕都有可执行的 interaction，直接能补上"小熊/小兔/滑梯"。
2. **渲染期统一补参**：`ActionScene` 目前只把 `title` 传给 `normalizeActionParams`；应把 `sceneGraph` 标签、`performance.actors`、`props` 一并作为 `subjectHints`，让 compare/steps 拿到真实演员和道具，而不是概念词。
3. 模板参数契约：对"画面主体靠参数"的模板（story-scene、compare、steps）把主体设成必填，或把参数补全放进分镜 sanitize，与 `action.*` 一致。

复测产物：`storage/qa/52/round-{0,1}/`、`storage/qa/53/round-0/`（verdict + 抽帧），成片在 `src/backend/storage/lesson-videos/`（均 gitignored）。

### 第三批修复（2026-11-29，针对复测）

复测三条根因核对后均成立，第 3 条需要补一点：`subjectHints` 只在 subjects 为空时兜底，compare 已经有"一个人玩/一起玩"两个主体，单加 actors 进 hints 不会生效；真正缺的是"画面主体是否覆盖旁白角色"的检查。

| 根因 | 处理 |
| --- | --- |
| 原生模板排在推导演出之前 | 新增 `video/native-template-arbiter.ts`，只仲裁"主体由参数决定"的 `language.story-scene` 与 `action.*`（白板、水循环等原优先级不变）。本幕主角 = performance 各动作的角色 + interaction 角色 + 本幕旁白点名的动物（不看课程主题）。能补就补，补不了就把模板换成非原生 ID，让位给推导出的 puppet / 3D / 矢量演出。动态引擎与 TopicVideo 两条链路共用 |
| story-scene 空参数落到默认角色 | 本幕已推导出全身角色舞台时直接让位；否则用主角补 characters、用道具和关系图的 subject/object 节点补 items（排除地点/抽象节点）；都没有就让位。渲染端只有物品时不再硬塞"boy"；`resolveSvgItem` 去掉"小/大/一只"等修饰后再查（"小熊"此前落成灰色圆圈） |
| action.* 主体不含旁白角色 | 新增 `cast`（主角条）：旁白角色不在主体里时画在画面左侧，原布局右移缩小让出位置；主角画不出来（无 emoji）时让位。compare 的两个主体都必须有 emoji，否则让位 |

离线回归：用任务 53 的真实分镜跑 `buildDynamicSceneProps` → `generateRemotionComposition`（通过线上同款产物校验），按每幕中点抽帧：

| 幕 | 复测时 | 现在 |
| --- | --- | --- |
| 1 带着玩具来 | 蓝色圆脸 + 树 + 房子 | 让位：小熊全身角色 |
| 2 玩具轮流玩 | "一个人玩/一起玩"两张文字卡 | 让位：小熊和小兔全身角色 |
| 3 滑梯排队滑 | 四张动词卡 | 步骤卡 + 主角条（小兔、小熊） |
| 4 绘本一起看 | 蓝色圆脸 + 树 + 房子 | 让位：小猫和小熊全身角色 |
| 5 点心分着吃 | 只有苹果、饼干 | 分类篮 + 主角条（小狗、小熊、小兔） |
| 6 分享真快乐 | 小熊 + 勾选清单（82 分） | 同上 + 主角条（小熊、小兔） |

仍未解决：

- 第 1、4 幕旁白里的"小汽车""绘本"没出现在全身角色手里或身边——全身角色舞台的手持道具链路问题，与本批仲裁无关。
- 离线回归没有 TTS 音频、没跑 QA；分数是否过 70 需要真实复测（第三轮复测同样没出分：任务 54–56 均止步 preflight，见下）。
- 主角仍是 emoji 形象，风格上限没变。

#### 真实复测（2026-11-29 第三轮，验证第三批修复）

环境：HEAD `8db4192`，后端进程启动于 15:14:20（dist 编译于 15:12:54，已含 arbiter），真实 LLM + 真实 Edge TTS，engine 强制 `dynamic-remotion`。用 `storage/action-measure/verify-round3.mjs` 连续入队三次：

| 任务 | 课程 | 分镜 | 结果 |
| --- | --- | --- | --- |
| 54 | 85 在幼儿园学会分享 | 重新生成 7 幕，自评审 92 | `preflight_failed`：`scene-1: template social.emotion-faces does not match topic "在幼儿园学会分享"` |
| 55 | 85 再次入队 | 另一套新分镜 | `preflight_failed`：`scene-5: template social.emotion-faces …` |
| 56 | 84 认识数字5和数数 | 新分镜 | `preflight_failed`：`scene-2: template math.counting-objects …` |

结论：**第三批修复在本轮真实链路中一次也没有被执行。** 三条独立分镜都在 preflight 被判死（`attemptCount=1`，未渲染、未 TTS、无 QA 分数，`storage/qa/` 无新增目录），上文离线回归表格里的让位/补参表现无法在真实运行中复现或证伪。

根因与 arbiter 无关，是 preflight 判定层级的问题：

- `video-generation-agent.service.ts:434-447` 把"模板词表 vs 场景文字 / 课程主题"不符当成**整任务致命错误**。`topicMatches` 只对 `math.*` 有领域级放宽，`sceneMatches` 没有任何放宽：任务 56 的课程主题其实命中了数学领域，判死的是第 2 幕自身文字没写"数数/计数/数量/几个"（此前任务 51 的 `math.shape-builder` 失败同属这一类）。
- 生成侧 `sanitizeAnimationTemplate`（`generate-video-content.ts:646`）只校验 `action.*` 参数，`social.emotion-faces` 带 `params: {}` 能通过生成校验，随后在 preflight 触发致命错误——两层各自校验同一不变式，但规则不一致。
- 报错把"场景文字不符"和"主题不符"合并成同一句 `does not match topic`，任务 51/56 的实际失败原因都是前者。
- 渲染链路本来就有让位机制（arbiter）和 QA 兜底，preflight 在它之前先判死，等于让最严格、最不可解释的一层拥有最终否决权。

建议（未改代码，待决策）：

1. preflight 对"主体由参数决定"的模板（`language.story-scene`、`action.*`）不再判死，交由 arbiter 决定让位/补参；其它模板在不承载主体（已有 figure/performance/graph/props）时降级为让位而不是报错。
2. 生成侧 `sanitizeAnimationTemplate` 使用与 preflight 相同的匹配规则，从源头丢掉错配模板，让 preflight 的 fatal 分支只处理真正无主体可画的幕。
3. 报错拆分 `scene-text` / `topic` 两个原因，便于定位。

### 第四批修复（2026-11-28，针对第三轮复测）

三条建议全部落地，规则集中到一处：

- 新增 `video/native-template-fit.ts`：知识模板词表 `TEMPLATE_TOPIC_PATTERNS` 与 `checkNativeTemplateFit()` 只在这里定义，返回 `scene-text`（这一幕没讲模板画的东西）或 `topic`（这节课不是讲这个的）两种原因。`social.*` 新增领域级主题放宽（分享/朋友/幼儿园/轮流等），和 `math.*` 一致；科学/艺术类不放宽，"彩虹课配水循环"依旧不会被画出来。
- 词表补漏：`math.counting-objects` 增加"数一数/多少/一共"，`social.emotion-faces` 增加"快乐/高兴/心情/感受/伤心"。三个真实失败里有两个其实是词表漏词造成的误杀（"分享的快乐""跟着我一起数一数"）。
- preflight 不再因模板错配判死整任务，只拦真正画不出来的问题（无主体结构、非法 figure/sceneGraph、超出安全区）。新增 `auditNativeTemplateFit()`，只出诊断日志：`scene-N: <模板> will yield (scene-text|topic: …)`。
- 渲染仲裁 `arbitrateNativeTemplate` 新增 `sceneText/topic` 入参，动态引擎传入后，错配的知识模板让位给推导演出（`dynamic.story-scene`）。这里也会兜住 `payload.watchScene` 里回填的模板。
- 生成侧 `sanitizeAnimationTemplate` 用同一条规则在源头丢掉错配模板，并打 warn 日志。

验证：用库里任务 54/55/56 的真实分镜离线跑新 preflight，三者 `errors` 均为空，`buildDynamicSceneProps` 正常产出；保留下来的 `social.emotion-faces`（"分享的快乐""两个人都开心"）、`math.counting-objects`（"一起数一数"）内容都对得上，没有需要让位的幕。后端 `tsc` 通过，相关单测与全量 jest 通过（只有已知无关的 tool-risk、ai.controller 失败）。

未验证：TTS、渲染、QA 分数需要真实复测；TopicVideo 链路（`remotion-render.service.ts`）暂未接入内容匹配仲裁，它本来就不经过这道 preflight。

> 返工说明：本批用每个模板一份的关键词正则（`TEMPLATE_TOPIC_PATTERNS`）加上领域词表判断匹配，而且误杀是靠补词修好的，这属于写死。后续改为由分镜显式填写 `templateReason`（引用本幕旁白原文），后端只核对引用是否真实存在，并删除全部词表。见 `docs/design/scene-contract-props-environment.md` §五。

#### 真实复测（第四轮，2026-11-29，验证 `b8687d2`）

重建 dist 后重启后端（新进程），真实 LLM + 真实 TTS，engine 强制 `dynamic-remotion`，复用 `storage/action-measure/verify-round3.mjs`：

| 任务 | 课程 | 分镜质量 | preflight | 渲染 | QA 首轮 | 修复轮 | 终态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 57 | 85 在幼儿园学会分享 | 89 | 通过 | 出片 6 幕 | 61 / 21 issues | 无可修复项，未重渲 | qa_failed（61） |
| 58 | 84 认识数字5和数数 | 88 | 通过 | 出片 6 幕 | 56 / 22 issues | 重渲得 61，被判丢弃 | qa_failed（56） |

**结论：preflight 整任务判死已消除，两门课都真实走到渲染和 QA，arbiter 首次在真实链路生效；但质检仍未过 70。** 逐幕分：任务 57 为 76/30/62/58/62/76；任务 58 首轮 25/78/68/55/68/42，修复轮 35/72/88/55/55/58。采纳 bug 修好后也不足以过线：修复轮只调 beats/背景/强调色，树、夜空、格子数字这类画面结构问题两轮原样保留。

arbiter 的实际行为（任务 57 日志，场景 1–5）：

- 场景 1/4 `language.story-scene` 让位给推导演出（已有全身角色舞台）；
- 场景 2/3 `action.steps` 按本幕主角补 `cast`（小熊/小兔、小兔）；
- 场景 5 `action.change` 因主角（明明/小伙伴）无字形让位；
- 任务 58 没有 story-scene/action.* 冲突，无让位记录；数学白板讲解幕（`math.whiteboard-explain`）正常注入。

残余问题（按层归类）：

| 层 | 证据 | 问题 |
| --- | --- | --- |
| 分镜语义 | 57 场景 2 步骤卡画的是"排队/一个一个滑/轮到下一个"，与本幕旁白"把积木递给小兔"无关 | `action.*` 参数只校验结构，不校验步骤文案与本幕旁白是否一致 |
| 让位后的舞台 | 57 场景 4 让位后只有绘本 + 小鸭，旁白点名的"小兔"缺席 | `hasDerivedStage` 只看"有舞台"，不校验舞台是否覆盖本幕全部主角 |
| 角色字形 | 57 场景 5"明明/小伙伴"被画成狼；57 场景 2 滑梯图标是缺字方块 | `ActorFigure` 的 `ANIMAL_EMOJI_MAP[actor.id] \|\| "🐺"`（`video-generation-agent.service.ts:2624`）让人类角色落到狼；部分 emoji（滑梯）在渲染字体中缺失 |
| 道具与场景语义 | 57 场景 5 苹果整只未切四份、场景 3 无滑梯；58 场景 1 无手、场景 3 苹果无树、场景 4 格子无数字、场景 5 星星落在白天草地、场景 6 数量只有 1 | 推导舞台与模板的"道具/数量/场景"仍无契约，画什么取决于素材推导 |
| 修复轮采纳 | 58 修复版 61 > 56 仍被丢弃 | `shouldAdoptRepair` 用 `sceneId\|issue` 字符串精确匹配判定"新 blocker"，QA 每轮措辞不同，同一问题被当成新 blocker；日志不记录是哪个新 blocker |
| 57 无修复轮 | 任务 57 停在 round-0，`qaRounds=0` | `VideoParamRepairService.isParamRepairable` 明确排除"图文不符/主体缺失/图标缺失/遮挡"类 dsl 问题（参数轮只能改 beats/背景/强调色）；57 剩余候选未产出有效 patch，`repair()` 返回 null |

TopicVideo 链路本轮未覆盖（两次都走 `dynamic-remotion`）。产物：`storage/qa/57/round-0/`、`storage/qa/58/round-{0,1}/`（verdict + 每幕 2 帧）；成片在 `src/backend/storage/lesson-videos/`（gitignored）。

### 第五批修复（2026-11-29：A 字形 / B 数量 / C 屏幕字 + 按幕采纳）

对应第四轮残余表的前三类：

- **A 角色字形**（`video-generation-agent.service.ts` 内嵌生成模板的 `ActorFigure`）：去掉"查不到就画狼"的兜底。动物按 id 查表，查不到按 label 查名词词典，两者都没有就画首字徽章——宁可画"明"，也不能把孩子画成狼。`emoji-lexicon` 补人形词（男孩/女孩/爷爷/奶奶/婴儿）与部分动物/物品词。
- **B 数量词驱动图标**：`stage-pure/action-params.ts` 新增 `parseQuantityPrefix`（数词 + 量词 + 名词），`action.count/show/steps` 按声明的数量重复图标而不是永远 1 个；"手指"的词条从 ☝️（一根食指）改为 ✋，否则数数幕会把"五根手指"读成一根。
- **C 屏幕字避开字幕条**：`ActionScene` 把标题胶囊固定到顶部留白区（`height * 0.04`），不再随内容下沉到字幕条后面；同一处同步到 art/language/social 的静态模板。
- **按幕采纳**（`lesson-video-queue.service.ts`）：修复轮是否采纳不再按 `sceneId|issue` 文本认"新 blocker"（LLM 复述同一问题必然换措辞），而是按幕统计 blocker 数量，任一幕变多才拒绝，总分不降即采纳。日志打印 `blockersGained=[scene-x:a→b]`。

单测：`action-scene-dsl.spec`、`lesson-video-queue.service.spec`、`native-template-arbiter.spec` 同步更新并通过。

#### 复测（第五轮，任务 59：85 分享课）

| 轮次 | 总分 | 逐幕 | issues / major | 采纳 |
| --- | --- | --- | --- | --- |
| round-0 | 56 | 55/60/55/45/42/76 | 23 / 7 | — |
| round-1 | 59 | 55/58/42/52/72/74 | 21 / 10 | 丢弃（scene-1 major 1→2） |

与任务 57 相比"人物画成狼""屏幕字压字幕"两类问题不再出现；但 blocker 数量没有实质下降（场景 3 滑梯缺图形、场景 5 明确/伙伴缺失仍在）。修复轮平均分反而在场景 3 掉 13 分，按幕采纳这次拒绝是对的——参数轮只改 beats/背景/强调色，救不了结构性缺图。数学课（84）本轮分镜 figure 非法，preflight 判死，未形成对照。

### 第六批修复（2026-11-29：D/E 仲裁）

三处都在 `arbitrateNativeTemplate`，由动态引擎传入本幕上下文：

- **D1 内容交集**（`native-template-arbiter.ts` + 新增 `textsIntersect`）：`action.*` 卡片的文字（主角/步骤/阶段/分组/题干/选项/因果/要点，数量短语会去量词后比对）必须与本幕旁白有交集（去标点后包含或 LCS ≥ 2 且覆盖较短串 60%），否则让位给推导演出。钉住第四轮场景 2"步骤卡讲排队、旁白讲递积木"。
- **D2 演出优先**：本幕有真实动作演出（3D 滑行/拍球、双人递物、攀爬）时 `action.*` 让位——孩子该看到动作，不是卡片。走路/鼓掌/欢呼属环境动作，不触发让位，避免数学课盘点卡被旁边走动的小熊顶掉。
- **E 舞台全覆盖**：`derivedStageCast` 改为"舞台实际演出的角色集合"，只有它覆盖本幕全部主角（按 id 或 label 包含判定）时 `language.story-scene` 才让位；覆盖不全保留 story-scene 并补角色条。钉住任务 57 场景 4"让位后小猫/小兔缺席"。

单测：`native-template-arbiter.spec` 新增 D 类 5 条与 `textsIntersect` 直接用例，19/19 通过。

**首轮复测暴露的缺陷（已修）**：任务 61 场景 4「一起看绘本」被让位给"覆盖了主角"的舞台，但成片帧里只有 绘本→一起看→新字 关系图，小猫整个消失。根因是仲裁只问"有没有 interaction"，而生成模板的 `SceneLayer` 有另一套路由：有画板/关系图时，只有承载剧情的动作（走/爬/滑/接触）才能顶掉画板，point/speak/hold 不行，画板带环境锚点（树/河/太阳）时连走也不换。修复：`buildDynamicSceneProps` 先按同一规则算出 `actorStageRendered`，`derivedStageCast` 与 `hasActionPerformance` 都以它为前提——舞台不会出现时不让位。

#### 复测（第六轮，任务 61：85 分享课，D/E 修复后 / 场景 4 gating 修复前）

| 轮次 | 总分 | 逐幕 | issues / major | 采纳 |
| --- | --- | --- | --- | --- |
| round-0 | 66 | 68/85/42/58/58/82 | 23 / 7 | — |
| round-1 | 69 | 78/85/35/78/55/85 | 23 / 7 | 采纳（无幕 blocker 增加） |

D/E 在真实链路生效：场景 2/5 的 `action.*` 因动作演出让位（递物），场景 1/3 的 story-scene 因舞台覆盖主角让位。总分 56/61 → 66，修复轮首次被正确采纳（69），距 70 仅 1 分。剩余 blocker 已基本是 F 类：场景 3 排队的小朋友/拍手缺席、场景 5 红苹果缺席、场景 4（gating 缺陷）小猫与社会锚点缺席；外加"屏幕文字未显示"（onScreenText 不进演出舞台）与"标签小猴画成熊"。

#### 第二次复测（任务 63：85 分享课，分镜换成"乐乐/小雨"人名主角）

| 轮次 | 总分 | 逐幕 | issues / major | 采纳 |
| --- | --- | --- | --- | --- |
| round-0 | 44 | 55/35/25/38/42/68 | 24 / 11 | — |
| round-1 | 44 | 55/35/28/38/42/68 | 24 / 11 | 丢弃 |

同一门课、同一套 D/E 规则，分数从 66 跌到 44。逐帧核对后不是规则回归，而是"覆盖"的判定不完整：这一版分镜把主角写成乐乐/小雨，骨架表、动物字形、名词词典都查不到这两个名字。让位后的舞台只能画"乐"字徽章（场景 1：纯色背景 + 绿色圆形徽章，没有任何道具），保留 story-scene 的幕也只能画灰色圆点——两种画法都不构成"观众能认出这个主角"。

修复：`derivedStageCast` 只收"画得出"的角色（登记骨架 / 动物字形 / 名词词典任一命中），未知人名不算覆盖，对应的 story-scene 留在原地（至少保留物品与场景参数）。命名儿童本身的形象（通用孩子占位而非徽章/灰点）属于 A 类字形残余，与 F 类"道具-场景语义"一起走契约方案。

#### 第三次复测（任务 64：85 分享课，动物主角；任务 62：84 数学课）

| 任务 | round-0 | round-1 | 采纳 | arbiter 行为 |
| --- | --- | --- | --- | --- |
| 64 | 58（45/68/55/52/55/72） | 59 | 采纳 | 场景 2/3/5/6 的 `action.*` 因演出让位；场景 4 补 cast（小熊/小兔） |
| 62 | 56 | 无修复轮 | — | 分镜未用 `action.*`（3–6 幕走 figure），B 类未被检验 |

同一门课四次复测（57/61/63/64）总分 61/69/44/59，差异几乎全部来自故事板：动物主角 + 演出幕时 D/E 收益最大（61 的 69 分），人名主角时无可辨识形象（63 的 44 分），figure 主导时 D/E 无从发力（62 的 56 分、B 类空转）。任务 64 还暴露 D2 的边界：回顾幕若有递物演出，`action.recap` 让位后四步口诀清单随之消失（场景 6 只剩苹果与滑梯）——"清单 + 演出"如何合并属于 F 类契约。

结论：D/E 三种形态下行为一致：只在"舞台真会渲染且画得出全部主角"时让位，否则保留模板。当前质量瓶颈已不在仲裁，而在 F 类（道具状态/数量/场景锚点/屏幕字）与 A 类残余（人名儿童形象）；按既定顺序转 F 文档优先。

---


## 八、建议落地顺序

> 第四轮复测里"道具状态/承载关系/数量/时段/编号轨道"这类契约缺口（F 类），以及 `b8687d2` 关键词表的返工，单独成文：`docs/design/scene-contract-props-environment.md`（v2，不写死）。

1. P0-1 收敛引擎 + P0-3 音画对齐：改动面小，稳定性和观感立刻提升。
2. P0-2 开启透明背景文生图 + P0-4 preflight：画面"讲的就是那个东西"。
3. 组合式场景 DSL + 2.5D 视差/运镜（见 5.3）：解决"死板"。
4. P1-1 素材资产库 + P1-2 教学动作模板：拉高质量上限。
5. 课程侧补"说"与可组合步骤。
6. 3D 资产化（GLB 角色 + 动作库）与 P2 AI 片段，按成本与效果择机引入。

---

## 九、决策项规则（配置驱动，不写死）

第六节剩下的条目大多是"策略选择"而不是"缺实现"。下面把每条策略落成**显式规则**，规则本身放在配置/常量表里，代码只做查表与执行；调整策略不改算法，只改配置。所有规则必须能回答"输入什么、输出什么、不满足时怎么降级"。

### 9.1 步骤可组合：默认组合矩阵

**规则形式**：`模块类型 → 是否出现` 由 `(年龄组, 领域)` 决定，家长可在发布前增删，但默认组合必须确定，避免 LLM 自由发挥导致课型漂移。

| 领域 \ 年龄组 | 3-4 | 5-6 |
| --- | --- | --- |
| language（语言） | 看 → 读 → 画 → 练 | 看 → 读 → 写 → 练 |
| math（数学） | 看 → 读 → 练 | 看 → 读 → 写 → 练 |
| science（科学） | 看 → 读 → 做 → 练 | 看 → 读 → 做 → 练 |
| art（艺术） | 看 → 读 → 画 → 练 | 看 → 赏 → 画 → 练 |
| social（社会） | 看 → 读 → 演 → 练 | 看 → 读 → 演 → 练 |
| music（音乐） | 看 → 读 → 演 → 练 | 看 → 读 → 演 → 练 |

补充规则：
- **"说"（speaking）不占默认位**，只在课程包实际产出 `modules.speaking`/`modules.listening` 时作为附加步骤插在"练"之前；没数据就不出现（现状 assembler 静默丢弃，属于缺陷）。
- **"赏"（appreciation）** 复用 poetry/book 模块，只在诗歌、绘本类课程出现；判定依据是课程包是否带 `modules.poetry`/`modules.book`，不做主题关键词匹配。
- "看"（视频）恒定存在；"练"（互动）恒定存在。二者是课程骨架，不是可选模块。
- 实现落点：`domain-step-plan.ts` 扩展为 `(domain, ageGroup) → 步骤清单` 的查表函数；assembler 只消费清单，不再写死四步。

### 9.2 补"说"：评分规则与隐私/权限

**评分规则**（沿用后端 `scoreReadAloud` 的 LCS 口径，把阈值显式化）：
- 比对基准：目标文本 vs ASR 文本，均做去标点、全半角归一、去空白后比对。
- 分级：相似度 ≥ 0.9 记"很棒"；0.7–0.9 记"再试一次"；< 0.7 记"跟着慢慢读"。
- 只比对**发音内容**，不评声调、语速、口音；不给红叉式负向反馈，最多提示重试。
- 阈值常量放在 `read-aloud` 配置，不在组件里写字面量。

**隐私与权限**：
- 录音只在客户端本地持有；ASR 优先走客户端插件（Flutter `speech_to_text`），此时音频不出设备。
- 需要后端 ASR 时，音频仅在请求生命周期内处理，不落盘、不入库；日志只记录时长与得分，不记录转写原文。
- 首次录音前必须弹出权限说明（用途：比对跟读）；拒绝授权时降级为"听示范 + 自评"，功能不中断。
- 家长端可以查看"是否练习过、得分档位"，不能回放原始录音。

### 9.3 内容安全：阈值与过滤点

**过滤点**（一条链路只留一个入口，避免多处过滤互相抵消）：
1. 联网检索结果进入 prompt 之前：标题/摘要逐条过 `isContentSafe`，不安全条目整条丢弃并记一条 warn（不拼接鼓励语）。
2. LLM 生成的课程包落库之前：对全包字符串做一次递归检查；`isContentSafe` 通过的字段原样保留，未通过字段用 `filterContent().content` 替换并标记 `safetyRedacted: true`。
3. 结构化课程装配之后：不再二次过滤（数据已在第 2 步定型），避免鼓励语混进模板文案。

**阈值规则**：
- 命中违禁词/PII 即视为不安全，没有"少量可接受"的灰度。
- 单门课被脱敏字段占比超过 30% 时，整包降级为 `needsParentConfirmation`（见 9.5），而不是悄悄发出删改版。
- 安全过滤失败（服务抛错）时按"不安全"处理：不落库、任务失败并记录原因，不静默放行。

### 9.4 视频职责边界

- 视频只承载"看"这一步：一个视频讲清**一个**概念或一个演示，目标时长按年龄组配置（3-4 岁 ≤ 60s，5-6 岁 ≤ 90s）。
- 视频不承担提问、跟读、书写、操作类教学；这些必须在 App 内互动组件完成。
- 分镜数量上限按目标时长与旁白语速推算，超出即裁剪而不是压字。
- 若课程包只有文字没有可视觉化对象，视频步骤降级为"图文卡"，不做空镜动画。

### 9.5 家长确认：触发条件与流程

**触发条件**（满足任一即 `needsParentConfirmation = true`）：
- 质量门最终未通过（重生成一次后仍 `passed=false` 或 `gate.ok=false`）；
- 内容安全脱敏字段占比超阈值（9.3）；
- 关键模块缺失。练习数据与阅读文本在装配时都有兜底，目前不会触发，保留为防线。
- 完全不涉及上述情况时**不打扰家长**，自动进入可发布状态。

**流程**：
- 生成完成 → 写入 `draft`，同时写入 `needsParentReasons: string[]`；
- 家长端草稿列表对这类草稿显示"需确认"徽标 + 原因列表；
- 家长确认发布时，把 `confirmedWithWarnings: true` 与确认时间写入 content，便于回溯"这堂课是在知情情况下发布的"；
- 未标记的草稿走现有发布流程，行为不变。

### 9.6 素材来源：开源资源 vs 自生成

**结论：优先"自生成 + 开源补充"，两条路都要求可追溯的许可记录。**

- **自生成（首选）**：现有 `asset-gen` 链路已支持文生图/透明背景，角色与道具优先用自生成，产权清晰、风格统一。风险是跨帧一致性；因此角色形象必须固定 prompt 模板 + 固定 seed，不满意宁可不放角色也不放"每帧不一样的人"。
- **开源素材（补充）**：
  - 图标/表情：Twemoji（CC-BY 4.0）、OpenMoji（CC BY-SA 4.0）——适合 `show/count` 等教学动作，要求页面/片尾署名。
  - 插画/场景：Openclipart（CC0 为主，逐件核对）、Wikimedia Commons（逐件核对许可）——只挑 CC0/CC-BY，不碰 NC/ND。
  - 音效：Freesound 中标记 CC0 的条目；配乐：YouTube Audio Library / Pixabay Music 的可商用曲目，或直接用程序化生成的环境音。
  - 字体：思源系列（SIL OFL），避免商用字体侵权。
- **禁止**：来源不明的"网图"、带水印素材、NC/ND 许可素材、需要署名但未署名的素材。
- **许可台账**：每个进入 `public/assets` 的文件必须在同目录 `LICENSE.md` 记录来源 URL、作者、许可类型；CI/脚本可校验"无台账即告警"。没有台账的资产不得进渲染链。
