# Agent Skills 通用规范兼容改造

## 1. 目标

让灵犀 Agent Framework 能直接加载、发现并调用通用 Agent Skills 包，同时保留课程生成、视频生成所需的灵犀扩展能力。

通用技能包的最小结构：

```text
skill-name/
├── SKILL.md
├── references/
├── scripts/
└── assets/
```

`SKILL.md` 使用 YAML frontmatter，通用必填字段为 `name` 和 `description`，正文为 Markdown。`name` 使用小写字母、数字和连字符，并与技能目录名一致。

本次改造不引入新的技能数据库，不自动执行技能脚本，也不允许技能声明扩大 Agent 的工具权限。

## 2. 现状与问题

当前实现位于 `src/backend/src/agent-framework/skills/`：

- `markdown-skill-loader.ts` 已能解析 `SKILL.md` 的 frontmatter 和 Markdown 正文。
- `skill-registry.service.ts` 只扫描内置目录和一个 `SKILLS_DIR`。
- `SkillDefinition` 以灵犀自定义字段为中心，通用元数据和资源索引缺失。
- `allowedSkills` 使用精确 ID 白名单，新增技能通常需要修改 Agent 定义。
- 附属资源只自动读取 `rules/*.md`，`references/`、`scripts/`、`assets/` 没有统一的相对路径访问入口。
- 校验较弱，缺失描述、非法名称、目录不匹配和冲突来源缺少明确诊断。
- 课程生成链路存在未确保正文加载完成就渲染技能的问题。

## 3. 兼容契约

### 3.1 通用字段

| 字段 | 处理方式 |
| --- | --- |
| `name` | 必填，规范技能 ID；校验 slug 格式和目录名 |
| `description` | 必填，单行字符串，最长 1024 字符；用于索引和意图匹配 |
| `license`、`compatibility`、`metadata`、`allowed-tools` | 保留在元数据中，不参与权限提升 |
| Markdown 正文 | 按需加载，作为技能指令正文 |

### 3.2 灵犀扩展

灵犀专用配置统一放在 `metadata.lingxi`：

```yaml
---
name: lesson-video
description: 生成儿童教学视频。Use when the user asks to create a lesson video.
metadata:
  lingxi:
    triggers: [教学视频, 课程动画]
    variables:
      - { name: ageGroup, type: string, required: true }
    requiredTools: [loadSkill, readSkillResource]
    ageGroups: ["3-4", "5-6"]
---

# 教学视频技能

先阅读 [references/workflow.md](references/workflow.md)。
```

扩展字段：

- `triggers`：显式意图关键词。
- `variables`：模板变量，保持现有 `{{variable}}` 渲染能力。
- `requiredTools`：技能建议使用的工具，仅作为能力契约和诊断信息。
- `ageGroups`：技能适用年龄段。
- `chainTo`：现有技能链扩展。

兼容期仍接受旧版顶层灵犀字段；新迁移的内置技能统一使用 `metadata.lingxi`。旧版非 slug 的 `name` 在存在合法 `id` 或目录名时按旧格式适配，并记录迁移诊断，避免第三方技能突然失效。

### 3.3 资源契约

- 解析技能时生成相对路径资源索引，覆盖 `references/`、`scripts/`、`assets/`、`rules/` 及根目录文档。
- 不读取资源正文，不递归进入 `.git`、`.venv`、`node_modules`，不跟随资源符号链接。
- `loadSkill` 返回正文和资源索引。
- `readSkillResource` 按 `skillId + 相对路径` 读取文本资源，支持分页。
- 资源路径必须是技能目录内的相对路径，使用 `realpath` 校验符号链接和越界。
- 单文件最大 256 KiB，单次返回最多 3000 字符；二进制资源只索引，不按文本读取。
- 脚本不会自动执行；需要执行时仍由 Agent 调用现有受控命令工具。

## 4. 目录发现与优先级

按以下顺序加载，后发现的同名技能覆盖先发现的技能，并记录来源：

1. `src/backend/src/agent-framework/skills/definitions`
2. 项目根 `.agents/skills`
3. 项目根 `.qoder/skills`
4. 用户目录 `.agents/skills`
5. 用户目录 `.qoder-cn/skills`
6. 兼容目录：仓库根 `skills/`
7. `SKILLS_DIR` 显式目录，支持系统路径分隔符分隔多个目录

项目根从当前工作目录及其上两级目录解析，以兼容从仓库根或 `src/backend` 启动。支持技能根目录本身包含 `SKILL.md` 的情况，以及指向技能目录的符号链接。

## 5. 选择与权限边界

- Registry 负责发现全部技能，Agent 的 `allowedSkills` 负责授权范围。
- `allowedSkills: ['*']` 表示允许该 Agent 使用全部已发现技能；空数组或未配置仍表示不允许。
- 普通 Agent 调用只注入白名单技能的元数据索引，不注入全部正文。
- 课程包生成是仅开放 `generateCoursePack` 的确定性链路，不提供 `loadSkill` 工具；该链路按意图选中技能后直接注入正文，并在渲染前确保内容加载完成。
- 提供基于显式 `triggers`、规范名称和 `description` 的确定性意图筛选；无匹配时不加载技能正文。
- `loadSkill` 和 `readSkillResource` 使用服务端写入执行上下文的 `allowedSkillIds` 校验，模型不能通过参数扩大范围；缺少服务端范围时默认拒绝。
- Agent 工具白名单仍是最终执行权限。技能中的 `tools`、`allowed-tools`、`requiredTools` 只描述能力，不能授予新权限。
- 保留 `rules/*.md` 的旧版按需内容加载行为，确保现有 Remotion 质量检测和课程生成不回归；标准 `references/` 不自动全文注入。

## 6. 实施步骤

1. 扩展技能类型和解析器，完成规范校验、元数据保留、灵犀扩展解析和资源索引。
2. 实现标准目录发现、来源记录、冲突诊断和旧格式适配。
3. 实现意图筛选、白名单通配符和工具侧技能授权校验。
4. 新增 `readSkillResource` 工具并注册到需要技能资源的 Agent。
5. 将四个内置技能迁移为规范 `name` 和 `metadata.lingxi`。
6. 修正课程生成正文加载，统一技能索引注入。
7. 补充单元测试并运行类型检查、构建和相关测试。

## 7. 验收测试

- 最小标准技能包可加载，正文按需读取。
- 标准 `references/`、`scripts/`、`assets/` 出现在资源索引中。
- 资源读取拒绝绝对路径、`..`、目录和符号链接越界。
- 大文件被拒绝，长文本支持分页且不会重复返回同一页。
- 项目级、用户级、显式 `SKILLS_DIR` 技能可发现，冲突记录来源。
- 非法名称、缺失描述、目录不匹配产生明确诊断。
- 意图筛选只返回匹配技能，空白输入不匹配。
- 未授权 Agent 不能加载或读取技能资源。
- 灵犀扩展变量、年龄组和触发器迁移后行为不变。
- 课程生成渲染前正文已加载。
- Remotion 规则加载和现有白板技能注册测试继续通过。

## 8. 非目标

- 不实现技能市场上传、安装、卸载和数据库管理。
- 不实现跨技能依赖解析和自动链式执行。
- 不自动运行 `scripts/` 中的任意代码。
- 不改变现有教材知识库 `book-skill` 模块。

## 9. 验证命令

```bash
cd src/backend
npm run build
npx jest test/unit/agent-skills-spec.spec.ts \
  test/unit/skill-registry.service.spec.ts \
  test/unit/render-whiteboard-video.tool.spec.ts \
  test/unit/course-generation-agent.service.spec.ts \
  test/unit/video-generation-agent.service.spec.ts \
  test/unit/agent-remotion.service.spec.ts \
  test/unit/orchestrator.service.spec.ts --runInBand --forceExit
```
