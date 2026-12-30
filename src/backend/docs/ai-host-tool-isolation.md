# AI 主机工具最小隔离

## 依赖盘点

| 路径 | 原主机工具依赖 | 处理与影响 |
| --- | --- | --- |
| `course-designer` | `executeCommand / readFile / writeFile` | 移除三项授权。结构化课程包和排队视频生成不需要通用命令或文件操作；依赖这些工具的手工技能步骤将不可用。 |
| `video-author → AgentRemotionService` | `writeFile`，以及等价的 `patchFile` | 保留定义，统一由默认关闭的主机工具开关控制；关闭时实验引擎不可用。 |
| 其余 Agent 定义 | 无这三个工具授权 | 不受本次通用主机工具开关影响。 |
| 旧版 `modules/ai/agent/tool-registry.ts` | 未注册这三个工具 | 无需修改。 |
| `VideoGenerationAgentService.extractWrittenFiles` | 只提取已有 `writeFile` 调用结果 | 不自行执行文件工具。 |
| 默认 `auto` 视频链 | `dynamic-remotion → remotion`，实验引擎原本需 `VIDEO_AGENT_REMOTION=on` | 确定性渲染链无需开启主机工具。渲染器自身仍会运行受业务控制的子进程。 |

## 默认策略

`AI_HOST_TOOLS_ENABLED` 必须精确等于 `true`，否则自动发现和手动注册都跳过 `executeCommand / readFile / writeFile / patchFile`，工具列表和按名执行均不可用。配置修改后重启后端。

课程设计师即使打开开关也不会重新获得上述授权。`executeCommand` 已无现存 Agent 消费者，仅保留固定 `/usr/bin/echo` 和 `/usr/bin/pwd` 诊断命令；不再支持 Node、npm、npx 或自选可执行路径。缺少相应系统程序时明确失败，不回退到 shell。参数作为独立 argv 传递，shell 元字符没有执行语义。

子进程环境仅传递 `PATH / HOME / LANG / LC_ALL / TZ`，不传递 JWT、数据库连接、第三方密钥、`NODE_OPTIONS` 或动态库注入变量。超时默认 120 秒，上限 300 秒；stdout/stderr 累计超过 64 KiB 时终止进程，返回内容仍受 5000/2000 字符限制。超时使用 SIGKILL，等待 close 后结束调用。

读写只允许明确的根目录；默认是后端 cwd 下的 `storage/ai-host-tools`，不再隐式授权项目目录、整个临时目录或任意 `.generated` 路径。`AI_HOST_TOOLS_ROOTS` 可以配置为非空 JSON 绝对路径数组，覆盖默认值；非法配置拒绝操作。建议仅授权专用、服务进程拥有的目录。

校验解析真实路径及新建路径最近的现存祖先，并使用路径边界判断包含关系。规范化后的越界、相邻前缀目录、外部符号链接及悬空链接均拒绝；真实目标位于授权根内的路径别名可用。创建父目录前后都校验，最终文件使用 `O_NOFOLLOW`。`patchFile` 同样受根目录策略约束。

## 开启实验视频创作

1. 为主机诊断准备专用目录（如果需要）；诊断命令的 cwd 必须已存在。
2. 用 `realpath` 确认 Remotion 工程的物理绝对路径。任务目录可以尚不存在，但配置不要经过符号链接。
3. 在后端环境设置，例如：

   ```dotenv
   AI_HOST_TOOLS_ENABLED=true
   VIDEO_AGENT_REMOTION=on
   AI_HOST_TOOLS_ROOTS=["/srv/lingxi/src/backend/storage/ai-host-tools","/srv/lingxi/src/video-remotion/.generated/remotion-tasks"]
   ```

4. 保留现有 LLM/Remotion 配置，重启后端。上述目录应由运行后端的用户独占写入。

只打开 `VIDEO_AGENT_REMOTION` 时，实验引擎会被跳过，默认链继续使用确定性引擎。只打开主机工具开关时，不会自动启用实验引擎。根目录未授权或配置错误时，文件操作拒绝，实验创作不能完成。

## 边界与遗留风险

- 这是应用层最小隔离，不是容器、用户隔离或操作系统沙箱。开启后，同一授权根内的其他任务文件仍可被访问，不提供按任务隔离。
- 真实路径检查及 `O_NOFOLLOW` 能拒绝静态链接逃逸，但无法完全消除拥有本机写权限的并发进程替换中间目录所产生的竞态，也不解决硬链接问题。不要与不可信用户共用可写目录；后续可用独立低权限 worker / 容器强化。
- 专用工具 `renderRemotion / renderHyperframes / renderStills / renderWhiteboardVideo` 及业务渲染服务拥有各自的子进程和输出路径策略，本次未将其重构为统一沙箱。打开实验代码创作后，生成源码的构建与浏览器执行仍属于单独的信任边界，不能据此宣称所有 AI 代码已完全隔离。
- 本次不升级依赖、不调整前端或 package.json 脚本。
