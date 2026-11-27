import {
  deriveWatchSceneDocument,
  deriveWriteSceneDocument,
  normalizeTracingItems,
  sanitizeSceneDocument,
} from '../../src/modules/learning/lesson-scene';

describe('lesson-scene helpers', () => {
  it('sanitizes scene documents with allowed timeline and interaction fields only', () => {
    const scene = sanitizeSceneDocument(
      {
        stepType: 'not-valid',
        mode: 'also-invalid',
        completionPolicy: {
          type: 'unknown',
          passingScore: 999,
          minCoverage: 2,
        },
        scenes: [
          {
            title: 'Intro',
            durationSec: 1,
            visual: {
              background: { type: 'day' },
              templateId: 'science.seasons-cycle',
              extra: 'drop-me',
            },
            timeline: [
              { type: 'caption', value: 'hello', atSec: 0 },
              { type: 'unknown', value: 'ignore-me' },
            ],
            interaction: {
              type: 'trace_path',
              minCoverage: 4,
              targets: [
                { id: 'g1', kind: 'glyph', text: 'A', fontSize: 999 },
                {
                  id: 'p1',
                  kind: 'polyline',
                  points: [
                    { x: -1, y: 0.2 },
                    { x: 2, y: 0.8 },
                  ],
                },
              ],
            },
          },
        ],
      },
      'watch',
      'playback',
    );

    expect(scene).not.toBeNull();
    expect(scene?.stepType).toBe('watch');
    expect(scene?.mode).toBe('playback');
    expect(scene?.completionPolicy).toEqual({
      type: 'all_scenes',
      passingScore: 100,
      minCoverage: 1,
    });
    expect(scene?.scenes).toHaveLength(1);
    expect(scene?.scenes[0].durationSec).toBe(3);
    expect(scene?.scenes[0].timeline).toEqual([
      {
        type: 'caption',
        value: 'hello',
        atSec: 0,
        target: undefined,
        durationSec: undefined,
      },
    ]);
    expect(scene?.scenes[0].interaction?.type).toBe('trace_path');
    if (scene?.scenes[0].interaction?.type === 'trace_path') {
      expect(scene.scenes[0].interaction.minCoverage).toBe(1);
      expect(scene.scenes[0].interaction.targets[0]).toMatchObject({
        id: 'g1',
        kind: 'glyph',
        text: 'A',
        fontSize: 140,
      });
      expect(scene.scenes[0].interaction.targets[1]).toMatchObject({
        id: 'p1',
        kind: 'polyline',
        points: [
          { x: 0, y: 0.2 },
          { x: 1, y: 0.8 },
        ],
      });
    }
  });

  it('derives watch scenes from legacy visual story data and keeps template hints', () => {
    const scene = deriveWatchSceneDocument(
      {
        visualStory: {
          scenes: [
            {
              scene: 'Season intro',
              narration: 'Look at the changing seasons',
              onScreenText: 'Seasons',
              animationTemplate: 'science.seasons-cycle',
              animationParams: { focusSeason: 1, showLabels: true },
            },
          ],
        },
      },
      'seasons',
    );

    expect(scene.stepType).toBe('watch');
    expect(scene.mode).toBe('playback');
    expect(scene.scenes[0].visual?.templateId).toBe('science.seasons-cycle');
    expect(scene.scenes[0].visual?.templateParams).toEqual({
      focusSeason: 1,
      showLabels: true,
    });
  });

  it('passes an explicit whiteboard template and its params through Watch derivation', () => {
    const animationParams = {
      sourceImage: 'whiteboard/shapes.png',
      canvas: { width: 1536, height: 864 },
      regions: [{ id: 'circle', sequence: 1, region: { x: 220, y: 250, width: 280, height: 210 } }],
    };
    const scene = deriveWatchSceneDocument(
      {
        visualStory: {
          scenes: [
            {
              scene: '认识圆形',
              narration: '圆形滚来滚去。',
              animationTemplate: 'language.whiteboard-story',
              animationParams,
            },
          ],
        },
      },
      '认识形状',
    );

    expect(scene.scenes[0].visual?.templateId).toBe('language.whiteboard-story');
    expect(scene.scenes[0].visual?.templateParams).toEqual(animationParams);
  });

  it('preserves object templates and authored art visuals when deriving quick-course watch scenes', () => {
    const whiteboardParams = {
      subject: '画一朵花',
      drawingKind: 'flower',
      steps: ['画花茎', '画叶子', '画花瓣', '点花心'],
    };
    const scene = deriveWatchSceneDocument(
      {
        visualStory: {
          scenes: [
            {
              title: '小兔的画纸',
              narration: '小兔想自己画一朵花。',
              durationSec: 8,
              sceneRole: 'art-explanation',
              performance: { actors: [{ id: 'rabbit', label: '小兔' }] },
              visual: {
                background: { type: 'indoor', themeColor: '#FFF8F0' },
                items: [{ label: '画花茎' }, { label: '画花瓣' }],
              },
            },
            {
              title: '白板示范：画一朵花',
              narration: '先画花茎，再画花瓣。',
              durationSec: 18,
              animationTemplate: { id: 'art.whiteboard-demo', params: whiteboardParams },
              visual: {
                templateId: 'art.whiteboard-demo',
                templateParams: whiteboardParams,
                background: { type: 'indoor', themeColor: '#F7F1E3' },
              },
            },
            {
              title: '先画圆圆的花心',
              narration: '在纸的中间画一个小圆圈。',
              durationSec: 8,
              animationTemplate: { id: 'dynamic.story-scene', params: {} },
              performance: {
                actors: [{ id: 'rabbit', label: '小兔' }],
                actions: [{ verb: 'speak', speech: '中间画一个小圆圈。' }],
              },
              props: [{ name: '画纸' }],
            },
          ],
        },
      },
      '画一朵花',
      'art',
    );

    expect(scene.scenes[0].title).toBe('小兔的画纸');
    expect(scene.scenes[0].sceneRole).toBe('art-explanation');
    expect(scene.scenes[0].visual?.templateId).toBe('art.explanation-card');
    expect(scene.scenes[0].visual?.background).toMatchObject({
      type: 'indoor',
      themeColor: '#FFF8F0',
    });
    expect(scene.scenes[0].visual?.items?.map((item) => item.label)).toEqual(['画花茎', '画花瓣']);
    expect(scene.scenes[0].visual?.characters?.[0].label).toBe('小兔');
    expect(scene.scenes[0].visual?.templateParams).toMatchObject({
      subject: '一朵花',
      drawingKind: 'flower',
    });
    expect(scene.scenes[1].visual?.templateId).toBe('art.whiteboard-demo');
    expect(scene.scenes[1].visual?.templateParams).toEqual(whiteboardParams);
    expect(scene.scenes[2].visual?.templateId).toBe('language.story-scene');
    expect(scene.scenes[2].visual?.templateParams).toMatchObject({
      bgType: 'day',
      characters: ['rabbit'],
      items: ['花'],
      itemSize: 330,
      itemX: 0.51,
      speech: '中间画一个小圆圈。',
    });
  });

  it('adds observation coloring and celebration presentation params to art story scenes', () => {
    const scene = deriveWatchSceneDocument(
      {
        visualStory: {
          scenes: [
            {
              title: '看看真正的花',
              narration: '花瓣围着花心，花茎下面有叶子。',
              durationSec: 8,
              animationTemplate: 'dynamic.story-scene',
            },
            {
              title: '第五步：涂颜色',
              narration: '给花瓣和叶子涂上颜色。',
              durationSec: 10,
              animationTemplate: 'dynamic.story-scene',
            },
            {
              title: '完成啦',
              narration: '我的小花画好了。',
              durationSec: 8,
              animationTemplate: 'dynamic.story-scene',
            },
          ],
        },
      },
      '画一朵花',
      'art',
    );

    expect(scene.scenes.map((entry) => entry.visual?.templateParams)).toMatchObject([
      {
        items: ['花'],
        cleanBackground: true,
        showPartLabels: true,
        coloring: false,
        celebrate: false,
        itemSize: 300,
        itemX: 0.56,
        speech: '找找花的四个部分',
      },
      {
        items: ['花'],
        cleanBackground: true,
        showPartLabels: false,
        coloring: true,
        celebrate: false,
        itemSize: 330,
      },
      {
        items: ['花'],
        cleanBackground: true,
        showPartLabels: false,
        coloring: false,
        celebrate: true,
        itemSize: 330,
        speech: '每朵花都不一样～',
      },
    ]);
  });

  it('infers descending number-line movement and the rabbit from narration', () => {
    const scene = deriveWatchSceneDocument(
      {
        visualStory: {
          scenes: [
            {
              title: '向后跳一跳',
              narration: '小兔子从5开始，向后跳3步，到2。',
              durationSec: 12,
              animationTemplate: { id: 'math.number-line', params: {} },
            },
          ],
        },
      },
      '5减3等于几',
      'math',
    );

    expect(scene.scenes[0].visual?.templateParams).toEqual({
      startNum: 5,
      endNum: 2,
      highlightNum: 2,
      hopSequence: [5, 4, 3, 2],
      character: 'rabbit',
    });
  });

  it('uses the arithmetic result as the number-line endpoint despite intermediate hops', () => {
    const scene = deriveWatchSceneDocument(
      {
        visualStory: {
          scenes: [
            {
              title: '数字线算减法',
              narration: '我们用数字线来算一算。小熊从5出发，往回跳3格：跳到4，跳到3，再跳到2。5减3，就落在数字2上。',
              durationSec: 12,
              animationTemplate: { id: 'math.number-line', params: {} },
            },
          ],
        },
      },
      '5减3等于几',
      'math',
    );

    expect(scene.scenes[0].visual?.templateParams).toMatchObject({
      startNum: 5,
      endNum: 2,
      highlightNum: 2,
      hopSequence: [5, 4, 3, 2],
    });
  });

  it('preserves explicitly authored number-line parameters over narration inference', () => {
    const authored = {
      startNum: 8,
      endNum: 4,
      highlightNum: 4,
      hopSequence: [8, 7, 6, 5, 4],
      character: 'frog',
    };
    const scene = deriveWatchSceneDocument(
      {
        visualStory: {
          scenes: [
            {
              title: '数轴跳跃',
              narration: '小兔子从5开始，向后跳3步，到2。',
              animationTemplate: { id: 'math.number-line', params: authored },
            },
          ],
        },
      },
      '数轴',
      'math',
    );

    expect(scene.scenes[0].visual?.templateParams).toEqual(authored);
  });

  it('maps story actors, speech, basket, and five apples into bounded renderer params', () => {
    const scene = deriveWatchSceneDocument(
      {
        visualStory: {
          scenes: [
            {
              title: '小兔子摘苹果',
              narration: '小兔子提着篮子走进果园。它有5个苹果啦！',
              durationSec: 12,
              animationTemplate: { id: 'language.story-scene', params: {} },
              performance: {
                actors: [{ id: 'rabbit', label: '小兔子', role: 'helper' }],
                actions: [{ verb: 'speak', speech: '我有5个苹果啦！' }],
              },
              props: [
                { name: '篮子', place: 'hand', heightRatio: 0.22 },
                { name: '苹果', place: 'hand', heightRatio: 0.1 },
              ],
            },
          ],
        },
      },
      '小兔子分苹果',
      'math',
    );

    const params = scene.scenes[0].visual?.templateParams;
    expect(params).toMatchObject({
      characters: ['rabbit'],
      items: ['basket', 'apple', 'apple', 'apple', 'apple', 'apple'],
      itemSizes: [132, 60, 60, 60, 60, 60],
      characterSize: 96,
      speech: '我有5个苹果啦！',
      showItemLabels: false,
    });
    expect(params?.itemX).toBeLessThanOrEqual(0.52);
    expect(params?.itemGap).toBeCloseTo(30 / 1280);
  });

  it('infers character stroke templates for watch scenes when legacy data omits them', () => {
    const scene = deriveWatchSceneDocument(
      {
        visualStory: {
          scenes: [
            {
              scene: '河字讲解',
              narration: '先看一看河字。',
              onScreenText: '认识“河”字',
            },
          ],
        },
      },
      '山河湖海',
    );

    expect(scene.scenes[0].visual?.templateId).toBe('language.character-stroke');
    expect(scene.scenes[0].visual?.templateParams).toEqual({
      character: '河',
      showGrid: true,
    });
  });

  it('derives write scenes as guided trace targets from legacy writing data', () => {
    const scene = deriveWriteSceneDocument(
      {
        goal: 'Trace the number',
        tracingItems: ['8'],
        practiceTasks: ['Trace carefully'],
        checklist: ['follow the line'],
      },
      'numbers',
    );

    expect(scene.stepType).toBe('write');
    expect(scene.mode).toBe('guided_trace');
    expect(scene.completionPolicy).toEqual({
      type: 'all_scenes',
      minCoverage: 0.9,
      passingScore: 80,
    });
    expect(scene.scenes[0].interaction?.type).toBe('trace_path');
    if (scene.scenes[0].interaction?.type === 'trace_path') {
      expect(scene.scenes[0].interaction.targets[0]).toMatchObject({
        kind: 'glyph',
        text: '8',
      });
    }
  });
});

describe('normalizeTracingItems', () => {
  it('keeps 1-2 character words whole', () => {
    expect(normalizeTracingItems(['蓝鲸', '海龟'], '海洋动物')).toEqual(['蓝鲸', '海龟']);
  });

  it('splits long topic words into single traceable characters', () => {
    expect(normalizeTracingItems(['海洋动物'], '海洋动物')).toEqual(['海', '洋', '动', '物']);
  });

  it('strips non-glyph symbols from arithmetic strings', () => {
    expect(normalizeTracingItems(['2+3=5'], '10以内加法')).toEqual(['2', '3', '5']);
  });

  it('falls back to topic characters when items are empty or invalid', () => {
    expect(normalizeTracingItems([], '海洋动物')).toEqual(['海', '洋', '动', '物']);
    expect(normalizeTracingItems(['🐱'], '猫')).toEqual(['猫']);
  });

  it('deduplicates and caps at 4 targets', () => {
    expect(normalizeTracingItems(['鱼', '鱼', '鲸'], '鱼')).toEqual(['鱼', '鲸']);
    expect(normalizeTracingItems(['a', 'b', 'c', 'd', 'e'], 'abcde')).toHaveLength(4);
  });

  it('deriveWriteSceneDocument never emits multi-character glyph targets', () => {
    const scene = deriveWriteSceneDocument({ tracingItems: ['海洋动物'] }, '海洋动物');
    for (const s of scene.scenes) {
      if (s.interaction?.type === 'trace_path') {
        for (const target of s.interaction.targets) {
          if (target.kind === 'glyph') {
            expect(Array.from(target.text).length).toBeLessThanOrEqual(2);
          }
        }
      }
    }
    expect(scene.scenes.length).toBe(4);
  });
});

describe('lesson-scene media', () => {
  const media = {
    audio: {
      url: '/course-assets/art_105/fur-elise.ogg',
      durationSec: 512,
      title: '致爱丽丝',
      licenseRef: 'manifest#fur-elise',
    },
    image: {
      url: '/course-assets/art_105/beethoven.jpg',
      alt: '贝多芬画像',
      licenseRef: 'manifest#beethoven-portrait',
    },
  };

  it('keeps authored scene media in sanitizeSceneDocument', () => {
    const scene = sanitizeSceneDocument(
      { scenes: [{ title: 'Intro', media }] },
      'watch',
      'playback',
    );
    expect(scene?.scenes[0].visual?.media).toEqual(media);
  });

  it('carries visualStory scene media into derived watch scenes', () => {
    const doc = deriveWatchSceneDocument(
      { visualStory: { scenes: [{ scene: '认识音乐', narration: '一起听', media }] } },
      '音乐',
      'art',
    );
    expect(doc.scenes[0].visual?.media).toEqual(media);
  });
});
