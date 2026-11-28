/**
 * AgentFrameworkModule — root NestJS module for the agent framework.
 *
 * Imports and wires together all subsystems:
 * - LLM client
 * - Tool registry (auto-discovers @RegisterTool decorated classes)
 * - Agent registry + executor + orchestrator
 * - Skill registry + executor
 * - Prompt provider
 * - Conversation management
 * - Content safety
 */

import { Module, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmModule } from './llm/llm.module';
import { LlmClientService } from './llm/llm-client.service';
import { ToolRegistryModule } from './tools/tool-registry.module';
import { ToolRegistryService } from './tools/tool-registry.service';
import { AgentRegistryModule } from './agents/agent-registry.module';
import { AgentRegistryService } from './agents/agent-registry.service';
import { SkillRegistryModule } from './skills/skill-registry.module';
import { SkillRegistryService } from './skills/skill-registry.service';
import { ConversationModule } from './conversation/conversation.module';
import { SafetyModule } from './safety/safety.module';
import { AgentExecutorService } from './agents/agent-executor.service';
import { OrchestratorService } from './agents/orchestrator.service';
import { IntentClassifierService } from './intent/intent-classifier.service';
import { SubAgentFactory } from './agents/sub-agent-factory';
import { SkillExecutor } from './skills/skill-executor';
import { PromptProviderService } from './prompts/prompt-provider.service';
import { GenerateVideoContentTool } from './tools/impl/generate-video-content';
import { ReviewVideoQualityTool } from './tools/impl/review-video-content';
import { ReviewCoursePackTool } from './tools/impl/review-course-pack';
import { ExecuteCommandTool } from './tools/impl/execute-command';
import { ReadFileTool, WriteFileTool } from './tools/impl/file-operations';
import { RenderHyperframesTool } from './tools/impl/render-hyperframes';
import { RenderRemotionTool } from './tools/impl/render-remotion';
import { RenderWhiteboardVideoTool } from './tools/impl/render-whiteboard-video';
import { RenderStillsTool } from './tools/impl/render-stills';
import { VisualQaTool } from './tools/impl/visual-qa';
import { LoadSkillTool } from './tools/impl/load-skill';
import { ReadSkillResourceTool } from './tools/impl/read-skill-resource';
import { GenerateBentoDocumentTool } from './tools/impl/generate-bento-document';

// Agent definitions
import { childCompanionDefinition } from './agents/definitions/child-companion.agent';
import { parentAdvisorDefinition } from './agents/definitions/parent-advisor.agent';
import { courseDesignerDefinition } from './agents/definitions/course-designer.agent';
import { activityGeneratorDefinition } from './agents/definitions/activity-generator.agent';
import { videoGeneratorDefinition } from './agents/definitions/video-generator.agent';
import { videoAuthorDefinition } from './agents/definitions/video-author.agent';
import { rewardAdvisorDefinition } from './agents/definitions/reward-advisor.agent';
import { englishPracticeDefinition } from './agents/definitions/english-practice.agent';

@Module({
  imports: [
    LlmModule,
    ToolRegistryModule,
    AgentRegistryModule,
    SkillRegistryModule,
    ConversationModule,
    SafetyModule,
  ],
  providers: [
    {
      provide: AgentExecutorService,
      useFactory: (toolRegistry: ToolRegistryService, llmClient: LlmClientService) =>
        new AgentExecutorService(toolRegistry, llmClient),
      inject: [ToolRegistryService, LlmClientService],
    },
    {
      provide: IntentClassifierService,
      useFactory: (llmClient: LlmClientService, configService: ConfigService) =>
        new IntentClassifierService(llmClient, configService),
      inject: [LlmClientService, ConfigService],
    },
    {
      provide: OrchestratorService,
      useFactory: (
        agentRegistry: AgentRegistryService,
        executor: AgentExecutorService,
        skillRegistry: SkillRegistryService,
        intentClassifier: IntentClassifierService,
      ) =>
        new OrchestratorService(
          agentRegistry,
          executor,
          null as any,
          skillRegistry,
          intentClassifier,
        ),
      inject: [
        AgentRegistryService,
        AgentExecutorService,
        SkillRegistryService,
        IntentClassifierService,
      ],
    },
    {
      provide: SubAgentFactory,
      useFactory: (agentRegistry: AgentRegistryService) => new SubAgentFactory(agentRegistry),
      inject: [AgentRegistryService],
    },
    SkillExecutor,
    PromptProviderService,
    GenerateVideoContentTool,
    ReviewVideoQualityTool,
    ReviewCoursePackTool,
    ExecuteCommandTool,
    ReadFileTool,
    WriteFileTool,
    RenderHyperframesTool,
    RenderRemotionTool,
    RenderWhiteboardVideoTool,
    RenderStillsTool,
    VisualQaTool,
    LoadSkillTool,
    ReadSkillResourceTool,
    GenerateBentoDocumentTool,
  ],
  exports: [
    OrchestratorService,
    AgentExecutorService,
    IntentClassifierService,
    SubAgentFactory,
    SkillRegistryModule,
    SkillExecutor,
    ToolRegistryModule,
    LlmModule,
    ConversationModule,
    SafetyModule,
    PromptProviderService,
  ],
})
export class AgentFrameworkModule implements OnModuleInit {
  constructor(private readonly agentRegistry: AgentRegistryService) {}

  /** Register built-in agent definitions on module init */
  onModuleInit() {
    const agentDefinitions = [
      childCompanionDefinition,
      parentAdvisorDefinition,
      courseDesignerDefinition,
      activityGeneratorDefinition,
      videoGeneratorDefinition,
      videoAuthorDefinition,
      rewardAdvisorDefinition,
      englishPracticeDefinition,
    ];

    for (const definition of agentDefinitions) {
      this.agentRegistry.register(
        definition,
        () =>
          ({
            definition,
            execute: async () => ({ response: '', toolCalls: [] }),
            executeStream: async function* () {},
          }) as any,
      );
    }
  }
}
