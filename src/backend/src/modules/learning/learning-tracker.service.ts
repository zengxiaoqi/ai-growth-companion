import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { LearningService } from './learning.service';
import { AbilitiesService } from '../abilities/abilities.service';
import { AchievementsService } from '../achievements/achievements.service';
import { LearningArchiveService, WrongQuestionReviewItem } from './learning-archive.service';
import { LearningRecord } from '../../database/entities/learning-record.entity';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Achievement } from '../../database/entities/achievement.entity';

export type ActivityType = 'content_completion' | 'assignment_completion' | 'interactive_activity';

export interface RecordActivityParams {
  type: ActivityType;
  childId: number;
  recordId?: number;
  contentId?: number;
  assignmentId?: number;
  domain: string;
  score: number;
  answers?: any[];
  durationSeconds?: number;
  sessionId?: string;
  activityType?: string;
  topic?: string;
  reviewItems?: WrongQuestionReviewItem[];
  interactionData?: Record<string, any>;
  metadata?: Record<string, any>;
}

export interface RecordActivityResult {
  learningRecord: LearningRecord;
  abilityUpdated: boolean;
  achievementsAwarded: string[];
}

@Injectable()
export class LearningTrackerService {
  private readonly logger = new Logger(LearningTrackerService.name);

  constructor(
    private readonly learningService: LearningService,
    private readonly abilitiesService: AbilitiesService,
    private readonly achievementsService: AchievementsService,
    private readonly archiveService: LearningArchiveService,
    @InjectRepository(LearningRecord)
    private readonly recordRepo: Repository<LearningRecord>,
    @InjectRepository(Achievement)
    private readonly achievementRepo: Repository<Achievement>,
  ) {}

  async recordActivity(params: RecordActivityParams): Promise<RecordActivityResult> {
    this.logger.log(
      `Recording activity: type=${params.type}, child=${params.childId}, domain=${params.domain}, score=${params.score}`,
    );

    // 1. Create learning record — use NULL contentId when no specific content
    const contentId = params.contentId || null;
    let record: LearningRecord;

    if (params.recordId !== undefined) {
      record = await this.learningService.findById(params.recordId);
      if (!record) throw new NotFoundException('Learning record not found');
      if (record.userId !== params.childId || (contentId && record.contentId !== contentId)) {
        throw new BadRequestException('Learning record does not match activity');
      }
      if (record.status === 'completed') {
        return { learningRecord: record, abilityUpdated: false, achievementsAwarded: [] };
      }
    } else if (contentId && params.type !== 'assignment_completion') {
      // Has a real content — use LearningService (enforces time limits, sends SSE)
      record = await this.learningService.create(params.childId, contentId);
    } else {
      // Assignments already exist as attempts; completing them must not enforce a new start limit.
      const { v4: uuidv4 } = await import('uuid');
      record = this.recordRepo.create({
        uuid: uuidv4(),
        userId: params.childId,
        contentId,
        status: 'in_progress',
      });
      record = await this.recordRepo.save(record);
    }

    const completion = await this.learningService.completeOnce(record.id, params.childId, {
      ...(params.score !== undefined ? { score: params.score } : {}),
      ...(params.answers !== undefined ? { answers: params.answers } : {}),
      durationSeconds: params.durationSeconds ?? record.durationSeconds ?? 0,
      interactionData: {
        ...record.interactionData,
        ...params.interactionData,
        ...params.metadata,
        source: params.type,
        domain: params.domain,
        ...(params.assignmentId !== undefined ? { assignmentId: params.assignmentId } : {}),
        ...(params.sessionId !== undefined ? { sessionId: params.sessionId } : {}),
        ...(params.activityType !== undefined ? { activityType: params.activityType } : {}),
        ...(params.topic !== undefined ? { topic: params.topic } : {}),
        ...(params.reviewItems !== undefined ? { reviewItems: params.reviewItems } : {}),
      },
    });
    if (!completion.record) throw new NotFoundException('Learning record not found');
    record = completion.record;
    if (!completion.completed) {
      return { learningRecord: record, abilityUpdated: false, achievementsAwarded: [] };
    }

    // 2. Update ability assessment
    const abilityUpdated = await this.updateAbility(
      params.childId,
      params.domain,
      params.score ?? 0,
      params.type,
    );

    // 3. The awaited save is already included in the queried statistics.
    const stats = await this.gatherStats(params.childId);
    const achievementsAwarded = await this.achievementsService.checkAchievements(
      params.childId,
      { type: params.type, score: params.score ?? 0, domain: params.domain },
      stats,
    );

    if (params.type === 'interactive_activity') {
      try {
        if (params.topic) {
          await this.archiveService.recordActivityLearning({
            childId: params.childId,
            sessionId: params.sessionId,
            domain: params.domain,
            topic: params.topic,
            activityType: params.activityType,
            interactionData: params.interactionData,
          });
        }

        if (params.reviewItems?.length) {
          await this.archiveService.recordWrongQuestions({
            childId: params.childId,
            sessionId: params.sessionId,
            domain: params.domain,
            activityType: params.activityType,
            reviewItems: params.reviewItems,
          });
        }
      } catch (error) {
        this.logger.warn(`Failed to archive activity details: ${error.message}`);
      }
    }

    this.logger.log(
      `Activity recorded: record=${record.id}, abilityUpdated=${abilityUpdated}, achievements=${achievementsAwarded.length}`,
    );

    return {
      learningRecord: record,
      abilityUpdated,
      achievementsAwarded,
    };
  }

  async findAssignmentRecord(childId: number, assignmentId: number) {
    const records = await this.recordRepo.find({
      where: { userId: childId, status: 'completed' },
      order: { id: 'ASC' },
    });
    return records.find((record) => record.interactionData?.assignmentId === assignmentId) ?? null;
  }

  private async updateAbility(
    childId: number,
    domain: string,
    score: number,
    source: string,
  ): Promise<boolean> {
    try {
      const latest = await this.abilitiesService.getLatestByDomain(childId, domain);
      let newScore: number;

      if (latest) {
        newScore = Math.round(0.7 * latest.score + 0.3 * score);
      } else {
        newScore = score;
      }

      await this.abilitiesService.create(childId, domain, newScore, {
        source,
        previousScore: latest?.score,
        newScore,
        timestamp: new Date().toISOString(),
      });
      return true;
    } catch (error) {
      this.logger.warn(
        `Failed to update ability for child=${childId}, domain=${domain}: ${error.message}`,
      );
      return false;
    }
  }

  private async gatherStats(childId: number) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const todayRecords = await this.recordRepo
      .createQueryBuilder('r')
      .where('r.userId = :childId', { childId })
      .andWhere('r.startedAt >= :today', { today })
      .getMany();

    const allRecords = await this.recordRepo
      .createQueryBuilder('r')
      .where('r.userId = :childId', { childId })
      .getMany();

    const domains = new Set<string>();
    let completedAssignments = 0;
    let completedActivities = 0;

    for (const r of allRecords) {
      if (r.interactionData?.domain) {
        domains.add(r.interactionData.domain);
      }
      if (r.interactionData?.source === 'assignment_completion') {
        completedAssignments++;
      }
      if (r.interactionData?.source === 'interactive_activity') {
        completedActivities++;
      }
    }

    const abilities = await this.abilitiesService.getByUser(childId);
    const latestAbilityScores: Record<string, number> = {};
    for (const a of abilities) {
      if (latestAbilityScores[a.domain] === undefined) {
        latestAbilityScores[a.domain] = a.score;
      }
    }

    return {
      totalLearningRecords: todayRecords.length,
      completedAssignments,
      completedActivities,
      distinctDomains: Array.from(domains),
      latestAbilityScores,
    };
  }
}
