import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LearningRecord } from '../../database/entities/learning-record.entity';
import { ParentControl } from '../../database/entities/parent-control.entity';
import { Achievement } from '../../database/entities/achievement.entity';
import { Content } from '../../database/entities/content.entity';
import { Assignment } from '../../database/entities/assignment.entity';
import { LearningPoint } from '../../database/entities/learning-point.entity';
import { WrongQuestion } from '../../database/entities/wrong-question.entity';
import { StudyPlanRecord } from '../../database/entities/study-plan-record.entity';
import { VideoGenerationTask } from '../../database/entities/video-generation-task.entity';
import { KnowledgeCard } from '../../database/entities/knowledge-card.entity';
import { LearningService } from './learning.service';
import { LearningTrackerService } from './learning-tracker.service';
import { LearningArchiveService } from './learning-archive.service';
import { LessonContentService } from './lesson-content.service';
import { LessonVideoQueueService } from './lesson-video-queue.service';
import { RemotionRenderService } from './remotion-render.service';
import { HyperframesRenderService } from './hyperframes-render.service';
import { VideoGenerationAgentService } from './video-generation-agent.service';
import { QuickVideoService } from './quick-video.service';
import { DshBridgeService } from './dsh-bridge.service';
import { VisualAssetService } from './visual-asset.service';
import { AssetGenService } from './asset-gen.service';
import { VisualQaService } from './visual-qa.service';
import { VideoParamRepairService } from './video-param-repair.service';
import { AgentRemotionService } from './agent-remotion.service';
import { AudioStackService } from './audio-stack.service';
import { DeterministicGatesService } from './deterministic-gates.service';
import { CourseGenerationAgentService } from './course-generation-agent.service';
import { KnowledgeCardService } from './knowledge-card.service';
import { LearningController } from './learning.controller';
import { SseModule } from '../sse/sse.module';
import { AchievementsModule } from '../achievements/achievements.module';
import { AbilitiesModule } from '../abilities/abilities.module';
import { UsersModule } from '../users/users.module';
import { AiModule } from '../ai/ai.module';
import { ContentsModule } from '../contents/contents.module';
import { AssignmentModule } from '../assignment/assignment.module';
import { VoiceModule } from '../voice/voice.module';
import { AgentFrameworkModule } from '../../agent-framework/agent-framework.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      LearningRecord,
      ParentControl,
      Achievement,
      Content,
      Assignment,
      LearningPoint,
      WrongQuestion,
      StudyPlanRecord,
      VideoGenerationTask,
      KnowledgeCard,
    ]),
    SseModule,
    AchievementsModule,
    AbilitiesModule,
    UsersModule,
    forwardRef(() => AiModule),
    ContentsModule,
    forwardRef(() => AssignmentModule),
    VoiceModule,
    forwardRef(() => AgentFrameworkModule),
  ],
  providers: [
    LearningService,
    LearningTrackerService,
    LearningArchiveService,
    LessonContentService,
    LessonVideoQueueService,
    DshBridgeService,
    RemotionRenderService,
    HyperframesRenderService,
    VideoGenerationAgentService,
    QuickVideoService,
    VisualAssetService,
    AssetGenService,
    VisualQaService,
    VideoParamRepairService,
    AgentRemotionService,
    AudioStackService,
    DeterministicGatesService,
    CourseGenerationAgentService,
    KnowledgeCardService,
  ],
  controllers: [LearningController],
  exports: [
    LearningService,
    LearningTrackerService,
    LearningArchiveService,
    LessonContentService,
    LessonVideoQueueService,
    RemotionRenderService,
    HyperframesRenderService,
    VideoGenerationAgentService,
    VisualAssetService,
    VisualQaService,
    CourseGenerationAgentService,
    KnowledgeCardService,
  ],
})
export class LearningModule {}
