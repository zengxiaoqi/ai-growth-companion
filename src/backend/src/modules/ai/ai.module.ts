import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AiService } from './ai.service';
import { AiController } from './ai.controller';
import { UsersModule } from '../users/users.module';
import { AbilitiesModule } from '../abilities/abilities.module';
import { LearningModule } from '../learning/learning.module';
import { ContentsModule } from '../contents/contents.module';
import { RecommendModule } from '../recommend/recommend.module';
import { ParentModule } from '../parent/parent.module';
import { ParentLlmConfigModule } from '../parent-llm-config/parent-llm-config.module';
import { ContentSafetyService } from '../../common/services/content-safety.service';
import { AgentExecutor } from './agent/agent-executor';
import { ToolRegistry } from './agent/tool-registry';
import { GetUserProfileTool } from './agent/tools/get-user-profile';
import { GetAbilitiesTool } from './agent/tools/get-abilities';
import { GetLearningHistoryTool } from './agent/tools/get-learning-history';
import { SearchContentTool } from './agent/tools/search-content';
import { GetRecommendationsTool } from './agent/tools/get-recommendations';
import { GenerateQuizTool } from './agent/tools/generate-quiz';
import { GenerateActivityTool } from './agent/tools/generate-activity';
import { AssignActivityTool } from './agent/tools/assign-activity';
import { AssignmentModule } from '../assignment/assignment.module';
import { RecordLearningTool } from './agent/tools/record-learning';
import { GetParentControlTool } from './agent/tools/get-parent-control';
import { ListChildrenTool } from './agent/tools/list-children';
import { ViewReportTool } from './agent/tools/view-report';
import { ViewAbilitiesTool } from './agent/tools/view-abilities';
import { UpdateParentControlTool } from './agent/tools/update-parent-control';
import { ListAssignmentsTool } from './agent/tools/list-assignments';
import { EnqueueTeachingVideoTool } from './agent/tools/enqueue-teaching-video';
import { GenerateCoursePackTool as LegacyGenerateCoursePackTool } from './agent/tools/generate-course-pack';
import { QueryBookSkillTool } from './agent/tools/query-book-skill';
import { GenerateBookLessonTool } from './agent/tools/generate-book-lesson';
import { RecallMemoryTool } from './agent/tools/recall-memory';
import { SaveMemoryTool } from './agent/tools/save-memory';
import { WebSearchTool as LegacyWebSearchTool } from './agent/tools/web-search';
import { GenerateVideoDataTool } from './agent/tools/generate-video-data';
import { BookSkillModule } from '../book-skill/book-skill.module';
import { ReportModule } from '../report/report.module';
import { VoiceModule } from '../voice/voice.module';
import { MusicModule } from '../music/music.module';
import { PublicApiModule } from '../public-api/public-api.module';
import { RewardModule } from '../reward/reward.module';
import { SafetyModule } from '../safety/safety.module';
import { MemoryModule } from '../memory/memory.module';
import { CareModule } from '../care/care.module';
import { WebSearchModule } from '../web-search/web-search.module';

// Reward tools
import { GetPointsSummaryTool } from './agent/tools/get-points-summary';
import { GetPointRecordsTool } from './agent/tools/get-point-records';
import { GetTodayRecordsTool } from './agent/tools/get-today-records';
import { GetWeeklyStatsTool } from './agent/tools/get-weekly-stats';
import { GetBehaviorAnalysisTool } from './agent/tools/get-behavior-analysis';
import { GetAvailableGiftsTool } from './agent/tools/get-available-gifts';
import { RecordPointsTool } from './agent/tools/record-points';
import { RedeemGiftTool } from './agent/tools/redeem-gift';
import { CreateBehaviorTemplateTool } from './agent/tools/create-behavior-template';
import { CreateGiftTool } from './agent/tools/create-gift';

// Agent Framework — new multi-agent system
import { AgentFrameworkModule } from '../../agent-framework';
// Framework tools that need service dependencies resolved here
import { GetUserProfileTool as FwGetUserProfile } from '../../agent-framework/tools/impl/get-user-profile';
import { GetAbilitiesTool as FwGetAbilities } from '../../agent-framework/tools/impl/get-abilities';
import { GetLearningHistoryTool as FwGetLearningHistory } from '../../agent-framework/tools/impl/get-learning-history';
import { SearchContentTool as FwSearchContent } from '../../agent-framework/tools/impl/search-content';
import { GetRecommendationsTool as FwGetRecommendations } from '../../agent-framework/tools/impl/get-recommendations';
import { GetParentControlTool as FwGetParentControl } from '../../agent-framework/tools/impl/get-parent-control';
import { ListChildrenTool as FwListChildren } from '../../agent-framework/tools/impl/list-children';
import { ViewReportTool as FwViewReport } from '../../agent-framework/tools/impl/view-report';
import { ViewAbilitiesTool as FwViewAbilities } from '../../agent-framework/tools/impl/view-abilities';
import { RecordLearningTool as FwRecordLearning } from '../../agent-framework/tools/impl/record-learning';
import { UpdateParentControlTool as FwUpdateParentControl } from '../../agent-framework/tools/impl/update-parent-control';
import { ListAssignmentsTool as FwListAssignments } from '../../agent-framework/tools/impl/list-assignments';
import { GenerateQuizTool as FwGenerateQuiz } from '../../agent-framework/tools/impl/generate-quiz';
import { GenerateVideoDataTool as FwGenerateVideoData } from '../../agent-framework/tools/impl/generate-video-data';
import { GenerateActivityTool as FwGenerateActivity } from '../../agent-framework/tools/impl/generate-activity';
import { AssignActivityTool as FwAssignActivity } from '../../agent-framework/tools/impl/assign-activity';
import { GenerateCoursePackTool as FwGenerateCoursePack } from '../../agent-framework/tools/impl/generate-course-pack';
import { EnqueueTeachingVideoTool as FwEnqueueTeachingVideo } from '../../agent-framework/tools/impl/enqueue-teaching-video';
import { TranslateTool as FwTranslate } from '../../agent-framework/tools/impl/translate';
import { UpdateEnglishLevelTool as FwUpdateEnglishLevel } from '../../agent-framework/tools/impl/update-english-level';
import { PlayStoryTool as FwPlayStory } from '../../agent-framework/tools/impl/play-story';
import { PlayMusicTool as FwPlayMusic } from '../../agent-framework/tools/impl/play-music';

@Module({
  imports: [
    UsersModule,
    AbilitiesModule,
    forwardRef(() => LearningModule),
    ContentsModule,
    RecommendModule,
    ParentModule,
    ParentLlmConfigModule,
    forwardRef(() => AssignmentModule),
    ReportModule,
    VoiceModule,
    MusicModule,
    PublicApiModule,
    RewardModule,
    SafetyModule,
    MemoryModule,
    CareModule,
    WebSearchModule,
    ConfigModule,
    // New agent framework
    AgentFrameworkModule,
    // Book-skill module (for agent tools)
    BookSkillModule,
  ],
  providers: [
    AiService,
    ContentSafetyService,
    // Conversation persistence lives in the agent framework
    // (ConversationService, exported by AgentFrameworkModule). It replaced the
    // module-local ConversationManager, which used to be provided here.
    // Agent layer (legacy)
    AgentExecutor,
    ToolRegistry,
    // Legacy tool handlers
    GetUserProfileTool,
    GetAbilitiesTool,
    GetLearningHistoryTool,
    SearchContentTool,
    GetRecommendationsTool,
    GenerateQuizTool,
    GenerateActivityTool,
    AssignActivityTool,
    RecordLearningTool,
    GetParentControlTool,
    ListChildrenTool,
    ViewReportTool,
    ViewAbilitiesTool,
    UpdateParentControlTool,
    ListAssignmentsTool,
    EnqueueTeachingVideoTool,
    LegacyGenerateCoursePackTool,
    GenerateVideoDataTool,
    // Reward tools
    GetPointsSummaryTool,
    // Book-skill tool
    QueryBookSkillTool,
    GenerateBookLessonTool,
    // Long-term memory tools (memory module owns the gates)
    RecallMemoryTool,
    SaveMemoryTool,
    LegacyWebSearchTool,
    GetPointRecordsTool,
    GetTodayRecordsTool,
    GetWeeklyStatsTool,
    GetBehaviorAnalysisTool,
    GetAvailableGiftsTool,
    RecordPointsTool,
    RedeemGiftTool,
    CreateBehaviorTemplateTool,
    CreateGiftTool,
    // Framework tools — providers declared here so their service dependencies resolve
    FwGetUserProfile,
    FwGetAbilities,
    FwGetLearningHistory,
    FwSearchContent,
    FwGetRecommendations,
    FwGetParentControl,
    FwListChildren,
    FwViewReport,
    FwViewAbilities,
    FwRecordLearning,
    FwUpdateParentControl,
    FwListAssignments,
    FwGenerateQuiz,
    FwGenerateVideoData,
    FwGenerateActivity,
    FwAssignActivity,
    FwEnqueueTeachingVideo,
    // Casual-mode capability tools (碎碎念): translate + story + music
    FwTranslate,
    FwPlayStory,
    FwPlayMusic,
    // English-practice coach: level persistence
    FwUpdateEnglishLevel,
    // Provide legacy course pack tool as the backing implementation
    {
      provide: FwGenerateCoursePack,
      useFactory: (legacy: LegacyGenerateCoursePackTool) =>
        new FwGenerateCoursePack(legacy, undefined),
      inject: [LegacyGenerateCoursePackTool],
    },
  ],
  controllers: [AiController],
  exports: [AiService, GenerateActivityTool, LegacyGenerateCoursePackTool, GenerateVideoDataTool],
})
export class AiModule {}
