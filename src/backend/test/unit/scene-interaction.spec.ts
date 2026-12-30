/**
 * 角色交互语法层的契约测试。
 *
 * 这一层负责把"小熊把皮球递给小兔""一起抬桌子""气泡：可以借我玩吗"
 * 这类文案里的关系变成结构化动作，让画面演出关系而不是只摆出角色。
 * 必须钉住：关系提取正确、说话者不是第一提及者时不搞反、
 * 总结场景和教学提问语不被误判成角色动作/台词。
 */

import {
  ACTION3D_ONLY_VERBS,
  action3dPropViolation,
  action3dPropViolations,
  composePerformance,
  declaredAction3D,
  deriveInteractionFromText,
  droppedPerformanceVerbs,
  actorInstanceCount,
  ENSEMBLE_VERBS,
  isDefaultEnginePlayable,
  isEnsembleVerb,
  SOLO_VERBS,
  STAGE_3D_MOTIONS,
  TERMINAL_VERBS,
  hasAnyMotionCue,
  hasThreeMotionCue,
  normalizeAction3D,
  normalizeSceneInteraction,
  normalizeScenePerformance,
} from '../../src/modules/learning/video/scene-interaction';
import { findAnimalMentions } from '../../src/modules/learning/animal-subjects.config';
import { readFileSync } from 'fs';
import { join } from 'path';

const derive = (visual: string, opts: { onScreenText?: string; propIds?: string[]; narration?: string } = {}) =>
  deriveInteractionFromText({
    visualDescription: visual,
    narration: opts.narration,
    onScreenText: opts.onScreenText,
    mentions: findAnimalMentions(visual),
    propIds: opts.propIds || [],
  });

describe('deriveInteractionFromText', () => {
  it('把"小熊把皮球递给小兔"识别成递给：小熊是给出者、小兔是接收者', () => {
    const r = derive('小熊把皮球递给小兔，小兔双手接过', { propIds: ['ball'] });
    expect(r?.verb).toBe('handover');
    expect(r?.actors.find((a) => a.role === 'giver')?.label).toBe('小熊');
    expect(r?.actors.find((a) => a.role === 'receiver')?.label).toBe('小兔');
    expect(r?.propId).toBe('ball');
  });

  it('第一个提到的角色不是动作发出者时也不搞反（小兔想玩皮球，小熊递出去）', () => {
    const r = derive('小兔想玩红色皮球，小熊把皮球轻轻递出去', { propIds: ['ball'] });
    expect(r?.verb).toBe('handover');
    expect(r?.actors.find((a) => a.role === 'giver')?.label).toBe('小熊');
    expect(r?.actors.find((a) => a.role === 'receiver')?.label).toBe('小兔');
  });

  it('把"一起抬桌子"识别成合作动作，两个角色都是帮手', () => {
    const r = derive('小熊搬桌子有点吃力，兔兔走过来一起抬桌子', { propIds: ['table'] });
    expect(r?.verb).toBe('lift-together');
    expect(r?.actors.map((a) => a.role)).toEqual(['helper', 'helper']);
    expect(r?.propId).toBe('table');
  });

  it('把对话气泡识别成说话，并取出角色真正说的台词', () => {
    const r = derive('小兔看着小熊，嘴巴旁出现对话气泡：可以借我玩吗？', { propIds: [] });
    expect(r?.verb).toBe('speak');
    expect(r?.actors.find((a) => a.role === 'speaker')?.label).toBe('小兔');
    expect(r?.speech).toBe('可以借我玩吗');
  });

  it('递东西时说"谢谢你"作为气泡台词保留下来', () => {
    const r = derive('小熊把饼干递给小兔，嘴巴旁出现“谢谢你”', { propIds: ['cookie'] });
    expect(r?.verb).toBe('handover');
    expect(r?.speech).toBe('谢谢你');
  });

  it('教学提问式提示语不会塞进角色气泡', () => {
    const r = derive('小熊把皮球递出去', { onScreenText: '小熊手里有什么？先问再借', propIds: ['ball'] });
    expect(r?.speech).toBeUndefined();
    const r2 = derive('小熊站在草地', { onScreenText: '找一找：皮球、饼干、滑梯', propIds: [] });
    expect(r2?.speech).toBeUndefined();
  });

  it('总结回顾场景不误判成角色动作（列举"一起抬桌子"只是在回顾）', () => {
    expect(
      derive('四个画面并排：借皮球、还玩具、一起抬桌子、说谢谢；今天我们一起回顾', {
        propIds: ['ball'],
      }),
    ).toBeNull();
  });

  it('没有角色或没有明确关系时返回 null，退回通用构图', () => {
    expect(derive('一片美丽的森林', { propIds: [] })).toBeNull();
  });

  // ---- 三维动作（slide / dribble）-------------------------------------------
  // 这两个动词是 3D 舞台的入口：命中就带 action3d，交给渲染层沿斜面滑行 /
  // 掌球接触。误判的代价很高（会强行把普通场景做成 3D），所以判定条件要窄。

  it('"小熊从滑梯上滑下来"识别成 slide，并带上三维动作描述', () => {
    const r = derive('小熊坐在滑梯顶端，顺着滑梯滑下来，稳稳落在草地上', { propIds: ['slide'] });
    expect(r?.verb).toBe('slide');
    expect(r?.propId).toBe('slide');
    expect(r?.action3d).toMatchObject({ motion: 'slide', renderer: '3d-procedural', actorId: 'bear' });
    expect(r?.actors).toHaveLength(1);
  });

  it('只爬上滑梯、没有下滑动作时不判成 slide，而是判成单人动作 climb', () => {
    // 这条曾经断言 null——那时 interaction 只描述"角色之间"的关系，
    // 单人位移没有归属字段，整幕只能落到 emoji 卡片。现在它归 climb。
    const r = derive('小熊爬上滑梯，扶着扶手站稳', { propIds: ['slide'] });
    expect(r).not.toBeNull();
    expect(r?.verb).toBe('climb');
    expect(r?.action3d).toBeUndefined();
    expect(r?.puppet).toMatchObject({ motion: 'climb', actorId: 'bear' });
  });

  it('"小熊走进公园"识别成 walk，且不会挂上三维动作', () => {
    const r = derive('小熊走进公园，看见前面有一座滑梯', { propIds: ['slide'] });
    expect(r?.verb).toBe('walk');
    expect(r?.action3d).toBeUndefined();
    expect(r?.puppet?.motion).toBe('walk');
  });

  it('"爬"没有向上语义时不算 climb（避免"爬行动物"这类名词误伤）', () => {
    const r = derive('乌龟是爬行动物，背上背着硬硬的壳', { propIds: [] });
    expect(r?.puppet).toBeUndefined();
  });

  it('"小熊拍皮球"识别成 dribble，道具固定为 ball', () => {
    const r = derive('小熊站在草地上拍皮球，球弹得高高的', { propIds: ['ball'] });
    expect(r?.verb).toBe('dribble');
    expect(r?.propId).toBe('ball');
    expect(r?.action3d).toMatchObject({ motion: 'dribble', actorId: 'bear' });
  });

  it('"拍手"这类同字不同义的句子不会误判成拍球', () => {
    expect(derive('小熊开心地拍拍手', { propIds: [] })).toBeNull();
  });
});

describe('normalizeSceneInteraction', () => {
  it('puppet 动作走白名单，未知 op 整份丢弃', () => {
    const ok = normalizeSceneInteraction({
      verb: 'climb',
      actors: [{ id: 'bear', label: '小熊', role: 'helper' }],
      puppet: { motion: 'climb', actorId: 'bear', steps: 4 },
    });
    expect(ok?.puppet).toMatchObject({ motion: 'climb', steps: 4 });

    const bad = normalizeSceneInteraction({
      verb: 'climb',
      actors: [{ id: 'bear', label: '小熊', role: 'helper' }],
      puppet: { motion: 'teleport', actorId: 'bear' },
    });
    // 未知动作被丢掉，但交互本身保留（退回 idle 入场，不是整幕空掉）
    expect(bad?.puppet).toBeUndefined();
    expect(bad?.verb).toBe('climb');
  });

  it('保留合法关系，丢弃多余与脏演员', () => {
    const r = normalizeSceneInteraction({
      verb: 'handover',
      actors: [
        { id: 'bear', label: '小熊', role: 'giver' },
        { id: 'rabbit', label: '小兔', role: 'receiver' },
        null,
      ],
      propId: 'BALL',
      speech: '给你',
    });
    expect(r?.verb).toBe('handover');
    expect(r?.actors).toHaveLength(2);
    expect(r?.propId).toBe('ball');
    expect(r?.speech).toBe('给你');
  });

  it('propId 是引用：照抄中文标签合法，三维动作不因写法被整份作废', () => {
    const r = normalizeSceneInteraction({
      verb: 'dribble',
      actors: [{ id: 'rabbit', label: '小兔', role: 'performer' }],
      propId: '皮球',
      action3d: { motion: 'dribble', actorId: 'rabbit', propId: '皮球' },
    });
    // 不为猜词表把引用改写成 'ball'：mesh 由注册表按动词取，标签留给本幕 props 解析
    expect(r?.propId).toBe('皮球');
    expect(r?.action3d).toMatchObject({ motion: 'dribble', propId: '皮球' });
  });

  it('三维动作引用未声明的道具：动作保留（不再丢演员），由回喂指出', () => {
    const r = normalizeSceneInteraction({
      verb: 'dribble',
      actors: [{ id: 'rabbit', label: '小兔', role: 'performer' }],
      propId: '苹果',
    });
    expect(r?.verb).toBe('dribble');
    expect(action3dPropViolations({ props: [{ name: '皮球' }], interaction: { verb: 'dribble', propId: '苹果' } })).toEqual(
      ['dribble:苹果'],
    );
  });

  it('非法动词 / 空演员直接返回 null', () => {
    expect(normalizeSceneInteraction({ verb: 'teleport', actors: [{ id: 'bear', label: '小熊' }] })).toBeNull();
    expect(normalizeSceneInteraction({ verb: 'handover', actors: [] })).toBeNull();
  });

  it('只保留意图字段：声明里的坐标与参数块一律不进契约', () => {
    const ok = normalizeSceneInteraction({
      verb: 'slide',
      actors: [{ id: 'bear', label: '小熊', role: 'helper' }],
      propId: 'slide',
      action3d: {
        motion: 'slide',
        actorId: 'BEAR',
        renderer: '3d-glb',
        start: [0, 9999, 0],
        end: [4, 0, 0],
        bounce: { periodFrames: 99, height: 9 },
      },
    });
    expect(ok?.action3d).toEqual({ renderer: '3d-glb', motion: 'slide', actorId: 'bear' });

    const badMotion = normalizeSceneInteraction({
      verb: 'slide',
      actors: [{ id: 'bear', label: '小熊', role: 'helper' }],
      action3d: { motion: 'teleport', actorId: 'bear' },
    });
    expect(badMotion?.action3d).toBeUndefined();
  });
});

/**
 * 声明面只有意图。
 *
 * 坐标、弹跳、吸附参数这些 per-motion 数字全部由模板注册表决定（blender-templates.ts），
 * 契约层不读也不透传：分镜里写了只是被丢掉，而不是"校验后带一半进渲染器"——
 * 半截参数比没写更糟，它会让渲染器拿到一个既不是声明值也不是默认值的数。
 */
describe('normalizeAction3D 的声明面', () => {
  const base = { motion: 'attract', actorId: 'magnet', propId: 'magnet' };

  it('任何 per-motion 参数块都不进契约', () => {
    expect(
      normalizeAction3D({
        ...base,
        start: [0, 9999, 0],
        end: [4, 0, 0],
        durationFrames: 999,
        bounce: { periodFrames: 99, height: 9 },
        attract: { objects: 3, distance: 1.2, staggerFrames: 6 },
      }),
    ).toEqual({ renderer: '3d-procedural', motion: 'attract', actorId: 'magnet', propId: 'magnet' });
  });

  it('clip 是 glb 渲染器的意图字段：保留并截断', () => {
    expect(normalizeAction3D({ ...base, renderer: '3d-glb', clip: '  wave-hello  ' })).toEqual({
      renderer: '3d-glb',
      motion: 'attract',
      actorId: 'magnet',
      propId: 'magnet',
      clip: 'wave-hello',
    });
    expect(normalizeAction3D({ ...base, clip: 'x'.repeat(80) })?.clip).toHaveLength(48);
  });

  it('未知渲染器回落 procedural，未知动作整份丢弃', () => {
    expect(normalizeAction3D({ ...base, renderer: '3d-voxel' })?.renderer).toBe('3d-procedural');
    expect(normalizeAction3D({ ...base, motion: 'teleport' })).toBeNull();
    expect(normalizeAction3D({ ...base, actorId: '  ' })).toBeNull();
  });
});

/**
 * 线上真实分镜的回归用例。
 *
 * 这些文案是接口实测产出的原样数据：visualDescription 走英文（生图提示词
 * 那一路）、narration 走中文。判据最初只写中文，结果 5 幕滑梯课整课降级成
 * 2D，且不报任何错。这组用例的作用就是让"静默降级"变成一次测试失败。
 */
describe('三维动作判据（中英双语）', () => {
  it('英文视觉描述 + 中文旁白：滑下来能命中 slide', () => {
    expect(
      hasThreeMotionCue(
        'The bear sits and slides down quickly with a happy open mouth, wind lines and sparkles around the slide, dynamic cartoon motion. 小熊坐好，脚朝前，双手放开，嗖的一下滑下来。',
      ),
    ).toBe('slide');
  });

  it('英文视觉描述 + 中文旁白：拍球能命中 dribble', () => {
    expect(
      hasThreeMotionCue(
        'The bear lands at the bottom, jumps up, catches a red ball, pats it bouncing up and down, smiling widely in a colorful park scene. 滑到底，小熊跳起来，抱起皮球，拍拍拍。',
      ),
    ).toBe('dribble');
  });

  it('只出现滑梯不出现下滑：不命中，避免"爬上滑梯"演成滑行', () => {
    expect(
      hasThreeMotionCue(
        'The cartoon bear carefully climbs the slide step by step, holding the rail with one hand. 小熊一步一步爬上滑梯，小手扶好。',
      ),
    ).toBeNull();
  });

  it('只出现球、没有拍/弹的动作：不命中', () => {
    expect(
      hasThreeMotionCue(
        'A cheerful cartoon bear walks into a sunny park, waving at a tall colorful slide and a round red ball. 小熊来到公园，看到高高的滑梯和圆圆的皮球。',
      ),
    ).toBeNull();
  });

  it('分镜推导走的也是同一套判据（视觉描述英文时不再降级成 2D）', () => {
    const r = derive(
      'The bear sits and slides down quickly, wind lines and sparkles around the slide.',
      { narration: '小熊坐好，嗖的一下滑下来。' },
    );
    expect(r?.verb).toBe('slide');
    expect(r?.action3d?.motion).toBe('slide');
  });
});

/**
 * 真实分镜回归：《小熊玩滑梯》课是线上第一份暴露"大头像 + 小图标"的样本，
 * 分镜原样存在 fixtures/slide-storyboard.json（从 agent 工具调用日志原样抠出，
 * 没有手工修饰）。它的关键在于第 2 幕完全没写 interaction——LLM 只写了
 * "扶栏杆、一步一步爬楼梯"的文字。若判定只能吃结构化字段，这一幕就必然掉回
 * 关系图卡片，而这正是用户看到的"小图标"。
 *
 * 所以这组用例锁的是路由决策本身，不是像素：
 *   第 2 幕的文字 → 必须自己长出 puppet.motion = 'climb'
 *   第 3、4 幕的显式字段 → 保持原来的 3D 动作，不被新加的 2D 判据抢走
 */
describe('真实分镜（小熊玩滑梯）的路由决策', () => {
  const storyboard = JSON.parse(
    readFileSync(join(__dirname, '../fixtures/slide-storyboard.json'), 'utf8'),
  ) as {
    scenes: Array<{
      title: string;
      visualDescription: string;
      narration: string;
      onScreenText: string;
      interaction?: unknown;
    }>;
  };

  const route = (index: number) => {
    const scene = storyboard.scenes[index];
    // 与服务端 enrichPayloadWithStoryboard 里的推导顺序保持一致
    return (
      normalizeSceneInteraction(scene.interaction) ||
      deriveInteractionFromText({
        visualDescription: scene.visualDescription,
        narration: scene.narration,
        onScreenText: scene.onScreenText,
        mentions: findAnimalMentions(
          `${scene.visualDescription} ${scene.narration} ${scene.title}`,
        ),
        propIds: ['slide', 'ball'],
      })
    );
  };

  it('第 2 幕没写 interaction，但文字是"一步一步爬楼梯"→ 推出 puppet climb', () => {
    expect(storyboard.scenes[1].interaction).toBeUndefined();
    const r = route(1);
    expect(r?.puppet?.motion).toBe('climb');
    expect(r?.verb).toBe('climb');
    expect(r?.actors[0]?.label).toBe('小熊');
  });

  it('第 3、4 幕显式写的 slide / dribble 不被 2D 判据抢走', () => {
    expect(route(2)?.action3d?.motion).toBe('slide');
    expect(route(2)?.puppet).toBeUndefined();
    expect(route(3)?.action3d?.motion).toBe('dribble');
    expect(route(3)?.puppet).toBeUndefined();
  });

  it('第 5 幕是回顾（列举三个动作），不得被推成任何一个单人动作', () => {
    // 曾经这里只断言"没有 puppet"——太弱：它实际被"拍皮球"推成了 3D 拍球，
    // 回顾画面演成了单拍球动作。必须断言整份 interaction 为空。
    expect(route(4)).toBeNull();
  });
});

/**
 * 生成端能力表（P3 反向闭环）。
 *
 * 这一组钉的是"prompt 教了 LLM 什么，后端就必须接得住什么"。
 * 之前 prompt 的 verb 白名单只有七个旧动词，climb/walk 只能靠正则从旁白里捞，
 * 于是 LLM 永远学不会主动声明"这一幕在爬"。
 */
describe('LLM 直接声明单人动作（不再只靠正则兜底）', () => {
  const climbScene = {
    verb: 'climb',
    actors: [{ id: 'bear', label: '小熊', role: 'helper' }],
    propId: 'slide',
  };

  it('verb=climb 能通过白名单校验（不再被当成未知动词整份丢弃）', () => {
    const r = normalizeSceneInteraction(climbScene);
    expect(r).not.toBeNull();
    expect(r?.verb).toBe('climb');
    expect(r?.propId).toBe('slide');
  });

  it('verb=walk 同样通过校验', () => {
    const r = normalizeSceneInteraction({
      verb: 'walk',
      actors: [{ id: 'rabbit', label: '小兔', role: 'helper' }],
    });
    expect(r?.verb).toBe('walk');
  });

  it('LLM 声明了 climb 就不该再带 puppet：verb 本身就是动作', () => {
    // 若模型自作主张塞了 puppet，也要被白名单校验拦住（motion 合法才留）。
    const clean = normalizeSceneInteraction(climbScene);
    expect(clean?.puppet).toBeUndefined();
    // 带合法 puppet 的仍保留（兼容老模型输出）
    const withPuppet = normalizeSceneInteraction({
      ...climbScene,
      puppet: { motion: 'climb', actorId: 'bear', steps: 4 },
    });
    expect(withPuppet?.puppet?.motion).toBe('climb');
    expect(withPuppet?.puppet?.steps).toBe(4);
  });

  it('hasAnyMotionCue 同时覆盖 3D 与 2D 线索，供降级告警判断', () => {
    expect(hasAnyMotionCue('小熊从滑梯上滑下来')).toBe('slide');
    expect(hasAnyMotionCue('小熊一步一步爬上去')).toBe('climb');
    expect(hasAnyMotionCue('小熊走过来看皮球')).toBe('walk');
    expect(hasAnyMotionCue('小熊安静地坐着')).toBeNull();
  });
});


/**
 * 演出契约（performance）：一幕多动作。
 *
 * 这组测试钉住的是"读契约"的边界，不是画面：模型写的顺序必须被保留、
 * 演员表必须能继承、演不了的动作必须被明确丢掉（而不是静默消失）。
 */
describe('normalizeScenePerformance', () => {
  const cast = [{ id: 'bear', label: '小熊', role: 'helper' }];

  it('读取有序动作表，并让后续动作继承 performance.actors', () => {
    const perf = normalizeScenePerformance({
      actors: cast,
      actions: [{ verb: 'walk' }, { verb: 'point', propId: 'slide' }, { verb: 'speak', speech: '看，这是滑梯' }],
    });
    expect(perf?.actions.map((a) => a.verb)).toEqual(['walk', 'point', 'speak']);
    // 继承到位：每个动作都带上了演员，渲染层不用再按 index 找
    expect(perf?.actions.every((a) => a.actors[0]?.id === 'bear')).toBe(true);
    expect(perf?.actions[1].propId).toBe('slide');
    expect(perf?.actions[2].speech).toBe('看，这是滑梯');
  });

  it('裸数组也收（模型偷懒时的常见形态）', () => {
    const perf = normalizeScenePerformance([
      { verb: 'walk', actors: cast },
      { verb: 'cheer', actors: cast },
    ]);
    expect(perf?.actions).toHaveLength(2);
  });

  it('动作不合法就丢掉那一个，其余保留', () => {
    const perf = normalizeScenePerformance({
      actors: cast,
      actions: [{ verb: 'walk' }, { verb: 'jump' }, { verb: 'point' }],
    });
    expect(perf?.actions.map((a) => a.verb)).toEqual(['walk', 'point']);
  });

  it('全部不合法 / 空表都返回 null，让上层回落而不是演半截', () => {
    expect(normalizeScenePerformance({ actors: cast, actions: [{ verb: 'jump' }] })).toBeNull();
    expect(normalizeScenePerformance({ actors: cast, actions: [] })).toBeNull();
    expect(normalizeScenePerformance(null)).toBeNull();
  });

  it('相邻重复动作去重：模型写两次 walk 只会让角色原地卡住', () => {
    const perf = normalizeScenePerformance({
      actors: cast,
      actions: [{ verb: 'walk' }, { verb: 'walk' }],
    });
    expect(perf?.actions).toHaveLength(1);
  });

  it('最多保留 3 个动作（再多就该拆幕，而不是挤在一个镜头里）', () => {
    const perf = normalizeScenePerformance({
      actors: cast,
      actions: [{ verb: 'walk' }, { verb: 'point' }, { verb: 'speak' }, { verb: 'cheer' }],
    });
    expect(perf?.actions).toHaveLength(3);
  });
});

describe('composePerformance', () => {
  const cast = [{ id: 'bear', label: '小熊', role: 'helper' }];
  const perf = (verbs: string[], extra: Array<Record<string, unknown>> = []) => ({
    actions: verbs.map((verb, i) => ({
      verb,
      actors: cast,
      ...(extra[i] || {}),
    })),
  }) as any;

  it('地面动作按顺序串起来，主动作是第一个', () => {
    const composed = composePerformance(perf(['walk', 'point', 'speak']));
    expect(composed.primary.verb).toBe('walk');
    expect(composed.motions).toEqual(['walk', 'point', 'speak']);
    expect(composed.dropped).toEqual([]);
  });

  it('单人 hold 可串演：手持道具幕才不会掉进 ActionStage 分支', () => {
    const composed = composePerformance(perf(['hold', 'speak'], [{ propId: '洒水壶' }]));
    expect(composed.primary.verb).toBe('hold');
    expect(composed.primary.propId).toBe('洒水壶');
    expect(composed.motions).toEqual(['hold', 'speak']);
    expect(composed.dropped).toEqual([]);
  });

  it('有三维动作时以它为主：先走两步不是这一幕要演的东西', () => {
    const composed = composePerformance(perf(['walk', 'slide']));
    expect(composed.primary.verb).toBe('slide');
    expect(composed.motions).toEqual([]);
    expect(composed.dropped).toEqual(['walk']);
  });

  it('双人动作必须当主动作（单角色骨架演不了），其余丢掉并记录', () => {
    const composed = composePerformance(perf(['walk', 'handover']));
    expect(composed.primary.verb).toBe('handover');
    expect(composed.motions).toEqual([]);
    expect(composed.dropped).toEqual(['walk']);
  });

  it('攀爬是终态：它之后的动作被丢弃，但攀爬本身要留着', () => {
    const composed = composePerformance(perf(['climb', 'point']));
    expect(composed.motions).toEqual(['climb']);
    expect(composed.primary.verb).toBe('climb');
    expect(composed.dropped).toEqual(['point']);

    const walkThenClimb = composePerformance(perf(['walk', 'climb']));
    expect(walkThenClimb.motions).toEqual(['walk', 'climb']);
  });

  /**
   * sit 也是终态：坐下后接 speak/hold 时，后续姿态若继续按站姿根节点平移，
   * 画面会是"坐着的人站直又陷进地面"。台词由装配层从 performance 单独取。
   */
  it('坐下是终态：之后的地面动作不再串演', () => {
    const composed = composePerformance(perf(['sit', 'speak']));
    expect(composed.primary.verb).toBe('sit');
    expect(composed.motions).toEqual(['sit']);
    expect(composed.dropped).toEqual(['speak']);

    const holdThenSit = composePerformance(perf(['hold', 'sit'], [{ propId: '积木' }]));
    expect(holdThenSit.motions).toEqual(['hold', 'sit']);
  });
});

/**
 * 三维动作的道具引用：propId 要么指向本幕 props[]，要么是布景 mesh 名。
 * 只有"写成另一个 mesh"才冲突；认不出的名字交给注册表按动词取 mesh。
 * 早期把任何非 mesh 名字都当违约并作废整份 interaction，任务 95 因此
 * 整幕演员消失。
 */
describe('三维动作道具引用（命名空间而非词表）', () => {
  const cast = [{ id: 'bear', label: '小熊', role: 'helper' }];

  it('冲突只发生在 mesh 之间：slide↔ball 冲突，场景道具名与未知名都不冲突', () => {
    expect(action3dPropViolation('dribble', 'slide')).toBe(true);
    expect(action3dPropViolation('slide', 'ball')).toBe(true);
    expect(action3dPropViolation('dribble', 'ball')).toBe(false);
    expect(action3dPropViolation('dribble', '皮球')).toBe(false);
    expect(action3dPropViolation('dribble', '苹果')).toBe(false);
    expect(action3dPropViolation('hold', 'slide')).toBe(false);
  });

  it('不因 propId 写法作废 interaction：演员与动作都保留', () => {
    const meshConflict = normalizeSceneInteraction({ verb: 'dribble', actors: cast, propId: 'slide' });
    expect(meshConflict?.verb).toBe('dribble');
    expect(meshConflict?.actors).toHaveLength(1);
    expect(meshConflict?.propId).toBe('slide');
    expect(normalizeSceneInteraction({ verb: 'slide', actors: cast, propId: 'slide' })?.verb).toBe('slide');
    expect(normalizeSceneInteraction({ verb: 'dribble', actors: cast, propId: 'BALL' })?.propId).toBe('ball');
  });

  it('非三维动作不受影响：二维道具照常引用', () => {
    expect(normalizeSceneInteraction({ verb: 'hold', actors: cast, propId: 'apple' })?.propId).toBe('apple');
  });

  it('演出序列不再丢动作：道具问题只出现在回喂里', () => {
    const perf = normalizeScenePerformance({
      actors: cast,
      actions: [{ verb: 'slide', propId: 'apple' }, { verb: 'cheer' }],
    });
    expect(perf?.actions.map((a) => a.verb)).toEqual(['slide', 'cheer']);
  });

  it('回喂按本幕声明解析：已声明道具放行；mesh 冲突与未声明引用都被列出', () => {
    const declared = [{ name: '皮球' }];
    expect(
      action3dPropViolations({
        props: declared,
        performance: { actions: [{ verb: 'dribble', propId: '皮球' }, { verb: 'cheer' }] },
      }),
    ).toEqual([]);
    expect(
      action3dPropViolations({
        props: declared,
        performance: { actions: [{ verb: 'slide', propId: '苹果' }, { verb: 'hold', propId: '苹果' }] },
        interaction: { verb: 'dribble', propId: 'slide' },
      }),
    ).toEqual(['slide:苹果', 'dribble:slide']);
    expect(action3dPropViolations({ performance: [{ verb: 'slide' }] })).toEqual([]);
    expect(action3dPropViolations(null)).toEqual([]);
  });
});

/**
 * 一幕多动作的可播放规则：提示词与渲染装配必须是同一份规则。
 * 旧提示词写"slide 放最后即可"，渲染端 composePerformance 却把 slide 前的 walk 整个丢掉。
 */
describe('演出组合规则（提示词与渲染同源）', () => {
  it('独占动词 = 三维动作 + 没有二维原语的双人动词；终态动词 = climb / sit', () => {
    expect([...SOLO_VERBS].sort()).toEqual(['dribble', 'handover', 'lift-together', 'slide']);
    expect(TERMINAL_VERBS).toEqual(['climb', 'sit']);
  });

  it('独占动词与其它动作同幕时，其它动作会被丢弃（生成期可见）', () => {
    const cast = [{ id: 'bear', label: '小熊', role: 'helper' }];
    expect(droppedPerformanceVerbs({ actors: cast, actions: [{ verb: 'walk' }, { verb: 'slide' }] })).toEqual([
      'walk',
    ]);
    expect(droppedPerformanceVerbs({ actors: cast, actions: [{ verb: 'climb' }, { verb: 'cheer' }] })).toEqual([
      'cheer',
    ]);
    expect(droppedPerformanceVerbs({ actors: cast, actions: [{ verb: 'walk' }, { verb: 'point' }] })).toEqual([]);
    expect(droppedPerformanceVerbs(undefined)).toEqual([]);
  });

  it('每个独占动词单独成幕时不丢任何动作', () => {
    const cast = [
      { id: 'bear', label: '小熊', role: 'giver' },
      { id: 'rabbit', label: '小兔', role: 'receiver' },
    ];
    for (const verb of SOLO_VERBS) {
      expect(droppedPerformanceVerbs({ actors: cast, actions: [{ verb }] })).toEqual([]);
    }
  });
});

/**
 * 演员群像：count 是"同一形象画几个"的契约声明，只在群像动词下成立，
 * 并且必须配旁白原句 quote。写坏时静默降回单演员，不能把幕丢掉。
 */
describe('演员群像 count/quote 归一化', () => {
  const performanceWith = (actor: Record<string, unknown>, verb = 'walk') => ({
    actors: [{ id: 'rabbit', label: '小兔', role: 'helper', ...actor }],
    actions: [{ verb }],
  });

  it('群像动词 + 合法 count/quote 保留在演员上', () => {
    const p = normalizeScenePerformance(performanceWith({ count: 3, quote: '三只小兔' }));
    expect(p?.actions[0].actors[0]).toMatchObject({ id: 'rabbit', count: 3, quote: '三只小兔' });
  });

  it('非群像动词（handover）丢弃 count，不把递东西变成人群', () => {
    const p = normalizeScenePerformance(
      performanceWith({ count: 3, quote: '三只小兔' }, 'handover'),
    );
    expect(p?.actions[0].actors[0].count).toBeUndefined();
    expect(p?.actions[0].actors[0].quote).toBeUndefined();
  });

  it('缺 quote、越界、非整数都降回单演员', () => {
    for (const bad of [{ count: 3 }, { count: 5, quote: '五只小兔' }, { count: 2.5, quote: '两只小兔' }]) {
      const p = normalizeScenePerformance(performanceWith(bad));
      expect(p?.actions[0].actors[0].count).toBeUndefined();
    }
  });

  it('一幕最多一个群像主体：第二个声明降为单演员', () => {
    const p = normalizeScenePerformance({
      actors: [
        { id: 'rabbit', label: '小兔', role: 'helper', count: 3, quote: '三只小兔' },
        { id: 'bear', label: '小熊', role: 'helper', count: 2, quote: '两只小熊' },
      ],
      actions: [{ verb: 'walk' }],
    });
    expect(p?.actions[0].actors[0].count).toBe(3);
    expect(p?.actions[0].actors[1].count).toBeUndefined();
  });

  it('actorInstanceCount 只认 2..4 的整数，其余按 1', () => {
    expect(actorInstanceCount({ count: 4 })).toBe(4);
    expect(actorInstanceCount({ count: 1 })).toBe(1);
    expect(actorInstanceCount({ count: 5 })).toBe(1);
    expect(actorInstanceCount({ count: 2.5 })).toBe(1);
    expect(actorInstanceCount(undefined)).toBe(1);
    expect(ENSEMBLE_VERBS.every((verb) => isEnsembleVerb(verb))).toBe(true);
    expect(isEnsembleVerb('handover')).toBe(false);
  });
});

const MAGNET_ACTION = {
  motion: 'attract',
  actorId: 'magnet',
  propId: 'magnet',
};

const MAGNET_ACTORS = [{ id: 'magnet', label: '磁铁', role: 'helper' }];

describe('三维独占动词的契约', () => {
  it('只列默认引擎三维舞台不认识的动作', () => {
    expect(ACTION3D_ONLY_VERBS).toEqual(['grow', 'attract']);
    expect(STAGE_3D_MOTIONS).toEqual(['slide', 'dribble']);
  });

  it('接受带 action3d 的三维独占动词', () => {
    const action = normalizeSceneInteraction({
      verb: 'attract',
      actors: MAGNET_ACTORS,
      action3d: MAGNET_ACTION,
    });

    expect(action).toMatchObject({
      verb: 'attract',
      action3d: { motion: 'attract', actorId: 'magnet' },
    });
  });

  it('拒绝没有 action3d 的三维独占动词', () => {
    expect(normalizeSceneInteraction({ verb: 'attract', actors: MAGNET_ACTORS })).toBeNull();
    expect(normalizeSceneInteraction({ verb: 'grow', actors: MAGNET_ACTORS })).toBeNull();
  });

  it('仍然拒绝白名单外的动词', () => {
    expect(
      normalizeSceneInteraction({ verb: 'hug', actors: MAGNET_ACTORS, action3d: MAGNET_ACTION }),
    ).toBeNull();
  });

  it('三维独占动作不会被当成会被丢弃的动作', () => {
    const performance = {
      actors: MAGNET_ACTORS,
      actions: [{ verb: 'attract', action3d: MAGNET_ACTION }],
    };

    expect(droppedPerformanceVerbs(performance)).toEqual([]);
    const composed = composePerformance(normalizeScenePerformance(performance)!);
    expect(composed.primary.verb).toBe('attract');
    expect(composed.motions).toEqual([]);
  });

  it('三维独占动作同幕的其它动作照常报告为被丢弃', () => {
    const performance = {
      actors: MAGNET_ACTORS,
      actions: [{ verb: 'point', propId: 'magnet' }, { verb: 'attract', action3d: MAGNET_ACTION }],
    };

    expect(droppedPerformanceVerbs(performance)).toEqual(['point']);
  });
});

describe('declaredAction3D', () => {
  it('优先读 performance 动作上的声明', () => {
    const scene = {
      interaction: { verb: 'slide', action3d: { motion: 'slide', actorId: 'bear' } },
      performance: {
        actors: MAGNET_ACTORS,
        actions: [
          { verb: 'point', propId: 'magnet' },
          { verb: 'attract', action3d: MAGNET_ACTION },
        ],
      },
    };

    const declared = declaredAction3D(scene);

    expect(declared?.action.verb).toBe('attract');
    expect(declared?.action3d).toMatchObject({ motion: 'attract', actorId: 'magnet' });
  });

  it('performance 没有声明时退回 interaction', () => {
    const declared = declaredAction3D({
      performance: { actions: [{ verb: 'point', propId: 'magnet' }] },
      interaction: { verb: 'slide', action3d: { motion: 'slide', actorId: 'bear' } },
    });

    expect(declared?.action3d).toMatchObject({ motion: 'slide', actorId: 'bear' });
  });

  it('接受裸数组形态的 performance', () => {
    const declared = declaredAction3D({ performance: [{ verb: 'attract', action3d: MAGNET_ACTION }] });

    expect(declared?.action3d.motion).toBe('attract');
  });

  it('返回原文：声明了但字段不合法时不能静默变成"没声明"', () => {
    const declared = declaredAction3D({
      interaction: { action3d: { motion: 'jump', actorId: 'bear' } },
    });

    expect(declared?.action3d).toEqual({ motion: 'jump', actorId: 'bear' });
  });

  it('没有声明时返回 null', () => {
    expect(declaredAction3D({ interaction: { verb: 'point' } })).toBeNull();
    expect(declaredAction3D({ performance: { actions: [{ verb: 'point' }] } })).toBeNull();
    expect(declaredAction3D({ interaction: { action3d: 'slide' } })).toBeNull();
    expect(declaredAction3D(null)).toBeNull();
  });
});

describe('isDefaultEnginePlayable', () => {
  const action = (raw: Record<string, unknown>) => normalizeSceneInteraction(raw)!;

  it('三维独占动作在默认引擎里演不出来', () => {
    expect(
      isDefaultEnginePlayable(action({ verb: 'attract', actors: MAGNET_ACTORS, action3d: MAGNET_ACTION })),
    ).toBe(false);
    expect(
      isDefaultEnginePlayable(
        action({
          verb: 'grow',
          actors: [{ id: 'plant', label: '植物', role: 'helper' }],
          action3d: { motion: 'grow', actorId: 'plant', propId: 'pot' },
        }),
      ),
    ).toBe(false);
  });

  it('默认引擎三维舞台认识的动作照常可演', () => {
    expect(
      isDefaultEnginePlayable(
        action({
          verb: 'slide',
          actors: [{ id: 'bear', label: '小熊', role: 'helper' }],
          action3d: { motion: 'slide', actorId: 'bear', propId: 'slide' },
        }),
      ),
    ).toBe(true);
    expect(
      isDefaultEnginePlayable(action({ verb: 'slide', actors: [{ id: 'bear', label: '小熊', role: 'helper' }] })),
    ).toBe(true);
  });

  it('二维动词或双人动词兜得住不认识的三维动作', () => {
    expect(
      isDefaultEnginePlayable(
        action({
          verb: 'hold',
          propId: 'pot',
          actors: [{ id: 'bear', label: '小熊', role: 'helper' }],
          action3d: { motion: 'grow', actorId: 'plant' },
        }),
      ),
    ).toBe(true);
    expect(
      isDefaultEnginePlayable(
        action({
          verb: 'handover',
          propId: 'magnet',
          actors: [
            { id: 'bear', label: '小熊', role: 'giver' },
            { id: 'rabbit', label: '小兔', role: 'receiver' },
          ],
          action3d: { motion: 'attract', actorId: 'magnet' },
        }),
      ),
    ).toBe(true);
  });
});

describe('三维动作道具回喂（以 action3d.motion 为准）', () => {
  it('按 action3d.motion 判定，并报告三维独占动作的悬空引用', () => {
    const scene = {
      props: [{ name: '花盆' }],
      performance: {
        actors: MAGNET_ACTORS,
        actions: [{ verb: 'attract', action3d: { ...MAGNET_ACTION, propId: '苹果' } }],
      },
    };

    expect(action3dPropViolations(scene)).toEqual(['attract:苹果']);
  });

  it('动作写了另一个布景 mesh 仍算冲突', () => {
    const scene = {
      performance: {
        actors: MAGNET_ACTORS,
        actions: [{ verb: 'attract', propId: 'ball', action3d: MAGNET_ACTION }],
      },
    };

    expect(action3dPropViolations(scene)).toEqual(['attract:ball']);
  });

  it('引用本幕声明的道具或自己的 mesh 不算问题', () => {
    const scene = {
      props: [{ name: '铁钉' }],
      performance: {
        actors: MAGNET_ACTORS,
        actions: [
          { verb: 'attract', propId: '铁钉', action3d: MAGNET_ACTION },
          { verb: 'point', propId: 'magnet' },
        ],
      },
    };

    expect(action3dPropViolations(scene)).toEqual([]);
  });
});
