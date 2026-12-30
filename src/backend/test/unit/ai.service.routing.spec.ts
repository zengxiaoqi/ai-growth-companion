import { Logger } from '@nestjs/common';
import { AiService } from '../../src/modules/ai/ai.service';
import { OrchestratorService } from '../../src/agent-framework/agents/orchestrator.service';

describe('AiService viewer routing', () => {
  const agentExecutor = {
    classifyAge: jest.fn(),
    execute: jest.fn(),
    executeStream: jest.fn(),
  };
  const conversationManager = {
    getOrCreateSession: jest.fn(),
    updateMetadata: jest.fn(),
  };
  const usersService = {
    findById: jest.fn(),
    canAccessChild: jest.fn(),
  };
  const learningArchiveService = {
    recordChatTurnSummary: jest.fn(),
  };
  const llmClient = {
    isConfigured: true,
  };

  let service: AiService;
  const ages = [
    [null, '5-6', undefined],
    [undefined, '5-6', undefined],
    [Number.NaN, '5-6', '5-6'],
    [-1, '3-4', '3-4'],
    [4, '3-4', '3-4'],
    [5, '5-6', '5-6'],
    [6, '5-6', '5-6'],
    [7, '7-9', '5-6'],
    [9, '7-9', '5-6'],
    [10, '10-12', '5-6'],
    [15, '10-12', '5-6'],
  ] as const;

  beforeEach(() => {
    jest.resetAllMocks();
    agentExecutor.classifyAge.mockImplementation(() => {
      throw new Error('AiService must not delegate age classification to the legacy executor');
    });
    agentExecutor.execute.mockResolvedValue({
      reply: 'ok',
      toolCalls: [],
    });
    agentExecutor.executeStream.mockImplementation(async function* () {
      yield { type: 'token', content: 'ok' };
      yield { type: 'done' };
    });
    conversationManager.getOrCreateSession.mockResolvedValue({
      uuid: 'session-1',
    });
    usersService.findById.mockImplementation(async (id: number) => {
      if (id === 1) return { id: 1, type: 'parent', name: '家长A' };
      if (id === 2) return { id: 2, type: 'child', age: 5, name: '小朋友B', parentId: 1 };
      return null;
    });

    service = new AiService(
      agentExecutor as any,
      conversationManager as any,
      {} as any,
      usersService as any,
      learningArchiveService as any,
      llmClient as any,
      {} as any,
    );
  });

  it.each(ages)('preserves chat and stream classification for age %s', async (age, group) => {
    usersService.findById.mockResolvedValue({ id: 2, age, name: '小朋友B', parentId: 1 });
    const request = { message: '你好', viewerId: 2, viewerType: 'child' };
    await service.chat(request);
    const events = [];
    for await (const event of service.chatStream(request)) events.push(event);

    for (const execute of [agentExecutor.execute, agentExecutor.executeStream]) {
      expect(execute.mock.calls[0][2]).toBe(group);
    }
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'done' })]));
    expect(agentExecutor.classifyAge).not.toHaveBeenCalled();
  });

  it.each(ages)('preserves course content bucket for age %s', async (age, _group, bucket) => {
    usersService.findById.mockResolvedValue({ id: 2, age });
    const tool = { execute: jest.fn().mockResolvedValue('{}') };
    const archive = {
      createStudyPlanRecord: jest.fn().mockResolvedValue({ id: 1 }),
      updateStudyPlanRecord: jest.fn(),
    };
    const courseService = new AiService(
      agentExecutor as any, conversationManager as any, {} as any,
      usersService as any, archive as any, llmClient as any, tool as any,
    );
    await courseService.generateCoursePack({ topic: '观察', childId: 2 });
    expect(tool.execute).toHaveBeenCalledWith(expect.objectContaining({ ageGroup: bucket }));
    expect(agentExecutor.classifyAge).not.toHaveBeenCalled();
  });

  it('keeps an explicit course age group instead of inferring it', async () => {
    const tool = { execute: jest.fn().mockResolvedValue('{}') };
    const courseService = new AiService(
      agentExecutor as any, conversationManager as any, {} as any,
      usersService as any, learningArchiveService as any, llmClient as any, tool as any,
    );
    await courseService.generateCoursePack({ topic: '观察', ageGroup: '3-4' });
    expect(tool.execute).toHaveBeenCalledWith(expect.objectContaining({ ageGroup: '3-4' }));
    expect(usersService.findById).not.toHaveBeenCalled();
  });

  it.each(['framework', 'legacy', 'partial'] as const)(
    'logs the actual executor once for %s dependencies without leaking it into responses',
    async (dependencies) => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      const route = jest.spyOn(OrchestratorService.prototype, 'route')
        .mockResolvedValue({ response: 'ok', toolCalls: [] } as any);
      const routeStream = jest.spyOn(OrchestratorService.prototype, 'routeStream')
        .mockImplementation(async function* () {
          yield { type: 'token', content: 'ok' };
          yield { type: 'done', sessionId: 'session-1', wasFiltered: false, toolCalls: [] };
        });
      try {
        const runtimeService = new AiService(
          agentExecutor as any, conversationManager as any, {} as any,
          usersService as any, learningArchiveService as any, llmClient as any, {} as any,
          undefined,
          dependencies !== 'legacy' ? {} as any : undefined,
          dependencies === 'framework' ? {} as any : undefined,
          dependencies === 'framework' ? {} as any : undefined,
        );
        const executor = dependencies === 'framework' ? 'framework' : 'legacy';
        const request = { message: '你好', viewerId: 2, viewerType: 'child' };
        const responses: unknown[] = [await runtimeService.chat(request), await runtimeService.chat(request)];
        for await (const event of runtimeService.chatStream(request)) responses.push(event);

        expect(log).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledWith({ message: `[agent-runtime] executor=${executor}`, executor });
        expect(route).toHaveBeenCalledTimes(executor === 'framework' ? 2 : 0);
        expect(routeStream).toHaveBeenCalledTimes(executor === 'framework' ? 1 : 0);
        expect(agentExecutor.execute).toHaveBeenCalledTimes(executor === 'legacy' ? 2 : 0);
        expect(agentExecutor.executeStream).toHaveBeenCalledTimes(executor === 'legacy' ? 1 : 0);
        for (const response of responses) {
          expect(response).not.toHaveProperty('executor');
          expect(JSON.stringify(response)).not.toContain('[agent-runtime]');
        }
      } finally {
        log.mockRestore();
        route.mockRestore();
        routeStream.mockRestore();
      }
    },
  );

  it('routes parent viewer to parent mode even when targetChildId is present', async () => {
    await service.chat({
      message: '布置作业',
      viewerId: 1,
      viewerType: 'parent',
      targetChildId: 2,
    });

    expect(agentExecutor.execute).toHaveBeenCalledWith(
      'session-1',
      '布置作业',
      'parent',
      '家长A',
      {
        parentId: 1,
        childId: 2,
      },
      undefined,
      undefined,
      // No care cue for a parent conversation.
      undefined,
    );
  });

  it('routes child viewer to child mode and ignores spoofed target child', async () => {
    await service.chat({
      message: '我要做练习',
      viewerId: 2,
      viewerType: 'child',
      targetChildId: 999,
    });

    expect(agentExecutor.execute).toHaveBeenCalledWith(
      'session-1',
      '我要做练习',
      '5-6',
      '小朋友B',
      { childId: 2, parentId: 1 },
      undefined,
      undefined,
      undefined,
    );
  });

  /**
   * AiService used to squash every group above 6 back into '5-6', which
   * made the school-age prompts unreachable from the HTTP entry point.
   */
  it.each([[9, '7-9'], [12, '10-12']] as const)(
    'keeps age %i in group %s all the way to the executor',
    async (age, group) => {
      const result = await service.chat({
        message: '我想聊点难的',
        viewerId: 2,
        viewerType: 'child',
        context: { age },
      });

      expect(agentExecutor.execute).toHaveBeenCalledWith(
        'session-1',
        '我想聊点难的',
        group,
        '小朋友B',
        { childId: 2, parentId: 1 },
        undefined,
        undefined,
        undefined,
      );
      expect(conversationManager.updateMetadata).toHaveBeenCalledWith(
        'session-1',
        expect.objectContaining({ ageGroup: group }),
      );
      // Suggestion chips are age-adaptive too.
      expect(result.suggestions).not.toEqual([
        '推荐学习内容',
        '出一道数学题',
        '我最近学得怎么样？',
      ]);
    },
  );

  /**
   * A care cue is an *opening* instruction. These two cases pin the only
   * signal that distinguishes an opening from turn 12: whether the session
   * id the client asked for is the one the store actually returned.
   */
  describe('opening care cue', () => {
    const careService = { dueCue: jest.fn() };

    function serviceWithCare() {
      return new AiService(
        agentExecutor as any,
        conversationManager as any,
        {} as any,
        usersService as any,
        learningArchiveService as any,
        llmClient as any,
        {} as any,
        // Optional dependencies keep their positions; only the last one
        // (CareService) is supplied here.
        undefined, // voiceService
        undefined, // agentRegistry
        undefined, // frameworkExecutor
        undefined, // skillRegistry
        undefined, // _skillExecutor
        undefined, // safetyService
        careService as any,
      );
    }

    beforeEach(() => {
      careService.dueCue.mockReset();
    });

    it('passes a cue topic when a new child conversation opens', async () => {
      careService.dueCue.mockResolvedValue({ topic: '春游' });

      await serviceWithCare().chat({
        message: '你好',
        viewerId: 2,
        viewerType: 'child',
      });

      expect(careService.dueCue).toHaveBeenCalledWith(2);
      expect(agentExecutor.execute).toHaveBeenCalledWith(
        'session-1',
        '你好',
        '5-6',
        '小朋友B',
        { childId: 2, parentId: 1 },
        undefined,
        undefined,
        '春游',
      );
    });

    it('does not ask for a cue when continuing an existing session', async () => {
      await serviceWithCare().chat({
        message: '继续聊',
        viewerId: 2,
        viewerType: 'child',
        sessionId: 'session-1',
      });

      expect(careService.dueCue).not.toHaveBeenCalled();
    });

    it('still replies if the cue lookup throws', async () => {
      careService.dueCue.mockRejectedValue(new Error('cue table down'));

      const result = await serviceWithCare().chat({
        message: '你好',
        viewerId: 2,
        viewerType: 'child',
      });

      expect(result.reply).toBe('ok');
    });
  });
});
