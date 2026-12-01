# 可配置 Agent 与任务驱动的动态子 Agent 方案

> 状态：设计稿，未实施  
> 日期：2026-12-01  
> 适用范围：`src/backend/src/agent-framework/`、`src/backend/src/modules/ai/`，以及 React/Flutter 聊天与家长端管理界面  
> 关联文档：[多 Agent 系统升级计划](streamed-seeking-wadler.md)、[Agent Skills 通用规范兼容改造](agent-skills-spec-migration.md)

## 1. 目标与非目标

### 1.1 目标

1. **Agent 可配置**：提示词、路由意图、模型档位、工具、技能、预算、委派能力和输出契约都由版本化配置描述，修改后无需改代码重启即可对新请求生效。
2. **可自定义新增 Agent**：内置 Agent 与自定义 Agent 使用同一份契约；自定义 Agent 经过草稿、校验、试运行、发布后才能被路由。
3. **按任务自动创建子 Agent**：复杂任务可以拆成有依赖关系的子任务；系统为每个子任务选择已发布模板，或在授权范围内生成仅属于本次任务的临时子 Agent；执行完成后基于结构化结果汇总。
4. **权限不随动态性扩大**：任何配置、技能、计划或模型输出都不能授予超出当前用户、孩子、家庭和任务授权的工具。
5. **一个执行入口**：普通聊天、固定组合流程、模型发起的委派都进入同一 Agent Runtime、同一权限检查和同一调度器。

### 1.2 非目标

- 不让模型生成或执行新代码、注册新工具、修改数据库结构或修改已发布 Agent。
- 不把临时子 Agent 自动沉淀为可复用 Agent；沉淀必须走人工确认和发布。
- 不在第一阶段重写视频队列、课程生成或其他业务工具。
- 不承诺任意外部副作用“恰好一次”；以幂等键、状态对账和人工确认控制重复执行风险。
- 不让儿童创建、编辑或管理 Agent。

## 2. 现状与根因

### 2.1 已有能力

- `AgentDefinition` 已包含类型、名称、描述、关键词、提示词构造函数、工具白/黑名单、技能、模型覆盖、最大轮数和子 Agent 深度字段：[agent.interface.ts:15](../../src/backend/src/agent-framework/core/interfaces/agent.interface.ts#L15)。
- Framework 工具通过 `@RegisterTool()` 自动发现，工具执行入口会基于服务端身份执行家长审批策略：[tool-registry.service.ts:26](../../src/backend/src/agent-framework/tools/tool-registry.service.ts#L26)、[tool-registry.service.ts:127](../../src/backend/src/agent-framework/tools/tool-registry.service.ts#L127)。
- 编排器支持单 Agent 和固定协作链：[orchestrator.service.ts:166](../../src/backend/src/agent-framework/agents/orchestrator.service.ts#L166)、[orchestrator.service.ts:655](../../src/backend/src/agent-framework/agents/orchestrator.service.ts#L655)。
- 技能注册已有服务端写入的 `allowedSkillIds` 范围，技能声明不能扩大工具权限：[agent-skills-spec-migration.md](agent-skills-spec-migration.md)。
- 视频长任务已有持久化、认领令牌、截止时间、取消和重试分类：[video-generation-task.entity.ts:31](../../src/backend/src/database/entities/video-generation-task.entity.ts#L31)、[lesson-video-queue.service.ts:672](../../src/backend/src/modules/learning/lesson-video-queue.service.ts#L672)。

### 2.2 当前缺口

| 缺口 | 证据 | 根因 |
| --- | --- | --- |
| Agent 只能源码注册 | 内置定义在模块初始化时进入内存注册表：[agent-framework.module.ts:140](../../src/backend/src/agent-framework/agent-framework.module.ts#L140) | 没有持久化 Agent 目录和发布生命周期 |
| 注册对象不能真实执行 | 注册工厂返回空的 `execute/executeStream`：[agent-framework.module.ts:153](../../src/backend/src/agent-framework/agent-framework.module.ts#L153) | “Agent 对象”和真实执行链分离 |
| 路由和组合靠固定规则 | 关键词评分和硬编码角色加权：[agent-registry.service.ts:117](../../src/backend/src/agent-framework/agents/agent-registry.service.ts#L117)；固定协作计划：[orchestrator.service.ts:470](../../src/backend/src/agent-framework/agents/orchestrator.service.ts#L470) | 计划不是数据，新增 Agent 必须改编排器 |
| 子 Agent 工厂未接入 | `SubAgentFactory` 只有注册和导出，`spawn()` 只返回既有注册对象：[sub-agent-factory.ts:37](../../src/backend/src/agent-framework/agents/sub-agent-factory.ts#L37) | 没有任务模型、调度器、执行器和结果契约 |
| 子上下文标识可能冲突 | 同一父会话、同一深度的子上下文都使用 `${conversationId}-sub-${depth}`：[sub-agent-factory.ts:99](../../src/backend/src/agent-framework/agents/sub-agent-factory.ts#L99) | 缺少独立的任务/尝试标识 |
| Agent 级模型字段未生效 | 执行器只按 `authoring`、`chatMode` 选择模型：[agent-executor.service.ts:60](../../src/backend/src/agent-framework/agents/agent-executor.service.ts#L60) | 模型配置没有进入 Agent 运行规格 |
| 空工具白名单含义危险 | 白名单为空时不过滤，等同全部工具：[orchestrator.service.ts:1035](../../src/backend/src/agent-framework/agents/orchestrator.service.ts#L1035) | 内置配置的约定不适合开放给自定义 Agent |
| 流式与普通执行的守卫入口不一致 | 普通执行支持 `beforeModelCall/toolGuard`，流式入口没有对应参数：[agent-executor.service.ts:99](../../src/backend/src/agent-framework/agents/agent-executor.service.ts#L99)、[agent-executor.service.ts:396](../../src/backend/src/agent-framework/agents/agent-executor.service.ts#L396) | 权限与流程约束未收敛到统一执行机制 |
| 身份参数尚未统一绑定 | 视频工具优先读取参数中的身份且访问检查有条件：[enqueue-teaching-video.ts:64](../../src/backend/src/agent-framework/tools/impl/enqueue-teaching-video.ts#L64)；作业工具优先读取参数中的 `parentId`：[assign-activity.ts:112](../../src/backend/src/agent-framework/tools/impl/assign-activity.ts#L112) | 缺少统一的服务端 Principal 与资源授权边界，开放委派前需要整链核验 |
| 子任务事件无法透传 | SSE 控制器只序列化已知事件：[ai.controller.ts:151](../../src/backend/src/modules/ai/ai.controller.ts#L151) | 流事件契约没有运行/任务层级 |
| 无平台管理员角色 | 用户类型目前只有 `child / parent`：[user.entity.ts:24](../../src/backend/src/database/entities/user.entity.ts#L24) | 全局 Agent 发布权限需要单独设计 |

## 3. 核心设计

### 3.1 概念分层

| 概念 | 生命周期 | 说明 |
| --- | --- | --- |
| `AgentTemplate` | 持久化 | 可复用 Agent 的稳定身份，例如“课程设计专家” |
| `AgentTemplateVersion` | 持久化、发布后不可变 | 一次可执行配置快照 |
| `EphemeralAgentSpec` | 仅属于某个任务 | 由计划为子任务生成的临时角色说明，不能被路由复用 |
| `ResolvedAgentSpec` | 单次尝试 | 合并模板/临时规格、作用域、权限、模型档位和预算后的最终规格 |
| `AgentRun` | 持久化 | 一次用户请求的执行记录 |
| `AgentTask` | 持久化 | 运行中的一个计划节点 |
| `AgentAttempt` | 持久化 | 某个任务的一次实际执行 |
| `AgentArtifact` | 持久化引用 | 业务工具产生的真实产物，例如课程包、作业、视频任务 |

关键不变量：

- 发布版本的配置内容不可修改；修改总是生成新版本。停用、撤销等生命周期状态单独记录，不改写历史规格。
- 每个任务准入时固定模板版本或临时规格；每次尝试冻结最终规格、技能内容哈希、工具 Schema 版本、模型档位版本和授权快照，记录实际供应商/模型。重试不能悄悄切换模板版本。
- 快照用于复现和审计，不冻结资源所有权和在线撤权；每次工具调用仍重新校验当前授权。
- 临时规格只能存在于运行记录中，不进入 Agent 目录。
- 最终回答中的产物只能来自 Runtime 记录的工具结果，不能来自模型自述。

### 3.2 总体架构

```text
HTTP / SSE
  │
AiController ── JWT 身份、家长-孩子访问校验
  │
AiService ── 构造服务端 Principal 与 AgentContext
  │
AgentRunService
  ├── RouteResolver        选择单 Agent 快路径或委派路径
  ├── PlanCompiler         校验计划并编译成任务 DAG
  ├── TaskScheduler        依赖、并发、预算、取消、恢复
  ├── AgentRuntime         唯一 Agent 执行入口
  │    ├── SpecResolver    模板/临时规格 → ResolvedAgentSpec
  │    ├── PromptComposer  安全前缀 + 角色指令 + 运行上下文 + 技能索引
  │    ├── ModelResolver   模型档位 → LlmClient 调用参数
  │    └── AgentExecutor   现有 LLM/工具循环
  ├── ToolGateway          工具可见性和执行时二次授权
  ├── ResultValidator      结构化结果与产物校验
  └── Aggregator           汇总、部分失败说明、最终安全过滤

Control Plane
  ├── AgentCatalog         草稿、校验、发布、停用、回滚
  ├── CapabilityCatalog    工具/技能/模型档位/输出契约的可配置元数据
  └── PolicyService        作用域、角色、年龄段和风险策略
```

控制面负责“允许什么”，数据面负责“这次怎样执行”。数据面只读取已发布版本和服务端策略，不接受客户端直接传入提示词、工具名或权限。

### 3.3 与现有实现的关系

- `modules/ai/agent/` 旧执行器仅保留既有请求的兼容回退，不承载新能力。自定义模板、动态委派或新权限契约所需 Runtime 不可用时明确拒绝，不回退到无法执行对应约束的旧链路。
- `OrchestratorService` 演进为路由与运行入口的适配层；`runSingleAgent` 和协作流程改为调用 `AgentRuntime`。
- `AgentRegistryService` 从“持有内存 Agent 对象”改为“读取已发布模板的缓存”。内置定义作为系统模板随代码种子同步。
- `SubAgentFactory` 不扩展为第二套执行器；其深度检查和上下文隔离思想迁移到 `TaskScheduler` 与 `AgentRuntime`。
- Framework 不直接依赖 `learning`、`parent` 等业务模块；业务模块通过端口注册能力元数据、产物解析和外部任务适配器。

## 4. Agent 配置契约

### 4.1 `AgentTemplateVersion`

示意字段：

```ts
interface AgentTemplateVersion {
  templateKey: string;              // 稳定 slug，例如 course-designer
  version: number;
  source: 'builtin' | 'custom';
  scope: { type: 'system' } | { type: 'family'; parentId: number };
  status: 'draft' | 'validated' | 'published' | 'disabled' | 'archived';

  display: { name: string; description: string };
  role: 'conversational' | 'specialist' | 'supervisor';
  audience: { actorTypes: Array<'child' | 'parent'>; ageGroups?: AgeGroup[] };

  routing?: {
    enabled: boolean;
    intents: string[];              // 稳定意图 ID，而不是代码里的关键词
    examples?: string[];            // 仅用于分类器/评估
    priority?: number;
  };

  instructions: {
    builtinPromptRef?: string;      // 仅内置模板可使用代码中的提示词构造器
    template?: string;              // 自定义模板文本
    variables: string[];            // 只能引用白名单运行变量
  };

  modelProfile: string;             // default / fast / english / author / vision 等服务端档位
  capabilities: {
    tools: string[];                // 显式列表；空表示无工具
    skills: string[];
    grantableTools?: string[];      // 可委派给子任务的工具，不等于自己可调用的工具
  };

  delegation: {
    enabled: boolean;
    maxDepth: number;
    maxChildrenPerTask: number;
    allowedTemplateKeys: string[];
    allowEphemeral: boolean;
    ephemeralBaseTemplateKeys: string[];
  };

  budget: {
    maxIterations: number;
    maxToolCalls: number;
    maxPromptTokens?: number;
    maxCompletionTokens?: number;
    timeoutMs: number;
  };

  output: {
    schemaRef: string;              // 服务端注册的输出 Schema
    userFacing: boolean;
  };
}
```

### 4.2 配置规则

- **提示词**：自定义模板只能写角色、目标、步骤和风格；不能覆盖系统安全、年龄适配、身份和工具调用规则。系统安全前缀始终由 Runtime 注入。
- **变量**：模板只能使用服务端声明的变量，例如 `childDisplayName`、`ageGroup`、`taskGoal`、`inputs`。不能引用环境变量、令牌、原始身份 ID 或任意对象。
- **模型**：配置只能选择服务端暴露的模型档位，不能填写 API Key、Base URL 或任意模型 ID。`LLM_*` 环境变量仍是密钥和供应商配置的唯一来源。
- **工具**：自定义 Agent 必须显式列出工具。空列表表示无工具；不得沿用“空白名单等于全部工具”的旧语义。
- **技能**：技能只提供操作说明和资源，不能授予工具权限。
- **输出**：每个可被委派的 Agent 必须声明输出 Schema，供结果校验和汇总使用。
- **校验**：引用的工具、技能、模型档位、模板和输出 Schema 必须存在且对该作用域可用；超出平台上限的预算和深度直接拒绝。
- **模板引用**：`templateKey` 在作用域内唯一，跨作用域引用由目录解析成稳定模板 ID 和版本；同名家庭模板不能覆盖系统模板。API 中的 key 必须经服务端作用域解析，不能单凭名称判断访问权。

### 4.3 内置 Agent 迁移

现有 8 个内置定义迁移为 `source='builtin'` 的系统模板：

- 保留代码中的提示词构造器，通过 `builtinPromptRef` 引用。
- 工具、技能、轮数、委派策略等转为配置数据。
- 种子同步只创建或升级系统模板，不覆盖家庭自定义模板。
- 允许“复制内置 Agent 为自定义 Agent”，复制后不再自动跟随内置模板升级。

## 5. 作用域与管理权限

### 5.1 作用域

| 作用域 | 谁能管理 | 可见对象 | 第一阶段建议 |
| --- | --- | --- | --- |
| `system` | 运维/平台管理员 | 所有符合策略的用户 | 先通过代码种子或受控运维接口管理 |
| `family` | 家长 | 该家长及其孩子 | 可开放，限制在家庭可用能力目录内 |
| `child` | 不单独开放 | — | 通过家庭模板的受众和家长控制实现 |

当前没有平台管理员角色，因此不能把家长账户当作系统管理员。平台级在线管理需要先增加独立管理员身份、审计和二次确认；在此之前系统模板只随代码发布。

### 5.2 管理流程

```text
创建草稿 → 静态校验 → 安全审查 → 试运行（无副作用）→ 发布 → 停用/回滚
```

- 草稿和已校验版本不参与路由。
- 试运行使用 mock 或只读工具；带副作用的工具只返回模拟结果。
- 发布时写入审计记录：操作者、版本、差异、校验结果和试运行记录。
- 回滚是“把旧版本内容发布为新版本”，不修改历史版本。

## 6. 权限模型

### 6.1 有效工具集

每次尝试计算：

```text
EffectiveTools =
  AgentOwnTools
  ∩ PrincipalPolicy        // 家长/孩子身份、家长-孩子关系
  ∩ ScopePolicy            // 系统或家庭可用能力
  ∩ RunEnvelope            // 本次请求的最大授权
  ∩ DelegatedGrant         // 父任务明确授予子任务的能力
  ∩ LivePolicy             // 当前资源授权、在线撤销和风险熔断
  - DenyList
```

规则：

- 任一层拒绝即拒绝，拒绝优先于允许。根任务的 `DelegatedGrant` 取根运行授权，不能因为没有父任务而默认全量授权。
- `RunEnvelope` 在根运行创建时冻结最大授权；子任务的可调用及可继续委派范围均只能缩小。
- 父 Agent 自己可调用的工具与其可授予子任务的工具分开配置。例如家长顾问不一定直接调用视频生成，但可以把该能力授予“视频生成专家”子任务。
- 模型请求的工具名、子任务权限和身份参数都只是申请，必须由服务端重新计算。
- `ToolGateway` 在提供工具定义和真正执行时各检查一次；流式、非流式、重试和后台恢复全部经过同一硬守卫，不依赖 `intentGated` 等可选标记。
- 业务工具仍执行资源级检查，例如家长是否拥有目标孩子、作业是否属于该家庭；不能将 Agent 授权当成业务访问授权。
- 家庭自定义与临时 Agent 不得获得主机命令、任意文件读写、密钥管理和平台管理能力；服务端不可授予清单不能被配置或模型输出覆盖。业务渲染工具的内部实现不等于开放底层机器能力。

### 6.2 身份与资源绑定

- `Principal` 由 JWT 和服务端用户关系构造，包含真实操作者、受众及允许访问的资源范围。
- `parentId` 等操作者身份只能由服务端注入；模型提供的同名身份字段剔除，不用于授权。
- `childId`、课程或作业 ID 是资源选择请求，必须在允许资源集合和业务归属内解析；缺少必要身份时拒绝，不跳过检查。
- 审批绑定操作者、任务、动作、目标资源和参数哈希。换孩子、换发布内容或扩大副作用后，旧审批失效。
- 模板受众不能提升当前请求受众；儿童请求即使委派给专家，也不能获得家长私密数据或家长可发布的权限。

### 6.3 工具风险元数据

在现有 `ToolMetadata` 基础上补充能力目录元数据：

| 字段 | 用途 |
| --- | --- |
| `sideEffect` | `none / internal / user_visible / external` |
| `approval` | `none / parent_required / always_confirm` |
| `resourcePolicy` | 资源类型、归属校验和审批绑定规则 |
| `idempotency` | `natural / key_supported / unsupported` |
| `audiences` | 可用于孩子、家长或二者 |
| `concurrency` | 可并发、按资源串行或全局串行 |
| `artifactTypes` | 可能产生的业务产物类型 |
| `delegable` | 是否允许授予子任务 |

`requiresParentApproval` 继续作为执行时硬策略；家长审批状态只能来自服务端审批记录，不能来自模型参数。计划声明的 `expectedSideEffect` 仅是预期，真实风险等级以工具目录和实际参数为准。

### 6.4 临时子 Agent 的额外约束

临时子 Agent 必须选择一个允许的已发布 `baseTemplateKey`，继承其安全策略、受众、数据可见性和能力上限；可以生成新的专业角色与任务说明，但不能自由构造权限。

临时子 Agent 只能：

- 从基线模板能力、父任务的 `grantableTools` 和本次 `RunEnvelope` 的交集中选择工具；
- 在基线模板和平台允许范围内选择模型档位、技能和输出 Schema；
- 写入受长度和内容检查的任务说明；
- 生成结构化结果或调用已授权业务工具。

它不能修改身份、受众安全边界、预算上限、审批要求、系统安全提示，也不能生成新的工具、Schema、模型配置或持久模板。

### 6.5 版本更新与在线撤销

- 发布新版本只影响后续运行；普通停用停止新任务准入，已准入任务按冻结规格完成。
- 安全撤销会拒绝运行中的后续调用，并尽力取消在途调用；资源归属变化同样实时生效。
- 已发生的外部副作用不能靠撤销配置逆转，按业务适配器的取消、对账或补偿能力处理。
- 管理界面必须区分“停止新增运行”和“立即安全撤销”，不能用一个模糊停用动作混合两种语义。

## 7. 动态子 Agent 执行流程

### 7.1 快路径与委派路径

不是所有请求都需要多 Agent：

- **快路径**：普通聊天、单一工具请求、随意聊天、英语练习等，选择一个已发布 Agent 直接执行。
- **委派路径**：任务包含多个可分离目标、需要不同专业角色、存在明确依赖或需要并行收集信息时，进入 Supervisor。

是否委派由路由分类、Agent 能力和平台预算共同决定。现有固定协作规则先迁移为可配置的“静态计划模板”，与模型生成的计划共用编译器和调度器。

### 7.2 委派入口

Supervisor Agent 使用受控工具 `delegateTasks` 提交以下输入契约：

```ts
interface DelegateTasksInput {
  goal: string;
  tasks: Array<{
    id: string;
    objective: string;
    dependsOn?: string[];
    inputRefs?: string[];
    agent:
      | { kind: 'template'; templateKey: string }
      | {
          kind: 'ephemeral';
          baseTemplateKey: string;
          role: string;
          instructions: string;
          requestedTools: string[];
          requestedSkills?: string[];
          modelProfile?: string;
          outputSchemaRef: string;
        };
    acceptanceCriteria: string[];
    required: boolean;
    expectedSideEffect: 'none' | 'internal' | 'user_visible' | 'external';
  }>;
}
```

该工具不直接执行模型输出，只把计划交给 `PlanCompiler`。Supervisor 可以等待结果并在同一预算内汇总；长任务可返回运行句柄。模板及基线版本由服务端在准入时固定，模型给出的局部任务 ID 映射为服务端唯一任务 ID。

### 7.3 计划编译

`PlanCompiler` 负责：

1. 校验 Schema、任务 ID、依赖 ID、输入引用和输出 Schema；引用必须属于可访问的本运行数据。
2. 校验 DAG 无环、深度、任务数、扇出和剩余预算。
3. 解析模板或临时规格，并计算每个任务的有效权限与实际工具风险。
4. 拒绝越权申请并返回原因；不静默删除完成目标所必需的能力。
5. 识别需要家长确认的副作用任务，进入 `awaiting_approval`。
6. 在一个事务中持久化任务、依赖、规格和预算预留，再交给调度器。

计划编译失败时该批次不执行任何子任务。执行中追加委派也走同一准入事务；限制重规划次数，重复委派调用复用其批次标识，不能无限追加等价任务或修改已完成节点。新增依赖必须通过整图校验，不只检查新批次内部。

### 7.4 子任务上下文

每个子任务获得最小上下文：

- 根目标、本任务目标和验收标准；
- 上游任务的结构化输出或产物引用；
- 必要的身份显示名、年龄段和受众；
- 有限的历史摘要，而不是默认复制整段聊天。

每次尝试使用独立 `conversationId`：

```text
agent-run:{runId}:task:{taskId}:attempt:{attemptNo}
```

身份和授权上下文由服务端单独注入。子任务 metadata 采用白名单构造，不直接展开父上下文，尤其不能继承会改变权限或执行模式的 `authoring/chatMode/intentGated` 标记。

子任务消息写入运行记录，不写入用户主聊天历史。主聊天只保存最终回答和运行引用，避免中间推理、工具结果或其他子任务内容污染后续对话。

### 7.5 调度与汇合

- 依赖全部满足的任务进入就绪队列。默认前驱必须成功且结果通过校验；`partial` 和 `needs_input` 不自动算成功。
- 只读、可并发任务可以并行；共享资源上的写任务串行。
- 同一运行和全局都设置并发上限。
- 父任务等待子任务时进入 `waiting_children`，外部任务等待进入 `waiting_external`；两者均释放执行槽，避免等待者占满槽位。
- `required` 决定是否影响根目标验收，不改变依赖语义。失败、取消或拒绝审批的前驱会使依赖节点 `skipped`；独立分支可继续执行。
- 默认汇合等待所有已准入子任务到达终态；待审批、待输入和未知结果保持阻塞，不能提前宣布成功。可选任务失败进入部分失败报告，不伪装为成功结果。
- 子任务再次委派也通过同一调度器，深度和预算从根运行统一扣除。

### 7.6 状态边界

| 对象 | 主要状态与规则 |
| --- | --- |
| Run | `created → running → succeeded / partial / failed / cancelled / interrupted`；待审批或待输入时可暂停，只有满足根目标验收才能成功 |
| Task | `pending → ready → running`；可进入 `awaiting_approval / waiting_input / waiting_children / waiting_external / unknown_outcome`，终态为 `succeeded / partial / failed / skipped / cancelled` |
| Attempt | `claimed → running → succeeded / failed / cancelled / interrupted`；租约失效后的写回被拒绝 |

任务状态由服务端根据工具状态、结果验证和审批记录更新，不接受模型直接修改。外部产物状态独立于 Agent 任务状态：完成“提交视频任务”不等于完成“交付可播放视频”。

### 7.7 预算、取消与重试

- 根运行设置总时间、模型 token、工具调用数、子任务数和重规划预算；拆分额度原子预留，规划、执行、修复和最终汇总均计费到同一根预算，不能通过增加子任务放大额度。
- 创建运行时固定 `interactive / background` 模式。交互运行断线后取消本地未完成调用；已被服务端接受的后台运行不随 SSE 断开而取消。
- 用户取消、超时和安全撤销停止新任务准入，并通过 AbortSignal 树尽力取消在途模型和工具调用；已发生副作用仍需追踪。
- 模型调用失败可在预算内按供应商策略重试。
- 工具重试必须满足：错误可重试、工具支持幂等或已确认未开始执行。
- 对“可能已执行但结果未知”的副作用工具，不自动重试，而是进入 `unknown_outcome` 后通过业务状态对账或人工确认。
- 幂等键使用稳定的 `runId/taskId/operationId`，重试保留原键；每个逻辑调用分配持久化操作 ID，不能靠重新生成模型输出中的调用顺序判断同一次副作用。

### 7.8 恢复与外部任务

- 调用副作用工具前持久化操作意图、参数哈希和幂等键，调用后记录结果及业务任务 ID。只有意图而无结果的操作先对账，不盲目重放。
- 交互式短任务在进程重启后标记为 `interrupted`；重新发起不能自动重放未知副作用，需先对账或明确确认。
- 长任务以任务边界和持久化模型/工具检查点恢复，不恢复到模型调用的中间状态，也不重跑已经完成的模型或工具操作。
- Worker 认领尝试时使用租约和 `attemptToken`，过期或被替代的尝试不能写回结果；租约只隔离本地写回，不保证外部调用未发生。
- 视频等长任务继续由现有业务队列负责；适配器保存业务任务 ID，使用稳定操作键提交并跟踪状态。业务缓存键不是通用幂等键，`force` 等绕过复用的操作必须另外授权。
- 适配器声明取消能力：支持取消则发送并确认取消；不支持则停止等待、保留追踪记录并告知用户任务仍可能完成。需要补偿时再次授权，不能把本地 AbortSignal 描述成外部任务已取消。
- 审批等待释放槽位但不突破根运行截止时间；超过期限不自动批准或执行。

## 8. 结果与汇总

### 8.1 子任务结果契约

```ts
interface AgentTaskResult {
  status: 'succeeded' | 'partial' | 'failed' | 'needs_input';
  summary: string;
  data?: unknown;                  // 必须符合 outputSchemaRef
  artifactIds: string[];           // 只能引用 Runtime 已登记产物
  evidenceRefs?: string[];         // 工具结果、上游结果或文档引用
  issues?: Array<{ code: string; message: string; recoverable: boolean }>;
  usage: { promptTokens: number; completionTokens: number; toolCalls: number; latencyMs: number };
}
```

模型返回的摘要和数据必须通过 Schema 和引用校验；状态由服务端结合验收结果确定，`usage` 由执行器统计而非采信模型自报。校验失败时可在预算内要求同一任务修复一次；仍失败则记为任务失败。文本验收标准用于指导任务，产物存在性、审批和业务终态等硬条件由注册的验证器检查，不能只让模型自评。

### 8.2 产物登记

- 工具成功返回业务对象后，由适配器登记产物类型、业务 ID、访问作用域、真实状态和展示摘要。
- 汇总 Agent 只能看到已登记产物的安全摘要，不能自行编造链接或 ID。
- 视频排队、课程包草稿、作业草稿等状态必须如实表达，不能写成“已经完成”或“已经发布”。
- 视频生成完成仍可能处于 `pending_approval`，不等于可以向孩子展示。面向儿童的课程、游戏、音乐和视频产物还必须通过业务审批与内容安全检查。
- 现有 `game_data/music_data` 展示通道通过产物适配器保留；只向具备访问权的客户端发送，不透传专家私有工具输出。

### 8.3 汇总

汇总分两步：

1. **确定性合并**：按任务依赖整理成功、失败、跳过、待确认和产物列表。
2. **语言汇总**：Supervisor 或指定汇总 Agent 基于合并结果生成面向家长或孩子的回答。

最终回答必须说明部分失败、需要确认和后台进行中的任务，并经过现有内容安全和年龄适配处理。

## 9. 路由设计

路由顺序：

1. 服务端模式锁定，例如英语练习、随意聊天。
2. 客户端显式选择的 Agent，必须是当前用户可见且已发布的模板。
3. 身份和受众过滤，例如儿童请求不能选择家长专用模板。
4. 基于模板意图、描述和示例的分类器选择。
5. 当前角色的默认模板。

模板中的意图和示例是可配置数据；代码只保留通用匹配和安全约束，不新增特定课程、主题或 Agent 名称的关键词加权。

## 10. API、界面与事件

### 10.1 管理 API

| 能力 | 示意接口 |
| --- | --- |
| 列出可用 Agent | `GET /api/agents` |
| 查看版本 | `GET /api/agents/:templateKey/versions` |
| 创建或复制草稿 | `POST /api/agents/drafts` |
| 修改草稿 | `PATCH /api/agents/drafts/:id` |
| 校验草稿 | `POST /api/agents/drafts/:id/validate` |
| 试运行 | `POST /api/agents/drafts/:id/test-run` |
| 发布、停用、撤销、回滚 | `POST /api/agents/:templateKey/publish`、`disable`、`revoke`、`rollback` |
| 查询能力目录 | `GET /api/agent-capabilities` |

### 10.2 运行 API

| 能力 | 示意接口 |
| --- | --- |
| 查询运行 | `GET /api/agent-runs/:runId` |
| 查询子任务 | `GET /api/agent-runs/:runId/tasks` |
| 取消运行 | `POST /api/agent-runs/:runId/cancel` |
| 批准或拒绝待确认任务 | `POST /api/agent-runs/:runId/tasks/:taskId/approve`、`reject` |
| 补充待输入任务 | `POST /api/agent-runs/:runId/tasks/:taskId/input` |
| 恢复订阅事件 | `GET /api/agent-runs/:runId/events` |

所有接口都必须使用 JWT 身份，并校验家庭作用域与家长-孩子关系。

### 10.3 SSE 兼容扩展

现有 `token`、`thinking`、`tool_start`、`tool_result`、`game_data`、`music_data`、`done`、`error` 保持不变，新增事件可选：

- `run_started`
- `plan_ready`
- `task_started`
- `task_progress`
- `task_completed`
- `task_failed`
- `approval_required`
- `artifact_created`
- `run_completed`

服务端需要在 [ai.controller.ts:151](../../src/backend/src/modules/ai/ai.controller.ts#L151) 的序列化逻辑中显式加入新事件。旧客户端不处理新事件时仍能依靠 `token` 和 `done` 完成对话；新客户端可展示子任务进度。

新增运行事件采用统一信封：`runId / taskId? / attemptId? / seq / type / timestamp / payload`。生命周期、审批和产物事件先持久化再发布；序号在运行内单调递增，支持 `Last-Event-ID` 重订阅与去重。文本 token 不要求逐条持久化，断线后通过运行快照和已保存回答恢复；事件超过保留期时返回快照及新的订阅游标。

`done` 仅表示当前聊天响应结束，后台运行可能尚未完成；`run_completed` 表示根目标达到终态，必须携带成功、部分失败或失败的状态。待审批、未知结果和后台进行中不能伪装成成功事件。

事件订阅每次校验当前访问权，按订阅者投影载荷，而非直接广播内部事件。儿童不得收到专家 token、内部思考、原始工具参数或其他家庭成员隐私；家长也只能查看其授权范围内的信息。保留旧事件名称不意味着保留未经脱敏的原始载荷。

### 10.4 界面

家长端：

- Agent 列表、详情、版本、复制、编辑、校验、试运行、发布和停用；
- 能力选择只显示当前作用域允许的工具、技能和模型档位；
- 运行详情显示任务图、状态、产物、失败原因和待确认操作。

儿童端：

- 不提供 Agent 管理；
- 仅展示适龄的“正在准备”状态和最终结果，不展示内部计划、工具参数或其他家庭成员信息。

## 11. 数据模型

建议新增表：

| 表 | 主要字段 |
| --- | --- |
| `agent_templates` | `id`、`templateKey`、`scopeType`、`scopeId`、`source`、`latestPublishedVersion`、`status` |
| `agent_template_versions` | `templateId`、`version`、`specJson`、`specHash`、`status`、`createdBy`、`publishedBy`、时间 |
| `agent_runs` | `runId`、`principal`、`childId`、`parentId`、`rootTemplateVersion`、运行模式、`status`、根授权、预算、时间 |
| `agent_tasks` | `runId`、`taskId`、`parentTaskId`、批次标识、依赖、规格快照、权限快照、状态、结果 |
| `agent_attempts` | `taskId`、`attemptNo`、`attemptToken`、租约、模型/工具检查点、状态、错误、用量 |
| `agent_tool_operations` | `runId`、`taskId`、`operationId`、参数哈希、幂等键、意图/结果、未知状态、业务任务 ID |
| `agent_events` | `runId`、`taskId`、`attemptId`、序号、事件类型、受保护载荷、时间 |
| `agent_artifacts` | `runId`、`taskId`、产物类型、业务 ID、状态、作用域、展示摘要 |
| `agent_approvals` | 操作者、任务、动作、资源、参数哈希、审批状态、有效期 |
| `agent_audit_logs` | 操作者、对象、动作、差异、时间 |

稳定模板身份在作用域内唯一，任务 ID 在运行内唯一，事件序号和工具操作幂等键设唯一约束。审批记录与业务产物的发布审批分开，Agent 操作获准不代表视频或课程可直接对儿童发布。

配置和运行记录需要迁移脚本；生产环境继续使用迁移管理数据库结构，不开启自动同步。

## 12. 安全、隐私与可观测性

### 12.1 安全

- 工具结果、网页、文档和上游子任务输出都视为数据，不能作为新的系统指令。
- 临时子 Agent 指令需要长度限制、内容安全检查和禁用字段检查。
- 儿童相关回答始终执行年龄适配和最终安全过滤。
- 自定义 Agent 发布前必须通过安全测试集，至少覆盖越权调用、提示词注入、隐私信息索取和不适龄内容。
- 支持模板、工具和模型档位的普通停用与安全撤销；普通停用阻止新准入，安全撤销即时拒绝运行中的后续调用。

### 12.2 隐私

- 子任务默认只接收最小上下文。
- 事件和日志不记录访问令牌、音频原文、完整敏感对话或 capability URL。
- 运行详情按家庭作用域隔离。
- 设置运行记录保留期，过期后清理中间消息，只保留必要审计和产物索引。

### 12.3 可观测性

每个运行、任务和尝试记录：

- 选择的 Agent、模板版本和规格哈希；
- 计划、依赖、权限拒绝原因；
- 模型档位、token、延迟、工具调用和错误；
- 父子任务关系和取消原因；
- 汇总引用的任务和产物。

日志使用结构化事件，便于按 `runId` 和 `taskId` 追踪。

## 13. 分阶段落地

### P0：统一 Runtime

- 引入 `ResolvedAgentSpec` 和 `AgentRuntime`。
- 现有单 Agent 与固定协作流程全部改走 Runtime。
- 移除空 `execute/executeStream` 占位对象的业务意义。
- 新增显式工具集语义；内置模板保留业务能力，但不保留越权或空白名单全授权行为。
- 统一流式/非流式执行硬守卫、服务端身份注入和业务资源授权；检查旧执行器与等价工具路径，不能绕过新边界。
- 模型档位进入运行规格。

验收：现有聊天、SSE、随意聊天、英语练习、课程、活动、视频入口正常功能不回归；伪造身份和跨家庭资源调用被两种执行模式共同拒绝。

### P1：版本化 Agent 目录

- 新增模板、版本和审计表。
- 内置 Agent 种子迁移为系统模板。
- 注册表从数据库已发布版本加载缓存，并支持安全刷新。
- 提供只读目录和能力目录 API。

验收：内置模板加载后与当前定义等价；发布版本冻结；缓存刷新不影响进行中的尝试。

### P2：自定义 Agent

- 家庭作用域草稿、校验、试运行、发布、停用和回滚。
- React 家长端提供 Agent 管理；Flutter 可后续接入。
- 安全测试集和发布前检查上线。

验收：家长可创建只使用允许能力的 Agent；越权工具、技能、模型和受众均被拒绝。

### P3：运行与任务持久化

- 新增运行、任务、尝试、工具操作、审批、事件和产物表。
- 将现有固定协作规则迁移为静态计划模板，接入统一调度器和预算预留。
- 副作用操作先登记意图再执行，未知结果不自动重放。
- SSE 增加运行和任务事件，提供受众投影、去重和重订阅。

验收：固定组合请求能看到任务图；等待者释放槽位；部分失败如实汇总；取消传递到本地子任务，外部副作用状态不被误报。

### P4：动态委派

- 为 Supervisor 提供 `delegateTasks`。
- 支持模板子 Agent 和临时子 Agent。
- 实现 DAG、预算、并发、深度、权限交集和结构化结果校验。

验收：复杂任务可自动拆分并汇总；临时子 Agent 不能获得超出父任务授权的能力。

### P5：长任务与恢复

- 增加外部任务适配器，首先接入视频生成队列。
- 实现租约、检查点恢复、未知副作用对账和外部取消能力适配。
- 支持把成功的临时子 Agent 复制为草稿模板，由家长或管理员审核发布。

验收：后端重启后不会重复提交不支持幂等的副作用；视频任务状态与最终回答一致。

## 14. 测试与验收

| 类别 | 重点 |
| --- | --- |
| 配置校验 | Schema、引用存在性、作用域、预算和深度上限、冻结版本与安全撤销区别 |
| 权限 | 权限交集、拒绝优先、子任务只能缩小、身份不可伪造、流式/非流式守卫等价 |
| 计划 | DAG 环检测、依赖缺失、扇出上限、输入引用校验、动态追加原子准入与去重 |
| 调度 | 并发上限、子任务/外部等待释放槽位、依赖失败跳过、可选任务与根目标验收 |
| 取消 | 用户取消、超时、交互断线与后台断线差异、外部无法取消时的追踪与提示 |
| 重试与恢复 | 稳定幂等键、意图无结果的未知副作用、检查点不重放、过期尝试不能写回 |
| 结果 | Schema 校验、真实产物引用、部分失败与待确认表达、儿童产物审批和安全 |
| 兼容 | 现有 SSE 与游戏/音乐展示、序号去重和重订阅、角色载荷投影、React/Flutter 客户端 |
| 安全评估 | 提示词注入、跨家庭数据、不可授予的机器能力、隐私索取、不适龄内容和审批绕过 |

上线前需用真实聊天链路验证：家长普通咨询、课程设计、课程加活动、课程加视频、作业草稿与发布确认、儿童普通聊天、随意聊天、英语练习，以及取消和部分失败场景。

## 15. 待决策事项

1. 第一阶段是否只允许家长创建家庭作用域 Agent，系统模板仍只随代码发布？
2. 是否需要新增平台管理员角色，以及管理员操作是否需要二次确认？
3. 家长可选择的工具和模型档位范围是什么？
4. 默认预算上限：单次运行最大子任务数、委派深度、并发数、总 token 和总时长？
5. 长任务在聊天中是等待完成，还是统一转为后台运行并通过通知返回？
6. 临时子 Agent 是否默认开启，还是先只允许委派给已发布模板？
