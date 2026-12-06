import { auditNarrationStaging } from '../../src/modules/learning/video/narration-staging';

/**
 * 旁白–演出闭合：这几条都是真实重放里被 VLM 判成 blocker 的"旁白说了、
 * 声明演不出"的句子。审计的价值在于生成期就回喂重写，而不是花一次整片重渲。
 */

const BEAR = { id: 'bear', label: '小熊', role: 'helper' };
const RABBIT = { id: 'rabbit', label: '小兔', role: 'helper' };
const MONKEY = { id: 'monkey', label: '小猴', role: 'helper' };

describe('auditNarrationStaging', () => {
  it('两个 place:"hand" 道具：渲染器只画一个，另一件会整件消失', () => {
    const scene = {
      narration: '幼儿园里，小熊抱着心爱的积木和皮球走过来。',
      props: [
        { name: '积木', place: 'hand' },
        { name: '皮球', place: 'hand' },
      ],
      performance: { actors: [BEAR], actions: [{ verb: 'walk' }] },
    };
    const codes = auditNarrationStaging(scene, scene.narration).map((p) => p.code);
    expect(codes).toEqual(['hand-prop-overflow']);
  });

  it('多人 + 多动作：一幕只能演一个人的动作串，谁演哪个动作无从得知', () => {
    const scene = {
      narration: '小兔和小猴走过来，看见小熊一个人坐在角落搭积木。',
      props: [{ name: '积木', place: 'floor' }],
      performance: {
        actors: [RABBIT, MONKEY, BEAR],
        actions: [{ verb: 'walk' }, { verb: 'walk' }, { verb: 'sit', propId: '积木' }],
      },
    };
    const codes = auditNarrationStaging(scene, scene.narration).map((p) => p.code).sort();
    expect(codes).toEqual(['narration-cast-mismatch', 'performance-cast-ambiguous']);
  });

  it('旁白点名了没声明的动物：画面上不会出现这个角色', () => {
    const scene = {
      narration: '小兔和小猴走过来，看见小熊在搭积木。',
      props: [{ name: '积木', place: 'floor' }],
      performance: { actors: [BEAR], actions: [{ verb: 'sit', propId: '积木' }] },
    };
    const codes = auditNarrationStaging(scene, scene.narration).map((p) => p.code);
    expect(codes).toContain('narration-actor-undeclared');
  });

  it('"一个人"配多人演员表：每个声明演员都会被画出来', () => {
    const scene = {
      narration: '小熊一个人坐在角落里，慢慢搭着积木。',
      props: [{ name: '积木', place: 'floor' }],
      performance: {
        actors: [BEAR, RABBIT],
        actions: [{ verb: 'sit', propId: '积木' }],
      },
    };
    const codes = auditNarrationStaging(scene, scene.narration).map((p) => p.code);
    expect(codes).toContain('narration-cast-mismatch');
  });

  it('"大家一起玩"配单演员：群体活动没有第二个身体', () => {
    const scene = {
      narration: '把玩具分享给朋友，一个人玩就变成大家一起玩。',
      props: [{ name: '玩具', place: 'hand' }],
      performance: { actors: [BEAR], actions: [{ verb: 'hold', propId: '玩具' }, { verb: 'speak' }] },
    };
    const codes = auditNarrationStaging(scene, scene.narration).map((p) => p.code);
    expect(codes).toEqual(['narration-cast-mismatch']);
  });

  it('旁白描述拍球、本幕没有 dribble 动作：整幕不会动', () => {
    const scene = {
      narration: '小熊拍着皮球，皮球一跳一跳真好玩。',
      props: [{ name: '皮球', place: 'floor' }],
      performance: { actors: [BEAR], actions: [{ verb: 'hold', propId: '玩具' }, { verb: 'speak' }] },
    };
    const codes = auditNarrationStaging(scene, scene.narration).map((p) => p.code);
    expect(codes).toEqual(['narration-action-undeclared']);
  });

  it('旁白说拿着积木，但道具在地上且没有承载动作：手里是空的', () => {
    const scene = {
      narration: '小兔和小猴走到小熊身边，小熊拿着积木站在中间。',
      props: [{ name: '积木', place: 'floor' }],
      performance: { actors: [BEAR], actions: [{ verb: 'walk' }, { verb: 'speak' }] },
    };
    const codes = auditNarrationStaging(scene, scene.narration).map((p) => p.code).sort();
    // 真实的修复轮文本：既点名了未声明的同伴，也说手里拿着一个没承载的道具
    expect(codes).toEqual(['narration-actor-undeclared', 'narration-carry-undeclared']);
  });

  it('自洽的递积木幕没有问题', () => {
    const scene = {
      narration: '小熊拿起一块积木，笑着递给小兔：给你，我们一起搭！',
      props: [{ name: '积木', place: 'hand' }],
      performance: {
        actors: [BEAR, { ...RABBIT, role: 'receiver' }],
        actions: [{ verb: 'handover', propId: '积木', speech: '给你，我们一起搭！' }],
      },
    };
    expect(auditNarrationStaging(scene, scene.narration)).toEqual([]);
  });

  it('旁白把手上道具归给同伴、执行者却是别人：画面挂错了手', () => {
    const scene = {
      narration:
        '小兔捧着草莓，甜甜地说了声谢谢你。小熊看到小兔这么开心，忍不住拍起手来。',
      props: [{ name: '草莓', place: 'hand' }],
      performance: { actors: [BEAR, RABBIT], actions: [{ verb: 'cheer' }] },
    };
    const problems = auditNarrationStaging(scene, scene.narration);
    expect(problems.map((p) => p.code)).toEqual(['hand-prop-owner-mismatch']);
  });

  it('执行者自己捧着手持道具：不报归属问题', () => {
    const scene = {
      narration: '小熊捧着草莓，开心地笑了。',
      props: [{ name: '草莓', place: 'hand' }],
      performance: { actors: [BEAR, RABBIT], actions: [{ verb: 'walk' }] },
    };
    expect(auditNarrationStaging(scene, scene.narration)).toEqual([]);
  });

  it('旁观者看着执行者拿东西：主语是执行者，不误判成旁观者持有', () => {
    const scene = {
      narration: '小兔看着小熊捧着草莓，开心地笑了。',
      props: [{ name: '草莓', place: 'hand' }],
      performance: { actors: [BEAR, RABBIT], actions: [{ verb: 'walk' }] },
    };
    expect(auditNarrationStaging(scene, scene.narration)).toEqual([]);
  });

  it('气泡台词引用旁白原句（标点不同也算）：不报问题', () => {
    const scene = {
      narration: '小熊把积木递给小兔，笑着说：谢谢你陪我搭积木。',
      props: [{ name: '积木', place: 'hand' }],
      performance: {
        actors: [BEAR, { ...RABBIT, role: 'receiver' }],
        actions: [{ verb: 'handover', propId: '积木', speech: '谢谢你，陪我搭积木' }],
      },
    };
    expect(auditNarrationStaging(scene, scene.narration)).toEqual([]);
  });

  it('气泡台词是旁白里没有的编造句子：屏幕上会出现没人念过的话', () => {
    const scene = {
      narration: '小熊把积木递给小兔，笑着说：谢谢你陪我搭积木。',
      props: [{ name: '积木', place: 'hand' }],
      performance: {
        actors: [BEAR, { ...RABBIT, role: 'receiver' }],
        actions: [{ verb: 'handover', propId: '积木', speech: '我们来比赛谁搭得高吧' }],
      },
    };
    const problems = auditNarrationStaging(scene, scene.narration);
    expect(problems.map((p) => p.code)).toEqual(['speech-ungrounded']);
  });

  it('教学陈述句不会被误判：没有动作声明的幕不检查角色名', () => {
    const scene = {
      narration: '兔子的耳朵长长的，最喜欢吃胡萝卜。',
      props: [],
    };
    expect(auditNarrationStaging(scene, scene.narration)).toEqual([]);
  });
});
