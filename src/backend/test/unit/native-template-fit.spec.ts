import { checkTemplateFit } from '../../src/modules/learning/video/native-template-fit';
import {
  arbitrateNativeTemplate,
  YIELDED_TEMPLATE_ID,
} from '../../src/modules/learning/video/native-template-arbiter';

/**
 * 原生模板不再按主题词表判断，而是两项确定性核对：
 *  1. templateReason 必须是本幕旁白的原文片段；
 *  2. 引用里必须出现模板真正画在画面上的标签（固定内容）或参数主体。
 */
describe('checkTemplateFit', () => {
  it('引用是旁白原文且点名了模板标签时保留', () => {
    expect(
      checkTemplateFit('social.emotion-faces', {
        templateReason: '小熊很开心',
        narration: '分享以后，小熊很开心',
        params: {},
      }),
    ).toEqual({ fit: true });
  });

  it('引用不是旁白原文时让位（unquoted）', () => {
    const r = checkTemplateFit('social.emotion-faces', {
      templateReason: '情绪变化',
      narration: '分享以后，小熊很开心',
      params: {},
    });
    expect(r).toMatchObject({ fit: false, reason: 'unquoted' });
  });

  it('引用真实但没点名模板标签时让位（label-mismatch）', () => {
    const r = checkTemplateFit('social.emotion-faces', {
      templateReason: '小熊带来了一辆小汽车',
      narration: '小熊带来了一辆小汽车',
      params: {},
    });
    expect(r).toMatchObject({ fit: false, reason: 'label-mismatch' });
  });

  it('缺 templateReason 时默认保留并标记 unverified', () => {
    expect(checkTemplateFit('social.emotion-faces', { narration: '小熊很开心' })).toEqual({
      fit: true,
      unverified: true,
      detail: 'templateReason absent; content check skipped',
    });
  });

  it('TEMPLATE_REASON_REQUIRED=on 时缺引用就让位（missing-reason）', () => {
    const r = checkTemplateFit('social.emotion-faces', {
      narration: '小熊很开心',
      requireReason: true,
    });
    expect(r).toMatchObject({ fit: false, reason: 'missing-reason' });
  });

  it('未登记渲染能力的模板不能保留（unknown-template）', () => {
    const r = checkTemplateFit('science.unknown', { narration: '随便' });
    expect(r).toMatchObject({ fit: false, reason: 'unknown-template' });
  });

  it('本幕声明的语义模板兑现不了时先让位（semantics-unconsumed）', () => {
    const r = checkTemplateFit('science.rainbow', {
      templateReason: '彩虹有红橙黄绿青蓝紫',
      narration: '彩虹有红橙黄绿青蓝紫',
      declaredSemantics: { track: true },
    });
    expect(r).toMatchObject({ fit: false, reason: 'semantics-unconsumed', missing: ['track'] });
  });

  it('参数化模板核对引用里是否出现参数主体', () => {
    expect(
      checkTemplateFit('action.show', {
        templateReason: '这是老虎',
        narration: '这是老虎',
        params: { subjects: [{ name: '老虎', emoji: '🐯' }] },
      }),
    ).toEqual({ fit: true });

    const r = checkTemplateFit('action.show', {
      templateReason: '这是老虎',
      narration: '这是老虎',
      params: { subjects: [{ name: '狮子', emoji: '🦁' }] },
    });
    expect(r).toMatchObject({ fit: false, reason: 'label-mismatch' });
  });
});

describe('arbitrateNativeTemplate + template fit', () => {
  it('引用对不上的知识模板让位给推导演出', () => {
    const r = arbitrateNativeTemplate({
      template: 'social.emotion-faces',
      templateParams: {},
      cast: [],
      sceneNarration: '小熊带来了一辆小汽车',
      templateReason: '小熊带来了一辆小汽车',
    });
    expect(r.decision).toBe('yield');
    expect(r.template).toBe(YIELDED_TEMPLATE_ID);
    expect(r.reason).toMatch(/^label-mismatch:/);
  });

  it('引用点名模板标签的知识模板原样保留', () => {
    const r = arbitrateNativeTemplate({
      template: 'science.rainbow',
      templateParams: {},
      cast: [],
      sceneNarration: '彩虹有红橙黄绿青蓝紫七种颜色',
      templateReason: '彩虹有红橙黄绿青蓝紫七种颜色',
    });
    expect(r.decision).toBe('keep');
    expect(r.template).toBe('science.rainbow');
  });

  it('没有引用时按灰度行为保留（unverified）', () => {
    const r = arbitrateNativeTemplate({
      template: 'social.emotion-faces',
      templateParams: {},
      cast: [],
    });
    expect(r.decision).toBe('keep');
  });

  it('action 模板的主体必须在本幕旁白里出现', () => {
    const r = arbitrateNativeTemplate({
      template: 'action.compare',
      templateParams: {
        subjects: [
          { name: '老虎', emoji: '🐯' },
          { name: '狮子', emoji: '🦁' },
        ],
      },
      cast: [],
      sceneNarration: '老虎和狮子谁更大',
    });
    expect(r.decision).toBe('keep');
  });
});