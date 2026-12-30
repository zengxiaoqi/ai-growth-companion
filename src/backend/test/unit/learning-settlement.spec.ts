import { DataSource } from 'typeorm';
import { User } from '../../src/database/entities/user.entity';
import { Content } from '../../src/database/entities/content.entity';
import { LearningRecord } from '../../src/database/entities/learning-record.entity';
import { ParentControl } from '../../src/database/entities/parent-control.entity';
import { Assignment } from '../../src/database/entities/assignment.entity';
import { LearningService } from '../../src/modules/learning/learning.service';
import { LearningTrackerService } from '../../src/modules/learning/learning-tracker.service';
import { LearningController } from '../../src/modules/learning/learning.controller';
import { LessonContentService } from '../../src/modules/learning/lesson-content.service';
import { AssignmentService } from '../../src/modules/assignment/assignment.service';
import { registerQuestionBankHooks } from '../../src/common/activity/question-bank-registry';

// Real repositories verify conditional status updates, JSON persistence and queried statistics.
describe('Learning settlement with sql.js repositories', () => {
  let db: DataSource;
  let learning: LearningService;
  let tracker: LearningTrackerService;
  let assignments: AssignmentService;
  let lessons: LessonContentService;
  let controller: LearningController;
  let abilities: any;
  let achievements: any;
  let archive: any;
  let sse: any;
  let recordResults: jest.Mock;

  beforeEach(async () => {
    db = await new DataSource({
      type: 'sqljs',
      entities: [User, Content, LearningRecord, ParentControl, Assignment],
      synchronize: true,
    }).initialize();
    await db.getRepository(User).save([
      { id: 1, password: 'unused', name: '家长', type: 'parent' },
      { id: 2, password: 'unused', name: '孩子', type: 'child', parentId: 1 },
    ]);
    await db.getRepository(Content).save({
      id: 7,
      uuid: 'lesson-7',
      title: '计数',
      domain: 'math',
      ageRange: '3-4',
      contentType: 'structured_lesson',
      content: { steps: [{ id: 'practice', assignmentId: 42 }] },
      mediaUrls: [],
      status: 'published',
    });
    await db.getRepository(ParentControl).save({
      uuid: 'control-2',
      parentId: 1,
      childId: 2,
      dailyLimitMinutes: 1,
    });
    sse = { sendToUser: jest.fn() };
    abilities = {
      getLatestByDomain: jest.fn().mockResolvedValue(null),
      getByUser: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
    };
    achievements = { checkAchievements: jest.fn().mockResolvedValue(['first_learning']) };
    archive = { recordActivityLearning: jest.fn(), recordWrongQuestions: jest.fn() };
    learning = new LearningService(
      db.getRepository(LearningRecord),
      db.getRepository(ParentControl),
      sse,
    );
    tracker = new LearningTrackerService(
      learning,
      abilities,
      achievements,
      archive,
      db.getRepository(LearningRecord),
      {} as any,
    );
    assignments = new AssignmentService(
      db.getRepository(Assignment),
      {} as any,
      tracker,
      archive,
      {} as any,
    );
    lessons = new LessonContentService(
      db.getRepository(Content),
      db.getRepository(LearningRecord),
      db.getRepository(Assignment),
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      assignments,
      tracker,
      {} as any,
      {} as any,
    );
    controller = new LearningController(
      learning,
      tracker,
      archive,
      lessons,
      {} as any,
      {} as any,
      db.getRepository(Content),
      {} as any,
      {} as any,
      {} as any,
    );
    recordResults = jest.fn().mockResolvedValue(undefined);
    registerQuestionBankHooks({ ingest: jest.fn(), select: jest.fn(), recordResults });
  });

  afterEach(async () => {
    registerQuestionBankHooks(null);
    if (db?.isInitialized) await db.destroy();
  });

  const childRequest = { user: { sub: 2, type: 'child' } };

  it('completes the started record once, preserving answers, duration and first score', async () => {
    const started = await learning.create(2, 7);
    const payload = {
      score: 80,
      durationSeconds: 60,
      answers: [{ answer: 2 }],
      interactionData: { mode: 'quiz', topic: '计数', sessionId: 'learning-session' },
    };
    const first = await controller.complete(childRequest, String(started.id), payload);
    const replay = await controller.complete(childRequest, String(started.id), {
      score: 5,
      durationSeconds: 900,
    });

    expect(replay).toEqual(first);
    expect(await db.getRepository(LearningRecord).count()).toBe(1);
    expect(first).toMatchObject({
      id: started.id,
      score: 80,
      durationSeconds: 60,
      answers: payload.answers,
      interactionData: { ...payload.interactionData, source: 'content_completion', domain: 'math' },
    });
    expect(await learning.getTodayStats(2)).toEqual({
      totalMinutes: 1,
      completedCount: 1,
      recordsCount: 1,
    });
    expect(abilities.create).toHaveBeenCalledTimes(1);
    expect(achievements.checkAchievements).toHaveBeenCalledTimes(1);
    expect(achievements.checkAchievements.mock.calls[0][2].totalLearningRecords).toBe(1);
    expect(sse.sendToUser.mock.calls.filter((call) => call[1] === 'learning_started')).toHaveLength(
      1,
    );
    expect(
      sse.sendToUser.mock.calls.filter((call) => call[1] === 'learning_completed'),
    ).toHaveLength(1);
  });

  it('settles concurrent completions of an existing record only once', async () => {
    const started = await learning.create(2, 7);
    const results = await Promise.all([
      controller.complete(childRequest, String(started.id), { score: 80, durationSeconds: 60 }),
      controller.complete(childRequest, String(started.id), { score: 20, durationSeconds: 600 }),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(await db.getRepository(LearningRecord).count()).toBe(1);
    expect(abilities.create).toHaveBeenCalledTimes(1);
    expect(achievements.checkAchievements).toHaveBeenCalledTimes(1);
  });

  it('preserves an omitted score and derives duration for clients that omit it', async () => {
    const started = await learning.create(2, 7);
    const result = await controller.complete(childRequest, String(started.id), {});
    expect(result).toMatchObject({ id: started.id, status: 'completed', score: null });
    expect(result.durationSeconds).toBeGreaterThanOrEqual(1);
    expect(abilities.create).toHaveBeenCalledWith(2, 'math', 0, expect.any(Object));
  });

  async function createAssignment() {
    await db.getRepository(Assignment).save({
      id: 42,
      uuid: 'assignment-42',
      parentId: 1,
      childId: 2,
      contentId: 7,
      activityType: 'quiz',
      activityData: { questions: [{ id: 'q1' }] },
      domain: 'math',
      status: 'pending',
    });
  }

  it('shares settlement between lesson steps and the assignment endpoint', async () => {
    await createAssignment();
    const params = {
      contentId: 7,
      childId: 2,
      stepId: 'practice',
      score: 80,
      durationSeconds: 60,
      interactionData: { gameResult: { answers: [1] } },
    };
    const first = await lessons.completeStep(params);
    const replay = await lessons.completeStep({ ...params, score: 10 });
    const assignment = await assignments.complete(42, { score: 1 });

    expect(replay).toMatchObject({
      recordId: first.recordId,
      abilityUpdated: false,
      achievementsAwarded: [],
    });
    expect(assignment).toMatchObject({ status: 'completed', score: 80 });
    expect(await db.getRepository(LearningRecord).count()).toBe(1);
    expect(await lessons.getLessonProgress(7, 2)).toMatchObject({
      completedSteps: ['practice'],
      overallScore: 80,
    });
    expect(recordResults).toHaveBeenCalledTimes(1);
    expect(abilities.create).toHaveBeenCalledTimes(1);
    expect(achievements.checkAchievements).toHaveBeenCalledTimes(1);
    expect(achievements.checkAchievements.mock.calls[0][2]).toMatchObject({
      totalLearningRecords: 1,
      completedAssignments: 1,
    });
  });

  it('returns the original assignment result when concurrent requests compete', async () => {
    await createAssignment();
    const [first, second] = await Promise.all([
      assignments.complete(42, { score: 80, resultData: { answers: [1] } }),
      assignments.complete(42, { score: 20, resultData: { answers: [2] } }),
    ]);
    expect(second).toEqual(first);
    expect(await db.getRepository(LearningRecord).count()).toBe(1);
    expect(abilities.create).toHaveBeenCalledTimes(1);
    expect(achievements.checkAchievements).toHaveBeenCalledTimes(1);
    expect(recordResults).toHaveBeenCalledTimes(1);
  });

  it('returns the same record for concurrent lesson step submissions', async () => {
    await createAssignment();
    const params = { contentId: 7, childId: 2, stepId: 'practice', score: 80, durationSeconds: 60 };
    const [first, replay] = await Promise.all([
      lessons.completeStep(params),
      lessons.completeStep({ ...params, score: 5 }),
    ]);
    expect(replay).toMatchObject({
      recordId: first.recordId,
      abilityUpdated: false,
      achievementsAwarded: [],
    });
    expect(await db.getRepository(LearningRecord).count()).toBe(1);
    expect(abilities.create).toHaveBeenCalledTimes(1);
  });

  it('uses the database completion guard across separate assignment service instances', async () => {
    await createAssignment();
    const other = new AssignmentService(
      db.getRepository(Assignment),
      {} as any,
      tracker,
      archive,
      {} as any,
    );
    const [first, second] = await Promise.all([
      assignments.complete(42, { score: 80 }),
      other.complete(42, { score: 20 }),
    ]);
    expect(second).toEqual(first);
    expect(await db.getRepository(LearningRecord).count()).toBe(1);
    expect(abilities.create).toHaveBeenCalledTimes(1);
    expect(achievements.checkAchievements).toHaveBeenCalledTimes(1);
  });

  it('allows an existing assignment to finish after the daily start limit is reached', async () => {
    const started = await learning.create(2, 7);
    await controller.complete(childRequest, String(started.id), { score: 80, durationSeconds: 60 });
    await createAssignment();
    await expect(
      lessons.completeStep({ contentId: 7, childId: 2, stepId: 'practice', score: 90 }),
    ).resolves.toMatchObject({ success: true });
    expect(await db.getRepository(LearningRecord).count()).toBe(2);
  });

  it('recognizes step progress when the assignment endpoint completed the attempt first', async () => {
    await createAssignment();
    await assignments.complete(42, { score: 85, resultData: { answers: [1] } });
    const result = await lessons.completeStep({
      contentId: 7,
      childId: 2,
      stepId: 'practice',
      score: 10,
    });
    expect(result).toMatchObject({ success: true, abilityUpdated: false, achievementsAwarded: [] });
    expect(await lessons.getLessonProgress(7, 2)).toMatchObject({
      completedSteps: ['practice'],
      overallScore: 85,
    });
    expect(await db.getRepository(LearningRecord).count()).toBe(1);
    expect(abilities.create).toHaveBeenCalledTimes(1);
    expect(recordResults).toHaveBeenCalledTimes(1);
  });
});
