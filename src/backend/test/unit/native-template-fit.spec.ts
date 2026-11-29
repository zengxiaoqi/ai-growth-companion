import { checkNativeTemplateFit } from '../../src/modules/learning/video/native-template-fit';
import {
  arbitrateNativeTemplate,
  YIELDED_TEMPLATE_ID,
} from '../../src/modules/learning/video/native-template-arbiter';

/**
 * 用例取自 2026-11-28 第三轮复测：任务 54/55/56 全部止步 preflight。
 * 现在同一条规则只让那一幕的模板让位，不再整任务失败。
 */
describe('checkNativeTemplateFit', () => {
  it('分享课里讲感受的一幕可以用情绪脸（社会领域放宽主题）', () => {
    expect(
      checkNativeTemplateFit('social.emotion-faces', {
        sceneText: '分享以后，小熊和小兔都很开心',
        topic: '在幼儿园学会分享',
      }),
    ).toEqual({ fit: true });
  });

  it('分享课里没讲情绪的一幕，情绪脸按 scene-text 让位（任务 54/55）', () => {
    const r = checkNativeTemplateFit('social.emotion-faces', {
      sceneText: '小熊带来了一辆小汽车',
      topic: '在幼儿园学会分享',
    });
    expect(r).toMatchObject({ fit: false, reason: 'scene-text' });
  });

  it('数学课第 2 幕没写"数数"时 counting-objects 按 scene-text 让位（任务 56）', () => {
    const r = checkNativeTemplateFit('math.counting-objects', {
      sceneText: '认识数字5 5像一个小钩子',
      topic: '认识数字5和数数',
    });
    expect(r).toMatchObject({ fit: false, reason: 'scene-text' });
  });

  it('"一共有几个"算作计数文字', () => {
    expect(
      checkNativeTemplateFit('math.counting-objects', {
        sceneText: '盘子里一共有多少个苹果？',
        topic: '认识数字5和数数',
      }).fit,
    ).toBe(true);
  });

  it('彩虹课里的水循环按 topic 让位，科学类不做领域放宽', () => {
    const r = checkNativeTemplateFit('science.water-cycle', {
      sceneText: '水蒸气变成云',
      topic: '彩虹',
    });
    expect(r).toMatchObject({ fit: false, reason: 'topic' });
  });

  it('参数化/白板类模板不受约束', () => {
    expect(
      checkNativeTemplateFit('action.compare', { sceneText: '', topic: '' }),
    ).toEqual({ fit: true });
  });
});

describe('arbitrateNativeTemplate + topic fit', () => {
  it('提供 sceneText 时，对不上的知识模板让位给推导演出', () => {
    const r = arbitrateNativeTemplate({
      template: 'social.emotion-faces',
      templateParams: {},
      cast: [],
      sceneText: '小熊带来了一辆小汽车',
      topic: '在幼儿园学会分享',
    });
    expect(r.decision).toBe('yield');
    expect(r.template).toBe(YIELDED_TEMPLATE_ID);
    expect(r.reason).toMatch(/^scene-text:/);
  });

  it('对得上的知识模板原样保留', () => {
    const r = arbitrateNativeTemplate({
      template: 'science.rainbow',
      templateParams: {},
      cast: [],
      sceneText: '彩虹有七种颜色',
      topic: '彩虹',
    });
    expect(r.decision).toBe('keep');
    expect(r.template).toBe('science.rainbow');
  });

  it('不提供 sceneText 时行为与旧版一致（TopicVideo 链路）', () => {
    const r = arbitrateNativeTemplate({
      template: 'social.emotion-faces',
      templateParams: {},
      cast: [],
    });
    expect(r.decision).toBe('keep');
  });
});
