import 'reflect-metadata';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { BadRequestException, ForbiddenException, ValidationPipe } from '@nestjs/common';
import {
  generateQuestions,
  DIFFICULTIES,
  THEMES,
  Theme,
} from '../../src/modules/brain-training/brain-training.generator';
import { BrainTrainingService } from '../../src/modules/brain-training/brain-training.service';
import {
  CreateAttemptDto,
  CompleteAttemptDto,
} from '../../src/modules/brain-training/brain-training.dto';
import { BrainTrainingAttempt } from '../../src/database/entities/brain-training-attempt.entity';
import { User } from '../../src/database/entities/user.entity';
import { LearningRecord } from '../../src/database/entities/learning-record.entity';
import { WrongQuestion } from '../../src/database/entities/wrong-question.entity';
import { LearningPoint } from '../../src/database/entities/learning-point.entity';
import { StudyPlanRecord } from '../../src/database/entities/study-plan-record.entity';
import { AbilityAssessment } from '../../src/database/entities/ability-assessment.entity';
import { PointRecord } from '../../src/database/entities/point-record.entity';
import { BehaviorTemplate } from '../../src/database/entities/behavior-template.entity';
import { Gift } from '../../src/database/entities/gift.entity';
import { RedemptionRecord } from '../../src/database/entities/redemption-record.entity';
import { UsersService } from '../../src/modules/users/users.service';
import { LearningArchiveService } from '../../src/modules/learning/learning-archive.service';
import { AbilitiesService } from '../../src/modules/abilities/abilities.service';
import { RewardService } from '../../src/modules/reward/reward.service';
import { CreateBrainTrainingAttempts1798500000000 } from '../../src/database/migrations/1798500000000-CreateBrainTrainingAttempts';

describe('brain training deterministic generators', () => {
  for (const theme of Object.keys(THEMES) as Theme[]) {
    for (const difficulty of DIFFICULTIES) {
      it(`${theme}/${difficulty}: reproducible, safe, uniquely answerable options`, () => {
        for (let seed = 0; seed < 80; seed++) {
          const questions = generateQuestions(theme, difficulty, seed);
          expect(questions).toEqual(generateQuestions(theme, difficulty, seed));
          expect(questions).toHaveLength(5);
          for (const [index, q] of questions.entries()) {
            expect(q.questionIndex).toBe(index);
            expect(q.options.length).toBeGreaterThanOrEqual(2);
            expect(q.options.length).toBeLessThanOrEqual(4);
            expect(new Set(q.options.map((o) => o.label)).size).toBe(q.options.length);
            expect(q.options[q.correctIndex]).toBeDefined();
            expect(q.correctIndex).toBeGreaterThanOrEqual(0);
            expect(q.speakText).not.toMatch(/[<>]/);
            expect(q.speakText).toContain(q.prompt);
            expect(q.hint).toBeTruthy();
            expect(q.skillTags).toContain(`brain-training:${theme}`);
            expect(['count', 'compare', 'cards', 'relative_position', 'sequence']).toContain(
              q.scene.type,
            );
            const label = q.options[q.correctIndex].label;
            if (q.scene.type === 'count') {
              expect(Number(label)).toBe(q.scene.count);
              expect(q.scene.count).toBeGreaterThanOrEqual(difficulty === 'advanced' ? 6 : 2);
              expect(q.scene.count).toBeLessThanOrEqual(difficulty === 'advanced' ? 10 : 5);
              expect(q.speakText).toContain(q.scene.item.name);
            }
            if (q.scene.type === 'compare') {
              const delta = Math.abs(q.scene.left.count - q.scene.right.count);
              expect(delta).toBeGreaterThanOrEqual(difficulty === 'advanced' ? 1 : 3);
              expect(delta).toBeLessThanOrEqual(difficulty === 'advanced' ? 2 : 5);
              const leftWins = q.scene.left.count > q.scene.right.count === q.prompt.includes('多');
              expect(label).toBe(leftWins ? '左边' : '右边');
            }
            if (theme === 'classify')
              expect(q.options).toHaveLength(difficulty === 'advanced' ? 4 : 3);
            if (theme === 'reason')
              expect(q.options).toHaveLength(difficulty === 'advanced' ? 3 : 2);
          }
        }
      });
    }
  }
  it('rejects unsupported parameters including prototype keys', () => {
    expect(() => generateQuestions('toString' as Theme, 'beginner', 1)).toThrow();
    expect(() => generateQuestions('count', 'expert' as any, 1)).toThrow();
    for (const seed of [-1, 0.5, 0x100000000, NaN])
      expect(() => generateQuestions('count', 'beginner', seed)).toThrow();
    expect(generateQuestions('count', 'beginner', 0xffffffff)).toHaveLength(5);
  });
});

describe.each(['sqljs', 'better-sqlite3'] as const)(
  'brain training settlement (%s, migrations, existing services)',
  (driver) => {
    let db: DataSource;
    let service: BrainTrainingService;
    let archive: LearningArchiveService;
    let abilities: AbilitiesService;
    let reward: RewardService;
    let child: User;
    let parent: User;
    let stranger: User;
    let otherChild: User;
    const viewer = () => ({ sub: parent.id, type: 'parent' });
    const create = (theme: Theme = 'count') =>
      service.create(viewer(), { childId: child.id, theme, difficulty: 'advanced' });
    const payload = (questions: ReturnType<typeof generateQuestions>): CompleteAttemptDto => ({
      answers: questions.map((q) => ({
        questionIndex: q.questionIndex,
        selectedIndex: q.correctIndex,
        firstCorrect: true,
        retries: 0,
      })),
      durationSec: 60,
    });

    beforeEach(async () => {
      const common = {
        entities: [join(__dirname, '../../src/database/entities/*.entity.ts')],
        migrations: [join(__dirname, '../../src/database/migrations/*.ts')],
        synchronize: false,
        migrationsRun: true,
      };
      db = new DataSource(
        driver === 'sqljs'
          ? { ...common, type: driver }
          : { ...common, type: driver, database: ':memory:' },
      );
      await db.initialize();
      const repo = db.getRepository(User);
      parent = await repo.save(repo.create({ name: '家长', password: 'hash', type: 'parent' }));
      stranger = await repo.save(
        repo.create({ name: '其他家长', password: 'hash', type: 'parent' }),
      );
      child = await repo.save(
        repo.create({ name: '孩子', password: 'hash', type: 'child', age: 5, parentId: parent.id }),
      );
      otherChild = await repo.save(
        repo.create({
          name: '其他孩子',
          password: 'hash',
          type: 'child',
          age: 6,
          parentId: stranger.id,
        }),
      );
      archive = new LearningArchiveService(
        db.getRepository(LearningPoint),
        db.getRepository(WrongQuestion),
        db.getRepository(StudyPlanRecord),
      );
      abilities = new AbilitiesService(db.getRepository(AbilityAssessment));
      reward = new RewardService(
        db.getRepository(BehaviorTemplate),
        db.getRepository(PointRecord),
        db.getRepository(Gift),
        db.getRepository(RedemptionRecord),
      );
      service = new BrainTrainingService(db, new UsersService(repo), archive, abilities, reward);
    });
    afterEach(async () => {
      if (db?.isInitialized) await db.destroy();
    });

    it('returns the theme contract and persists reproducible server snapshots', async () => {
      expect(service.themes().themes).toHaveLength(6);
      expect(service.themes().difficulties.map((d) => d.id)).toEqual(DIFFICULTIES);
      const attempt = await create();
      expect(attempt.questions).toEqual(
        generateQuestions(attempt.theme, attempt.difficulty, attempt.seed),
      );
      const stored = await db.manager.findOneByOrFail(BrainTrainingAttempt, {
        id: attempt.attemptId,
      });
      expect(stored.questions).toEqual(attempt.questions);
      expect(stored.result).toBeNull();
    });

    it('settles once even for concurrent/repeated submissions and ignores client firstCorrect', async () => {
      const attempt = await create();
      const dto = payload(attempt.questions);
      dto.answers[0].selectedIndex = (attempt.questions[0].correctIndex + 1) % 4;
      dto.answers[1].retries = 1;
      dto.answers[2].firstCorrect = false;
      const [a, b] = await Promise.all([
        service.complete(viewer(), attempt.attemptId, dto),
        service.complete(viewer(), attempt.attemptId, payload(attempt.questions)),
      ]);
      expect(a).toEqual(b);
      expect(a).toMatchObject({ score: 60, firstCorrectCount: 3, wrongCount: 2, pointsAwarded: 3 });
      expect(await db.getRepository(LearningRecord).count()).toBe(1);
      expect(await db.getRepository(AbilityAssessment).count()).toBe(1);
      expect(await db.getRepository(PointRecord).count()).toBe(1);
      expect(await db.getRepository(WrongQuestion).count()).toBe(2);
      const ability = await db
        .getRepository(AbilityAssessment)
        .findOneByOrFail({ userId: child.id });
      expect(ability.score).toBe(60);
      const wrongs = await db.getRepository(WrongQuestion).find();
      expect(wrongs[0].metadata).toMatchObject({
        source: 'brain_training',
        seed: String(attempt.seed),
        generatorVersion: 1,
        question: attempt.questions[0],
      });
      expect(await service.complete(viewer(), attempt.attemptId, dto)).toEqual(a);
    });

    it('archives visually different questions sharing the same prompt separately', async () => {
      const attempt = await create();
      const stored = await db.manager.findOneByOrFail(BrainTrainingAttempt, {
        id: attempt.attemptId,
      });
      stored.questions = generateQuestions('count', 'advanced', 1);
      await db.manager.save(stored);
      const dto = payload(stored.questions);
      dto.answers.forEach((a) => {
        a.selectedIndex = (a.selectedIndex + 1) % 4;
      });
      await service.complete(viewer(), attempt.attemptId, dto);
      const unique = new Set(stored.questions.map((q) => JSON.stringify(q)));
      expect(await db.getRepository(WrongQuestion).count()).toBe(unique.size);
      for (const wrong of await db.getRepository(WrongQuestion).find()) {
        expect(wrong.metadata?.question.options[wrong.metadata.question.correctIndex].label).toBe(
          wrong.correctAnswer,
        );
      }
    });

    it('rejects foreign parents, children and parent-as-child, including completed attempts', async () => {
      await expect(
        service.create(
          { sub: stranger.id, type: 'parent' },
          { childId: child.id, theme: 'count', difficulty: 'beginner' },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      const attempt = await create();
      for (const actor of [
        { sub: stranger.id, type: 'parent' },
        { sub: otherChild.id, type: 'child' },
      ]) {
        await expect(
          service.complete(actor, attempt.attemptId, payload(attempt.questions)),
        ).rejects.toBeInstanceOf(ForbiddenException);
      }
      await expect(
        service.create(viewer(), { childId: parent.id, theme: 'count', difficulty: 'beginner' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await service.complete(
        { sub: child.id, type: 'child' },
        attempt.attemptId,
        payload(attempt.questions),
      );
      await expect(
        service.complete(
          { sub: stranger.id, type: 'parent' },
          attempt.attemptId,
          payload(attempt.questions),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await db.getRepository(User).update(child.id, { parentId: stranger.id });
      await expect(
        service.complete(viewer(), attempt.attemptId, payload(attempt.questions)),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('awards once per child per day across concurrent attempts/themes; next day eligible', async () => {
      const attempts = await Promise.all([create('pattern'), create('reason'), create('spatial')]);
      const results = await Promise.all(
        attempts.map((a) => service.complete(viewer(), a.attemptId, payload(a.questions))),
      );
      expect(results.map((r) => r.pointsAwarded).sort()).toEqual([0, 0, 3]);
      expect(await db.getRepository(LearningRecord).count()).toBe(3);
      expect(await db.getRepository(PointRecord).count()).toBe(1);
      // Advance only Date, leaving SQLite/Node task scheduling real.
      const otherViewer = { sub: stranger.id, type: 'parent' };
      const otherAttempt = await service.create(otherViewer, {
        childId: otherChild.id,
        theme: 'count',
        difficulty: 'beginner',
      });
      expect(
        (
          await service.complete(
            otherViewer,
            otherAttempt.attemptId,
            payload(otherAttempt.questions),
          )
        ).pointsAwarded,
      ).toBe(3);
      const now = Date.now();
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'performance'] });
      try {
        jest.setSystemTime(now + 86400000);
        const next = await create();
        expect(
          (await service.complete(viewer(), next.attemptId, payload(next.questions))).pointsAwarded,
        ).toBe(3);
        expect(await db.getRepository(PointRecord).count()).toBe(3);
      } finally {
        jest.useRealTimers();
      }
    });

    it('rolls back all side effects on a downstream failure; retry succeeds', async () => {
      const attempt = await create();
      const dto = payload(attempt.questions);
      dto.answers[0].selectedIndex = (dto.answers[0].selectedIndex + 1) % 4;
      const failure = jest
        .spyOn(abilities, 'updateWithEma')
        .mockRejectedValueOnce(new Error('db unavailable'));
      await expect(service.complete(viewer(), attempt.attemptId, dto)).rejects.toThrow(
        'db unavailable',
      );
      expect(await db.getRepository(LearningRecord).count()).toBe(0);
      expect(await db.getRepository(WrongQuestion).count()).toBe(0);
      expect(await db.getRepository(PointRecord).count()).toBe(0);
      expect(
        (await db.manager.findOneByOrFail(BrainTrainingAttempt, { id: attempt.attemptId })).result,
      ).toBeNull();
      failure.mockRestore();
      expect((await service.complete(viewer(), attempt.attemptId, dto)).pointsAwarded).toBe(3);
    });

    it('rolls back learning, abilities, reward and daily claim when reward saving fails late', async () => {
      const attempt = await create();
      const original = reward.recordPoints.bind(reward);
      const failure = jest
        .spyOn(reward, 'recordPoints')
        .mockImplementationOnce(async (data, manager) => {
          await original(data, manager);
          throw new Error('late failure');
        });
      await expect(
        service.complete(viewer(), attempt.attemptId, payload(attempt.questions)),
      ).rejects.toThrow('late failure');
      for (const entity of [LearningRecord, WrongQuestion, AbilityAssessment, PointRecord]) {
        expect(await db.getRepository(entity).count()).toBe(0);
      }
      const stored = await db.manager.findOneByOrFail(BrainTrainingAttempt, {
        id: attempt.attemptId,
      });
      expect(stored.result).toBeNull();
      expect(stored.rewardDay).toBeNull();
      failure.mockRestore();
      expect(
        (await service.complete(viewer(), attempt.attemptId, payload(attempt.questions)))
          .pointsAwarded,
      ).toBe(3);
    });

    it('rejects duplicate/missing/out-of-range answers without side effects', async () => {
      const attempt = await create('compare');
      const duplicate = payload(attempt.questions);
      duplicate.answers[4].questionIndex = 0;
      const missing = payload(attempt.questions);
      missing.answers.pop();
      const invalid = payload(attempt.questions);
      invalid.answers[0].selectedIndex = 2;
      for (const dto of [duplicate, missing, invalid])
        await expect(service.complete(viewer(), attempt.attemptId, dto)).rejects.toBeInstanceOf(
          BadRequestException,
        );
      expect(await db.getRepository(LearningRecord).count()).toBe(0);
    });

    it('uses the latest assessment when timestamps tie, preserving EMA across attempts', async () => {
      const attempts = await Promise.all([create(), create(), create()]);
      for (const [index, attempt] of attempts.entries()) {
        const dto = payload(attempt.questions);
        if (index === 0)
          dto.answers.forEach((a) => {
            a.selectedIndex = (a.selectedIndex + 1) % 4;
          });
        await service.complete(viewer(), attempt.attemptId, dto);
        // SQLite's default timestamp has second precision; force an exact tie.
        await db
          .getRepository(AbilityAssessment)
          .createQueryBuilder()
          .update()
          .set({ assessedAt: new Date('2026-01-01T00:00:00Z') })
          .execute();
      }
      const assessments = await db.getRepository(AbilityAssessment).find({ order: { id: 'ASC' } });
      expect(assessments.map((a) => a.score)).toEqual([0, 30, 51]);
    });

    it('migration is repeatable over an existing schema and enforces the daily unique claim', async () => {
      const runner = db.createQueryRunner();
      await new CreateBrainTrainingAttempts1798500000000().up(runner);
      const a = await create();
      const b = await create();
      await db.getRepository(BrainTrainingAttempt).update(a.attemptId, { rewardDay: '2026-12-30' });
      await expect(
        db.getRepository(BrainTrainingAttempt).update(b.attemptId, { rewardDay: '2026-12-30' }),
      ).rejects.toThrow();
      await runner.release();
    });
  },
);

describe('brain training DTO boundary', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  it.each([
    { childId: '1', theme: 'count', difficulty: 'beginner' },
    { childId: 1, theme: 'toString', difficulty: 'beginner' },
    { childId: 1, theme: 'count', difficulty: 'expert' },
    { childId: 1, theme: 'count', difficulty: 'beginner', scene: '<script>' },
  ])('rejects malformed create input %#', async (value) => {
    await expect(
      pipe.transform(value, { type: 'body', metatype: CreateAttemptDto }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it.each([-1, 1.5, 86401, '30', null])('rejects invalid duration %s', async (durationSec) => {
    await expect(
      pipe.transform(
        {
          answers: Array.from({ length: 5 }, (_, questionIndex) => ({
            questionIndex,
            firstCorrect: true,
            retries: 0,
            selectedIndex: 0,
          })),
          durationSec,
        },
        { type: 'body', metatype: CompleteAttemptDto },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('brain training PostgreSQL DDL compatibility (offline)', () => {
  it('builds entity metadata and PostgreSQL migration SQL without SQLite-specific types', async () => {
    const pg = new DataSource({
      type: 'postgres',
      database: 'test',
      entities: [BrainTrainingAttempt],
    });
    await (pg as any).buildMetadatas();
    const runner = pg.createQueryRunner();
    runner.enableSqlMemory();
    jest.spyOn(runner, 'hasTable').mockResolvedValue(false);
    await new CreateBrainTrainingAttempts1798500000000().up(runner);
    const ddl = runner
      .getMemorySql()
      .upQueries.map((q) => q.query)
      .join('\n');
    expect(ddl).toContain('CREATE TABLE "brain_training_attempts"');
    expect(ddl).toContain('"createdAt" timestamp NOT NULL DEFAULT now()');
    expect(ddl).toContain('"questions" text NOT NULL');
    expect(ddl).toContain('CREATE UNIQUE INDEX "UQ_brain_training_daily_reward"');
    expect(ddl).not.toContain('datetime');
  });
});
