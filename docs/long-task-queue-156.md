# #156 P1 长任务移出 API：最小切片

## 盘点

| 文件 / 入口 | 现状 |
| --- | --- |
| `src/backend/src/modules/learning/learning.controller.ts`：`POST /api/learning/video/quick-generate` → `quick-video.service.ts:createContentAndEnqueue` | 原请求等待课程 LLM 和科学复核后才入队；本次移入视频队列 |
| 同控制器：`POST lessons/:id/teaching-video/tasks` → `lesson-video-queue.service.ts:processNextTask` | 原来已有 DB 队列，串行创作、素材、渲染、QA；仍与 API 同进程 |
| 同控制器：`GET activity-image/:subject` → `asset-gen.service.ts:generate` | 请求等待外部图片生成，后续切片候选 |
| 同控制器：`POST lessons/generate`、`lessons/:id/modify` → `lesson-content.service.ts` | 已后台 fire-and-forget，启动标记中断可重试；不是统一持久化输入队列 |
| 同控制器：`PATCH lessons/:id` → `modifyDraft` | 兼容旧同步修改路径，仍等待 LLM；后续先核对调用方 |
| `src/backend/src/modules/voice/voice.controller.ts`：`GET tts/story/quiz`、`POST chat` | 请求等待外部 TTS/AI；交互语音与批量生成应分开处理 |
| `src/backend/src/modules/book-skill/book-skill.controller.ts:upload` | 上传后异步提取，恢复与资源控制需后续审计 |
| `src/backend/src/modules/video-download/video-download.controller.ts` | 已提交下载任务，不属本切片 |

调用方：React `src/frontend-web/src/components/parent/QuickVideoGenerator.tsx` 与 Flutter `src/frontend/lib/screens/parent/quick_video_generator_screen.dart` 均已持有 contentId/taskId 后轮询，不需迁移。

## 设计与契约

- 不新增依赖、表或迁移。复用 contents 与 video_generation_tasks 的 JSON 字段持久化生成意图。
- 提交事务只写生成中内容和 pending 任务；任务写入失败则回滚内容。只保存 topic/ageGroup/durationSec/style，不持久化请求对象或模型凭据。
- 原内容生成器在模块初始化时注册到队列，保留原提示词、科学复核与内容归一化，不建立双向 Nest 注入依赖。
- worker 认领后才调用内容 LLM，计入原 VIDEO_TASK_DEADLINE_MS 总预算。事实复核成功前不发布内容。
- 内容发布与任务 payload 检查点同事务写入，以 taskId/childId/attemptToken/processing 过滤；超时迟到结果不能发布内容或继续渲染。
- 原重试接口保留生成意图或已完成检查点；启动取得端口归属后沿用 processing → pending 恢复。测试包括数据库导出重开后恢复，不依赖生成输入的内存副本。
- 原 status=pending/processing/completed/failed 保持兼容；提交、教学视频任务创建/查询、快速任务列表与重试增加 state=pending/running/succeeded/failed。
- JWT 和家庭归属校验保留；任务查询和重试仍按 childId 过滤，入队补充私有内容 childId 匹配。
- 家长模型配置、脑力训练、前端行为和渲染选择未修改。

## 验证

在 `src/backend` 下：

```sh
npm ci --no-audit --no-fund
npx jest --runInBand test/unit/quick-video-queue.spec.ts test/unit/quick-video.service.spec.ts test/unit/lesson-video-queue.service.spec.ts test/unit/learning.controller.spec.ts test/unit/enqueue-teaching-video.tool.spec.ts src/modules/learning/lesson-video-queue.blender.spec.ts
npm run build
```

结果：6 组测试、177 项全部通过；`npm run build` 通过。

真实 SQL.js 测试覆盖：提交不等待、pending/running/succeeded、失败重试、超时、迟到防写、孩子隔离、事务回滚和数据库重开后的恢复。外部 LLM、视频渲染与文件发布使用替身，不产生付费请求，不代表真实画面验收。

## 遗留风险与后续

1. 单实例后台队列不等于独立 worker：CPU、内存、事件循环仍共享；本次仅移出 HTTP 等待链。后续拆 worker，并补队列容量/用户限流及排队指标。
2. LLM 没有取消契约，超时只结束等待、防止迟到写回；供应商请求仍可能运行和计费。
3. 沿用最新优先调度、失败重试及审批策略。没有新增幂等键，并发首次提交仍可能产生独立任务。
4. 原渲染后的声音栈和文件收尾不在 Promise.race 内，本次未扩大到整个渲染生命周期预算治理。
5. 无线上 smoke、真实模型/视频复测、PostgreSQL 或多实例验证；仅当前分支提交，Muse 验收 diff 后合并部署。
