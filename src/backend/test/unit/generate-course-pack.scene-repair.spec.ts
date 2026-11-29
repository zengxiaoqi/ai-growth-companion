import { GenerateCoursePackTool } from '../../src/modules/ai/agent/tools/generate-course-pack';

/**
 * 实测（2026-11-29）：一节数学课 5 幕里 4 幕是 action.*，仅因单元覆盖
 * units=[手指,五角星,数字,数数] 缺"数数"就被整组替换。
 * 定点修复只换可有可无的那一幕，保住模型已选好的其余幕。
 */
describe('GenerateCoursePackTool scene coverage repair', () => {
  const tool: any = new GenerateCoursePackTool({ generate: jest.fn() } as any, {
    execute: jest.fn(),
  } as any);

  const args = {
    topic: '认识数字5和数数',
    ageGroup: '5-6',
    domain: 'math',
    durationMinutes: 20,
    difficulty: 1,
    includeGame: false,
    includeAudio: false,
    includeVideo: true,
    parentPrompt: '认识数字5和数数',
  };
  const UNITS = ['手指', '五角星', '数字', '数数'];

  beforeEach(() => {
    jest.spyOn(tool, 'resolveTeachingUnits').mockReturnValue(UNITS);
  });
  afterEach(() => jest.restoreAllMocks());

  const scene = (title: string, template: string, text: string) => ({
    scene: title,
    imagePrompt: `${title}的课堂画面，色彩明亮，孩子们认真观察`,
    narration: `${text}小朋友，我们一起认识它，说一说它的样子和特点。`,
    onScreenText: title,
    durationSec: 10,
    animationTemplate: template,
    animationParams: {},
  });

  it('只补缺的单元，其余模型已选的 action.* 幕保留', () => {
    const scenes = [
      scene('小手', 'action.show', '看，这是一双小手，手指有五根。'),
      scene('五角星', 'action.count', '五角星有五个角，我们数一数。'),
      scene('数字五', 'action.compare', '数字 5 长得像一个小钩子。'),
      scene('再看手指', 'action.quiz', '手指和数字 5 对应吗？'),
      scene('今天学到了', 'action.recap', '我们认识了手指、五角星和数字。'),
    ];
    const joined = (s: any) => JSON.stringify(s);
    expect(scenes.some((s) => joined(s).includes('数数'))).toBe(false);

    const repaired = tool.repairSceneCoverage(scenes, args);
    expect(repaired).not.toBeNull();
    expect(repaired.some((s: any) => joined(s).includes('数数'))).toBe(true);

    // 整组替换时保留数是 0；定点修复只动一幕
    const keptActions = repaired.filter((s: any) =>
      scenes.some((o) => o.scene === s.scene && String(o.animationTemplate).startsWith('action.')),
    );
    expect(keptActions.length).toBeGreaterThanOrEqual(4);
    expect(repaired.length).toBeLessThanOrEqual(8);
  });

  it('所有单元都已覆盖时原样返回', () => {
    const scenes = [
      scene('小手', 'action.show', '手指和数数。'),
      scene('五角星', 'action.count', '五角星。'),
      scene('数字五', 'action.compare', '数字 5。'),
      scene('回顾', 'action.recap', '今天学到了。'),
    ];
    expect(tool.repairSceneCoverage(scenes, args)).toBe(scenes);
  });

  it('幕数不足 4 时不做定点修复（交给整组回退）', () => {
    expect(tool.repairSceneCoverage([scene('认识数字', 'action.show', '数字')], args)).toBeNull();
  });
});
