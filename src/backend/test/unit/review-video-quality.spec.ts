import { ReviewVideoQualityTool } from '../../src/agent-framework/tools/impl/review-video-content';

/**
 * 审查器与现行分镜契约对齐：
 *  - template "none" 是合法状态（推导舞台按声明的道具/画板/演出渲染），不能当缺陷扣分；
 *  - 代理把 scenes 的旁白又抄进 narrations 时不能重复计入（任务 912 第二次审查报"旁白重复了两遍"）。
 */
describe('ReviewVideoQualityTool', () => {
  const makeTool = () => {
    const generate = jest.fn(async () =>
      JSON.stringify({ score: 85, passed: true, issues: [], suggestions: [], breakdown: {} }),
    );
    return { tool: new ReviewVideoQualityTool({ generate } as any), generate };
  };
  const scenes = [
    { title: 'a', narration: '小熊伸出小手，一只手有五根手指，我们一起来数一数吧。' },
    { title: 'b', narration: '池塘里有五只小鸭在游泳，一只、两只、三只、四只、五只。' },
  ];

  it('提示词说明 template none 合法、不要求补模板', async () => {
    const { tool, generate } = makeTool();
    await tool.execute({ topic: '认识数字5', scenes } as any, {} as any);
    const prompt = String((generate.mock.calls[0] as any[])[0]);
    expect(prompt).toContain('template "none" is VALID and must NOT be penalized');
  });

  it('narrations 与 scenes 旁白重复时只计一次', async () => {
    const { tool, generate } = makeTool();
    await tool.execute(
      { topic: '认识数字5', scenes, narrations: scenes.map((s) => s.narration) } as any,
      {} as any,
    );
    const prompt = String((generate.mock.calls[0] as any[])[0]);
    const listed = prompt.split('## All Narrations:')[1].split('## Review Criteria')[0];
    expect(listed.match(/五根手指/g)).toHaveLength(1);
    expect(listed.match(/五只小鸭/g)).toHaveLength(1);
  });
});
