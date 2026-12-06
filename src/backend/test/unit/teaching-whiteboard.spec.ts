import {
  ANIMATION_TEMPLATES,
  KNOWN_TEMPLATE_IDS,
  suggestTemplateByDomain,
} from '../../src/animations/animation-templates';
import { assertTopicSpecificScienceFacts } from '../../src/modules/learning/science-fact-guards';
import { deriveWatchSceneDocument } from '../../src/modules/learning/lesson-scene';
import {
  MATH_WHITEBOARD_TEMPLATE_ID,
  SCIENCE_CONCEPT_TEMPLATE_ID,
  SCIENCE_WHITEBOARD_TEMPLATE_ID,
  buildTeachingWhiteboardParams,
  ensureTeachingWhiteboards,
  inferMathWhiteboardKind,
  inferScienceWhiteboardKind,
} from '../../src/modules/learning/teaching-whiteboard';

function pack(domain: 'math' | 'science', topic: string): any {
  const scenes = Array.from({ length: 4 }, (_, index) => ({
    id: `scene-${index + 1}`,
    title: `第${index + 1}幕`,
    narration: `这是${topic}的第${index + 1}段讲解。`,
    visualDescription: `${topic} teaching scene ${index + 1}`,
    onScreenText: `第${index + 1}幕`,
    durationSec: 8,
    animationTemplate: {
      id: domain === 'math' ? 'math.counting-objects' : 'science.plant-growth',
      params: {},
    },
    visual: {
      templateId: domain === 'math' ? 'math.counting-objects' : 'science.plant-growth',
      templateParams: {},
      background: { type: 'day' },
    },
  }));
  return {
    topic,
    title: topic,
    domain,
    visualStory: { scenes },
    videoLesson: {
      shots: scenes.map((scene) => ({ ...scene, shot: scene.title })),
      durationSec: 32,
    },
    watchScene: {
      version: 1,
      stepType: 'watch',
      mode: 'playback',
      scenes: scenes.map((scene) => ({ ...scene })),
    },
  };
}

describe('teaching whiteboards', () => {
  it('registers both procedural templates for validation and prompting', () => {
    expect(KNOWN_TEMPLATE_IDS.has(MATH_WHITEBOARD_TEMPLATE_ID)).toBe(true);
    expect(KNOWN_TEMPLATE_IDS.has(SCIENCE_WHITEBOARD_TEMPLATE_ID)).toBe(true);
    expect(
      ANIMATION_TEMPLATES.find((template) => template.id === MATH_WHITEBOARD_TEMPLATE_ID)?.params,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'operation', required: false }),
      ]),
    );
    expect(suggestTemplateByDomain('math', '学习5以内的加法')).toBe(MATH_WHITEBOARD_TEMPLATE_ID);
    expect(suggestTemplateByDomain('science', '磁铁为什么能吸住铁钉')).toBe(
      SCIENCE_WHITEBOARD_TEMPLATE_ID,
    );
    expect(suggestTemplateByDomain('science', '糖在水里溶解')).toBe(
      SCIENCE_WHITEBOARD_TEMPLATE_ID,
    );
  });

  it('replaces one math explanation scene and aligns all three scene layers', () => {
    const source = pack('math', '5以内的加法');
    const result = ensureTeachingWhiteboards(source);
    const scene = result.visualStory.scenes[1];
    const shot = result.videoLesson.shots[1];
    const watch = result.watchScene.scenes[1];

    expect(result.visualStory.scenes).toHaveLength(4);
    expect(result.videoLesson.shots).toHaveLength(4);
    expect(result.watchScene.scenes).toHaveLength(4);
    expect(scene.id).toBe(MATH_WHITEBOARD_TEMPLATE_ID);
    expect(scene.sceneRole).toBe('math-whiteboard-explain');
    expect(scene.animationTemplate).toEqual({
      id: MATH_WHITEBOARD_TEMPLATE_ID,
      params: expect.objectContaining({
        domain: 'math',
        kind: 'arithmetic',
        left: 5,
        right: 3,
        steps: expect.any(Array),
      }),
    });
    expect(scene.narration).toContain('5加3等于8');
    expect(scene.visual.templateId).toBe(MATH_WHITEBOARD_TEMPLATE_ID);
    expect(scene.visual.templateParams).toEqual(scene.animationTemplate.params);
    expect(shot.animationTemplate).toEqual(scene.animationTemplate);
    expect(shot.narration).toBe(scene.narration);
    expect(shot.durationSec).toBe(18);
    expect(watch.visual.templateId).toBe(MATH_WHITEBOARD_TEMPLATE_ID);
    expect(watch.visual.templateParams).toEqual(scene.animationTemplate.params);
    expect(watch.narration).toBe(scene.narration);
    expect(result.videoLesson.durationSec).toBe(42);
    expect(scene.animationTemplate.params.sourceImage).toBeUndefined();
  });

  it('builds subtraction params, steps and narration without reversing the operands', () => {
    const source = pack('math', '5减3等于几');
    const result = ensureTeachingWhiteboards(source);
    const scene = result.visualStory.scenes[1];

    expect(scene.animationTemplate.params).toMatchObject({
      kind: 'arithmetic',
      left: 5,
      right: 3,
      operation: 'subtraction',
      steps: ['摆出左边的数量', '摆出要拿走的数量', '划掉拿走的学具', '读一读减法算式'],
    });
    expect(scene.narration).toContain('拿走3个');
    expect(scene.narration).toContain('5减3等于2');
    expect(scene.narration).not.toContain('5加3');
    expect(result.videoLesson.shots[1].animationTemplate.params.operation).toBe('subtraction');
    expect(result.watchScene.scenes[1].visual.templateParams.operation).toBe('subtraction');
  });

  it('keeps the result idempotent and does not mutate the source pack', () => {
    const source = pack('science', '磁铁能吸住铁钉');
    const snapshot = JSON.parse(JSON.stringify(source));
    const once = ensureTeachingWhiteboards(source);
    const twice = ensureTeachingWhiteboards(once);

    expect(source).toEqual(snapshot);
    expect(twice).toEqual(once);
    expect(
      twice.visualStory.scenes.filter(
        (scene: any) => scene.animationTemplate?.id === SCIENCE_WHITEBOARD_TEMPLATE_ID,
      ),
    ).toHaveLength(1);
    expect(once.visualStory.scenes[1].animationTemplate.params.kind).toBe('magnet');
    expect(once.visualStory.scenes[1].narration).toContain('铁钉会被磁铁吸住');
    expect(once.visualStory.scenes[1].narration).not.toContain('蒸发');
    expect(once.visualStory.scenes[0].narration).toContain('磁铁的两端');
    expect(once.visualStory.scenes[0].narration).not.toContain('第1段讲解');
    expect(once.visualStory.scenes[3].narration).toContain('磁极附近最强');
    expect(() =>
      assertTopicSpecificScienceFacts(
        { scenes: once.visualStory.scenes },
        '磁铁能吸住铁钉',
      ),
    ).not.toThrow();
  });

  it('infers topic-specific math and science recipes', () => {
    expect(inferMathWhiteboardKind('认识圆形、三角形和正方形')).toBe('shapes');
    expect(inferMathWhiteboardKind('从1数到5')).toBe('number-line');
    expect(inferMathWhiteboardKind('3加2等于几')).toBe('arithmetic');
    expect(inferMathWhiteboardKind('认识圆形：3加2等于几')).toBe('arithmetic');
    expect(inferMathWhiteboardKind('比较4和6的大小')).toBe('comparison');
    expect(inferMathWhiteboardKind('数一数苹果')).toBe('counting');

    expect(inferScienceWhiteboardKind('水蒸气凝结成云')).toBe('water-cycle');
    expect(inferScienceWhiteboardKind('种子发芽到开花')).toBe('plant-growth');
    expect(inferScienceWhiteboardKind('地球自转与昼夜')).toBe('day-night');
    expect(inferScienceWhiteboardKind('春夏秋冬的变化')).toBe('seasons');
    expect(inferScienceWhiteboardKind('阳光经过水珠形成彩虹')).toBe('rainbow');
    expect(inferScienceWhiteboardKind('冰融化成水')).toBe('states');
    expect(inferScienceWhiteboardKind('声音是怎样传播的')).toBe('process');
  });

  it('clamps unsafe numeric parameters and supplies deterministic steps', () => {
    const math = buildTeachingWhiteboardParams('math', '数一数99个苹果', '数苹果');
    const line = buildTeachingWhiteboardParams('math', '从20到99', '数轴');
    const arithmetic = buildTeachingWhiteboardParams('math', '8加9', '加法');
    const science = buildTeachingWhiteboardParams('science', '糖在水里溶解', '溶解');

    expect(math).toMatchObject({ kind: 'counting', count: 10, steps: expect.any(Array) });
    expect(line).toMatchObject({ kind: 'number-line', start: 10, end: 10 });
    expect(arithmetic).toMatchObject({ kind: 'arithmetic', left: 5, right: 5 });
    expect(science).toMatchObject({ kind: 'process', steps: expect.any(Array) });
    expect(science.narration).toBeUndefined();
  });

  it('keeps subtraction non-negative when the subtrahend exceeds the minuend', () => {
    const params = buildTeachingWhiteboardParams('math', '3减5等于几', '3减5等于几');

    expect(params).toMatchObject({
      kind: 'arithmetic',
      operation: 'subtraction',
      subject: '3减3',
      left: 3,
      right: 3,
    });
    expect(params.left - params.right).toBe(0);
  });

  it.each([
    { domain: 'math' as const, topic: '5减3等于几', templateId: MATH_WHITEBOARD_TEMPLATE_ID },
    {
      domain: 'science' as const,
      topic: '磁铁能吸住铁钉',
      templateId: SCIENCE_WHITEBOARD_TEMPLATE_ID,
    },
  ])('collapses duplicate $domain whiteboards without losing structured metadata', (fixture) => {
    const source = pack(fixture.domain, fixture.topic);
    const structure = {
      performance: { actors: [{ id: 'helper', label: '小助手' }], actions: [{ verb: 'speak' }] },
      interaction: { type: 'point' },
      props: [{ name: '苹果', place: 'hand' }],
      figure: { character: 'rabbit' },
      sceneGraph: { nodes: [{ id: 'rabbit' }] },
      beats: [{ sentenceIndex: 0, span: 1, reveal: ['rabbit'] }],
    };
    [source.visualStory.scenes[1], source.videoLesson.shots[1]].forEach((scene: any) => {
      scene.animationTemplate = { id: fixture.templateId, params: {} };
      scene.visual.templateId = fixture.templateId;
      scene.visual.templateParams = {};
      scene.sceneRole = `${fixture.domain}-whiteboard`;
    });
    [source.visualStory.scenes[2], source.videoLesson.shots[2]].forEach((scene: any) => {
      Object.assign(scene, structure);
      scene.animationTemplate = { id: fixture.templateId, params: {} };
      scene.visual.templateId = fixture.templateId;
      scene.visual.templateParams = {};
      scene.sceneRole = `${fixture.domain}-whiteboard`;
    });
    source.watchScene.scenes[2].animationTemplate = { id: fixture.templateId, params: {} };
    const snapshot = JSON.parse(JSON.stringify(source));

    const result = ensureTeachingWhiteboards(source);
    const isWhiteboard = (scene: any) =>
      scene?.animationTemplate?.id === fixture.templateId ||
      scene?.animationTemplate === fixture.templateId ||
      scene?.visual?.templateId === fixture.templateId;

    expect(result.visualStory.scenes.filter(isWhiteboard)).toHaveLength(1);
    expect(result.videoLesson.shots.filter(isWhiteboard)).toHaveLength(1);
    expect(result.watchScene.scenes.filter(isWhiteboard)).toHaveLength(1);
    expect(result.visualStory.scenes[1].animationTemplate.params.kind).toBe(
      fixture.domain === 'math' ? 'arithmetic' : 'magnet',
    );
    for (const duplicate of [
      result.visualStory.scenes[2],
      result.videoLesson.shots[2],
      result.watchScene.scenes[2],
    ]) {
      expect(isWhiteboard(duplicate)).toBe(false);
      expect(duplicate.sceneRole).toBeUndefined();
      expect(duplicate.title).toBe(
        fixture.domain === 'math' ? `回顾一下：${fixture.topic}` : '实验：铁钉和木块',
      );
      expect(duplicate.narration).toContain(fixture.domain === 'math' ? '还剩2个' : '铁钉');
    }
    expect(result.visualStory.scenes[2].animationTemplate).toEqual(
      fixture.domain === 'math'
        ? {
            id: 'math.number-line',
            params: {
              startNum: 5,
              endNum: 2,
              highlightNum: 2,
              hopSequence: [5, 4, 3, 2],
              character: 'frog',
              equation: '5 - 3 = 2',
            },
          }
        : {
            id: SCIENCE_CONCEPT_TEMPLATE_ID,
            params: expect.objectContaining({ mode: 'materials', kind: 'magnet' }),
          },
    );
    // 方案 A：回顾卡改写了旁白（上面断言了"还剩2个"/"铁钉"），旧旁白上的小助手、苹果、
    // 画板、关系图、句级编排描述的是孩子听不到的内容，一并清掉（7ef167f 曾选择保留）
    for (const field of Object.keys(structure)) {
      expect(result.visualStory.scenes[2][field]).toBeUndefined();
      expect(result.videoLesson.shots[2][field]).toBeUndefined();
    }
    expect(source).toEqual(snapshot);
    expect(ensureTeachingWhiteboards(result)).toEqual(result);
  });

  it('aligns mismatched scene and shot arrays before replacing the explanation', () => {
    const source = pack('math', '数一数');
    source.videoLesson.shots = source.videoLesson.shots.slice(0, 2);
    const result = ensureTeachingWhiteboards(source);

    expect(result.visualStory.scenes).toHaveLength(4);
    expect(result.videoLesson.shots).toHaveLength(4);
    expect(result.watchScene.scenes).toHaveLength(4);
    expect(result.videoLesson.shots[1].animationTemplate.id).toBe(MATH_WHITEBOARD_TEMPLATE_ID);
  });

  it('does not replace unrelated science lessons or change non-target and empty packs', () => {
    const language = { ...pack('math', '故事'), domain: 'language' };
    const snail = pack('science', '蜗牛');
    const tiger = pack('science', '认识动物老虎');
    const empty = { domain: 'math', visualStory: { scenes: [] }, videoLesson: { shots: [] } };

    expect(ensureTeachingWhiteboards(language)).toBe(language);
    expect(ensureTeachingWhiteboards(snail)).toBe(snail);
    expect(ensureTeachingWhiteboards(tiger)).toBe(tiger);
    expect(ensureTeachingWhiteboards(empty)).toBe(empty);
  });

  it('keeps explicit action3d scenes intact for the blender planner', () => {
    const source = {
      topic: '植物生长',
      domain: 'science',
      visualStory: {
        scenes: [
          {
            id: 'scene-1',
            narration: '把种子种进花盆，浇浇水，看它发芽、长高。',
            interaction: {
              verb: 'grow',
              action3d: { motion: 'grow', actorId: 'plant', propId: 'pot' },
              actors: [{ id: 'plant', label: '植物' }],
              props: [{ id: 'pot', label: '花盆' }],
            },
          },
          {
            id: 'scene-2',
            narration: '种子发芽，长出叶子，最后开花。',
            animationTemplate: { id: 'science.plant-growth', params: {} },
          },
        ],
      },
    };

    const result = ensureTeachingWhiteboards(source);
    expect(result).toBe(source);
    expect(result.visualStory.scenes[0].interaction.action3d).toEqual({
      motion: 'grow',
      actorId: 'plant',
      propId: 'pot',
    });
  });

  it('keeps science support scenes on concept cards through watch derivation', () => {
    const source = pack('science', '磁铁为什么吸铁钉');
    const setTemplate = (entry: Record<string, any>, id: string) => {
      entry.animationTemplate = { id, params: {} };
      entry.animationParams = {};
      entry.visual = { ...entry.visual, templateId: id, templateParams: {} };
    };
    setTemplate(source.visualStory.scenes[0], 'language.whiteboard-story');
    source.visualStory.scenes[0].narration = '小兔子拿起一块磁铁，把铁钉吸了起来。';
    setTemplate(source.visualStory.scenes[1], SCIENCE_WHITEBOARD_TEMPLATE_ID);
    source.visualStory.scenes[1].animationTemplate.params = { kind: 'magnet' };
    source.visualStory.scenes[1].visual.templateParams = { kind: 'magnet' };
    setTemplate(source.visualStory.scenes[2], 'science.plant-growth');
    source.visualStory.scenes[2].narration = '种子发芽长出了叶子。';
    setTemplate(source.visualStory.scenes[3], SCIENCE_WHITEBOARD_TEMPLATE_ID);
    source.visualStory.scenes[3].animationTemplate.params = { kind: 'magnet' };
    source.visualStory.scenes[3].visual.templateParams = { kind: 'magnet' };
    source.visualStory.scenes.push({
      id: 'science-last',
      title: '回顾',
      narration: '磁铁能吸引铁制品',
      onScreenText: '磁铁能吸引铁制品',
      duration: 6,
      visual: { templateId: 'language.story-scene', templateParams: {}, background: { type: 'day' } },
      animationTemplate: { id: 'language.story-scene', params: {} },
    });
    source.videoLesson.shots = structuredClone(source.visualStory.scenes);
    delete source.watchScene;

    const result = ensureTeachingWhiteboards(source);
    expect(result.visualStory.scenes.map((scene: any) => scene.visual.templateId)).toEqual([
      SCIENCE_CONCEPT_TEMPLATE_ID,
      SCIENCE_WHITEBOARD_TEMPLATE_ID,
      SCIENCE_CONCEPT_TEMPLATE_ID,
      SCIENCE_CONCEPT_TEMPLATE_ID,
      SCIENCE_CONCEPT_TEMPLATE_ID,
    ]);
    expect(result.visualStory.scenes.map((scene: any) => scene.visual.templateParams.mode)).toEqual([
      'observe',
      undefined,
      'materials',
      'experiment',
      'summary',
    ]);
    expect(result.visualStory.scenes[0].narration).toContain('磁铁的两端');
    expect(result.visualStory.scenes[2].narration).toContain('木块却不会');
    expect(result.visualStory.scenes[3].narration).toContain('靠近磁极');
    expect(result.visualStory.scenes[4].narration).toContain('磁极附近最强');
    expect(result.visualStory.scenes.map((scene: any) => scene.narration).join('')).not.toMatch(
      /小兔子|种子发芽/,
    );
    expect(result.videoLesson.shots.map((shot: any) => shot.animationTemplate.id)).toEqual(
      result.visualStory.scenes.map((scene: any) => scene.visual.templateId),
    );

    const watch = deriveWatchSceneDocument(result, source.topic, 'science');
    expect(watch.scenes.map((scene: any) => scene.visual.templateId)).toEqual([
      SCIENCE_CONCEPT_TEMPLATE_ID,
      SCIENCE_WHITEBOARD_TEMPLATE_ID,
      SCIENCE_CONCEPT_TEMPLATE_ID,
      SCIENCE_CONCEPT_TEMPLATE_ID,
      SCIENCE_CONCEPT_TEMPLATE_ID,
    ]);
    expect(
      watch.scenes.filter((scene: any) => scene.visual.templateId === SCIENCE_WHITEBOARD_TEMPLATE_ID),
    ).toHaveLength(1);
  });

  it('separates magnet observation material comparison and distance experiments', () => {
    const source = pack('science', '磁铁为什么能吸住铁钉');
    source.visualStory.scenes.push(
      {
        id: 'distance',
        title: '拉开距离',
        narration: '把铁钉拉开。',
        onScreenText: '距离',
        durationSec: 12,
        visual: { templateId: 'science.plant-growth', templateParams: {} },
        animationTemplate: { id: 'science.plant-growth', params: {} },
      },
      {
        id: 'recap',
        title: '回顾',
        narration: '磁铁能吸引铁制品。',
        onScreenText: '回顾',
        durationSec: 12,
        visual: { templateId: 'language.story-scene', templateParams: {} },
        animationTemplate: { id: 'language.story-scene', params: {} },
      },
    );
    source.videoLesson.shots = structuredClone(source.visualStory.scenes);

    const result = ensureTeachingWhiteboards(source);
    expect(result.visualStory.scenes.map((scene: any) => scene.visual.templateParams.mode)).toEqual([
      'observe',
      undefined,
      'materials',
      'experiment',
      'experiment',
      'summary',
    ]);
    expect(result.visualStory.scenes.map((scene: any) => scene.visual.templateParams.focus)).toEqual([
      undefined,
      undefined,
      undefined,
      'attract',
      'distance',
      undefined,
    ]);
    expect(result.visualStory.scenes[4].onScreenText).toBe('距离越远，吸力越小');
    expect(result.watchScene.scenes[4].visual.templateParams).toEqual(
      result.visualStory.scenes[4].visual.templateParams,
    );
    expect(ensureTeachingWhiteboards(result)).toEqual(result);
  });

  it('normalizes apple subtraction visuals with a complete giveaway and number-line model', () => {
    const source = pack('math', '数学：5减3等于几');
    Object.assign(source.visualStory.scenes[0], {
      narration: '5个苹果送走3个，5减3等于2',
      onScreenText: '5 - 3 = 2',
      animationTemplate: { id: 'math.number-line', params: {} },
      visual: { templateId: 'math.number-line', templateParams: {} },
    });
    Object.assign(source.visualStory.scenes[2], {
      title: '送出3个',
      narration: '小兔子把苹果分给好朋友：小松鼠1个，小刺猬1个，隔壁的小白兔1个。送出去3个，篮子里的苹果变少了。',
      onScreenText: '送出去3个苹果',
      performance: {
        actors: [
          { id: 'rabbit', role: 'giver' },
          { id: 'squirrel', role: 'receiver' },
          { id: 'hedgehog', role: 'receiver' },
        ],
      },
      props: [{ name: '篮子' }, { name: '苹果' }],
      animationTemplate: {
        id: 'math.counting-objects',
        params: { targetCount: 3, objectType: 'apple', characters: ['rabbit', 'squirrel', 'hedgehog'] },
      },
      visual: {
        templateId: 'math.counting-objects',
        templateParams: { targetCount: 3, objectType: 'apple' },
      },
    });
    Object.assign(source.visualStory.scenes[3], {
      narration: '篮子里还剩2个苹果',
      onScreenText: '还剩2个苹果',
      animationTemplate: { id: 'math.counting-objects', params: { targetCount: 2, objectType: 'apple' } },
      visual: { templateId: 'math.counting-objects', templateParams: { targetCount: 2, objectType: 'apple' } },
    });
    source.videoLesson.shots = structuredClone(source.visualStory.scenes);

    const result = ensureTeachingWhiteboards(source);
    expect(result.visualStory.scenes[0].visual.templateParams).toMatchObject({
      startNum: 5,
      endNum: 2,
      hopSequence: [5, 4, 3, 2],
      objectType: 'apple',
      showObjects: true,
      equation: '5 - 3 = 2',
    });
    expect(result.visualStory.scenes[2].visual.templateParams).toMatchObject({
      targetCount: 3,
      share: true,
      initialCount: 5,
      remainingCount: 2,
      recipients: ['squirrel', 'hedgehog', 'rabbit'],
      showBasket: true,
      countLabel: '送出去3个苹果',
      equation: '5 - 3 = 2',
    });
    expect(result.visualStory.scenes[3].visual.templateParams.share).toBeUndefined();
    expect(result.videoLesson.shots[2].animationTemplate.params).toEqual(
      result.visualStory.scenes[2].visual.templateParams,
    );
    expect(ensureTeachingWhiteboards(result)).toEqual(result);
  });

  it('keeps an explicitly narrated number line instead of switching to apple removal', () => {
    const source = pack('math', '5减3等于几（小熊分苹果）');
    Object.assign(source.visualStory.scenes[0], {
      narration: '我们用数字线来算一算。小熊从5出发，往回跳3格：跳到4，跳到3，再跳到2。5减3，就落在数字2上。',
      animationTemplate: { id: 'math.number-line', params: { showObjects: true, objectType: 'apple' } },
      visual: { templateId: 'math.number-line', templateParams: { showObjects: true, objectType: 'apple' } },
    });
    source.videoLesson.shots = structuredClone(source.visualStory.scenes);

    const result = ensureTeachingWhiteboards(source);
    const numberLine = result.visualStory.scenes[0];
    expect(numberLine.visual.templateId).toBe('math.number-line');
    expect(numberLine.visual.templateParams).toMatchObject({
      startNum: 5,
      endNum: 2,
      highlightNum: 2,
      hopSequence: [5, 4, 3, 2],
      character: 'bear',
      equation: '5 - 3 = 2',
    });
    expect(numberLine.visual.templateParams.showObjects).toBeUndefined();
    expect(result.videoLesson.shots[0].animationTemplate.params).toEqual(numberLine.visual.templateParams);
    expect(ensureTeachingWhiteboards(result)).toEqual(result);
  });

  it('canonicalizes language-domain apple stories from the math topic and storyboard', () => {
    const source = pack('math', '数学：5减3等于几');
    source.domain = 'language';
    const story = (index: number, narration: string, template = 'language.story-scene'): any => ({
      id: `apple-${index}`,
      title: `第${index}幕`,
      narration,
      onScreenText: narration,
      durationSec: 8,
      animationTemplate: { id: template, params: {} },
      visual: { templateId: template, templateParams: {} },
    });
    source.visualStory.scenes = [
      {
        ...story(1, '小熊提着篮子走过来，篮子里有五个红红的大苹果，一个、两个、三个、四个、五个。它说：我要和好朋友一起分享！'),
        performance: { actors: [{ id: 'bear', label: '小熊', role: 'giver' }] },
        props: [{ name: '苹果篮' }],
      },
      {
        ...story(2, '小熊数一数篮子里的苹果，一共有五个。'),
        animationTemplate: { id: 'math.counting-objects', params: { targetCount: 5 } },
        visual: { templateId: 'math.counting-objects', templateParams: { targetCount: 5 } },
      },
      {
        ...story(3, '小熊请小兔、小猫和小狗吃苹果，从篮子里拿出三个苹果送给它们。'),
        performance: { actors: [{ id: 'bear', role: 'giver' }, { id: 'rabbit', role: 'receiver' }] },
        props: [{ name: '苹果' }],
      },
      {
        ...story(4, '篮子里还剩两个苹果，一个、两个。', MATH_WHITEBOARD_TEMPLATE_ID),
        props: [{ name: '苹果篮' }],
      },
      story(5, '我们把这个故事写成算式：五减三等于二。五是被减数，三是减去的数，二就是剩下的两个苹果。', MATH_WHITEBOARD_TEMPLATE_ID),
      story(6, '小熊和小兔开心地吃着苹果，你也来试一试：五个减三个等于几呀？'),
    ];
    source.videoLesson.shots = structuredClone(source.visualStory.scenes);
    source.__storyboard = { scenes: structuredClone(source.visualStory.scenes) };
    delete source.watchScene;

    const result = ensureTeachingWhiteboards(source);
    const templates = result.visualStory.scenes.map((scene: any) => scene.visual.templateId);
    expect(result.domain).toBe('math');
    expect(templates).toEqual([
      'math.counting-objects',
      'math.counting-objects',
      'math.counting-objects',
      'math.counting-objects',
      MATH_WHITEBOARD_TEMPLATE_ID,
      'language.story-scene',
    ]);
    expect(result.visualStory.scenes[0].visual.templateParams).toMatchObject({
      targetCount: 5,
      objectType: 'apple',
      characters: ['bear'],
      showBasket: true,
    });
    expect(result.visualStory.scenes[0].visual.templateParams.share).toBeUndefined();
    expect(result.visualStory.scenes[2].visual.templateParams).toMatchObject({
      targetCount: 3,
      share: true,
      initialCount: 5,
      remainingCount: 2,
      recipients: ['rabbit', 'cat', 'dog'],
    });
    expect(result.visualStory.scenes[3].visual.templateParams).toMatchObject({
      targetCount: 2,
      objectType: 'apple',
      equation: '5 - 3 = 2',
    });
    expect(result.visualStory.scenes[3].visual.templateParams.share).toBeUndefined();
    expect(result.visualStory.scenes[4].visual.templateParams).toMatchObject({
      left: 5,
      right: 3,
      operation: 'subtraction',
    });
    expect(result.__storyboard.scenes.map((scene: any) => scene.visual.templateId)).toEqual(templates);
    expect(JSON.stringify(result)).not.toContain('= -1');
    expect(JSON.stringify(result)).not.toContain('还剩 -');
    expect(ensureTeachingWhiteboards(result)).toEqual(result);
  });

  it('derives a rabbit subtraction number line and keeps counting semantics aligned', () => {
    const source = pack('math', '小兔子分苹果');
    source.visualStory.scenes[0].performance = { actors: ['rabbit'] };
    source.visualStory.scenes[0].props = [{ name: '篮子' }, { name: '苹果' }];
    source.visualStory.scenes[0].onScreenText = '一共有5个苹果';
    source.visualStory.scenes[2].narration = '5个苹果送走3个，5减3等于2';
    source.visualStory.scenes[2].onScreenText = '5 - 3 = 2';
    source.visualStory.scenes[2].visual.templateId = 'math.number-line';
    source.visualStory.scenes[2].visual.templateParams = {};
    source.visualStory.scenes[2].animationTemplate = { id: 'math.number-line', params: {} };
    source.visualStory.scenes[3].narration = '篮子里还剩2个苹果';
    source.visualStory.scenes[3].onScreenText = '还剩2个苹果';
    source.visualStory.scenes[3].animationTemplate.params = { targetCount: 2, objectType: 'apple' };
    source.visualStory.scenes[3].visual.templateParams = { targetCount: 2, objectType: 'apple' };
    source.videoLesson.shots = structuredClone(source.visualStory.scenes);

    const result = ensureTeachingWhiteboards(source);
    const numberLine = result.visualStory.scenes[2];
    expect(numberLine.visual.templateId).toBe('math.number-line');
    expect(numberLine.visual.templateParams).toMatchObject({
      startNum: 5,
      endNum: 2,
      highlightNum: 2,
      hopSequence: [5, 4, 3, 2],
      character: 'rabbit',
    });
    expect(result.videoLesson.shots[2].animationTemplate.params).toEqual(
      numberLine.visual.templateParams,
    );
    expect(result.visualStory.scenes[0].visual.templateParams).toMatchObject({
      characters: ['rabbit'],
      showBasket: true,
      countLabel: '一共有5个苹果',
    });
    expect(result.visualStory.scenes[3].visual.templateParams).toMatchObject({
      targetCount: 2,
      countLabel: '还剩2个苹果',
    });

    const watch = deriveWatchSceneDocument(result, source.topic, 'math');
    expect(watch.scenes[2].visual.templateParams).toEqual(numberLine.visual.templateParams);
  });
});
