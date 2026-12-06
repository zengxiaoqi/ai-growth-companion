# P0-A 实施设计：声音栈与确定性门禁

> 状态：实施中（2026-12-05 起）
> 上游方案：`docs/video/Blender高质量3D视频生成方案.md` §4.4 / §4.5 / §14 P0-A / §15
> 范围：仅 P0-A。Blender（P0/P1）、Forma（P0-F）、风格维度（P2-A）不在本次。

## 1. 决策（已与用户确认）

| 项 | 决定 |
| --- | --- |
| 实现来源 | vendor Lemo-Opuscar 的 **MIT 代码**（固定 commit `439b98af08b04400f8fd8a8dd19cd773c0c96532`），不引入任何 `.md`（CC BY-NC 4.0） |
| ASR 回环 | 本机安装 faster-whisper + 模型，真实跑通 |
| 形态 | 独立 worker 进程（Node API + Python DSP），不进后端容器 |
| 默认 | 全部能力默认关闭；新增门禁先 `warn`，`block` 需单独决策 |

### 1.1 vendor 范围与授权

只复制代码文件，逐个核对 `REUSE.toml`：

| 文件 | 授权 | 用途 |
| --- | --- | --- |
| `core/audio/sfx.py` | MIT | 程序化拟音 + 混音工具（`add`/`compress`/`limit`） |
| `core/audio/pluck.py` | MIT | Karplus-Strong / 模态合成（kalimba、music_box）配乐 |
| `core/render/mux.sh` | MIT | 两遍 loudnorm + 4× 过采样限幅 + 真峰值复编 |
| `core/tts/asr_check.py` | MIT | faster-whisper 旁白回环 |

**不复制**：任何 `*.md`、`core/fonts/**`（OFL）、`core/assets/**`（Poly Haven CC0，本方案用不到）、
`core/render/{browser,page,serve,slot,still,video,events}.mjs`（其渲染器，方案明确不替换 Remotion）、
`core/tts/{tts,tts_zh}.py`（我们用现有 Edge TTS）、`core/image/**`、`core/three/**`、`core/post/**`。
`styles/*/demo/tools/cuecheck.*` 是**逐片 demo 工具**（依赖该片的 timeline 导出），不 vendor；cue 对齐按 §5.2 自测。

vendor 目录附 `LICENSE-MIT.txt`（原样）与本仓库自写的 `NOTICE.txt`（来源、commit、授权边界、未复制内容）。

### 1.2 不引入采样库

`sampler.py` 需要 `tools/fetch.sh instruments <lib>` 下载 0.3–1.4 GB 采样库并逐片 CREDITS。
配乐改用 `pluck.py` 的模态合成（kalimba / music_box）：零外部素材、零署名负担、结果确定。
因此 P0-A 不 vendor `sampler.py`。

## 2. 架构

```text
LessonVideoQueueService.generateByDynamicRemotion()
  ├─ remotionRender.renderGeneratedComposition()  →  { timeline, cueSheet }   （cueSheet 由最终 props 派生）
  ├─ 视觉 QA / 参数修复（现有，语义不变）
  ├─ (VIDEO_AUDIO_STACK=on 或 ASR 门禁开启) AudioStackService
  │    ├─ stage()：把成片复制进产物根（这份就是旁白-only 音源，ASR 回环用）
  │    ├─ POST /v1/audio-jobs → 轮询 → DELETE 取消
  │    └─ 成功：把母带片写回 outputPath；失败：保留原片 + 记录 degradedTo/reason
  ├─ DeterministicGatesService（readcheck / cuecheck / asr / loudness / blackdetect）
  └─ 读 buffer → 现有缓存发布
```

**为什么接在视觉 QA 之后**：声音不改画面（视频流逐字节不变，见 §4.3），QA 抽帧评审的仍是最终画面；
只做一次混音，避免被丢弃的修复候选也去混音。

**为什么只接 dynamic-remotion**：`GeneratedLesson` 的场景排布是 `sceneStarts()` 累加
（`video-generation-agent.service.ts:2435`），cue sheet 可由最终 props 精确推导。
其它引擎（`remotion` 模板走 `TransitionSeries`、hyperframes、dsh、agent-remotion）没有同一份时间轴推导，
本次显式记 `skipped: engine-not-supported`，不做猜测。

**ASR 的音源是成片，不是逐幕 mp3**：暂存的那份成片在混音前就是纯旁白，worker 按场景帧窗
（`-ss startSec -t durationSec`）切段送 Whisper。这样不需要为回环另存一份旁白文件，
也不会因为"另存的那份和成片不是同一次合成"而比错东西。

## 3. cue sheet（后端 → worker 的唯一时间轴）

由 `prepareGeneratedPropsWithAudio()` 在拿到 TTS 词边界后生成，与渲染用的是同一份 props，不新建时间轴。
实现：`src/backend/src/modules/learning/video/audio-cue-sheet.ts`（纯函数，单测覆盖）。

```ts
type AudioCueSheet = {
  fps: number;
  durationFrames: number;
  scenes: Array<{
    sceneId: string;
    startFrame: number;       // 影片帧，= 场景槽累加（与模板 sceneStarts 同口径）
    durationFrames: number;   // 场景槽帧数 = max(90, scene.durationFrames || 180)
    narration: string;
    speechFrames: number;     // 该幕配音时长（帧）；没有配音为 0
    subtitlePages: Array<{ tokens: string[]; starts: number[] }>;  // 场景内相对帧
  }>;
  /** 影片帧；键只来自两个封闭集，scene 起点为空串 */
  cues: Array<{ frame: number; kind: 'scene' | 'beat' | 'action'; key: string }>;
  /** 画面里有事件、但键不在封闭集里的：只记录，不出声 */
  unmappedKeys: string[];
};
```

- 拍：`scene.choreography.beats[].startFrame` + `motion`，以及 `scene.scenePlan.beats[].frameSpan[0]`。
- 动作：`scene.scenePlan.actions[].frameSpan[0]` + `primitive`，以及 `sceneGraph.nodes[].swell`
  对应原语 + `actionAnchors[node.id].start`（`anchorSigns === false` 时整条不下发）。
- 帧落在场景槽外或影片外的一律丢弃；同一 `frame|kind|key` 去重；按帧排序。
- **不落 `narrationFile`**：ASR 的音源是暂存的旁白-only 成片（见 §2），窗口由 `startFrame/durationFrames` 推。

## 4. 声音栈

### 4.1 worker

```text
src/audio-worker/
  package.json / tsconfig.json
  src/server.ts        # 私有 HTTP API：POST/GET/DELETE /v1/audio-jobs、POST /v1/asr-checks
  src/job-schema.ts    # zod：audio job / asr job
  src/paths.ts         # 产物根 + 路径逃逸校验
  src/runner.ts        # 子进程、超时、取消、进度
  audio/build_mix.py   # 旁白提取 + 配乐 + 拟音 + 闪避 → mix.wav + cues.json
  audio/asr_lines.py   # mp3 → wav 归一化，喂 vendored asr_check.py
  vendor/lemo-opuscar/ # 见 §1.1
  .venv/               # 独立 Python 环境（不进后端容器）
```

- 共享密钥 `Authorization: Bearer`，默认只绑 `127.0.0.1`；并发 1；请求体、时长、磁盘有上限。
- 输入输出路径一律相对产物根，worker 侧再次校验（拒绝 `..`、绝对路径、符号链接逃逸）。
- 取消必须杀掉真实子进程树（Python / ffmpeg / mux.sh）。

### 4.2 混音（`build_mix.py`）

1. **旁白**：从成片音轨解出（`ffmpeg -vn -ac 2 -ar 48000 -f f32le`）。不重排、不重定时，sync 与成片逐样本一致。
2. **配乐**：`pluck.py` 模态合成，五声音阶模板；速度与乐句由 cue sheet 的拍点/场景边界派生，不让 LLM 作曲。
3. **拟音**：`scenePlan.actions[].primitive`（15 个封闭原语）与 `choreography.beats[].motion`（8 个封闭预设）
   → `sfx.py` 的固定映射表。键不在表内 = 不发声（不是错误）。
4. **闪避**：用旁白包络做侧链压低配乐（不引入第二套时间轴），旁白优先。
5. 输出 `mix.wav`、`cues.json`（每个 cue 的精确采样偏移）；出处文本随 `result.json` 的 `credits` 字段返回，
   由后端在发布时写成片旁挂文件（见 §10.7）。`credits` 只声明这一片真的合成过的东西：
   配乐/拟音关掉时不写"已合成"，母带链路始终会跑，所以代码署名恒在。

### 4.3 母带

`mux.sh` 会用 libx264 重编视频并按 full-range 输入做色彩处理，直接喂 Remotion 成片会引入二次编码与色彩风险。
因此：

1. 用 `ffmpeg -f lavfi` 生成与成片**等时长**的极小代理视频；
2. `sh vendor/.../mux.sh proxy.mp4 mix.wav mastered.mp4 30 0`（`grain=0`）→ 只取其音频链；
3. `ffmpeg -i 原片 -i mastered.mp4 -map 0:v -map 1:a -c copy final.mp4`。

结果：**视频流与今天逐字节相同**，音频换成两遍 loudnorm + 限幅后的母带。
ffmpeg 必须 ≥7（`mux.sh` 自检）；后端捆绑的 `ffmpeg-static` 是 6.1.1，worker 用系统 ffmpeg（`AUDIO_WORKER_FFMPEG`）。

## 5. 确定性门禁

独立版本号 `DETERMINISTIC_QA_VERSION = 1`，与 `RENDERED_QA_VERSION` 语义分开。
每个门禁独立开关，模式 `off | warn | block`，默认 `off`。

| 门禁 | 实现 | 证据 |
| --- | --- | --- |
| `VIDEO_READCHECK` | 纯函数：每页字幕停留 ≥ 中文字数÷4.5 + 1.5s，且 ≥ 语音时长 + 0.6s；末页按场景收尾帧计。**量的是渲染出来的窗口**（`displayStart` → 下一页 `displayStart`），与模板共用同一套换页口径 | 每页 required/actual/帧差 |
| `VIDEO_CUECHECK` | worker 对**合成后的配乐/拟音 stem** 解码测能量起音，与 cue 帧比较；容差 `VIDEO_CUECHECK_TOLERANCE_FRAMES` | 每 cue 偏差帧数、max |
| `VIDEO_ASR_CHECK` | vendored `asr_check.py`（faster-whisper，`--lang zh --model small`），逐幕旁白回环，数字按数值比 | 每行 want/got/why |
| `VIDEO_LOUDNESS_CHECK` | 成片 `ebur128`：实测 I / LRA / 真峰值与 **worker 的 masterTarget** 比（目标由 `mux.sh` 解析，后端不另配） | 实测值与偏差 |
| `VIDEO_BLACKDETECT` | 成片 `blackdetect` | 命中区间 |

后三项中，ASR 走 worker（Python + 模型），响度/黑帧在后端用 ffmpeg 直接测成片。

**同音字二次判定（pinyin）**：Whisper 把「数轴」写成「树轴」、「到达」写成「到打」是转写噪声，不是旁白念错。
逐字相似度不达标时，再用 `pypinyin` 把 want/got 都转成拼音比一次——**只放宽"字"，不放宽"数字"**
（数字仍走 vendored `zh_tokens`/`compare` 的数值比较）。判定只允许把"字不达标"变成通过，不能反向放水；
证据里同时留 `charOk` 与 `pinyinOk`。`pypinyin` 缺失时该门禁**失败**，不静默当通过。

**"不适用"与"失败"必须分开**：
- 声音栈被配置关掉 → `cuecheck`/`loudness` 记 `skipped`（没有母带可比），不算失败；
- 开关开着却降级了（worker 不可用等）→ 记**失败**：成片真的没有母带。
- ASR 只看 worker 是否可达（地址 + 密钥），**不被 `VIDEO_AUDIO_STACK` 开关连坐**——回环不需要配乐。
- 没被测到的 cue（键不在映射表，本来就不发声）不算错。

## 6. 失败与降级（不破坏“永远能出片”）

- worker 不可用 / 超时 / 取消 / 非法 job / 母带失败 → **保留原片**，写
  `qaEvidence.audio = { applied: false, degradedTo: 'no-audio-stack', reason }`。
- 门禁 `warn` 只写证据；`block` 才失败，且需要显式配置。
- 取消与过期写回沿用现有 `attemptToken` / `updateTaskAttempt` / `throwIfVideoAborted`。

## 7. 缓存

`computeCacheKey()` 增加两段：声音栈（`AUDIO_STACK_VERSION` + enabled/music/foley）与门禁
（`DETERMINISTIC_QA_VERSION` + 各门禁模式）。配置变更即缓存失效。
字幕停留（§10.6）同样入键：`SUBTITLE_HOLD_VERSION` + `SUBTITLE_HOLD` 开关——同一份分镜在开/关停留时
字幕时间轴与场景时长都不同，旧成片不可复用。
不引入 worker 版本探测：worker 版本与成片内容无关，探测还会在 worker 不可达时让缓存键无谓抖动；
需要区分实现时用后端侧的 `AUDIO_STACK_VERSION` 常量。
不变量：缓存种子只由**作者内容 + 配置 + 素材**决定。出片链路写回渲染产物时只落派生键、且不得推动
`content.updatedAt`（§10.8）——否则每一轮渲染都会作废自己的缓存。

## 8. 配置

```dotenv
VIDEO_AUDIO_STACK=off
VIDEO_AUDIO_WORKER_URL=http://127.0.0.1:3102
VIDEO_AUDIO_WORKER_TOKEN=
VIDEO_AUDIO_ARTIFACT_ROOT=storage/audio-jobs
VIDEO_MUSIC=on
VIDEO_FOLEY=on
VIDEO_AUDIO_JOB_TIMEOUT_MS=600000
VIDEO_ASR_JOB_TIMEOUT_MS=1200000

VIDEO_READCHECK=off
VIDEO_CUECHECK=off
VIDEO_ASR_CHECK=off
VIDEO_LOUDNESS_CHECK=off
VIDEO_BLACKDETECT=off
VIDEO_CUECHECK_TOLERANCE_FRAMES=2
VIDEO_LOUDNESS_TOLERANCE_LU=1
VIDEO_LOUDNESS_PEAK_TOLERANCE_DB=1
VIDEO_BLACKDETECT_MIN_SEC=0.5
VIDEO_ASR_MODEL=small
VIDEO_ASR_THRESHOLD=0.92

# 字幕停留（§10.6）：页边界插静音补足 readcheck 要求的停留时长；off 时保留原始时间轴
SUBTITLE_HOLD=on
```

没有 `VIDEO_MASTER_LUFS`：母带目标由 `mux.sh` 决定（`I=-14 / TP=-1.2 / LRA=11`），
worker 启动时解析成 `masterTarget` 并在 `/v1/health` 与 job 结果里回传，后端只做比对。

## 9. 验收（真实产物，不看状态字段）

- [x] worker 用真实成片跑通：混音 → 母带 → 视频流 hash 与原片一致，音频可播。
      任务 104：job `audio-task-104-1796467097354` succeeded，`streamMd5Before == streamMd5After`，`unchanged: true`；已发布成片音轨可解码（aac 64.256s）。
- [x] 声音失败时任务仍出片，`degradedTo` 与原因可查。
      任务 103（修复前）：`applied=false` + `degradedTo=no-audio-stack` + 原因原文，任务仍 completed。
- [x] 五个门禁各有可复现输出；`warn` 模式不改变现有任务结果。
      任务 104：cuecheck / loudness / asr / blackdetect 通过，readcheck 失败但 warn 未拦，任务 completed；任务 105：cuecheck / loudness 记 `skipped`，ASR 仍跑。
- [x] `VIDEO_AUDIO_STACK=off` 时成片与改造前一致（视频流 + 音频流）。
      任务 105：`applied=false` / `reason=disabled`，没有产生 worker job；已发布成片实测 −19.8 LUFS，与同内容未母带渲染输出（−19.7 LUFS）一致，音频流没被母带处理。
- [x] 现有 2D / Three.js 课程与未开启声音的任务无回归（单测 + 一次真实重放）。
      单测：三个新 spec 22 例、`lesson-video-queue.service.spec` 79/79、`tsc --noEmit` 干净；真实重放：任务 105（声音栈关闭）completed，QA 89。
- [x] vendor 目录不含任何 `.md`/字体/采样库；`NOTICE.txt` 记录来源与授权边界。
      实际只有 4 个原样拷贝的 MIT 文件（`audio/sfx.py`、`audio/pluck.py`、`render/mux.sh`、`tts/asr_check.py`）+ `LICENSE-MIT.txt` + 自写 `NOTICE.txt`。
- [x] 逐片 CREDITS 随成片交付，且只声明这一片真的合成过的东西。
      任务 109 / 110 发布时生成 `<cacheKey>.compat.CREDITS.txt`（236 B，与 `qaEvidence.audio.credits` 逐字一致）；
      维护节拍给缺旁挂文件的成片补齐（109 删掉后补回；104 / 106 用各自证据原文补齐）；过期回收时成片与 CREDITS 一起删除。
      配乐 / 拟音关闭时 credits 不写"已合成"（真实 worker job 验证，见 §10.7）。

## 10. 实施记录

### 10.1 改了什么

- **vendor**（`src/audio-worker/vendor/lemo-opuscar/`）：见 §9 最后一条。
- **worker**（`src/audio-worker/`，独立进程，不进后端容器）
  - `src/server.ts`：共享密钥 + 产物根路径二次校验；成功/取消即清理 workdir，**失败保留现场**（最近 5 份）。
  - `audio/build_mix.py`：旁白提取 → 配乐/拟音合成 → 侧链闪避 → 限幅 → 两遍 loudnorm 母带 → 视频流 md5 校验后合流。
  - `audio/asr_lines.py` + `audio/pinyin_check.py`：逐幕旁白回环 + 同音字二次判定。
  - `audio/test_build_mix.py`：不变量回归测试（stdlib `unittest`，不引入新依赖）。
- **后端**（`src/backend/src/modules/learning/`）
  - `audio-stack.service.ts`：staging、audio job、ASR job、降级证据；`AudioJobError` 携带 jobId。
  - `video/audio-cue-sheet.ts`：从"渲染实际用的那份 props"派生 cue 表（拍点 / 动作原语 / 场景边界 + 每幕语音帧）。
  - `video/read-check.ts`：字幕停留纯函数门禁。
  - `deterministic-gates.service.ts`：五个门禁 + `off | warn | block`，`skipped` 与 `failed` 分开记。
  - `remotion-render.service.ts`：`renderGeneratedComposition` / `prepareGeneratedPropsWithAudio` 返回 `{ timeline, cueSheet }`；私有 `toText` 抽到 `video/text.ts`，作为"会被念出来的文本"的唯一归一化。
  - `lesson-video-queue.service.ts`：QA 门禁之后调用 `applyAudioStackAndGates`；cacheKey 纳入声音栈与门禁配置；降级产物不可复用。

### 10.2 真实重放证据

重放实例：`PORT=3011` + 独立 `DB_PATH` + 独立实例锁（不动用户自己的 :3001），dynamic-remotion，contentId 111 / childId 2，五个门禁全 `warn`。

| 任务 | 声音栈 | 结果 |
| --- | --- | --- |
| 103 | on | completed / QA 85 / qaRounds 1。**降级**：`degradedTo=no-audio-stack`；cuecheck+loudness 记 `audio-stack-degraded` 失败；ASR 6 幕 0 mismatch（3 行靠拼音放行）；blackdetect 通过；readcheck 12/14 页不足 |
| 104 | on | completed / QA 84 / qaRounds 1。**生效**：视频流 md5 前后一致（`93815997104bd65bc12b20eff484054c`）；母带实测 −14.0 LUFS / TP −1.6 / LRA 3.1；cue 19 个（15 实测 / 4 masked / 0 silent），最大偏差 0.016 帧；配乐 56 音符 + 14 重音、拟音 33 个；cuecheck / loudness / asr / blackdetect 通过，readcheck 13/13 页不足（warn，未拦） |
| 105 | off | completed / QA 89 / qaRounds 0。`applied=false` / `reason=disabled`，无 worker job；cuecheck+loudness 记 `skipped`；ASR 仍跑（0 mismatch）；readcheck 16 页中多数不足（warn） |

独立实测（`ffprobe` / `ebur128` / `blackdetect`，不采信 worker 自报值）：

- 104 已发布成片：h264 1280x720 / 1928 帧 / 64.267s，aac 64.256s，**I=−14.1 LUFS / LRA 3.1 / Peak −1.5 dBFS**，无黑场。
- 105 已发布成片：h264 1280x720 / 2207 帧 / 73.567s，aac 72.810s，**I=−19.8 LUFS / LRA 4.0 / Peak −6.3 dBFS**，无黑场；同内容未母带渲染输出为 −19.7 / 3.9 / −6.5。

### 10.3 声音栈 NaN 降级：根因与修复

**根因**：`build_mix.duck_gain()` 对 `uniform_filter1d(narration²)` 的结果直接 `np.sqrt`。平方的滑动均值数学上非负，但 `uniform_filter1d` 用累加器做加减，静音段会留下 −1e-16 量级的抵消残差；`sqrt` 把残差变成 NaN，`np.percentile` 再把 NaN 传染成参考电平，整条闪避增益曲线全为 NaN → music/foley stem 全 NaN → `levels.musicRms` / `stemRms` 为 NaN → `json.dumps` 写出非法 JSON → Node 解析失败 → audio job 失败 → 后端降级出片。

**证据**：真实渲染输出上 `uniform_filter1d` 的负值数为 526,724（任务 103）、208,461（任务 104 round-0）、345,981（任务 104 修复轮），整条增益全 NaN；已发布 `.compat.mp4`（AAC 重编码）上为 0 —— 这解释了为什么用已发布文件复现时看不到问题。

**修复**（都作用在机制上，不针对某个样例）：

1. `duck_gain` 开方前 `np.maximum(..., 0.0)`；最终增益 `np.clip` 到 `[floor, 1]`，让"闪避只降不升"精确成立（同一残差也会让增益偶尔略大于 1）。
2. `build_mix.py` 在每个阶段加 `require_finite` 不变量（旁白解码、每个 cue 的合成音、电平匹配、闪避增益、stem、限幅前后），非有限值以"阶段 + 首个坏样本位置"失败；result / cues JSON 用 `allow_nan=False`，不可能再写出非法 JSON。
3. worker 失败保留现场（最近 5 份 workdir，含 `job.json` / `result.json` / 中间产物），非法 JSON 错误带尾部片段，job 记录返回 `workdir`。
4. 后端 `AudioJobError` 携带 jobId 并写入 `qaEvidence.audio.jobId`，失败现场按 jobId 可查。
5. 缓存正确性：声音栈降级的产物不再被 `findReusableTask` 复用（cacheKey 声称声音栈已生效，那份成片却可能没有母带）。

**回归测试**：`src/audio-worker/audio/test_build_mix.py`（5 例）覆盖负残差机制、增益有限且落在 `[floor, 1]`、静音段满增益、`require_finite` 报出阶段与首个坏样本。

### 10.4 未覆盖路径与已知问题

- **只有 dynamic-remotion 提供逐幕 cue 表**。固定 `remotion`、`agent-remotion`、`dsh`、`hyperframes` 的成片现在走**整片级 cue 表**（见 §10.5）：母带、配乐铺底、响度与黑场照跑，readcheck / asr / cuecheck 记 `skipped`；要拿到逐幕证据仍需这些引擎补齐 `subtitlePages` / 拍点 / 旁白时间轴。
- **readcheck 是真实质量发现，不是门禁误报**：两次重放里字幕页停留普遍不足（要求"字数÷4.5 + 1.5s 且 ≥ 语音时长 + 0.6s"）。已在 §10.6 修复（页边界插静音 + 门禁改量渲染窗口）；门禁默认仍 `off`。
- **发布路径会重编码**：`ensureBrowserCompatible` 把 full-range `yuvj420p` 转成 720p limited-range `yuv420p`，音频重编为 AAC 96k。声音栈保证的是"worker 输出与输入视频流逐字节一致"；已发布成片的视频 md5 与渲染输出不同（改造前后都一样，不是本次引入）。
- **pinyin 二次判定按整行相似度**：同音字密集时整行仍可能不达标，方向保守（只会继续判失败，不会放水）。
- **Blender 未安装**；P0-A 不含 Blender 路线。
- **已完成任务的缓存复用对 `quick_generate` / `video_lesson` 内容曾永不命中**（已修，见 §10.8）：
  `persistStoryboardToContent` 在渲染期间把分镜写回内容行并抬高 `content.updatedAt`，而 `updatedAt` 是
  `computeCacheKey` 的种子之一，于是每次生成后 cacheKey 都会变。证据：不带 force 再次入队，完成的任务 106 之后
  仍然新建了任务 107、109 之后新建了 110；任务 109 渲染期间观测到 `content.updatedAt` 于 02:10:26 被抬高。
  修复后复用分支恢复可用，CREDITS 补齐仍挂在维护节拍上（§10.7），只是不再是唯一路径。
- **单测现状**：三个新 spec 22 例通过；`lesson-video-queue.service.spec` 79/79；`remotion-render.service.spec` 27/31，剩余 4 条为既有失败（`textToSpeechWithTiming` 以两个参数调用而用例只期望一个，调用点与 HEAD 一致，与本次改动无关）。

### 10.5 补齐：没有 cue 表的引擎也走声音栈与门禁（整片级 cue 表）

**问题**：只有 dynamic-remotion 会在渲染路径里返回 cue 表；固定 `remotion` / `agent-remotion` / `dsh` / `hyperframes` / 第三方成片拿不到 cue 表时，`applyAudioStackAndGates` 整段跳过——这些引擎出的片既没有母带，也没有响度 / 黑场证据。

**边界划分**（按"门禁到底需要什么"拆，而不是按引擎逐个打补丁）：

| 需要 | 能力 / 门禁 | 无 cue 表时 |
| --- | --- | --- |
| 成片时长 | 母带、配乐铺底、响度、黑场 | 用 `ffprobe` 探测真实 fps + 帧数，合成**整片级 cue 表**（一幕覆盖全片，无旁白、无字幕页、无 cue） |
| 旁白时间轴 | readcheck、ASR 回环 | 记 `skipped`（`no-subtitle-timeline` / `no-narration`），绝不因为"没东西可验"记通过 |
| cue | cuecheck | 记 `skipped`（`no-cues`） |

探测不到时长就整段跳过——不拿猜出来的时长去铺底（worker 契约要求 `durationFrames >= 1`）。

**改动**：

- `video/film-timing.ts`（新）：`probeFilmTiming` / `parseFrameRate` / `resolveDurationFrames`；`0/0`、空串、非数字帧率与不可信帧数一律 `null`；10s 超时；取消原样上抛。
- `video/audio-cue-sheet.ts`：`buildFilmLevelCueSheet(timing)`。
- `deterministic-gates.service.ts`：`cueSheet` 改为可选；无 cue 表 / 无字幕页 / 无旁白 / 无 cue 分别记 `skipped`（原实现会把空集合当通过）。
- `lesson-video-queue.service.ts`：`applyAudioStackAndGates` 无 cue 表时探测并合成整片级表；新增 `applyAudioStackAndGatesToBuffer`（落临时成片 → 声音栈与门禁 → 读回 → 删临时文件），在 `processNextTask` 里对"引擎自己没跑过"的成片补一次；`generateVideoBufferWithEngines` 用 `audioStackApplied` 标记 dynamic-remotion 已跑过，避免重复混音。

**真实重放证据**（固定 remotion 引擎的真实成片 `0e4e84fc…-remotion.mp4`，58.47s / 1754 帧，未经过声音栈）：

- 探测：`probeFilmTiming` 返回 `{"fps":30,"durationFrames":1754}`，与 `ffprobe` 一致。
- worker 整片级 job（`scenes=[{startFrame:0,durationFrames:1754}]`、`cues=[]`）：succeeded；视频流 md5 前后一致（`b0aecd892dec7fc8b243f74c1b76aa81`，`unchanged: true`）；母带实测 **−13.9 LUFS / TP −1.6 / LRA 4.1**；配乐 98 个铺底音符（tempo 0.6s）、0 cue、0 警告。
- 真实门禁服务（五个门禁全 `warn`，直接量母带片）：`loudness` 通过（−13.9 vs 目标 −14）、`blackdetect` 通过（无黑场）；`readcheck` / `asr` / `cuecheck` 记 `skipped`；`failed` 与 `blocking` 为空。

**回归测试**：`video/film-timing.spec.ts`（4 例，含探测失败返回 null、取消上抛）、`video/audio-cue-sheet.spec.ts`（+2 例整片级表）、`deterministic-gates.service.spec.ts`（+4 例：无 cue 表 / 无字幕页 / 无 cue 的 `skipped` 口径）、`test/unit/lesson-video-queue.service.spec.ts`（+5 例：整片级补跑、探测失败整段跳过、全关时不落临时文件、入缓存前补跑、dynamic-remotion 不重复混音）。`tsc --noEmit` 干净；worker unittest 5/5。

### 10.6 字幕停留不足：根因与修复（Option A，页边界插静音）

**背景**：§10.4 里 readcheck 报的"字幕页停留不足"是真实缺陷，不是门禁误报。

**两层根因**：

1. **门禁量错了窗口**（口径 bug）：原来量"本页首字发音帧 → 下页首字发音帧"，而模板 `SubtitleTrack` 实际按
   `SUB_PRE_ROLL=6` 提前露出、并受 `SUB_MIN_PAGE=12` 约束。中间页每页多算 6 帧，首页还把首字发音前的时间算进本页——
   门禁比屏幕上真实发生的更宽松。
2. **真实不足**：即使按渲染窗口量也仍然不够。Edge TTS 语速下一页的语音跨度本身就短于"字数÷4.5 + 1.5s"，
   而页边界紧跟下一页首字，没有留出"读完再换页"的时间。

**Option A（用户选定）**：在页边界给旁白插静音，顺延后续页起点与场景时长；**门禁常数不动**
（`4.5 字/秒`、`+1.5s`、`+0.6s`）。

**机制与职责划分**：

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 逐字落点 | `subtitle-timing.ts` | `SubtitleCues` 增加 `words`（每页每个 token 属于第几个词边界），供边界对齐用 |
| 显示起点唯一口径 | `video/subtitle-display.ts`（新） | `SUBTITLE_PRE_ROLL_FRAMES=6` / `SUBTITLE_MIN_PAGE_FRAMES=12` / `SUBTITLE_MAX_CHARS=26` / `SUBTITLE_MAX_LINES=2`；`resolveDisplayStarts()` 被模板与门禁共用 |
| 规划（纯函数） | `video/subtitle-hold.ts`（新） | 页边界对齐到词边界 → 逐页算缺口 → 产出 `cuts`（`atTicks` + `gapFrames`）、顺延后的 `boundaries`、每页 `displayStart`、`minDurationFrames` / `tailFrames`、`unsafeBoundaries` |
| 拼接 | `video/narration-splice.ts`（新） | ffmpeg 在"上一页最后一个词结束处"插入 `anullsrc` 静音；每段 8ms 淡入淡出；`libmp3lame 24kHz mono 96k`；失败抛出，由调用方回退 |
| 编排 | `remotion-render.service.ts` | 规划 → 拼接 → 落盘 → `ffprobe` 实测时长 → 写 `scene.durationFrames` / `subtitlePages`（含 `displayStart`） |
| 渲染 | 内嵌模板 + `src/video-remotion/src/__preview/GeneratedLesson.tsx` | `displayStart` 优先；缺省时按同一规则推导 |

要点：

- **边界必须落在词边界上**：字幕分页与 TTS 词边界不同步，页边界可能落在词中间。规划器在"向后到词尾 / 向前到词首"里
  挑位移更小、且不超页容量（52 字宽）的一侧；两侧都不可行或没有词边界可依 → 记入 `unsafeBoundaries`，
  **这一处不插静音**（宁可不足也不把词切断），门禁会如实报不足。
- **末页不插静音**：用场景时长延长（`tailFrames`）补足停留。
- **拼接后必须量真实文件**：MP3 头估算对"多了一段静音"的音频不再可靠，改用 `ffprobe`
  （语音 + 0.3s 入画 + 0.5s 收尾，不低于 6s）。
- **拼接失败即回退**：保留原始时间轴并记 warn——绝不下发一份"假设音频已经变长"的字幕。
- **门禁量的是渲染窗口**：`read-check.ts` 改为 `displayStart → 下一页 displayStart`（末页到场景结束），
  并导出 `requiredDwellFrames()` 作为唯一规则来源；模板与门禁从此量同一个窗口。

**开关与缓存**：`SUBTITLE_HOLD=on|off`（默认 `on`）；`computeCacheKey()` 纳入 `SUBTITLE_HOLD_VERSION`
（`subtitle-hold-v1`）+ enabled。

**回归测试**：`video/subtitle-hold.spec.ts`（6 例：hold 后 readcheck 真通过、顺延后的边界与尾帧、词中间边界改到词边界
且文本不变、无法解析的词不插静音、无词边界时不动、单页只有尾帧）；`video/read-check.spec.ts` 改为量渲染窗口（9 例全通过）。
`tsc --noEmit` 干净；`scripts/check-generated-lesson-tsx.js` 报 0 错误。

**真实重放证据**（task-48 真实分镜的 6 条旁白，真实 Edge TTS + 真实 ffmpeg 拼接；改前场景时长取服务自己的
`parseMp3DurationFrames`，改后按服务同一口径 `ffprobe` 实测 + `minDurationFrames`）：

| 幕 | 页数 | 插入静音 | 音频时长 | 场景帧数（改前 → 改后） | 增幅 | readcheck（实际/要求） |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 2 | 4.810s 处 +59f | 9.312 → 11.279s | 304 → 377 | +24.0% | 205/205、172/172 |
| 2 | 2 | 5.469s 处 +41f | 10.128 → 11.495s | 328 → 370 | +12.8% | 205/205、165/165 |
| 3 | 2 | 5.301s 处 +41f | 9.096 → 10.463s | 297 → 364 | +22.6% | 199/199、165/165 |
| 4 | 2 | 4.911s 处 +49f | 8.640 → 10.274s | 284 → 333 | +17.3% | 205/205、128/125 |
| 5 | 2 | 4.766s 处 +40f | 9.480 → 10.813s | 309 → 364 | +17.8% | 192/192、172/172 |
| 6 | 2 | 4.788s 处 +69f | 11.136 → 13.436s | 359 → 437 | +21.7% | 212/212、225/225 |

- 音频时长增量与规划的插入量**逐条相等**（1.967 / 1.367 / 1.367 / 1.633 / 1.333 / 2.300s）；`unsafeBoundaries` 全为空；
  6/6 幕 readcheck 真实通过（0 violation）。
- `silencedetect`：每条成片恰好在计划切点出现一段长静音（1.37–2.31s），其余停顿整体顺延；
  `volumedetect` 峰值 −5.0 ~ −8.6 dB，无削波。
- 逐窗口能量比对（10ms 窗，期望值 = 原音频 + 插入静音）：有声窗口平均偏差 0.45–0.85 dB（重编码误差量级），
  切点后音频与原音频对齐；末段包络与原片一致（差 ≤0.5 dB），切点前后各 8ms 淡入淡出未吃掉字头。
- faster-whisper（`small`）回环 6 对 in/out：文字一致，仅同音字与标点差异（"嚼一嚼"→"脚一脚"、"嚼软"→"搅软"）；
  第 6 幕末句语气词"哦"在 out 转写里被模型省略，该处包络与原片一致，属转写噪声而非音频损伤。

**结论与影响**：

- readcheck 从"普遍不足"变成 6/6 幕真实通过，且常数未动；门禁现在量的是渲染窗口（比原来严：中间页每页少 6 帧）。
- **成片时长增幅实测 +12.8% ~ +24.0%（均值约 19%）**，低于此前估计的 +25~30%；这 6 条旁白每幕只有 2 页（1 个页边界），
  页数越多插入越多。
- 已知边界：依赖词边界；`unsafeBoundaries` 非空时该处不插静音，门禁仍会报不足（方向保守，不会放水）。
- 分页本身的断句未改：引语与"一、二、三！"这类短语仍可能被拆到两页（停留达标，但断句不理想），属分页规则问题。

**整条真实任务重放**（2026-12-06，独立实例：`dist-replay` 编译产物 + `PORT=3011` + `DB_PATH=storage/replay-p0a.db` + 独立实例锁；
声音 worker `127.0.0.1:3102`；五个门禁全 `warn`；`SUBTITLE_HOLD=on`；contentId 111 / childId 2 / engine auto）：

- 任务 106：dynamic-remotion，completed，QA 86 / qaRounds 0（00:47 入队 → 01:02 完成）。
- 字幕停留日志（每幕）：`cuts=1`，inserted 52 / 53 / 49 / 45 / 40 / 60 帧（1.33–2.00s），tail 6 / 30 / 9 / 8 / 0 / 11 帧，
  场景时长 351 / 371 / 337 / 337 / 388 / 404；无 splice 失败、无 `unsafeBoundaries`。
- 五个门禁全部通过（`failed` / `blocking` 为空）：readcheck **12 页 0 violation**（此前重放是 12/14、13/13 页不足）；
  cuecheck 15 cue（11 实测 / 4 masked / 0 silent），最大偏差 0.025 帧；asr 6 行 0 mismatch（1 行靠拼音放行，similarity 0.805）；
  loudness 实测 −14.0 LUFS / TP −1.6 / LRA 4.4；blackdetect 无黑场。
- 声音栈生效：`applied=true`、`videoStreamUnchanged=true`、配乐 64 音符 + 10 重音、拟音 25 个。

成片核对（不采信自报值）：

- 交付版 `<cacheKey>.compat.mp4`：h264 1280x720 / 30fps / **2188 帧 / 72.93s**，aac 48k 立体声 72.93s。
  2188 = 六幕 hold 后时长之和（351+371+337+337+388+404），说明渲染用的就是加长后的场景时长。
- 系统 ffmpeg 独立实测：I=−14.1 LUFS / LRA 4.4 / Peak −1.3 dBFS，`blackdetect` 0 区间。
- 渲染前落盘的 spliced 旁白逐幕 `silencedetect`：每幕恰好一段长静音 1.50–2.32s（= 插入量 + 自然停顿），其余停顿不变。
- 成片音轨 word-level ASR（faster-whisper small）：6 处长停顿落在 3.96–6.24 / 16.12–18.24 / 28.18–30.00 / 40.26–41.80 /
  52.08–53.48 / 64.80–66.90s，与各幕插入点（场景起点 + 切点）一致；其余 5 处是幕间停顿。转写文字与旁白一致（仅同音字/标点差异）。
- 成片字幕带像素突变检测：12 页（每幕 2 页）实际换页帧 179 / 543 / 894 / 1251 / 1601 / 2003；逐页按
  `max(字数÷4.5+1.5, 语音跨度+0.6)` 复算，**12/12 页实测停留 ≥ 要求**（例：第 1 幕 p1 20 字要求 5.944s、实测 5.967s；
  第 6 幕 p2 21 字要求 6.167s、实测 6.167s）。抽帧目视确认换页前后分别是两页文字，且第 1 页在语音结束后仍留在屏上。
- 时长影响：全片因停留增加 363 帧 = 12.1s（插入静音 299 帧 + 尾帧 64 帧），占成片 72.93s 的 16.6%；
  按"拼接后音频反推改前时长"估算每幕增幅约 +11.5% ~ +28.8%、全片约 +19.9%（含 ±2 帧/幕的估算误差）。

### 10.7 逐片 CREDITS：随成片落盘，且只声明这一片真的合成过的东西

**问题**：出处在 P0-A 里只有一个落点——worker 把 credits 文本塞进 `result.json`，后端写进
`qaEvidence.audio.credits`。成片目录里没有任何署名文件，交付时无法自证来源；而且原文案无条件写
"配乐 / 拟音已合成"，配乐或拟音关掉时就是一份与成片不符的署名。

**单一真源与职责划分**：

| 层 | 位置 | 职责 |
| --- | --- | --- |
| 生成 | `audio/build_mix.py` `compose_credits(music, foley)` | 只声明这一片真的跑过的东西；母带链路恒跑，所以代码署名恒在 |
| 传递 | `result.json` → `qaEvidence.audio.credits` | 仍是唯一文本来源，后端不重写、不拼接 |
| 路径 | `video/film-credits.ts`（新） | `filmCreditsPath()`（`.mp4` → `.CREDITS.txt`、`.compat.mp4` → `.compat.CREDITS.txt`、非 mp4 直接追加）；`normalizeFilmCredits()`（去空白、补结尾换行、空值/非字符串 → `null`） |
| 发布 | `publishPreparedVideo` → `writeFilmCredits()` | 在 fenced 事务内、`fs.rename` 之后写旁挂文件；这一版没走声音栈（无 credits）时**删除同路径上的旧 CREDITS**，避免留下与成片不符的署名 |
| 维护 | `maintainVideoCache()`（原 `cleanupExpiredCache`） | 有效期内缺旁挂文件就按该任务自己的证据补齐；过期回收时成片与 CREDITS 一起删（`.compat.mp4` 同时回收原 `.mp4` 及其 CREDITS），再删任务行 |

写入失败只记 warn，绝不拦发布（"永远能出片"优先）。worker 侧不再往 workdir 写 `CREDITS.txt`——成功 job 的
workdir 本就会被删除，那份文件没有任何消费方。

**回归测试**：worker `test_build_mix.py` +3 例（只声明跑过的、代码署名恒在、两者都关时不出现"已合成"），共 8/8；
`video/film-credits.spec.ts` 5 例（三种路径形态、大写 `.MP4`、normalize 口径）；`lesson-video-queue.service.spec`
84/84；`tsc --noEmit` 干净。

**真实证据**（重放实例 :3011 + `storage/replay-p0a.db` + 真实 worker :3102）：

- credits 口径（真实 worker job，非单测）：配乐 + 拟音都关 → 只有 Lemo-Opuscar 代码署名一行；只开配乐 →
  配乐行 + 代码署名；两次 job 均 `video.unchanged: true`、母带实测 −14 LUFS。
- 发布路径：任务 109 生成 `830abb0b…compat.CREDITS.txt`（236 B，与证据逐字一致），readcheck 13 页 0 violation、
  `failed` / `blocking` / `skipped` 全空；任务 110 生成 `ccc2e220…compat.CREDITS.txt`（236 B），readcheck 14 页 0 violation。
- 维护节拍补齐：删掉任务 109 的旁挂文件后，下一个维护节拍按其证据补回（236 B，内容一致）；同一节拍为历史任务
  104（`332b00d5…`，182 B）与 106（`cd100c90…`，182 B）补齐了旁挂文件，**用的是各自证据里的原文**（旧格式 credits 原样保留，不被新文案覆盖）。
- 过期回收：把任务 109 置为过期后，成片与 CREDITS 一并删除，任务行随之移除（库内剩 23 条 completed）。

**如实说明**：任务 107 / 108 在声音栈之前就因视觉 QA 未达标而失败（无 `taskId=107` 的 audioStack 日志），与本次改动无关；
为验证发布路径，重放实例把 `VIDEO_QA_GATE` 设为 `warn`，因此 109（QA 86）与 110（QA 82）是在 warn 下放行的——
旁挂 CREDITS 的内容与视觉 QA 无关，但这两条成片本身不代表默认（block）配置下的放行结果。

### 10.8 缓存复用自失效：根因与修复（派生写回不得改写缓存种子）

**症状**：同一份 `quick_generate` / `video_lesson` 内容，不带 force 再次入队永远新建任务（106 → 107、109 → 110），
已完成任务的成片复用不到。结构化课程包不受影响（这条写回路径对它跳过）。

**根因：两条通道，同一个机制**。cacheKey 的种子来自内容行——payload 由 `content.content` 的作者字段派生，另加
`content.updatedAt`。而出片链路的写回 `persistStoryboardToContent` 把自己算出来的分镜写进了同一批字段：

1. **覆盖作者字段**：写回把 `videoLesson` / `visualStory` 换成渲染 payload 的版本（`enrichPayloadWithStoryboard` 会按分镜
   重写它们），并顺带改写 `title` / `subtitle` / `domain` 列；
2. **抬高时间戳**：`@UpdateDateColumn` 把 `updatedAt` 推到当前时间。

于是"这一轮的渲染产物"成了"下一轮的缓存种子"，key 每次都变。真实证据（重放库 contentId 111）：写回后
`content.content.visualStory` 与渲染 payload 的 `visualStory` 逐字相等，场景里带 `beats` / `performance` / `props` /
`animationParams`——只有分镜装配才产出的字段；`content.updatedAt`（18:36:34）晚于最后一次入队（18:18:12）。

**机制修复**：作者字段保持作者字段，出片链路只写派生键，读者在读边界解析派生优先。

| 方向 | 位置 | 契约 |
| --- | --- | --- |
| 写 | `persistStoryboardToContent`（`lesson-video-queue.service.ts`） | 只落 `generatedStoryboard` / `renderedVideoLesson` / `renderedVisualStory`；不再改写 `videoLesson` / `visualStory` 与 `title` / `subtitle` / `domain` 列；**显式带上原 `updatedAt`** |
| 读 | `withRenderedContentView`（`video/derived-content-view.ts`，新） | 派生优先、作者兜底；挂在内容读边界 `ContentsService.findById` / `findAll`，课程详情拿到的仍是"真正到达渲染器的分镜" |
| 种子 | `computeCacheKey` | 不改：`updatedAt` 仍进 key，作者修订照样让缓存失效 |

- 派生视图由纯函数 `buildRenderedContentView(payload)` 生成：没有 `__storyboard` 或 `visualStory.scenes` 为空 → 返回 `null`，
  写回整段跳过（与旧实现的跳过条件一致）。
- **为什么显式 `updatedAt` 有效**：TypeORM 0.3.28 的 `UpdateQueryBuilder` 只在 update set 里没有该列时才自动填
  `CURRENT_TIMESTAMP`（`query-builder/UpdateQueryBuilder.js`），`repository.update()` 走同一条路径。
- 为什么不选其他方案：保留"作者快照"会制造新旧两份真源的陈旧陷阱；删掉写回会让 Flutter 课程页（读
  `GET /contents/:id` 的 `videoLesson` / `visualStory` 拼观看步骤）退回作者分镜，与成片不一致；只用 topic 当种子会丢掉
  "作者改了内容要重新出片"。

**回归测试**：

- `video/derived-content-view.spec.ts`（新，9 例）：只产出派生键、缺分镜/空场景/非对象返回 `null`、解析器派生优先、
  JSON 字符串 `content`、无派生键时原样返回、异常输入不抛。
- `test/unit/lesson-video-queue.service.spec.ts`（+4 例）：只写派生键且保住 `updatedAt`；写回后 cacheKey 不变；
  对照——旧的覆盖式写回会让 key 变；作者修订仍然让 key 变。既有"写回分镜"用例改为断言新契约。
- `test/unit/contents.service.spec.ts`（+2 例）：读边界派生优先 / 无派生视图时保持作者字段。
- `test/unit/lesson-video-cache-reuse.spec.ts`（新，4 例，**真实 SQL**）：临时 better-sqlite3 库 + 真实仓储 + 真实服务方法，
  普通 `update` 与带 `attemptToken` 的围栏 `UPDATE` 两条路径都验证 `updatedAt` 不变、作者字段不变、第二次 `enqueue`
  复用同一任务（任务行仍为 1 条）；对照——不带 `updatedAt` 的 update 会被推高，带上原值则保持不变；作者修订仍然新建任务。

`npx tsc --noEmit` 干净；相关 4 个套件 118 例通过（含新增 15 例）。

**真实数据验证**（重放库 contentId 111 + 任务 110 的真实渲染 payload，跑真实服务方法）：

- 新写回：`before == after == 4df30a8466edba76cc28668cab4aae182c0b88e1`（key 不变）；
- 旧覆盖式写回（作者字段被覆盖 + `updatedAt` 推高）：`810e9eebc428ebdb3f9a2fb33b86d8bbe318f738`（key 变化，即缺陷本身）。

**影响与边界**：

- 课程详情不再被渲染产物改写标题 / 摘要 / 领域列；展示内容由派生视图提供，行为等价。
- 历史内容行的作者字段已被旧写回污染：从此稳定（不再被覆盖）；这些行没有派生键，读者回落到现状字段，展示不变。
- 结构性保证：出片链路不再写 cacheKey 种子所读的字段，后续任何"写回"都必须走派生键。
- 既有行为（与本次无关）：数学 / 科学内容的 `ensureTeachingWhiteboards` 会用模板白板幕替换场景，作者对这类场景的
  旁白修改可能被模板覆盖，因而在种子里看不出来。

**整条真实重放（2026-12-06，隔离实例）**：入队 → 真实 LLM 分镜 → 真实渲染 → 再入队，确认第二次复用**已完成任务的成片**。

- 隔离方式：`PORT=3011` + `DB_PATH=storage/replay-cache.db` + `INSTANCE_LOCK_FILE=storage/.instance.replay-cache.json`；
  产物用 `npx tsc -p tsconfig.json --outDir dist-replay3` 单独编译并手工补 `agent-framework/skills/definitions/**/*.md`
  （不动在跑的 `dist/`）；`VIDEO_QA_GATE=warn`（默认 block 在前几轮重放都以 `qa_failed` 收场，本次验证的是缓存复用，
  不代表默认策略下的放行结果）。全程用户 :3001 `/api/health` 保持 200；收口时杀掉该实例进程树并删除 `dist-replay3`。
- 首次入队（11:48:59）：`quick_generate` 内容 47（主题"小兔子分享胡萝卜"，`video_lesson`）→ `taskId=1`、
  `cacheKey=116265d6ca4d39654dd9048d438a546869e30fc4`；入队后立刻快照内容行 `updatedAt=2026-12-06 03:48:59`（UTC）。
- 写回真实发生两次（11:51:49 分镜落库、12:07:44 修复轮后再落一次）：内容行新增
  `generatedStoryboard` / `renderedVideoLesson`（5 镜头）/ `renderedVisualStory`（5 场景）；作者 `videoLesson`（5 镜头）、
  `visualStory`（5 场景）与 `title` / `subtitle` / `domain` 列**逐字未变**；`updatedAt` 前后 epoch 相同（`1796500139000`）。
  旧实现下这两次写回会把 `updatedAt` 推高两次，key 必然变化。
- 任务完成（12:08:02）：`dynamic-remotion`，视觉 QA 76（`qaPassed=false`，warn 放行，1 轮参数修复），
  原始渲染 21,484,061 B → 交付版 `116265d6….compat.mp4` 4,345,738 B（62.0s，1280x720 h264 + AAC 48k 立体声），
  `expiresAt` = 完成后 +72h。
- **第二次入队**（12:08:40，同 topic / ageGroup / childId，`force=false`）：接口返回
  `{"taskId":1,"contentId":47,"status":"completed"}`，日志 `[enqueue] reusing existing task: taskId=1, status=completed, progress=100`；
  内容 47 的任务行仍为 **1 条**，`cacheKey` 未变。
- 复用的成片确实可取：`GET /api/learning/lessons/47/teaching-video?childId=2` → 200 `video/mp4`，4,345,738 B（与磁盘文件一致）；
  `GET /api/learning/lessons/47/video-status` → `ready=true`、`approvalStatus=approved`。
