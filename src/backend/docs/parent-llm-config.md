# 家长自定义模型接入配置

家长可以在应用内配置自己家庭的 OpenAI 兼容 LLM 接口，无需修改主机 `.env` 或重启后端。
配置启用后，该家庭（家长本人及其绑定的孩子）的 AI 对话主路径走家长配置；未配置、停用或
家长接口调用失败时自动回退到系统默认 LLM 配置（`LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY` 等）。

## 数据模型

实体 `ParentLlmConfig`，表 `parent_llm_config`（migration：
`1798600000000-CreateParentLlmConfig.ts`，同时兼容 SQLite / PostgreSQL）：

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | integer PK | 自增主键 |
| `parentId` | integer unique | 家长账号 ID，一个家长一条配置 |
| `baseUrl` | varchar(512) | 已校验的 https 接口根地址（如 `https://api.openai.com/v1`） |
| `model` | varchar(200) | 默认模型 |
| `casualModel` | varchar(200) nullable | 碎碎念/闲聊模式使用的模型，可空 |
| `apiKeyCipher` | text nullable | API Key 的 AES-256-GCM 密文，明文永不落库 |
| `enabled` | boolean | 是否启用；关闭后该家庭使用系统默认 |
| `createdAt` / `updatedAt` | timestamp/datetime | 审计时间 |

## API Key 加密

- 算法：AES-256-GCM，随机 12 字节 IV + 16 字节认证标签。
- 密文格式：`v1:<iv base64>:<tag base64>:<ciphertext base64>`。
- 密钥派生：`SHA-256("lingxi:parent-llm-config:v1:" + secret)` 得到 32 字节密钥。
  - 优先读取环境变量 `LLM_CONFIG_ENCRYPTION_KEY`；
  - 未配置时回退用 `JWT_SECRET` 派生（并注明此行为）；
  - 两者都为空时，非生产环境沿用 `resolveJwtSecret()` 的进程级随机密钥（重启后旧配置无法解密）。
- **生产建议单独设置 `LLM_CONFIG_ENCRYPTION_KEY`**（至少 32 位随机字符串）。修改该值会使已保存的
  Key 无法解密，运行时自动视为不可用并回退系统默认，家长重新保存 Key 即可。

## 接口（均需家长 JWT，`/api/parent/llm-config`）

- `GET /api/parent/llm-config`：返回当前配置视图 `{configured, enabled, active, baseUrl, model,
  casualModel, hasApiKey, apiKeyMasked, updatedAt}`。`hasApiKey` 为布尔值，`apiKeyMasked` 仅保留
  尾号 4 位（如 `****7890`）；任何接口都不回传 Key 明文或密文。
- `PUT /api/parent/llm-config`：保存/更新。`baseUrl` 必填且必须通过 SSRF 校验；`model` 必填；
  `casualModel` 可空；`apiKey` 省略或空字符串表示保持原 Key 不变，非空则加密覆盖；`enabled`
  控制启用开关。
- `DELETE /api/parent/llm-config`：清除当前家长配置，返回 `{deleted}`。
- `POST /api/parent/llm-config/test`：用提交的字段（优先）或已保存配置向 `${baseUrl}/chat/completions`
  发送一条最小请求（`max_tokens: 8`），超时 15 秒；返回 `{success, message, latencyMs, model?}`。
  错误信息会脱敏（移除提交的 Key、`Bearer` token、`sk-*` 形态），不回传 Key。

鉴权与绑定：所有接口只使用 JWT 中的认证主体（`req.user.sub` 且 `type === 'parent'`）作为
`parentId`；非家长账号返回 403；请求体/参数中显式传入其他 `parentId` 会返回 403，避免越权。

## 安全校验

- **SSRF**：`validateExternalHttpsUrl` 只允许 `https://`；拒绝 URL 内嵌账号密码、query/hash；
  拒绝 `localhost`、`*.localhost`、`*.local`、`*.internal`、`*.home.arpa` 等主机名；对字面 IP
  或 DNS 解析结果逐地址校验，拒绝回环、私有网段、CGNAT、链路本地/云元数据
  （如 `169.254.169.254`、`100.100.100.200`）、IPv6 ULA/link-local/组播及 IPv4-mapped 内网地址。
  校验在保存和测试连接时执行；解析失败按失败关闭处理。DNS 重绑定属于残余风险，如需更强保证
  可在出口网络层再做一次目标地址限制。
- **测试接口限流**：按 `parentId` 的内存滑动窗口，每父账号每分钟最多 5 次。状态仅存于单进程内存，
  多实例部署时各实例独立计数（如需要全局限流应改用 Redis 等共享存储）。

## 调用链接入与覆盖范围

`LlmClientService` 新增可选 per-call override：`LlmCallOptions.providerOverride = {baseUrl, model, apiKey?}`。
override 走独立的 OpenAI SDK 客户端（不依赖 pi-ai 是否启用，也不透传系统级
`LLM_REASONING_EFFORT` 等参数），成功即返回。

已覆盖的路径（`AiService` 在每轮聊天开始时按 `executionContext.parentId` 查询配置并解析 override）：

- `POST /api/ai/chat`（非流式）与 `POST /api/ai/chat/stream` / SSE（流式）的 AI 对话主路径；
- `agent-framework` 编排与 `AgentExecutorService`（工具调用轮与最终回复、流式最终回复）；
- legacy `AgentExecutor` 的同步/流式聊天（当 framework orchestrator 不可用时）；
- 家长端与孩子端对话都会按家庭 `parentId` 使用家长配置；闲聊模式（`mode=casual`）优先使用
  `casualModel`，未配置则用 `model`。

**未覆盖、仍走系统默认的路径**（未传入 per-call override）：

- 各工具内部的 LLM 调用（如课程/活动/测验生成、课程包、教学视频分镜与 figure/TSX 创作、
  视觉质检、素材生成等）；
- 意图分类器 `IntentClassifierService` 的 LLM 兜底分类；
- 会话滚动摘要 `ConversationService.generateSummary`；
- 记忆模块 embedding（本身使用独立的 `MEMORY_EMBED_MODEL` 配置）；
- 其他直接调用 `LlmClientService.generate*` 的后台/异步任务。

## 回退行为

- 家庭无配置、配置 `enabled=false`、Key 解密失败或配置查询异常：调用方拿到 `undefined` override，
  安静使用系统默认配置。
- 家长接口调用失败（连接错误、鉴权失败、超时等）：`LlmClientService` 记录 warn 日志（错误文本
  脱敏，不含 Key）后自动重试系统默认路径；系统默认成功则孩子/家长端无感，只有系统默认也失败时
  才按原有错误处理返回。流式调用仅在尚未向调用方输出任何增量时回退，避免拼接重复输出。
- 调用方主动取消（`AbortSignal`）不会触发回退，直接向上传播取消。
- 系统默认环境变量行为保持不变。
