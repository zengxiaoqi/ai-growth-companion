# 脑力训练 MVP API

所有路由使用现有 JWT（`Authorization: Bearer <token>`），统一前缀 `/api`。
仅支持 `type=child`、`age=5/6` 的已有孩子账号。创建及结算都通过
`UsersService.canAccessChild` 校验本人/家长归属，不创建新账号、积分余额或错题表。

## 1. 主题与难度

`GET /api/brain-training/themes` → `200`

```json
{
  "ageGroup": "5-6",
  "questionsPerAttempt": 5,
  "themes": [
    { "id": "pattern", "name": "找规律" },
    { "id": "count", "name": "数一数" },
    { "id": "compare", "name": "比多少" },
    { "id": "classify", "name": "找不同类" },
    { "id": "spatial", "name": "空间方位" },
    { "id": "reason", "name": "小小推理家" }
  ],
  "difficulties": [
    { "id": "beginner", "name": "入门" },
    { "id": "advanced", "name": "进阶" }
  ]
}
```

| 主题     | 入门               | 进阶                   |
| -------- | ------------------ | ---------------------- |
| pattern  | AB 循环，3 选项    | ABC / AAB 循环，4 选项 |
| count    | 2–5 个，3 选项     | 6–10 个，4 选项        |
| compare  | 数量差 3–5，2 选项 | 数量差 1–2，2 选项     |
| classify | 2 同类 + 1 异类    | 3 同类 + 1 异类        |
| spatial  | 上下左右，4 选项   | 八方向或序数，4 选项   |
| reason   | 两对象比较，2 选项 | 三对象传递比较，3 选项 |

## 2. 创建尝试

`POST /api/brain-training/attempts` → `201`

```json
{ "childId": 3, "theme": "count", "difficulty": "beginner" }
```

响应包含 `attemptId`（UUID）、`ageGroup`、`theme`、`difficulty`、`seed`（uint32
数字）、`generatorVersion`（当前 1）和 `questions`（恰好 5 题）。下面展示单题结构，
不是完整创建响应；真实内容以返回的种子和服务端快照为准：

```json
{
  "questionIndex": 0,
  "prompt": "数一数，一共有多少个苹果？",
  "speakText": "画面中的图标是苹果。数一数，一共有多少个苹果？选项：3、2、4。",
  "scene": { "type": "count", "item": { "icon": "🍎", "name": "苹果" }, "count": 3 },
  "options": [{ "label": "3" }, { "label": "2" }, { "label": "4" }],
  "correctIndex": 0,
  "hint": "逐个点数：1、2、3。",
  "skillTags": ["math", "brain-training:count"]
}
```

选项为 `{label: 中文名或数字, icon?: 图标}`，`correctIndex` 和 `questionIndex`
均从 0 开始。所有图标有中文名，朗读文本包含场景对象名和选项名。

`scene` 是服务端构造的受控联合类型，只能是：

- `count`：`{item: Icon, count: number}`
- `compare`：`{left: {item, count}, right: {item, count}}`
- `cards`：`{items: Icon[]}`，分类/推理图卡
- `relative_position`：`{anchor: Icon, item: Icon, position}`，方位以屏幕为准
- `sequence`：`{items: (Icon|null)[], target?: Icon}`，`null` 表示待补空位

`Icon = {icon: string, name: string}`。
`position` 仅为 `top/bottom/left/right/topLeft/topRight/bottomLeft/bottomRight`。
请求不接受 scene、HTML、自定义题目、客户端分数或种子。相同主题、难度、种子、
生成器版本可重现题目；跨版本回放直接使用持久化快照，不重新出题。

## 3. 统一结算

`POST /api/brain-training/attempts/:id/complete` → `201`

```json
{
  "answers": [
    { "questionIndex": 0, "firstCorrect": true, "retries": 0, "selectedIndex": 0 },
    { "questionIndex": 1, "firstCorrect": false, "retries": 1, "selectedIndex": 1 },
    { "questionIndex": 2, "firstCorrect": true, "retries": 0, "selectedIndex": 2 },
    { "questionIndex": 3, "firstCorrect": true, "retries": 0, "selectedIndex": 0 },
    { "questionIndex": 4, "firstCorrect": true, "retries": 0, "selectedIndex": 1 }
  ],
  "durationSec": 80
}
```

- 必须包含题号 0–4，各一次，允许乱序。
- **`selectedIndex` 记录首次选择，重试后不能用最终选择覆盖它**。
- `retries`：首次选择之后重试次数，整数 0–100。
- `firstCorrect`：客户端展示信息，服务端忽略其值。服务端按
  `selectedIndex === snapshot.correctIndex && retries === 0` 计算首答正确。
- 分数 = 首答正确题数 × 20；非首答正确题均进入现有错题归档。
- `durationSec`：整数 0–86400，记录客户端上报的训练用时，不作为积分倍数。
- 同一尝试重复提交（含不同但格式合法的答案），返回第一次保存的原结果，不重复写入。

结算响应示例（具体分数取决于该尝试快照，不由上面的选项索引固定决定）：

```json
{
  "attemptId": "98298cd2-3832-476a-bf37-87f69d17c677",
  "learningRecordId": 123,
  "score": 80,
  "firstCorrectCount": 4,
  "totalQuestions": 5,
  "wrongCount": 1,
  "pointsAwarded": 3,
  "completedAt": "2026-12-30T08:00:00.000Z"
}
```

结算在同一个数据库事务内创建 1 条 `learning_records`（`contentId=null`、
`status=completed`、领域 `math`）、写现有 `wrong_questions`、调用已有能力 EMA
更新服务（0.7 旧分 + 0.3 本次分）、通过 `RewardService.recordPoints` 发放每日
首次完成的 3 分。跨主题/难度共享每日奖励；同日后续完成返回 `pointsAwarded=0`。
每日按**服务端本地自然日**计算，部署实例应保持相同且稳定的 `TZ`。

错题的 `metadata` 保存来源、尝试 ID、主题、难度、种子、生成器版本、完整 question
快照（含 scene/options/correctIndex/speakText/hint/skillTags）及服务端规范化后的答案。
沿用现有学习记录、错题查询和奖励查询接口即可查看，不新增平行归档 API。
同题干不同图像/选项不再因题干一致而被合并。

错误：未登录/无效 JWT `401`；无孩子权限 `403`；尝试不存在 `404`；非 5–6 岁孩子、
非法主题/难度、缺题/重复题号、选项越界、额外字段、非整数用时等 `400`。

## 持久化和一致性边界

仅新增 `brain_training_attempts` 表。`(childId, rewardDay)` 唯一索引防重复每日奖励，
没有领奖的尝试 `rewardDay=NULL`。孩子级写锁串行化同一孩子的并发结算；SQLite
模块内排队防同连接嵌套事务。任何归档/能力/奖励/结果保存失败均回滚，允许重试。
不直接调用现有 tracker：其跨服务分步提交及容错降级不满足此处的全事务结算要求，
而是复用底层实体和支持可选事务上下文的服务。MVP 不额外触发成就或 SSE。

迁移由 AppModule 的既有 `migrationsRun=!synchronize` 机制加载：
`1798500000000-CreateBrainTrainingAttempts.ts`。支持 SQLite/sql.js 和 PostgreSQL
DDL，不需要启用 schema 同步，不修改历史业务数据。

## 已知限制

- 按需求下发 `correctIndex` 以便即时反馈，因此**不可能证明真实首答/重试历史**；
  服务端防的是客户端改分、改题和重复领奖，并不能阻止知晓答案的客户端伪报选择。
  如将来需要可信测评，必须改成逐题服务端提交和判题，不可依赖本契约。
- 未加训练创建限流、过期清理或配额；未完成尝试会保留，后续应按运营量补充。
- SQLite 跨进程写竞争可能返回 busy，需要请求重试；失败事务不会留下半套结算数据。
- PostgreSQL 已做离线实体/DDL 验证，未连接真实 PostgreSQL 验证部署；仓库其他模块的
  历史数据库兼容性不在本次改动范围。
