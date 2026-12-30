import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AssignmentService } from '../../src/modules/assignment/assignment.service';
import { registerQuestionBankHooks } from '../../src/common/activity/question-bank-registry';

describe('AssignmentService parent-child ownership', () => {
  const assignmentRepo = {
    create: jest.fn(),
    save: jest.fn(),
    findOne: jest.fn(),
    find: jest.fn(),
    remove: jest.fn(),
    count: jest.fn(),
  };
  const generateActivityTool = {
    execute: jest.fn(),
  };
  const learningTracker = {
    recordActivity: jest.fn(),
  };
  const learningArchive = {
    createStudyPlanRecord: jest.fn(),
  };
  const usersService = {
    findById: jest.fn(),
  };

  let service: AssignmentService;

  beforeEach(() => {
    jest.resetAllMocks();
    service = new AssignmentService(
      assignmentRepo as any,
      generateActivityTool as any,
      learningTracker as any,
      learningArchive as any,
      usersService as any,
    );
  });

  it('rejects creating assignment for non-owned child', async () => {
    usersService.findById.mockResolvedValue({
      id: 22,
      type: 'child',
      parentId: 99,
    });

    await expect(
      service.create({
        parentId: 10,
        childId: 22,
        activityType: 'quiz',
        activityData: { type: 'quiz', questions: [] },
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects creating assignment for non-child target', async () => {
    usersService.findById.mockResolvedValue({
      id: 22,
      type: 'parent',
      parentId: null,
    });

    await expect(
      service.create({
        parentId: 10,
        childId: 22,
        activityType: 'quiz',
        activityData: { type: 'quiz', questions: [] },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  // P1 方案 B 六种参数化题型的题目数组各不相同。之前只有 items/pairs 被识别为
  // "已提供完整数据"，其余四种会被误判为空并触发 AI 重新生成（超时且覆盖合法参数）。
  const parameterizedCases = [
    {
      activityType: 'drag_sort',
      activityData: { type: 'drag_sort', items: [{ id: 'i1' }], buckets: [{ id: 'b1' }] },
    },
    {
      activityType: 'memory_flip',
      activityData: { type: 'memory_flip', pairs: [{ id: 'p1' }] },
    },
    {
      activityType: 'pattern_next',
      activityData: { type: 'pattern_next', sequence: [{ id: 's1' }], options: [] },
    },
    {
      activityType: 'color_fill',
      activityData: { type: 'color_fill', regions: [{ id: 'r1' }], palette: [] },
    },
    {
      activityType: 'trace_path',
      activityData: { type: 'trace_path', targets: [{ id: 't1' }] },
    },
    {
      activityType: 'tap_target',
      activityData: { type: 'tap_target', rounds: [{ id: 'round1' }] },
    },
  ];

  it.each(parameterizedCases)(
    'keeps provided $activityType data instead of calling AI generation',
    async ({ activityType, activityData }) => {
      usersService.findById.mockResolvedValue({
        id: 22,
        type: 'child',
        parentId: 10,
      });
      assignmentRepo.create.mockImplementation((data) => ({ id: 100, ...data }));
      assignmentRepo.save.mockImplementation(async (data) => data);
      learningArchive.createStudyPlanRecord.mockResolvedValue({});

      await service.create({
        parentId: 10,
        childId: 22,
        activityType,
        activityData,
      });

      expect(generateActivityTool.execute).not.toHaveBeenCalled();
      expect(assignmentRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ activityType, activityData }),
      );
    },
  );

  it('still generates data when a parameterized activity is empty', async () => {
    usersService.findById.mockResolvedValue({
      id: 22,
      type: 'child',
      parentId: 10,
    });
    assignmentRepo.create.mockImplementation((data) => ({ id: 100, ...data }));
    assignmentRepo.save.mockImplementation(async (data) => data);
    learningArchive.createStudyPlanRecord.mockResolvedValue({});
    generateActivityTool.execute.mockResolvedValue(
      JSON.stringify({ type: 'color_fill', regions: [{ id: 'r1' }] }),
    );

    await service.create({
      parentId: 10,
      childId: 22,
      activityType: 'color_fill',
      activityData: { type: 'color_fill', regions: [] },
    });

    expect(generateActivityTool.execute).toHaveBeenCalledTimes(1);
  });
});

describe('AssignmentService completion settlement', () => {
  let service: AssignmentService;
  let assignment: any;
  let repo: any;
  let tracker: any;
  let recordResults: jest.Mock;
  let generate: jest.Mock;

  beforeEach(() => {
    assignment = {
      id: 42, childId: 2, contentId: 7, status: 'pending', domain: 'math',
      activityType: 'quiz', activityData: { questions: [{}] }, difficulty: 2,
    };
    repo = {
      findOne: jest.fn(async () => ({ ...assignment })),
      update: jest.fn(async (_where, data) => {
        if (assignment.status === 'completed') return { affected: 0 };
        assignment = { ...assignment, ...data };
        return { affected: 1 };
      }),
    };
    tracker = {
      recordActivity: jest.fn().mockResolvedValue({
        learningRecord: { id: 99 }, abilityUpdated: true, achievementsAwarded: ['first_homework'],
      }),
      findAssignmentRecord: jest.fn().mockResolvedValue({ id: 99, status: 'completed' }),
    };
    generate = jest.fn();
    service = new AssignmentService(repo, { execute: generate } as any, tracker, {} as any, {} as any);
    recordResults = jest.fn().mockResolvedValue(undefined);
    registerQuestionBankHooks({ ingest: jest.fn(), select: jest.fn(), recordResults });
  });

  afterEach(() => registerQuestionBankHooks(null));

  it('returns the first result on retry without repeating tracking or question feedback', async () => {
    const first = await service.complete(42, { score: 80, resultData: { answers: [1] } });
    const second = await service.complete(42, { score: 10, resultData: { answers: [2] } });
    expect(first.status).toBe('completed');
    expect(second).toEqual(first);
    expect(repo.update).toHaveBeenCalledTimes(1);
    expect(tracker.recordActivity).toHaveBeenCalledTimes(1);
    expect(recordResults).toHaveBeenCalledTimes(1);
    expect(generate).not.toHaveBeenCalled();
  });

  it('lets only one concurrent completion perform settlement', async () => {
    const [first, second] = await Promise.all([
      service.complete(42, { score: 80 }), service.complete(42, { score: 20 }),
    ]);
    expect(first).toEqual(second);
    expect(repo.update).toHaveBeenCalledTimes(1);
    expect(tracker.recordActivity).toHaveBeenCalledTimes(1);
  });

  it('returns the existing step record and never settles a completed assignment again', async () => {
    const context = { childId: 2, contentId: 7, stepId: 'practice', durationSeconds: 90 };
    const resultData = { gameResult: { answers: [1] } };
    const first = await service.completeWithActivity(42, { score: 90, resultData }, context);
    const second = await service.completeWithActivity(42, { score: 5 }, context);
    expect(second.assignment).toEqual(first.assignment);
    expect(second.activity).toEqual({
      learningRecord: { id: 99, status: 'completed' }, abilityUpdated: false, achievementsAwarded: [],
    });
    expect(tracker.recordActivity).toHaveBeenCalledTimes(1);
    expect(tracker.recordActivity).toHaveBeenCalledWith(expect.objectContaining({
      assignmentId: 42, contentId: 7, durationSeconds: 90,
      metadata: expect.objectContaining({ stepId: 'practice' }),
    }));
    expect(recordResults).toHaveBeenCalledTimes(1);
    expect(recordResults).toHaveBeenCalledWith(2, assignment.activityData, resultData.gameResult);
  });

  it('does not generate questions or overwrite historical completed assignments', async () => {
    assignment = { ...assignment, status: 'completed', score: 50, activityData: null };
    await expect(service.complete(42, { score: 100 })).resolves.toEqual(assignment);
    expect(generate).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
    expect(tracker.recordActivity).not.toHaveBeenCalled();
  });

  it.each([{ childId: 3, contentId: 7 }, { childId: 2, contentId: 8 }])(
    'rejects a step belonging to another child or lesson: %j', async (context) => {
      await expect(service.completeWithActivity(42, { score: 90 }, {
        ...context, stepId: 'practice', durationSeconds: 10,
      })).rejects.toThrow('does not match');
      expect(repo.update).not.toHaveBeenCalled();
      expect(tracker.recordActivity).not.toHaveBeenCalled();
    },
  );

  it('does not repeat settlement after tracker failure', async () => {
    tracker.recordActivity.mockRejectedValue(new Error('Tracker unavailable'));
    const first = await service.complete(42, { score: 80 });
    const second = await service.complete(42, { score: 100 });
    expect(second).toEqual(first);
    expect(tracker.recordActivity).toHaveBeenCalledTimes(1);
  });
});
