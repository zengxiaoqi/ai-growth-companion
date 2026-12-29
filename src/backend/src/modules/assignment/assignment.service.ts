import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Not, Repository } from 'typeorm';
import { v4 as uuidv4 } from 'uuid';
import { Assignment } from '../../database/entities/assignment.entity';
import { GenerateActivityTool } from '../ai/agent/tools/generate-activity';
import { LearningTrackerService, RecordActivityResult } from '../learning/learning-tracker.service';
import { LearningArchiveService } from '../learning/learning-archive.service';
import { UsersService } from '../users/users.service';
import { bankRecordResults } from '../../common/activity/question-bank-registry';

const ACTIVITY_GENERATION_TIMEOUT_MS = 45000;

type AssignmentCompletion = { assignment: Assignment; activity: RecordActivityResult | null };
type LessonStepCompletion = {
  childId: number;
  contentId: number;
  stepId: string;
  durationSeconds: number;
};

@Injectable()
export class AssignmentService {
  private readonly logger = new Logger(AssignmentService.name);
  private readonly completions = new Map<number, Promise<AssignmentCompletion>>();

  constructor(
    @InjectRepository(Assignment)
    private readonly assignmentRepo: Repository<Assignment>,
    private readonly generateActivityTool: GenerateActivityTool,
    private readonly learningTracker: LearningTrackerService,
    private readonly learningArchive: LearningArchiveService,
    private readonly usersService: UsersService,
  ) {}

  async create(data: {
    parentId: number;
    childId: number;
    activityType: string;
    activityData?: any;
    contentId?: number;
    domain?: string;
    difficulty?: number;
    dueDate?: string;
  }): Promise<Assignment> {
    const child = await this.usersService.findById(data.childId);
    if (!child || child.type !== 'child') {
      throw new BadRequestException('Child not found');
    }
    if (child.parentId !== data.parentId) {
      throw new ForbiddenException('You can only assign homework to your own child');
    }

    let activityData = data.activityData;

    if (this.shouldGenerateActivityData(activityData)) {
      const topic = this.resolveTopic(activityData?.topic, data.domain);
      const difficulty = data.difficulty || 1;
      const ageGroup = difficulty <= 1 ? '3-4' : '5-6';

      activityData = await this.generateActivityDataByAI(
        {
          activityType: data.activityType,
          topic,
          difficulty,
          ageGroup,
          domain: data.domain,
        },
        { strict: true },
      );
    }

    const assignment = this.assignmentRepo.create({
      uuid: uuidv4(),
      parentId: data.parentId,
      childId: data.childId,
      activityType: data.activityType,
      activityData,
      contentId: data.contentId,
      domain: data.domain,
      difficulty: data.difficulty || 1,
      dueDate: data.dueDate ? new Date(data.dueDate) : undefined,
      status: 'pending',
    });
    const saved = await this.assignmentRepo.save(assignment);

    try {
      await this.learningArchive.createStudyPlanRecord({
        childId: data.childId,
        parentId: data.parentId,
        sourceType: 'parent_assignment',
        sourceId: saved.id,
        title: activityData?.topic || `${saved.activityType} assignment`,
        planContent: {
          activityType: saved.activityType,
          domain: saved.domain,
          difficulty: saved.difficulty,
          dueDate: saved.dueDate,
          activityData: saved.activityData,
        },
        status: saved.status,
      });
    } catch (err: any) {
      this.logger.warn(
        `Failed to create study plan record for assignment ${saved.id}: ${err.message}`,
      );
    }

    return saved;
  }

  async findByChild(childId: number): Promise<Assignment[]> {
    return this.assignmentRepo.find({
      where: { childId },
      order: { createdAt: 'DESC' },
    });
  }

  async findByParent(parentId: number): Promise<Assignment[]> {
    return this.assignmentRepo.find({
      where: { parentId },
      order: { createdAt: 'DESC' },
    });
  }

  async findById(id: number): Promise<Assignment> {
    const assignment = await this.assignmentRepo.findOne({ where: { id } });
    if (!assignment) throw new NotFoundException(`Assignment ${id} not found`);

    await this.ensureActivityData(assignment);

    return assignment;
  }

  async update(
    id: number,
    parentId: number,
    data: {
      activityType?: string;
      activityData?: any;
      domain?: string;
      difficulty?: number;
      dueDate?: string | null;
      topic?: string;
    },
  ): Promise<Assignment> {
    const assignment = await this.findById(id);
    this.assertParentCanManagePendingAssignment(assignment, parentId);

    const nextActivityType = data.activityType || assignment.activityType;
    const nextDomain = data.domain ?? assignment.domain;
    const nextDifficulty = data.difficulty || assignment.difficulty || 1;
    const nextAgeGroup = nextDifficulty <= 1 ? '3-4' : '5-6';

    let nextActivityData = data.activityData ?? assignment.activityData;
    if (data.topic !== undefined) {
      const sanitizedTopic = data.topic.trim();
      nextActivityData = {
        ...(nextActivityData && typeof nextActivityData === 'object' ? nextActivityData : {}),
        topic: sanitizedTopic,
      };
    }

    const shouldRegenerate =
      data.activityType !== undefined ||
      data.topic !== undefined ||
      this.shouldGenerateActivityData(nextActivityData);

    if (shouldRegenerate) {
      const topic = this.resolveTopic(nextActivityData?.topic, nextDomain);
      nextActivityData = await this.generateActivityDataByAI(
        {
          activityType: nextActivityType,
          topic,
          difficulty: nextDifficulty,
          ageGroup: nextAgeGroup,
          domain: nextDomain,
          assignmentId: assignment.id,
        },
        { strict: true },
      );
    }

    assignment.activityType = nextActivityType;
    assignment.activityData = nextActivityData;
    assignment.domain = nextDomain;
    assignment.difficulty = nextDifficulty;
    if (data.dueDate !== undefined) {
      assignment.dueDate = data.dueDate ? new Date(data.dueDate) : null;
    }

    return this.assignmentRepo.save(assignment);
  }

  async remove(id: number, parentId: number): Promise<{ success: boolean }> {
    const assignment = await this.findById(id);
    this.assertParentCanManagePendingAssignment(assignment, parentId);
    await this.assignmentRepo.remove(assignment);
    return { success: true };
  }

  private assertParentCanManagePendingAssignment(assignment: Assignment, parentId: number): void {
    if (assignment.parentId !== parentId) {
      throw new ForbiddenException('You can only manage your own assignments');
    }
    if (assignment.status !== 'pending') {
      throw new BadRequestException('Only pending assignments can be edited or deleted');
    }
  }

  private async ensureActivityData(assignment: Assignment): Promise<void> {
    const data = assignment.activityData;
    if (this.shouldGenerateActivityData(data)) {
      const topic = this.resolveTopic(data?.topic, assignment.domain);
      const difficulty = assignment.difficulty || 1;
      const ageGroup = difficulty <= 1 ? '3-4' : '5-6';

      const generated = await this.generateActivityDataByAI(
        {
          activityType: assignment.activityType,
          topic,
          difficulty,
          ageGroup,
          domain: assignment.domain,
          assignmentId: assignment.id,
        },
        { strict: false },
      );

      if (generated) {
        assignment.activityData = generated;
        await this.assignmentRepo.save(assignment);
      }
    }
  }

  private shouldGenerateActivityData(activityData: any): boolean {
    return !this.hasStructuredActivityData(activityData);
  }

  private hasStructuredActivityData(activityData: any): boolean {
    if (!activityData || typeof activityData !== 'object') return false;

    return (
      (Array.isArray(activityData.questions) && activityData.questions.length > 0) ||
      (Array.isArray(activityData.statements) && activityData.statements.length > 0) ||
      (Array.isArray(activityData.sentences) && activityData.sentences.length > 0) ||
      (Array.isArray(activityData.pairs) && activityData.pairs.length > 0) ||
      (Array.isArray(activityData.leftItems) &&
        activityData.leftItems.length > 0 &&
        Array.isArray(activityData.rightItems) &&
        activityData.rightItems.length > 0 &&
        Array.isArray(activityData.connections) &&
        activityData.connections.length > 0) ||
      (Array.isArray(activityData.items) && activityData.items.length > 0) ||
      (Array.isArray(activityData.pieces) && activityData.pieces.length > 0) ||
      // 参数化互动游戏的题目数组：内容工厂/教研已提供完整数据时不要再触发
      // AI 重新生成，否则会覆盖掉合法参数并可能超时（P1 方案 B 六种题型）。
      (Array.isArray(activityData.buckets) && activityData.buckets.length > 0) ||
      (Array.isArray(activityData.regions) && activityData.regions.length > 0) ||
      (Array.isArray(activityData.sequence) && activityData.sequence.length > 0) ||
      (Array.isArray(activityData.rounds) && activityData.rounds.length > 0) ||
      (Array.isArray(activityData.targets) && activityData.targets.length > 0)
    );
  }

  private resolveTopic(topic?: string, domain?: string): string {
    const normalizedTopic = typeof topic === 'string' ? topic.trim() : '';
    const normalizedDomain = typeof domain === 'string' ? domain.trim() : '';
    return normalizedTopic || normalizedDomain || 'general';
  }

  private async generateActivityDataByAI(
    params: {
      activityType: string;
      topic: string;
      difficulty: number;
      ageGroup: string;
      domain?: string;
      assignmentId?: number;
    },
    options: { strict: boolean },
  ): Promise<any | null> {
    const scope = params.assignmentId ? `assignment ${params.assignmentId}` : 'new assignment';

    try {
      const jsonStr = await this.withTimeout(
        this.generateActivityTool.execute({
          type: params.activityType as any,
          topic: params.topic,
          difficulty: params.difficulty,
          ageGroup: params.ageGroup,
          domain: params.domain,
        }),
        ACTIVITY_GENERATION_TIMEOUT_MS,
      );

      const generated = JSON.parse(jsonStr);
      if (!this.hasStructuredActivityData(generated)) {
        throw new Error('AI returned no playable content');
      }

      this.logger.log(
        `Generated activity data for ${scope} topic="${params.topic}" type=${params.activityType}`,
      );
      return generated;
    } catch (err: any) {
      this.logger.warn(`AI generation failed for ${scope}: ${err.message}`);

      if (options.strict) {
        throw new BadRequestException('AI 生成题目失败，请稍后重试');
      }

      return null;
    }
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: NodeJS.Timeout | null = null;

    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`generation timeout after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async complete(
    id: number,
    result: {
      score: number;
      resultData?: any;
    },
  ): Promise<Assignment> {
    return (await this.completeWithActivity(id, result)).assignment;
  }

  async completeWithActivity(
    id: number,
    result: { score: number; resultData?: any },
    step?: LessonStepCompletion,
  ): Promise<AssignmentCompletion> {
    const assignment = await this.assignmentRepo.findOne({ where: { id } });
    if (!assignment) throw new NotFoundException(`Assignment ${id} not found`);
    if (step && (assignment.childId !== step.childId || assignment.contentId !== step.contentId)) {
      throw new BadRequestException('Assignment does not match lesson step');
    }
    // Let overlapping requests observe the record produced by the local winner.
    // The conditional database update below remains authoritative across instances.
    const pending = this.completions.get(id);
    if (pending) {
      await pending;
      return this.completeWithActivity(id, result, step);
    }
    const completion = this.settleAssignment(assignment, result, step);
    this.completions.set(id, completion);
    try {
      return await completion;
    } finally {
      this.completions.delete(id);
    }
  }

  private async settleAssignment(
    assignment: Assignment,
    result: { score: number; resultData?: any },
    step?: LessonStepCompletion,
  ): Promise<AssignmentCompletion> {
    const id = assignment.id;
    const replay = async (saved: Assignment) => {
      const record = step ? await this.learningTracker.findAssignmentRecord(saved.childId, id) : null;
      return {
        assignment: saved,
        activity: record
          ? { learningRecord: record, abilityUpdated: false, achievementsAwarded: [] }
          : null,
      };
    };
    if (assignment.status === 'completed') return replay(assignment);

    const update = await this.assignmentRepo.update(
      { id, status: Not('completed') },
      {
        status: 'completed',
        completedAt: new Date(),
        score: result.score,
        resultData: result.resultData,
      },
    );
    const saved = await this.assignmentRepo.findOne({ where: { id } });
    if (!saved) throw new NotFoundException(`Assignment ${id} not found`);
    if (update.affected !== 1) return replay(saved);

    bankRecordResults(
      assignment.childId,
      assignment.activityData,
      result.resultData?.gameResult ?? result.resultData,
    );

    let activity: RecordActivityResult | null = null;
    try {
      activity = await this.learningTracker.recordActivity({
        type: 'assignment_completion',
        childId: assignment.childId,
        assignmentId: assignment.id,
        contentId: assignment.contentId,
        domain: assignment.domain || 'language',
        score: result.score,
        durationSeconds: step?.durationSeconds,
        activityType: assignment.activityType,
        topic: assignment.activityData?.topic,
        interactionData: result.resultData,
        metadata: {
          activityType: assignment.activityType,
          difficulty: assignment.difficulty,
          resultData: result.resultData,
          ...(step ? { stepId: step.stepId, lessonType: 'structured_lesson' } : {}),
        },
      });
    } catch (err: any) {
      this.logger.warn(`Failed to record learning activity for assignment ${id}: ${err.message}`);
    }

    return { assignment: saved, activity };
  }

  async getPendingCount(childId: number): Promise<number> {
    return this.assignmentRepo.count({
      where: { childId, status: 'pending' },
    });
  }
}
