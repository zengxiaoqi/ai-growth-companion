import {
  createStoryboardWorkflowGuard,
  REVIEW_TOOL,
  STORYBOARD_TOOL,
} from '../../src/modules/learning/video/storyboard-workflow-guard';

/**
 * 分镜代理的流程关卡。实测任务 912：审查 83 分 passed=true，代理仍按审查建议
 * 重做整份分镜，分镜阶段 14 → 28 分钟，渲染因预算不足被拒。
 */
describe('createStoryboardWorkflowGuard', () => {
  const review = (score: number) => JSON.stringify({ passed: score >= 70, score, issues: [] });

  it('审查通过后拒绝重新生成（任务 912 的情形）', () => {
    const w = createStoryboardWorkflowGuard();
    expect(w.guard(STORYBOARD_TOOL)).toBeNull();
    w.record(STORYBOARD_TOOL, '{"scenes":[]}');
    expect(w.guard(REVIEW_TOOL)).toBeNull();
    w.record(REVIEW_TOOL, review(83));
    expect(w.guard(STORYBOARD_TOOL)).toMatch(/已通过质量审查（83 分）/);
  });

  it('审查不通过时允许重做一次，之后不再允许', () => {
    const w = createStoryboardWorkflowGuard();
    w.guard(STORYBOARD_TOOL);
    w.record(STORYBOARD_TOOL, '{}');
    w.record(REVIEW_TOOL, review(55));
    expect(w.guard(STORYBOARD_TOOL)).toBeNull();
    w.record(STORYBOARD_TOOL, '{}');
    w.record(REVIEW_TOOL, review(60));
    expect(w.guard(STORYBOARD_TOOL)).toMatch(/不再重新生成/);
  });

  it('生成后未审查就要求先审查', () => {
    const w = createStoryboardWorkflowGuard();
    w.guard(STORYBOARD_TOOL);
    w.record(STORYBOARD_TOOL, '{}');
    expect(w.guard(STORYBOARD_TOOL)).toMatch(/先调用 reviewVideoQuality/);
  });

  it('剩余时间不够再生成一次（按上次实际耗时估）时拒绝重做', () => {
    let t = 0;
    const w = createStoryboardWorkflowGuard({ deadlineAt: 20 * 60_000, now: () => t });
    w.guard(STORYBOARD_TOOL);
    t = 14 * 60_000; // 第一次生成用了 14 分钟
    w.record(STORYBOARD_TOOL, '{}');
    w.record(REVIEW_TOOL, review(50));
    // 14 + 14 > 20：来不及
    expect(w.guard(STORYBOARD_TOOL)).toMatch(/剩余时间不够/);

    let u = 0;
    const roomy = createStoryboardWorkflowGuard({ deadlineAt: 40 * 60_000, now: () => u });
    roomy.guard(STORYBOARD_TOOL);
    u = 14 * 60_000;
    roomy.record(STORYBOARD_TOOL, '{}');
    roomy.record(REVIEW_TOOL, review(50));
    expect(roomy.guard(STORYBOARD_TOOL)).toBeNull();
  });

  it('只管分镜工具；审查结果不可解析时视为未审查', () => {
    const w = createStoryboardWorkflowGuard();
    expect(w.guard(REVIEW_TOOL)).toBeNull();
    w.guard(STORYBOARD_TOOL);
    w.record(STORYBOARD_TOOL, '{}');
    w.record(REVIEW_TOOL, 'not json');
    expect(w.guard(STORYBOARD_TOOL)).toMatch(/先调用 reviewVideoQuality/);
  });
});
