import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { BrainTrainingAttempt } from '../../database/entities/brain-training-attempt.entity';
import { LearningRecord } from '../../database/entities/learning-record.entity';
import { User } from '../../database/entities/user.entity';
import { UsersService } from '../users/users.service';
import { LearningArchiveService } from '../learning/learning-archive.service';
import { AbilitiesService } from '../abilities/abilities.service';
import { RewardService } from '../reward/reward.service';
import { CompleteAttemptDto, CreateAttemptDto } from './brain-training.dto';
import {
  DIFFICULTIES,
  generateQuestions,
  GENERATOR_VERSION,
  THEMES,
} from './brain-training.generator';

export interface TrainingViewer {
  sub: number;
  type: string;
}

@Injectable()
export class BrainTrainingService {
  // SQLite drivers share a connection. Queue this module's transactions to avoid
  // nested BEGIN; DB writes/unique constraint also protect multiple processes.
  private sqliteQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly db: DataSource,
    private readonly users: UsersService,
    private readonly archive: LearningArchiveService,
    private readonly abilities: AbilitiesService,
    private readonly reward: RewardService,
  ) {}

  themes() {
    return {
      ageGroup: '5-6',
      questionsPerAttempt: 5,
      themes: Object.entries(THEMES).map(([id, name]) => ({ id, name })),
      difficulties: DIFFICULTIES.map((id) => ({ id, name: id === 'beginner' ? '入门' : '进阶' })),
    };
  }

  private async assertAccess(viewer: TrainingViewer, childId: number) {
    if (!(await this.users.canAccessChild(viewer.sub, viewer.type, childId))) {
      throw new ForbiddenException('无权操作该孩子的训练');
    }
  }

  private transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    if (this.db.options.type === 'postgres') return this.db.transaction(work);
    const next = this.sqliteQueue.then(() => this.db.transaction(work));
    this.sqliteQueue = next.catch(() => undefined);
    return next;
  }

  async create(viewer: TrainingViewer, dto: CreateAttemptDto) {
    await this.assertAccess(viewer, dto.childId);
    const child = await this.users.findById(dto.childId);
    if (!child || child.type !== 'child' || ![5, 6].includes(child.age)) {
      throw new BadRequestException('目前仅支持5-6岁孩子训练');
    }
    const seed = randomBytes(4).readUInt32LE();
    const questions = generateQuestions(dto.theme, dto.difficulty, seed);
    const attempt = await this.transaction((manager) =>
      manager.save(
        BrainTrainingAttempt,
        manager.create(BrainTrainingAttempt, {
          id: randomUUID(),
          childId: dto.childId,
          theme: dto.theme,
          difficulty: dto.difficulty,
          seed: String(seed),
          generatorVersion: GENERATOR_VERSION,
          questions,
          result: null,
          rewardDay: null,
        }),
      ),
    );
    return {
      attemptId: attempt.id,
      ageGroup: '5-6',
      theme: attempt.theme,
      difficulty: attempt.difficulty,
      seed,
      generatorVersion: GENERATOR_VERSION,
      questions,
    };
  }

  async complete(viewer: TrainingViewer, id: string, dto: CompleteAttemptDto) {
    const initial = await this.db.getRepository(BrainTrainingAttempt).findOneBy({ id });
    if (!initial) throw new NotFoundException('训练尝试不存在');
    await this.assertAccess(viewer, initial.childId);

    return this.transaction(async (manager) => {
      // First operation is a write: obtains SQLite's writer lock / PostgreSQL's
      // child row lock before reading result or daily claim (including other themes).
      const locked = await manager
        .createQueryBuilder()
        .update(User)
        .set({ id: () => 'id', updatedAt: () => '"updatedAt"' })
        .where('id = :id', { id: initial.childId })
        .execute();
      if (!locked.affected) throw new NotFoundException('孩子不存在');
      const attempt = await manager.findOneByOrFail(BrainTrainingAttempt, { id });
      await this.assertAccess(viewer, attempt.childId);
      if (attempt.result) return attempt.result;

      const seen = new Set<number>();
      if (dto.answers.length !== attempt.questions.length)
        throw new BadRequestException('必须提交全部5道题');
      const answers = dto.answers
        .map((answer) => {
          const q = attempt.questions[answer.questionIndex];
          if (
            !q ||
            seen.has(answer.questionIndex) ||
            answer.selectedIndex < 0 ||
            answer.selectedIndex >= q.options.length
          ) {
            throw new BadRequestException('题号或选项无效，不允许重复题号');
          }
          seen.add(answer.questionIndex);
          // selectedIndex is the first selection; firstCorrect is never trusted.
          return {
            ...answer,
            firstCorrect: answer.selectedIndex === q.correctIndex && answer.retries === 0,
          };
        })
        .sort((a, b) => a.questionIndex - b.questionIndex);
      const firstCorrectCount = answers.filter((a) => a.firstCorrect).length;
      const score = firstCorrectCount * 20;
      const now = new Date();
      const record = await manager.save(
        LearningRecord,
        manager.create(LearningRecord, {
          uuid: randomUUID(),
          userId: attempt.childId,
          contentId: null,
          startedAt: attempt.createdAt,
          completedAt: now,
          durationSeconds: dto.durationSec,
          score,
          answers,
          status: 'completed',
          interactionData: {
            source: 'interactive_activity',
            activityType: 'brain_training',
            domain: 'math',
            topic: THEMES[attempt.theme],
            attemptId: id,
            theme: attempt.theme,
            difficulty: attempt.difficulty,
            generatorVersion: attempt.generatorVersion,
            seed: attempt.seed,
          },
        }),
      );
      await this.archive.recordWrongQuestions(
        {
          childId: attempt.childId,
          sessionId: id,
          domain: 'math',
          activityType: 'brain_training',
          reviewItems: answers.map((a) => {
            const question = attempt.questions[a.questionIndex];
            return {
              question: question.prompt,
              isCorrect: a.firstCorrect,
              userAnswer: question.options[a.selectedIndex].label,
              correctAnswer: question.options[question.correctIndex].label,
              explanation: question.hint,
              metadata: {
                source: 'brain_training',
                attemptId: id,
                theme: attempt.theme,
                difficulty: attempt.difficulty,
                seed: attempt.seed,
                generatorVersion: attempt.generatorVersion,
                question,
                answer: a,
              },
            };
          }),
        },
        manager,
      );
      await this.abilities.updateWithEma(
        attempt.childId,
        'math',
        score,
        {
          source: 'brain_training',
          attemptId: id,
          theme: attempt.theme,
          skillTags: [...new Set(attempt.questions.flatMap((q) => q.skillTags))],
        },
        manager,
      );

      // Same server-local calendar as RewardService. NULL means no reward claim.
      const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const claimed = await manager.existsBy(BrainTrainingAttempt, {
        childId: attempt.childId,
        rewardDay: day,
      });
      let pointsAwarded = 0;
      if (!claimed) {
        attempt.rewardDay = day;
        const points = await this.reward.recordPoints(
          {
            childId: attempt.childId,
            behaviorName: '每日脑力训练',
            points: 3,
            recordedBy: attempt.childId,
            recordedAt: now,
            note: `训练尝试 ${id}`,
          },
          manager,
        );
        pointsAwarded = points?.points ?? 0;
      }
      attempt.result = {
        attemptId: id,
        learningRecordId: record.id,
        score,
        firstCorrectCount,
        totalQuestions: 5,
        wrongCount: 5 - firstCorrectCount,
        pointsAwarded,
        completedAt: now.toISOString(),
      };
      await manager.save(attempt);
      return attempt.result;
    });
  }
}
