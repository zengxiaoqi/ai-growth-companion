# 视频渲染契约修复：可画性仲裁与单一视觉主人

日期：2026-12-03
状态：实施中（P2）

## 1. 问题

任务 75（主题「在幼儿园学会分享」）连续两次渲染后 QA 60 分未过：

- scene-1 分镜声明了 `figure`（积木/滑梯/绘本/苹果图标）与 `language.story-scene` 模板，
  最终画面只有苹果与三个无字灰圆；
- scene-3 声明了 `slide` 三维动作（小兔），最终画面没有滑梯，角色是灰色笑脸；
- 重试直接复用持久化分镜，缺陷确定性复现；参数修复只能改 beats/背景色，无法修素材。

## 2. 根因

1. **契约同时要求多个视觉主人。** 生成提示词既要求每幕必须有 `animationTemplate`，
   又要求必须有 `figure` 或 `sceneGraph`；渲染端模板分支独占，figure/graph/performance 不执行。
2. **仲裁只核对文本引用，不核对素材覆盖。** `arbitrateStoryScene` 只判断
   characters/items 是否为空；story-scene 的 items 走一条与后端 `prop-art` 不相通的
   SVG 词表，缺素材时静默画无字灰圆。`arbitrateAction` 有 emoji 覆盖检查，
   story-scene 没有，规则不一致。
3. **动作让位条件错误。** 只有推导舞台覆盖**全部** cast 时 story-scene 才让位，
   于是 scene-3 因小猴未覆盖而保留模板，滑梯动作既没交给 3D 舞台也没被模板画出来。
4. **反馈闭环断裂。** 文本评审无法判断可画性；参数修复明确不处理 asset/code；
   重试 resume 旧分镜。

## 3. 设计原则

- **单一事实来源：** 渲染端资产（内置道具 id、emoji/动物词表、模板能力）由渲染端声明，
  `sync:three-stage` 生成给后端；后端不得维护第二份白名单。
- **通用规则：** 仲裁谓词是「必需主体 ⊆ 模板能力集」，不针对任何主题、课程或具体名词写分支。
- **失败可见：** 缺素材不得静默降级为无字灰圆；必须可被仲裁与预检识别。
- **单一视觉主人：** 每幕只允许一个结构决定画面；其余结构要么被丢弃，要么作为次级信息。

## 4. 实施项

### P0-1 能力清单（renderer-owned）

- 新增 `src/video-remotion/src/stage/art-manifest.ts`（纯 TS）：
  - `PROP_LABEL_TO_ID`：内置道具的中文名/别名 → 道具 id，只覆盖
    `PROP_BUILTIN_MARKUP` 中真实存在的 id；
  - `builtinPropIdFor(label)`；
  - `BUILTIN_PROP_IDS`。
- `sync:three-stage` 同时把它写入 `backend/.../stage-pure/art-manifest.ts`。
- 渲染端 `StorySceneScene` 与 `resolveSvgItem` 消费同一份映射。

### P0-2 可画性仲裁

- 新增 `backend/src/modules/learning/video/render-drawability.ts`：
  - `drawableCharacter(member)`：动物 id/中文名有 emoji 或矢量角色；
  - `drawableItem(label)`：内置道具、emoji 词表或动物词表可解析；
  - `undrawableItems` / `undrawableCharacters`。
- `arbitrateStoryScene`：
  - 补参后仍有不可画 items 或不可画主角 → yield；
  - `hasActionPerformance` 且核心动作是舞台动作（slide/dribble/递接/攀爬）→ yield，
    不再要求推导舞台覆盖全部 cast。
- `arbitrateNativeTemplate` 的输入新增 `coreActionVerb`，由装配层从
  `composePerformance(...).primary.verb` 提供。

### P0-3 素材单一来源

- `StorySceneScene.renderItem`：label 能解析到内置道具 id 时用 `PropGlyph` 渲染，
  与角色/道具舞台画同一份几何；解析不到再走 SVG 词表。
- `resolveSvgItem`：
  - 先按 descriptor.label 做中文最长匹配（吃「苹果」「兔子」「小兔」等）；
  - 去掉「小/大」等修饰后只剩单字时（兔/猴/狮），再按 label 包含该字匹配，
    避免「小兔」落到无字灰圆；
  - 仍失败时返回带 label 的占位，不再返回无字灰圆。
- `renderCharacter` 不再丢弃 label：解析不到形象时至少显示名字，
  与「失败可见」一致。
- `emoji-lexicon` 补齐单字动物别名（兔/猴），让 `castEmoji` 与可画性判断一致。

### P0-4 单主表达契约

- `generate-video-content` 提示词：每幕选择**恰好一个**主视觉结构
  （template / figure / sceneGraph+performance / props）；模板只有在能画出
  本幕声明的主体、动作与文字时才写；删除「每幕必须有模板」的强制句。
- 模板清单的「没有合适的模板就不写」保留，并明确让位后的落点是推导舞台。

### P0-5 预检失败码

- `preflightStoryboard`：当一幕的唯一视觉结构是 story-scene，且声明的 items/主角
  不可画时，返回 `unrenderable_subjects`，入队前快速失败，不再烧完整渲染预算。
- 生成期 `generate-video-content` 用同一模块做确定性审计，作为重试反馈之一。

### P1（本轮已实施）

- 重试：QA blocker 的 `fixTarget` 为 asset/code 时清空持久化分镜，重新创作；
  无法重新创作则 fail fast。
- QA 采样：dynamic-remotion 每场 3 帧；字幕分页在 rubric 中说明。
- 说话角色作为旁观者参与动作舞台：装配层把「旁白点名但不在演出列表」的可画主角
  写入 `interaction.bystanders`，生成组件固定在右下角展示，舞台几何不变。

### P2 演出装配：多演员、道具承载与姿态连续性（2026-12-05）

真实任务 77（分享主题，6 幕）QA 55 分，逐帧核对后定位到同一类装配缺口：
**舞台按「一人一动作」设计，但契约允许一幕声明多个演员、多个动作和多种道具承载。**

1. **多人幕的单人动作没有演员。** `singleActorGesture` 要求 `actors.length === 1`，
   而 scene-5 是「小兔+小熊一起 climb」。2D 骨架未生成、3D 不支持 climb、
   矢量路径又要求无骨架，最终 `ActionStage` 对 climb 返回 null——整幕只剩背景。
   改为：单动作动词直接映射 `VERB_AS_MOTION`，不再以人数为门槛。
2. **未参演的声明演员被过滤掉。** `bystanders` 以 `interaction.actors` 全员作为
   "已上台"，scene-6 的小熊因此既不是 3D 主角也不是旁观者。改为：只有真正被
   某个舞台渲染的 actor（action3d/puppet/partner/vector）才算已上台；其余声明演员
   作为 `interaction.guests` 下发，2D/3D 舞台都按世界站位站到动作旁边。
3. **道具承载只认 `place`，不认动作。** `carry` 只挂 `place:"hand"`，于是
   scene-2「抱着积木」的积木（分镜写成 floor）一直在地上；`worn` 道具在所有
   舞台被跳过，scene-1 的书包从未出现。改为：`hold/handover/lift-together`
   声明的 propId 一律算"本幕被拿着"，`worn` 由全身角色按背部槽位绘制。
4. **手里道具忽略 `count`。** 3 个苹果 / 3 块饼干只画 1 个。`PuppetCarry`
   增加 count，用 `countLayout` 在手的挂点周围铺 N 份。
5. **姿态在串演中回弹成站姿。** `sit` 之后接 `hold/speak` 时，后续姿态以站姿
   为基准、只平移根节点，画面上是"坐着的人突然站直又陷进地面"。把 `sit`
   归入终态动作（与 climb 同规则）：没有起身编排就不串演后续动作；台词与
   手持道具仍从 performance 读取，不依赖播放表。
6. **情绪与静默没有渲染出口。** scene-2 旁白「低着头不说话/耳朵耷拉」但骨架
   没有表情通道，且 speak 动作照常出气泡。全角色增加 `mood`（sad/happy）：
   低头、眉眼与长耳下垂/微笑；旁白明确「不说话/沉默」时抑制气泡。

验收：上述规则全部落在通用谓词上（动词能力表、承载动词、姿态终态、旁白情绪），
不针对课程/角色/道具名写分支；重放同一真实主题后 QA 无 blocker 且 ≥70。

## 5. 验收

- 单元测试：
  - 内置道具 label 解析（积木/滑梯/绘本/苹果）；
  - story-scene 在 items 不可画时 yield；全部可画时 keep；
  - slide 演出时 story-scene yield；
  - resolveSvgItem 中文别名与带字占位。
- 回归：`npm run test -- --testPathPattern=video`（backend）；
  `npm run typecheck`（video-remotion）。
- 端到端（需用户确认后跑真实任务）：同一主题分镜中积木/滑梯/绘本出现在画面，
  QA 不再报「主体缺失」，预检阶段即可拒绝不可画分镜。

### P3 旁白必须由声明兑现（2026-12-05，真实重放任务 80 后）

任务 80（同一主题，真实 LLM 重新分镜）QA 66 分，4 个 blocker 全是
**旁白说了、声明里没有**：

1. scene-1 旁白说「好多玩具 / 小朋友们一起玩」，演员表只有小熊；
2. scene-2 旁白说「草地上拍皮球」，画面是教室——场地由关键词推断，
   visualDescription 里的「幼儿园」压过了「草地」；
3. scene-4 旁白说「小熊在滑梯下面张开手」，小熊只是静态 guest，
   且被摆在滑梯爬梯左侧（排队位），不是落点；
4. scene-5 旁白说「手拉手」，渲染器没有这个动词。

提示词里「旁白–画面闭合」已经写了，但模型不执行；问题出在**没有机制**
把旁白和声明对齐。

- **场地声明化**：`setting` 增加 `venue`（渲染端注册表同步到
  `stage-pure/venue-ids.ts`）。声明优先于关键词；只有 `usesSlide` 仍强于声明
  （滑梯只存在于 playground）。没有声明时保留原来的关键词/继承逻辑。
- **QA 驱动的旁白对齐**：修复轮不再只改 beats/背景色。只有被 QA 判为
  「图文不符」的幕允许改写旁白（可同时补 `setting.venue`），并且只在 blocker/
  major 且 fixTarget 为 dsl/asset 时触发：保留教学要点、所有声明 quote 片段
  逐字不变；改写后重新过 `auditSceneContract`，问题增多或出现新问题类型就丢弃
  这段改写。是否采纳仍由重渲染后的 QA 判决（`shouldAdoptRepair`）。
- **3D 配角落点**：slide 幕的 guest 站到滑梯出口，而不是爬梯排队位；拍球幕
  维持「球的反侧」，避免与球/手臂重叠。
- **提示词补充能力事实**（不是词表）：没有动词能演牵手/拥抱/接住/张开手时不
  写这些动作；旁白只给「有自己动作的演员」派动作；一幕只显示一个气泡，第二句
  用转述。

验收：同一主题真实重放，QA 无 blocker 且 ≥70，再进入下一项视觉打磨。

### P4 演出装配的"一人一动作"事实与旁白闭合（2026-12-05，真实重放任务 81 后）

任务 81（同一分享主题）round-0 55 分、修复轮 60 分，4 个 blocker 全部指向
**装配层的能力事实没有进入契约**，而不是素材或布局：

1. scene-1 声明两个 `place:"hand"` 道具（积木、皮球），渲染只画一个，皮球消失；
2. scene-2 旁白「小兔和小猴走过来，看见小熊一个人坐在角落」，声明是三人 +
   三个动作（walk/walk/sit），渲染只演演员表第一个有骨架的人（小兔），
   小熊作为 guest 站着——"一个人坐"永远画不出来；
3. scene-4 拍球幕：`guestStations` 无论方向都向 +x 排人，`dir=-1` 时第二个
   配角落回主角/球的锚点，画面上出现"半个白兔半个棕熊"的拼接身体；
4. scene-5 总结幕旁白「一家人玩就变成大家一起玩」，演员表只有小熊。

根因是两个语义出口都缺失：

- **创作契约没有写能力边界。** `performance.actions` 的"继承演员表"被理解成
  "每个演员按序各演一个动作"，而渲染器的真相是"一幕一条播放表、一个执行者，
  其余声明演员只站着（最多拍手）"。旁白与演员表人数、道具承载的闭合也没人查。
- **修复轮只验契约自洽，不验旁白是否还在说这一幕。** round-1 把 scene-4 的
  拍球旁白写进了 scene-5，`acceptNarration` 只检查 quote/数字，照单全收。

修复（全部是通用谓词，不按课程/角色/道具写分支）：

- **旁白–演出闭合审计**（`narration-staging.ts`，生成重试与修复验收共用）：
  `hand-prop-overflow`、`performance-cast-ambiguous`（多人 + 多非双人动作）、
  `narration-actor-undeclared`（旁白点名未声明的动物）、`narration-cast-mismatch`
  （"一个人"配多人 / "大家一起X"配单人）、`narration-action-undeclared`
  （旁白说有滑梯/拍球/攀爬但没有对应动作）、`narration-carry-undeclared`
  （说拿着/抱着，但本幕没有承载声明）。有原生模板的幕跳过（模板自有能力核对）。
- **创作重试**：staging 问题计入 `auditContractCoverage` 的问题数与回喂话术，
  与数字绑定同级，不达标就重掷分镜。
- **修复验收**：`acceptNarration` 同时比较改写前后的 staging 问题数与问题码，
  新增任何一条即拒绝；跨场景搬运的旁白因此进不了重渲。
- **提示词能力事实**（`scene-contract-prompt.ts` 与分镜提示词共用）：一幕只有
  一个执行者、其余演员站立、多动作必须是同一人的连续动作、手里最多一个道具、
  旁白只能点名本幕声明的角色/道具、"一个人/大家一起"的人数一致性。
- **渲染层**：`guestStations` 沿指定方向连续排位（原来固定 +x，`dir=-1` 时
  第二人叠回锚点）；舞台名条按 `action3d.actorId`/`puppet.actorId` 取名，
  不再固定 `actors[0]`（无骨架条目被跳过时名条会张冠李戴）。

验收：同一主题真实重放，QA 无 blocker 且 ≥70，再进入下一项视觉打磨。

### P5 地面小道具的可见性与焦点（2026-12-05，真实重放任务 82 后）

任务 82（同一分享主题）round-0 83 分、无 blocker，剩下的 5 个 major 里有 4 个
指向同一件事：**被讲解的道具在画面里看不见或没有焦点**——scene-3 的皮球被小兔
腿/小熊手臂挡住、标签被手臂压住；scene-6 的饼干被小兔腿挡住、白色标签压在白色
兔子身上几乎无法辨认；scene-5 的饼干只有几十像素。

根因不在素材，也不在旁白：

1. **地面道具画在角色之前。** `Puppet2D` 的合成顺序是"道具 → 配角 → 主角"，
   原意是"被手指着的高道具不该挡住脸"。但地面小道具（球、饼干、积木）常常正好
   落在角色脚印或行走落点上（scene-3 的球就在小兔 walk 起点），于是腿和身体
   直接把它们盖住——道具越重要越容易出现在角色身边，问题越明显。
2. **标签和道具同一层。** 标签文字随道具一起画在角色下面；落在浅色身体上时，
   白描边被身体覆盖，出来就是"白字压白兔"。
3. **没有"被讲解物"的可见性下限。** 只有指认幕（point）给被指物设了 0.28 身高
   下限；旁白点名的教学对象仍按物理比例画。饼干 0.15 → 1080p 上约 75px，
   比角色手掌还小。
4. **小道具没有焦点信号。** 地面道具没有阴影或高亮，站在角色脚边时读不出
   "这一屏要讲的是它"。

修复（全部是几何/文本谓词，不含道具名或课程分支）：

- **按高度决定合成层**（`stage-layout.ts` `groundPropLayer`）：低于执行者身高
  45% 的地面道具画在角色之后（前景）——这个高度不可能挡住脸，腿再也盖不住它；
  更高的道具（桌子、滑梯图标）仍留在角色后面，"指着它"时不会挡脸。
- **标签独立成顶层标签牌**：地面道具的标签不再和 glyph 同层，统一在角色、
  手持道具之后渲染，样式为白底圆角牌 + accent 描边/文字（`PropTag`）。
  标签不会再被任何身体覆盖，浅色身体上也有稳定对比度；手持道具的标签复用
  同一个组件。
- **旁白点名物的像素下限**（`focusGlyphPx`，96px @1080p）：地面/手持道具的
  标签出现在本幕旁白里时，按屏幕像素设可见性下限；没被点名、或本来就够大的
  道具保持物理比例。这是"被指认的教学对象必须看得清"规则的同一原则，只是
  从"point 幕"推广到"旁白点名"。
- **焦点光池**：被点名道具在脚下加一块 accent 低透明度光池 + 投影，孩子能
  一眼看出这一屏的主角是哪个物体；不改相机、不改其他道具尺寸。
- **组件拿到旁白**：`Puppet2D` 新增 `narration` 输入（装配层传入），
  焦点判定不依赖课程/主题词表，只做"标签是否是旁白子串"。

验收：同一主题真实重放，QA 无 blocker 且 ≥70；重点看"道具被身体遮挡"
"标签不可辨认"两类 major 是否消失。浅色角色的背景对比度、第二句话的气泡
更新属于另外两项，不在本项内。

### P6 归属、接触与总结幕的可见性（2026-12-05，真实重放任务 83 后）

任务 83（同一分享主题）round-0 72 分两个 blocker（scene-3 手上道具归属、
scene-4 拍球读成抱球），修复轮 round-1 77 分一个 blocker（scene-5 纯文字总结）。
名条脱离角色在 82/83 两轮里反复出现。四件事、四个根因：

1. **手上道具没有"在谁手上"的声明。** `place:"hand"` 只说明有个道具在手上，
   渲染器把手上道具固定挂到本幕执行者（第一个有骨架的声明演员）。旁白写
   "小兔捧着草莓"、执行者是小熊时，画面就是小熊拿着草莓；`auditNarrationStaging`
   检查了"手里只能拿一个""拿着就要有承载"，唯独没检查"谁拿"。
2. **拍球的接触关系在所有相位成立。** `dribblePose` 把右掌钉在球顶
   （`球心 + 0.9R`），每一帧球都贴着手掌——"在拍"与"抱着"在静止帧上不可区分。
   接触本身没错，错的是"永远接触"。
3. **总结幕在声明层是空的。** `action.recap` 在 params 有 subjects/cast 时会画
   角色，但模板场景不要求声明演员；装配层收集本幕主角只读演出和旁白，不读
   visualDescription——哪怕分镜已写"小熊和小兔在旁边挥手微笑"，也哪怕角色
   识别（`mentions`）本来就把 visualDescription 算在内。
4. **名条是固定坐标。** 2D/3D 都画在左上角（`left:64, top:132`），与角色位置
   无关；角色在画面中央时，标签永远是"孤立漂浮"。

修复（全部是几何/文本谓词与契约声明，不含课程/道具名词分支）：

- **契约明确"手上道具属于执行者"**（`scene-contract-prompt.ts`）：`place:"hand"`
  与 hold/handover 一律落在本幕执行者身上；要让同伴拿，这个同伴必须是本幕执行者
  （演员表第一位且有承载动作），否则把这一拍挪到别的幕。
- **新增审计 `hand-prop-owner-mismatch`**（`narration-staging.ts`）：本幕没有承载
  动作时，若旁白在"非执行者的声明演员"名下写了"角色名 + 承载动词 + 手上道具名"，
  回喂分镜重写。执行者判定与装配层同源（第一个有骨架的演员），不做中文语法解析，
  只在同一分句内做名字/动词/道具名的窗口匹配。
- **拍球：只在最高点接触**（`pose.ts` `dribblePose`）：掌高 = 球顶 + 间隙，间隙随
  球下落线性张开（0.02 → 0.28 世界单位）。球离开手落到地面再弹回，静止帧里
  始终读得出"球在手与地面之间"。2D/3D 共用同一个姿势函数，一起修好。
- **总结幕的本幕主角来源补上 visualDescription**（装配层 `sceneCast`）：把角色
  识别已经承认的"画面描述里的动物"加进本幕主角；`action.recap` 的 cast 条因此
  有角色可画。提示词同步要求总结幕把出现的人物写进画面描述/声明——纯文字清单
  不是合法画面。
- **名条挂到执行者头顶**（2D/3D）：屏幕位置由同一套投影算出（2D 用
  `camera.cx + root.x*ppu`、3D 用 `originX + root.x*ppu`），跟随角色、夹在标题带
  以下的安全区内；标签与它的角色永远同框。

验收：同一主题真实重放，QA 无 blocker 且 ≥70；重点看"旁白主体与画面不符"
（谁拿东西）、"拍球被读成抱球"、"总结幕纯文字"、"名条脱离角色"四类。
浅色角色对比度、气泡更新/时机仍不在本项内。

#### P6 重放补充：机构名不是房间名（任务 84）

任务 84 round-0 73 分三个 blocker，其中 scene-1「旁白说操场、画面是室内房间」
不是素材问题：五幕全部渲染成 `world.venue=classroom`。链条是：

1. `INDOOR_KEYWORDS` 里收了「幼儿园」，indoor 判定又排在 habitat/户外之前；
   "蹦蹦跳跳来到幼儿园的操场上"命中「幼儿园」→ classroom；
2. `resolveSceneVenues` 逐幕继承，后四幕即使画面描述写着 "on the playground"
   也全部跟成 classroom（英文场地词不在任何词表里）；
3. 修复轮把旁白改写成"走进了幼儿园的教室"去迎合错误画面，QA 因此变绿——
   症状被文本掩盖，机制没修。

修复（`scene-venue.ts`）：

- `INDOOR_KEYWORDS` 只保留房间/家具级名词（教室、卧室、classroom…），
  「幼儿园 / kindergarten」移到 `INSTITUTION_KEYWORDS`：机构名本身不证明室内；
- 新增 `OUTDOOR_SPACE_KEYWORDS`（操场 / 沙坑 / 户外 / playground / schoolyard），
  只收"在这一块地上"的词，不收装置（"背景里有滑梯"不代表在操场，真在滑由
  `usesSlide` 负责）；
- 判定顺序：房间级室内 > 户外空间 > 机构名兜底（无户外线索时仍是 classroom）>
  habitat；`VenueSource` 增加 `outdoor`，props 里能看出场地是怎么定下来的；
- 回归测试：幼儿园的操场 → playground/outdoor、英文 kindergarten playground →
  playground、幼儿园里搭积木 → classroom、教室望操场 → classroom、首幕操场
  后无线索幕全部继承操场。

### P7 名条与对话气泡的共存（2026-12-05，真实重放任务 87/88 后）

任务 84/85 反复出现"名条被气泡压住"：气泡固定在画面上部，近景/双人幕的
头顶也在那里。P7 第一版让 `placeNameTag` 接收装配层估算的气泡矩形，相交时
把名条整体横移到气泡外侧。任务 87（87 分通过）暴露了反向缺陷：气泡横跨
角色头顶时，"外侧"在几百像素之外——"小熊"飘在画面中上部，与角色失去
视觉联系，QA 判 major。

修正后的仲裁顺序是"先贴人，再让字"：

1. 头顶上方（默认）；
2. 头侧（耳际高度）——气泡挡住头顶时最常用的可用位置；
3. 下巴以下——气泡又高又宽时的兜底；
4. 三者都放不下时退回头顶，允许与气泡轻微重叠。

名条永远贴着它命名的角色；脱离角色的标签比轻微遮挡更难读。

- 几何全在 `character/name-tag.ts` 纯函数里（新增 `headHalfWidth` 入参，
  侧挂位置由头部半径推出），`Puppet2D` 只传同一套相机投影算出的
  `headX/headTop/headHalfWidth` 与装配层给的 `bubbleRect`；
- 气泡矩形仍只由装配层 `estimateSpeechBubbleRect` 给出（常量与 `SpeechBubble`
  样式同源），渲染层不重复猜气泡排版；
- 回归测试：头顶命中气泡 → 挂头侧且与头部横向距离 ≤ 头半径+侧距+半名条；
  高气泡 → 挂下巴以下、仍以头为中心；贴边角色不越安全区；气泡铺满上部
  时仍守头顶（允许轻微重叠）；无气泡/头顶过高/竖向分离保持旧行为。

#### P7 实施补充：同步白名单与导入校验（任务 86）

新增 `character/name-tag.ts` 后，`scripts/sync-three-stage.cjs` 的 SOURCES
白名单没有收录它，生成目录缺文件，dynamic 引擎 TS 检查报
`TS2307: Cannot find module './name-tag'`，随即回退到 `remotion` 引擎，
渲染出与主题无关的内容（任务 86，17 分）。修复：

- SOURCES 补入 `character/name-tag.ts`；
- sync 结束前逐个解析同步文件的相对导入，任何 `from './x'` 在已同步集合里
  找不到 `.ts/.tsx/index` 就直接退出——漏同步在同步阶段失败，而不是等到
  出片才炸。

#### P7 重放结论（任务 88）

round-0 73 分含 3 个 blocker（积木形态/角色缺失/围坐构图，属于素材与动作
层面的既有质量问题），触发一次修复轮；round-1 84 分通过，0 blocker，且
0 条名条类 major。抽帧复核：气泡与名条同屏时名条贴头部，未再出现"飘在
画面中上部"或"被气泡压住"。

### P8 浅色角色的肢体可读性（2026-12-05，真实重放任务 87/88 后）

任务 87/88 连续判"小兔手臂几乎看不见"：白兔的皮毛是 `#f2efe9`，站在浅色
房间里，四肢只画了填色、没有描边，整段糊进背景；同一角色的躯干、头、尾巴
一直有深色边。问题不在某个角色，而在四肢绘制路径漏了描边这一层——浅色
角色只是把它暴露出来。

修复遵循"描边色由角色自己的颜色推出"，不给兔子写特例、也不统一加深色外框：

- 新增 `character/contrast.ts`：`limbRim(color)` 把颜色按固定比例压暗，
  `shade` 保留色相、每通道不高于原色；非十六进制颜色原样返回；
- 四肢线段先画比填充宽 8px 的描边底线，再画填色；手掌圆点若与手臂同色
  用 `shade`，异色（belly 色）用 `limbRim`；
- 回归测试 `character-contrast.spec.ts` 遍历 `ACTOR_RIGS`，每个 fur/belly
  与其描边色的对比度 ≥ 1.5——钉的是"所有角色的肢体描边都看得见"这条通用
  事实。

### P9 字幕换屏与名条避障（2026-12-05，真实重放任务 89/90 后）

两个不相邻但同类的"断点/落点"缺陷：

1. **字幕页不能以标点开头**。`splitSubtitlePages` 在没有句末标点可用时按
   字数上限切，逗号/顿号会孤零零落到下一屏开头（任务 89 判 major）。修复：
   切点若落在 CJK 断句标点上、且未超过上限 2 字，把切点吞进前一屏——标点
   属于前一个分句。回归在 `subtitle-cues.spec.ts`。
2. **名条不能挂到别人头上**。双人/群像幕两个头常常只隔一个肩宽，为让开
   气泡而选的"头侧"位置正好会压到同伴头顶（任务 89 判 major）。`placeNameTag`
   新增 `obstacles`（同幕其他角色的头部矩形），候选位置对气泡和他人头部
   一视同仁：头顶 → 头侧 → 下巴以下 → 三者都不行时退回头顶（允许与气泡
   轻微重叠）。仲裁仍守"先贴人，再让字"：脱离本人的标签比轻微遮挡更难读。

### P10 合抬：把"递给"与"举起"分成两个动作（2026-12-05，真实重放任务 90）

任务 90 round-0 判 blocker：分镜声明 `verb=lift-together`、旁白"小熊和小兔
一起抬着大积木，放到城堡的最上面"，但画面中两人只是站在积木两侧，没有
抬举、积木也没有被抬起（QA fixTarget=asset）。

根因是契约缺口而非渲染缺陷：装配层把所有 duo 动词都映射为 `hold`。`hold`
表达的是"两人各托一侧"的静态状态（递给那一刻），没有竖直位移，所以"一起
抬"这个事件在画面里从未发生。

修复：

- 新运动 `lift`（`pose.ts` `liftPose`）：先下蹲（髋下沉、双手落到腰前托住
  道具），再从腰前匀速抬到肩上方（handR y 0 → 0.82），道具挂点由双方
  `gripLocal` 推出，随手掌上升；脚随髋下沉同量抬升，避免穿地；呼吸项保持
  轻微起伏；
- `PUPPET_MOTIONS`、`PUPPET_DEFAULTS`、`PUPPET_MOTION_FRAMES` 同步新增
  `lift`（默认 90 帧），`VERB_AS_MOTION`：`lift-together → lift`，
  `handover` 仍是 `hold`；两名表演者用同一动作、同一时间轴，保持同步；
- 回归测试：挂点从腰前升到肩上方且不回落（呼吸容差 0.02）；360 帧长幕在
  120 帧前完成抬升并保持；举臂全程不超过 `armLen`；两人挂点保持前后顺序
  与间距。

重放结论：任务 90 重试（同主题、真实 LLM 重写照板，scene-3 再次出现"一起
抬积木箱"）83 分通过、0 修复轮；scene-3 88 分，抽帧 frame-0 积木在腰前、
frame-2 已抬到胸口/肩高、双手在积木两侧。并行重放任务 91（分享课，无合抬
幕）82 分通过，未回归。round-0 仍剩的 major 集中在双人站位重叠（scene-4）
与焦点强调，转入下一项打磨。

### P11 滑梯落地点与排队位共用同一条间距律（2026-12-05，真实重放任务 90 retry 后）

任务 90 retry 的 scene-4 判 major：小兔滑到底站起来后，身体压在小熊身上，
"像渲染/站位错误"。

两处坐标是从同一个滑道末端各算各的：

- `slidePose` 的落地点是 `末端 + 0.8`（站起来要离开斜板）；
- 排队同伴由 `landingStations` 从 `末端 + 0.95×1.05 ≈ 末端 + 1.0` 起算。

两者只差 0.2 个身位，同伴必然被滑下来的人压住。修复把所有几何量收回到
一个出处：

- `pose.ts` 导出 `SLIDE_STAND_AHEAD = 0.8`，`slidePose` 的落地点沿行进
  方向（`sign(dx)`）使用它——反向滑道从此也站在外侧；
- `world.slideWaitingStations(count, endX, dir)` 以 `末端 + dir × STAND_AHEAD`
  （即滑梯者最后的站位）为锚点调用 `landingStations`，排队位与落地点之间
  至少隔一个 `GUEST_STEP`；ThreeActionStage 改用它，不再自己加偏移；
- 回归测试（`scene-venue.spec.ts`）：滑梯末帧的 root 精确等于
  `末端 + STAND_AHEAD`；首个排队位比它再远 > 0.9（大于身宽 0.6）；
  反向滑道排在落地点的同侧更远处。确定性抽帧（`ThreeSlideGuestPreview`
  frame 119）复核：两人并排、中间留完整身位。

### P12 情绪弧：整幕一个表情是契约缺口（2026-12-05，真实重放任务 92/93）

任务 92 round-0 判 blocker：旁白"小熊很难过，后来两个人一起分享，真开心"
整幕角色都是哭脸——情绪在分镜里是整幕唯一的枚举值，渲染端没有"中途翻转"
的表达能力。

修复把"情绪随叙事推进"建成契约：

- 新纯模块 `video/mood-arc.ts`：`resolveSceneMood(narration, silentNarration)`
  返回 `{ mood, moodFrom }`。`moodFrom` 是第一个有效开心词在旁白中的字符
  位置比例（0..1），只有"先难过、后开心"（sad 命中早于 happy 命中）才给；
  开心在前、难过在后仍是整幕 sad，不给反转点。
- 词表与否定：真实分镜暴露两处词表缺口——"孤单"不在 sad 词表；"快乐好像
  也变少了/少了一半"被当成开心证据。`HAPPY_NEGATED` 在开心词后 0–5 个
  非句读字符内匹配 变少|减少|少|不多|没了|不见了|不如，命中即不算证据。
- 渲染端：`interaction.moodFrom` 进入 SceneInteractionView → Puppet2D
  `Scene.moodFrom`；`activeMood` 按 `frame/totalFrames >= moodFrom` 逐帧从
  sad 翻到 happy；ThreeActionStage 的 `guestMood` 同步驱动 3D 客串表情。
- 回归：`test/unit/mood-arc.spec.ts`（10 例：纯开心/纯难过/孤单/silent 优先/
  反转点位置/先喜后悲仍 sad/三种否定/无情绪词/否定不产生弧）与
  `video-generation-agent.service.spec.ts` 的装配断言（mood=sad 且
  moodFrom∈(0,1)）。确定性抽帧 `__preview2d` PuppetMoodArcPreview：frame-30
  哭脸、frame-90 笑脸。

**快照同步是发布前置条件，不是可选步骤。** 本次先在引擎里改了
`moodFrom`、却忘了 `npm run sync:three-stage`，生成课件的 TS 检查报
`TS2353: 'moodFrom' does not exist in type 'Puppet2DScene'`，队列随即回退
到旧 `remotion` 引擎输出整片幻灯片（QA 19 分、23 个问题、12 个 blocker）。
教训：任何渲染端 Scene 契约变更（新增/改名/删字段）都必须
**sync → backend build → 重启** 三连，快照才是课件 typecheck 的唯一真源。
修复后任务 93 重放 88 分通过、0 修复轮。

### P13 3D 脸谱与客串名条：角色识别不能靠轮廓（2026-12-05，真实重放任务 94）

任务 94 的 blocker：「旁白说『小熊和小猴在旁边拍手欢呼』，但画面只有两只
小熊和一只小兔，完全没有小猴角色」。三个根因叠加：

1. `ThreeRig.face` 早已由 `action3d-registry` 声明（猴子 face=mask、长尾、
   圆耳），但 `ProceduralChar` 从未渲染任何脸谱——猴子和熊的剪影完全一样；
2. 客串角色（guestList）的 label 在 3D 与 2D 都从未画出，只有主角色
   `scene.label` 一个名条；群像幕里"谁是谁"只能靠猜；
3. 需要复核 3D 客串的拍手动作是否真的生效（担心 poseAt 对 guest 不适用）。

修复：

- `ThreeActionStage` 新增 `FaceMark`，消费 `rig.face`：mask（浅色口鼻
  椭球）、eyepatch（两眼黑罩）、stripes（额前三道深色条）、mane（一圈
  鬃毛锥）、antlers/horns（双角锥），渲染在 `<Ears>` 之后；
- 3D/2D 客串统一走 `placeNameTag` 挂名条：客串头部矩形由各自动作后的
  root（3D 经 stagePpu 换算）现算；障碍集合 = 主角头 + 同台角色头 + 群像
  头 + 已放置的客串名条，避免互相盖住；客串名条用 26px 暗色底以区分主角；
- 拍手复核：确定性预览 `ThreeDribbleGuestsPreview` frame-72 显示客串双手
  并在胸前——clap 动作对 guest 生效，"双手垂在身前"只是动作相位；
- 回归验证：frame-60/72 截图中「小猴」「小熊」名条可见、猴脸 mask 可辨、
  兔子单臂运球不受影响。

发布：`npm run sync:three-stage`（57 文件、877.9 KB）→ backend build →
重启（pid 31712 重新持有端口）→ 任务 94 重试重写照板。

重放结论：任务 94 round-0 81 分，唯一 blocker 在 scene-2（首帧"小兔独坐
滑梯旁"被提前排成并肩站立，属分镜时序而非角色识别）；修复轮重写照板后
round-1 **86 分通过、0 blocker**。scene-5 不再缺角色，抽帧可见三个角色与
各自名条。注意本轮修复后的分镜改走 2D（Puppet2D）路径：2D 客串名条
（小猫/小兔 26px 暗底、主角小熊橙色底）已生效；3D `FaceMark` 只由确定性
预览（frame-60/72）验证，未被本轮 QA 抽帧覆盖。剩余 major 转为球权归属
（球在两人之间、标签贴到小兔身上）、拍手动作在后两帧消失、讲解道具无焦点
强调——转入 P14。

### P14 被讲解的道具必须在两端都看得见（2026-12-05，真实重放任务 94 后）

任务 94 两轮 QA 都把"皮球没有焦点强调"判为 major（scene-4/5/6），并且
三维幕里连"皮球"这个标签都从没画过。两个渲染端的缺口不同：

- 二维有焦点机制（标签是旁白子串 → 96px 下限 + 16% 透明光池），但 96px
  在 1080p 上只占屏高 9%，光池在草地上几乎不可见——机制存在但读不出来；
- 三维舞台的 Scene 契约里根本没有分镜道具：它只演动作本身（球 = dribble
  的几何体），标签与聚焦环从未实现。

修复（同一套"点名即焦点"规则，两端一致）：

- `stage-layout.ts`：`FOCUS_PROP_MIN_PX` 96 → 128，新增 `FOCUS_PROP_GAIN
  = 1.12` 与 `focusRingRadius(sizePx) = 0.62×size + 8`，两件道具的体量与
  环几何只有一个出处；
- Puppet2D：焦点道具画 accent 聚焦环（5px）+ 第二层 accent 光晕，保留
  脚下光池；
- ThreeActionStage：Scene 新增 `narration` 与 `propLabel`（装配层只传原始
  信息，焦点判定仍在渲染层做），按与名条同一套"世界 → 屏幕"换算给动作
  球挂白底 accent 描边的"皮球"标签，焦点时加同款聚焦环；
- **落地锚点随之修正**：焦点放大会让圆心升高，重心平移 `(orig−new)/2`
  使底边仍踩在地面；不改的话 75px 道具放大到 128px 会下沉半颗球。
  预览夹具里也把 y 从"地面"改回协议约定的"中心高度 = size/2"。

确定性抽帧：`PuppetFocusPropPreview` frame-45（红球 + 蓝环 + 皮球标签）、
`ThreeDribbleGuestsPreview` frame-60（3D 球环 + 皮球标签）。回归：
`stage-layout.spec.ts` 钉住 128 下限、增益与环径区间。真实重放（任务 95）
结论见下条。

### P15 动作声明被写法作废 + 否定情绪漏检（2026-12-05，真实重放任务 95 后）

任务 95 拿 74 分（修复轮因浏览器进程启动失败被跳过），暴露三类问题，
其中两类共用一个根因：

- **scene-4「小熊在旁边拍手欢呼」三帧都没有小熊**，画面退回矢量
  ActionStage。对比任务 94：同样是 dribble，94 写 `propId:"ball"`，95 的
  分镜写了 `propId:"皮球"`（照抄标签）。`normalizeSceneInteraction` 的
  三维道具违约检查把 propId 当词表 id 严格比对，于是**整个 interaction
  被丢弃**——2D/3D 舞台、配角、情绪一起消失，只剩 rawFigure 的矢量插画。
  修复（**按命名空间解析，不维护别名表**）：propId 是引用，合法来源只有
  两个——本幕 `props[]` 声明（id/展示名，中文标签照抄即可）或动词自己的
  布景 mesh（`ACTION3D_PROP`：slide/ball）。`action3dPropViolation` 只在
  "写成**另一个** mesh"（dribble 写 slide）时为真；认不出的名字交给
  action3d-registry 按动词取 mesh。引用写错**不再作废 interaction**（作废
  才丢演员），只在生成期经 `action3dPropViolations(scene)` 回喂：mesh 冲突
  或"声明的 props[] 里没有它"都会被列出，模型下一轮改引用或改动词。
  早期版本在 `prop-lexicon` 里加 `canonicalPropId`（id/标签/别名/endsWith
  猜测）属于枚举式修补，已删除；词表保持只读兼容层的定位。
- **scene-2「小兔不开心」仍是笑脸**：情绪极性改为**合成**——SAD 只登记
  词根，正面词（开心/高兴/笑/兴奋/快乐…）被邻近否定（左侧不/没/别/未，
  右侧变少/减少/没了…）时算**负面证据**，不再往 SAD 词表补"不开心/
  不高兴"这类反义外壳。`firstHappyIndex` 跳过被否定的出现（避免凭空造出
  sad→happy 反转点），`firstSadIndex` 取"词根命中"与"否定位置"的最早值。
- **P14 过度触发**：scene-2 的粉色强调环套在了滑梯上。焦点规则从
  "标签是旁白子串"收紧为"标签是子串**且**道具在前景层
  （`groundPropLayer(p.size, ACTOR.standHeight) === 'front'`）"——滑梯、
  桌子这类大件布景只留名条，不再抢讲解主体；手上的道具仍走 `carry`
  的独立焦点分支。

回归：`scene-interaction.spec`（皮球引用保留、mesh 冲突/未声明引用回喂、
动作不再被丢弃）、`mood-arc.spec`（否定与减量都合成负面证据，含未入表的
「兴奋」）、`prop-lexicon.spec`（词表只读兼容层）。

**真实重放（任务 96，同题「在幼儿园学会分享」）**：round-0 81 分，唯一
blocker 是 scene-4「一起抬积木举过头顶」仍走旧双人矢量舞台；参数修复轮
后 round-1 **82 分通过、0 blocker**（scene-1/3/5/6 均有 minor/major 改进
项落在既有 backlog，不属于本项）。

**真实重放（任务 98，命名空间解析版）**：round-0 71 分（字幕截断、
坐/站、攀爬时序 4 个 blocker），修复轮后 round-1 **82 分通过、0 blocker**。
本轮恰好走到 P15 的关键路径：scene-4 分镜写的是 `dribble:皮球`，且
`props[]` 声明了「皮球」——即任务 95 丢演员的同一种写法。画面完整保留
小熊 + 3D 拍球皮球 + 两只配角 + 皮球焦点环与名条，QA 86 分、无 blocker
（仅 minor：焦点未随旁白转到小兔/小老虎、配角无参与动作）。情绪侧
scene-2「心里有点孤单」判定 sad、scene-4「快乐也变多了」按正面证据
处理，均符合旁白语义。证明"引用解析 + 合成极性"在端到端链路成立。

本轮实际触发的证据：scene-5 三维皮球保留粉色聚焦环 + 「皮球」标签
（P14 无回退）；scene-2 强调环落在前景积木上而非滑梯（焦点收紧生效）。
需如实说明（任务 96）：那一轮模型把 dribble 的 propId 写成了 `ball`、
分镜里也没有「不开心」，所以两条路径当时只有单元测试证据；任务 98
补上了真实回放证据（见上）。

下一项转入 P16（坐姿悬空）。

### P16 段落切换不得把姿态高度"抬回"站姿（2026-12-05，真实重放任务 96 后）

任务 96 的 QA（两轮都点名）：「小熊双脚离地、身体悬空，像漂浮而非坐下」。
scene-2 的分镜是 `[speak, sit]` 两段序列，抽三帧可以看到：前两帧正常站立，
第三帧腿已摆成坐姿、髋部却停在站姿高度。

根因在 Puppet2D 的序列拼接：每段用 `carry = 上段终点 − 本段起点` 保证位置
连续，其中 **y 也一并继承**。`sitPose` 把"坐下"编码为 root 从 0.66 降到
0.28——这是**姿态高度**而不是路径终点；被 carry 抬回 0.66 后，腿摆成坐着、
身体悬空。同理反向的 `climb → point` 又确实需要继承高度（否则从滑梯顶
瞬移回地面），所以不能一刀切去掉 y。

修复规则（数据驱动，兼容两种情形）：**只有上一段收尾时双脚真的离地
（`prevFeetLow > 0.12`），下一段才继承高度**；否则高度归零、由本段自己的
pose 决定。x/z 连续性保持不变。这样 `speak→sit` 是平滑坐下，`climb→point`
仍站在滑梯顶。接缝帧仍走 8 帧 `blendPose`，root 一起混合，所以坐下是过渡
而不是跳变。

确定性抽帧：新增 `PuppetSitSeamPreview`（`[speak 60f, sit 60f]`），
frame-64（接缝后 4 帧）膝盖弯曲、脚踩地面；frame-100 坐定、臀部贴地。
`PuppetSitPreview` 单独坐姿帧作为对照。规则抽成纯函数 `sequenceCarryY`
（pose.ts），`test/unit/sequence-carry.spec.ts` 钉住四种情形（踩地不继承、
爬高继承、首段不继承、容差边界）。

**真实重放（任务 97，同题）**：round-1 **83 分通过、0 blocker**。scene-2
坐姿帧里臀部与腿贴着地面、阴影在身体正下方，QA 不再报悬空（该幕 88 分，
只剩「抬头看看四周没演出来」这类动作粒度 minor）。P16 的判定规则由真实
分镜的 `[speak, sit]` 序列走到。

### P17 气泡跨旁白句子不消失：时间窗取自字幕时间轴（2026-12-05，真实重放任务 98 后）

任务 98 round-1 通过 82 分，但人工看片仍能看到同一类缺陷：多动作幕里说台词
的那一段过去之后，气泡仍挂在画面上直到整幕结束；模型偶尔还会写一句旁白里
根本没有的台词，屏幕上出现没人念过的字。两者是同一个根因——**气泡只有出场
时刻（`interaction.speechAt`），没有收场时刻，也没有和"这句话在哪里被念"的
对应关系**。

判据（不新增词表）：

- **时间轴唯一来源是 `subtitlePages`**（TTS 词边界，字幕轨同一份数据）。
  新增渲染层纯模块 `character/speech-window.ts`：`speechBubbleWindow(pages,
  speech, durationFrames)` 把逐字时间轴摊平后，按"去标点/空白/符号"的
  文本包含关系定位台词，窗口 = **首字发音帧 → 台词末字所在字幕页的收尾帧**
  （下一屏首帧，最后一屏收于场景末帧）；`speechBubbleVisibleAt` 负责帧的
  可见判定。
- **三种结果，调用方各有明确回退**（不整结构丢弃）：`timed` 按真实窗口显示；
  `ungrounded`（台词不是旁白原文）与 `untimed`（旧任务拿不到词边界、无配音）
  都走旧行为，生成期另有 `speech-ungrounded` 审计回喂模型要求逐字引用旁白。
- Puppet2D 的 overlay 增加 `overlayUntil`：出现用原有 `overlayFrom` 淡入，
  收场用**固定 5 帧**淡出（首轮实现按幕长 0.04 摊出 0.4 秒半透明，QA 抽帧
  正好落在淡出中途，把"半透明"判成文字对比度不足——退场只该是一闪）。
  `ActionStage`（递接/说话/指认）与 `VectorPerformanceStage` 的气泡同样先过
  `speechBubbleVisibleAt`；没有时间轴的幕保持原有 `speechAt → 幕末` 行为。
- 生成契约提示词补一条：气泡台词必须是本幕旁白真实说出的话（标点不计），
  把对话写进旁白（`小兔说："谢谢"`）再把引语抄进 speak 动作。
- `scene-contract-prompt` 与 `narration-staging` 同一口径：`speech-ungrounded`
  只报"去标点后不在旁白里"的台词，不把标点差异判成编造。

**真实重放（任务 99，同题）**：round-0 **84 分通过、0 blocker、0 修复轮**。
scene-2 的台词「给你玩吧」在 15.0s 完全不透明、15.6s 正处于淡出、16.0s 起
整幕剩余时间不再出现（QA 的 83% 帧确认消失）；剧本台词全部是旁白原句。
该轮 QA 的 50% 帧恰好落在 0.42 秒淡出中途，判了一条"气泡文字对比度不足"
major——这正是把收场改成固定 5 帧淡出的依据，修复后以任务 100 重放验证。

**重放（任务 100，同题）**：round-0 **87 分通过、0 blocker、0 修复轮**。
唯一声明了台词的 scene-1 在 50% 抽帧仍能看到气泡完整不透明，淡出修复未再
触发对比度 major。QA 另提 scene-5"旁白里小兔说谢谢你但画面没有气泡"，核查
剧本后确认该幕 `performance.actions` 只声明了 `handover`、根本没有 speak
动作（narration 里的引语从未被转成台词），属于剧本漏声明，不是时间窗失效；
不为此新增词表或按句强制补气泡，保留由生成契约提示词引导、QA 如实反馈的
链路。P17 机制以任务 99 的跨句淡出证据为准。

### P18 幕内逐句焦点：表演舞台也要跟着拍走（2026-12-05，任务 100 后）

任务 100 的 87 分里，低分幕的缺陷同源：旁白三句话（"自己玩→一起抬→越搭越高"）
配的是一条整幕动作，画面只在第一句有变化；第三帧与第二帧抽帧相同，焦点也只能
按"标签是否出现在整幕旁白里"常亮（P5/P14 的 `isFocusProp`）。分镜其实已经逐句
声明了 `beats`（`sentenceIndex/focus/motion`，任务 100 六幕的 focus 全部落在本幕
演员 label 或道具 name 上），但只有画板/关系图舞台消费它，表演舞台（Puppet2D、
ActionStage）完全忽略——和 P17 同类：**已声明、按句对齐的数据没有到达渲染层**。

判据（不新增词表）：

- **按拍焦点，落点限定在已声明命名空间**：本幕演员 label、道具 name、手持道具
  label。`focus` 与它们**精确相等**才强调；不相等就当这一拍没有点名（不猜别名、
  不按旁白子串兜底）——没被点名的拍只是不强调，不是错误。
- **motion 只决定强调通道**：`focus-ring` 画强调环/光池；`spring-pop`/`swell`
  给一个短促的放大回弹；其余（`camera-push`/`fade-rise`/`stagger`/`trace-on`）
  只给光池。包络固定：入场 6 帧、收场 5 帧、弹跳 18 帧内回到 1，确定性可抽帧。
- **旧分镜保持旧行为**：没有 `choreography`（无 beats 的缓存分镜）时，焦点仍是
  "标签是整幕旁白子串"（`isFocusProp`），逐像素不变。
- 实现面：新纯模块 `character/beat-focus.ts`（`beatFocusAt` + `focusEnvelope`）；
  Puppet2D 增加 `focus` cue 与 `mainLabel`/`coStar.label`（名条是合并文案，
  不能拿来匹配），地面道具、手持道具、主角/副角色共用这一条判据；ActionStage
  的演员与道具同样按拍强调。三维与矢量舞台本轮不动（见非目标）。

**验收**：`beat-focus.spec.ts` 覆盖窗口边界、未匹配 focus、无 cues、包络单调；
模板字符串断言表演舞台消费 `beatFocusAt`；真实重放任务 102 抽帧确认同一幕内
焦点随句子移动、后段帧不再与前一帧相同。

**重放（任务 102，同题「在幼儿园学会分享」）**：round-0 **84 分通过、0 blocker、
0 修复轮**；分幕 scene-1:78 / scene-2:86 / scene-3:82 / scene-4:90 / scene-5:90 /
scene-6:76，六幕全部 `interaction.puppet`，走 Puppet2D。编排层编译出的 `props.json`
逐拍 `choreography.beats` 与抽帧一一对上：

- scene-2（小兔 3-135 / 红色小汽车 150-211 / 小熊 225-285）：16.7% 帧亮小兔
  （脚下粉色光池 + 名牌高亮），50% 帧亮红色小汽车（车下光环），83.3% 帧亮小熊
  （脚下光池）——同一幕内焦点随三句旁白依次移动；改动前这三个名字都出现在整幕
  旁白里，会被 `isFocusProp` 整幕常亮。
- scene-3（红色小汽车 3-142 / 小兔 156-284）：16.7% 帧手持的红色小汽车背后有光晕，
  83.3% 帧焦点移到接过玩具的小兔，覆盖 carried prop 与副角色两条强调通道。
- scene-4 / scene-5（单道具 积木 / 皮球 焦点迁移 + swell / spring-pop）各 90 分。

QA 另有四条 major 与时间窗无关，属素材或分镜声明缺口：scene-1 背景缺"热闹操场"、
scene-3 缺弯月笑眼表情、scene-6 旁白列举三件玩具但 `beats` 只点名小熊/小兔、玩具
没有进入焦点命名空间（与任务 100 scene-5 同类，不为此新增词表、也不按旁白列举强制
高亮）。任务 101 因请求体中文在传输中被替换成 U+FFFD、生成跑题为"动物和数字"且无
beats，判为无效重放并丢弃，不计入验收。

## 6. 非目标

- 不新增按课程/主题/具体名词判断的分支；
- 不引入新的素材库或 2.5D 方案（P2）；
- 不改动 QA 通过阈值与 rubric 评分维度。
