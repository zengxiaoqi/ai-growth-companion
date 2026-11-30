import { GenerateCoursePackTool } from '../../src/modules/ai/agent/tools/generate-course-pack';
import { ContentSafetyService } from '../../src/common/services/content-safety.service';
import { Logger } from '@nestjs/common';

jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

const packWithUnsafeReading = JSON.stringify({
  title: '故宫小课堂',
  summary: '认识故宫的建筑和故事。',
  outcomes: ['说出故宫的位置', '认识屋顶形状', '讲一个故宫小故事'],
  modules: {
    reading: {
      text: '故宫里有血的传说，我们要记住和平。',
      keywords: ['故宫'],
    },
  },
});

const cleanPack = JSON.stringify({
  title: '故宫小课堂',
  summary: '认识故宫的建筑和故事。',
  outcomes: ['说出故宫的位置', '认识屋顶形状', '讲一个故宫小故事'],
});

function makeWebSearch(results: any[]) {
  return {
    isEnabled: true,
    provider: 'tavily',
    courseMode: 'auto',
    search: jest.fn().mockResolvedValue(results),
  };
}

const baseArgs = {
  topic: '故宫',
  ageGroup: '5-6' as const,
  domain: 'social' as const,
  parentPrompt: '给五岁的孩子讲讲故宫的建筑特点和小故事',
  includeGame: false,
  includeVideo: false,
  includeAudio: false,
};

describe('GenerateCoursePackTool content safety', () => {
  it('drops unsafe research results before they reach the prompt', async () => {
    const llmClient = { generateJson: jest.fn().mockResolvedValue(cleanPack) };
    const webSearch = makeWebSearch([
      {
        title: '危险的故事',
        url: 'https://example.com/violence',
        snippet: '这里描述暴力和伤害。',
        site: 'example',
      },
      {
        title: '故宫博物院简介',
        url: 'https://www.dpm.org.cn/overview',
        snippet: '故宫又称紫禁城，是明清两代的皇家宫殿。',
        site: '故宫博物院',
      },
    ]);
    const tool = new GenerateCoursePackTool(
      llmClient as any,
      { execute: jest.fn() } as any,
      webSearch as any,
      new ContentSafetyService(),
    );

    await tool.execute(baseArgs);

    const prompt = llmClient.generateJson.mock.calls[0][0] as string;
    expect(prompt).not.toContain('暴力和伤害');
    expect(prompt).toContain('故宫又称紫禁城');
  });

  it('masks unsafe learner-facing strings without appending encouragement copy', async () => {
    const llmClient = { generateJson: jest.fn().mockResolvedValue(packWithUnsafeReading) };
    const tool = new GenerateCoursePackTool(
      llmClient as any,
      { execute: jest.fn() } as any,
      undefined,
      new ContentSafetyService(),
    );

    const raw = await tool.execute(baseArgs);
    const pack = JSON.parse(raw);

    expect(pack.modules.reading.text).toContain('***');
    expect(pack.modules.reading.text).not.toContain('血');
    expect(raw).not.toContain('🌈');
    expect(pack.safety).toMatchObject({ redacted: true });
    expect(pack.safety.redactedFields).toBeGreaterThan(0);
  });

  it('does not mark a clean pack as redacted', async () => {
    const llmClient = { generateJson: jest.fn().mockResolvedValue(cleanPack) };
    const tool = new GenerateCoursePackTool(
      llmClient as any,
      { execute: jest.fn() } as any,
      undefined,
      new ContentSafetyService(),
    );

    const pack = JSON.parse(await tool.execute(baseArgs));

    expect(pack.safety).toBeUndefined();
    expect(pack.modules.reading.text).toContain('故宫');
  });

  it('skips research entirely when every result is unsafe', async () => {
    const llmClient = { generateJson: jest.fn().mockResolvedValue(cleanPack) };
    const webSearch = makeWebSearch([
      {
        title: '恐怖故事',
        url: 'https://example.com/scary',
        snippet: '恐怖又惊悚的传说。',
        site: 'example',
      },
    ]);
    const tool = new GenerateCoursePackTool(
      llmClient as any,
      { execute: jest.fn() } as any,
      webSearch as any,
      new ContentSafetyService(),
    );

    await tool.execute(baseArgs);

    const prompt = llmClient.generateJson.mock.calls[0][0] as string;
    expect(prompt).not.toContain('Web research notes');
  });
});
