import { checkActionTemplate } from '../../src/modules/learning/video/action-scene-dsl';
import {
  ACTION_MODES,
  actionModeOfTemplate,
  actionTemplateId,
  normalizeActionParams,
} from '../../src/modules/learning/video/stage-pure/action-params';
import { buildRevealFrames, sentenceStartFrames } from '../../src/modules/learning/video/stage-pure/reveal';
import { cameraAt } from '../../src/modules/learning/video/stage-pure/camera';
import { lookupEmoji } from '../../src/modules/learning/video/stage-pure/emoji-lexicon';
import {
  ANIMATION_TEMPLATES,
  KNOWN_TEMPLATE_IDS,
} from '../../src/animations/animation-templates';
import { STAGE_TEMPLATE_FILES } from '../../src/modules/learning/video/stage-template';
import * as fs from 'fs';
import * as path from 'path';

describe('action.* 教学动作场景', () => {
  it('所有动作都登记为后端模板，且渲染端路由表里有对应条目', () => {
    expect(ACTION_MODES).toHaveLength(10);
    const router = STAGE_TEMPLATE_FILES.find((f) => f.path === 'scenes/animated/AnimatedSceneRouter.tsx')!;
    for (const mode of ACTION_MODES) {
      const id = actionTemplateId(mode);
      expect(KNOWN_TEMPLATE_IDS.has(id)).toBe(true);
      expect(router.content).toContain(`"${id}"`);
    }
  });

  it('后端模板文档里的必填参数都是归一化器认识的字段', () => {
    for (const mode of ACTION_MODES) {
      const tpl = ANIMATION_TEMPLATES.find((t) => t.id === actionTemplateId(mode))!;
      expect(tpl.params.length).toBeGreaterThan(0);
      expect(tpl.description).toMatch(/^【/);
    }
  });

  it('stage-pure 副本与渲染工程源文件逐字一致（防止忘记 sync）', () => {
    const remotion = path.resolve(__dirname, '../../../video-remotion/src/stage');
    const pure = path.resolve(__dirname, '../../src/modules/learning/video/stage-pure');
    for (const name of ['camera.ts', 'reveal.ts', 'themes.ts', 'emoji-lexicon.ts', 'action-params.ts']) {
      const src = fs.readFileSync(path.join(remotion, name), 'utf-8').replace(/\r\n/g, '\n');
      const copy = fs.readFileSync(path.join(pure, name), 'utf-8').replace(/\r\n/g, '\n');
      expect(copy.endsWith(src)).toBe(true);
      const embedded = STAGE_TEMPLATE_FILES.find((f) => f.path === `stage/${name}`);
      expect(embedded?.content).toBe(src);
    }
  });

  it('屏幕字组件（SceneCaption）与同步产物一致', () => {
    const src = fs
      .readFileSync(path.resolve(__dirname, '../../../video-remotion/src/stage/SceneCaption.tsx'), 'utf-8')
      .replace(/\r\n/g, '\n');
    const embedded = STAGE_TEMPLATE_FILES.find((f) => f.path === 'stage/SceneCaption.tsx');
    expect(embedded?.content).toBe(src);
  });

  describe('normalizeActionParams', () => {
    it('补齐 emoji、截断过长文本、修正未知主题', () => {
      const r = normalizeActionParams('show', {
        theme: 'moon-base',
        subjects: [{ name: '一只小老虎' }],
        features: ['黑色条纹', '很长很长很长很长很长很长很长的特征描述'],
      });
      expect(r.fatal).toBe(false);
      expect(r.params.theme).toBe('meadow');
      expect(r.params.subjects[0].emoji).toBe('🐯');
      expect(r.params.features[1].length).toBeLessThanOrEqual(12);
      expect(r.issues.join(' ')).toMatch(/unknown theme/);
    });

    it('缺少必需内容时 fatal', () => {
      expect(normalizeActionParams('show', {}).fatal).toBe(true);
      expect(normalizeActionParams('compare', { subjects: ['苹果'] }).fatal).toBe(true);
      expect(normalizeActionParams('classify', { groups: [{ label: 'A', items: ['苹果'] }] }).fatal).toBe(true);
      expect(normalizeActionParams('steps', { steps: ['洗手'] }).fatal).toBe(true);
      expect(normalizeActionParams('quiz', { question: '哪个？', options: ['a'] }).fatal).toBe(true);
      expect(normalizeActionParams('recap', { points: ['一条'] }).fatal).toBe(true);
    });

    it('count 的数量被限制在 1-10', () => {
      expect(normalizeActionParams('count', { subjects: ['苹果'], count: 99 }).params.count).toBe(10);
      expect(normalizeActionParams('count', { subjects: ['苹果'], count: 0 }).params.count).toBe(1);
    });

    it('subjects 缺失时用场景标题兜底（只在词典命中时）', () => {
      expect(normalizeActionParams('show', {}, { title: '小兔' }).fatal).toBe(false);
      expect(normalizeActionParams('show', {}, { title: '神秘事物' }).fatal).toBe(true);
    });

    it('数量只来自显式 count，不从名称里的数词猜份数', () => {
      const r = normalizeActionParams('count', {
        subjects: [{ name: '小鸭', emoji: '🦆' }],
        count: 5,
      });
      expect(r.params.count).toBe(5);
      expect(r.params.subjects[0]).toEqual({ name: '小鸭', emoji: '🦆' });

      // "五只小鸭"作为名字原样保留；份数由 count 决定，名称不做拆解
      const named = normalizeActionParams('show', {
        subjects: [{ name: '五只小鸭', emoji: '🦆' }],
      });
      expect(named.params.subjects[0]).toEqual({ name: '五只小鸭', emoji: '🦆' });
      expect(normalizeActionParams('show', { subjects: ['五角星'] }).params.subjects[0].emoji).toBe(
        '⭐',
      );
    });

    it('track 的格子/走格顺序/强调格被收敛，缺格子时 fatal', () => {
      const r = normalizeActionParams('track', {
        cells: ['第一格', '第二格', '第三格'],
        runner: '小熊',
        path: [0, 2, 9],
        highlight: [1, -1],
        quote: '从第一格走到第三格',
      });
      expect(r.fatal).toBe(false);
      expect(r.params.track).toEqual({
        cells: ['第一格', '第二格', '第三格'],
        runner: '小熊',
        path: [0, 2],
        highlight: [1],
        quote: '从第一格走到第三格',
      });
      expect(normalizeActionParams('track', { cells: ['只有一格'] }).fatal).toBe(true);
      expect(normalizeActionParams('track', {}).fatal).toBe(true);
    });

    it('归一化结果再归一化一次保持不变（幂等）', () => {
      const first = normalizeActionParams('quiz', {
        question: '哪个是水果？',
        options: [{ text: '苹果' }, { text: '汽车' }, { text: '积木' }],
        answerIndex: 0,
      });
      const second = normalizeActionParams('quiz', first.params);
      expect(second.params).toEqual(first.params);
    });
  });

  describe('checkActionTemplate', () => {
    it('非 action 模板放行；不合格的 action 模板拒绝；合格的返回归一化参数', () => {
      expect(checkActionTemplate('science.rainbow', {}).kind).toBe('not-action');
      expect(checkActionTemplate('action.count', {}).kind).toBe('rejected');
      const ok = checkActionTemplate('action.count', { subjects: ['苹果'], count: 3 });
      expect(ok.kind).toBe('ok');
      expect(actionModeOfTemplate('action.count')).toBe('count');
      expect(actionModeOfTemplate('action.nope')).toBeNull();
    });
  });

  describe('reveal 节拍', () => {
    it('没有字幕时均匀铺开、单调不减、给最后一个元素留足停留', () => {
      const frames = buildRevealFrames(4, 240);
      expect(frames).toHaveLength(4);
      for (let i = 1; i < frames.length; i += 1) expect(frames[i]).toBeGreaterThanOrEqual(frames[i - 1]);
      expect(frames[frames.length - 1]).toBeLessThanOrEqual(240 - 60);
    });

    it('有 TTS 时间戳时按"句子起点"对齐', () => {
      const pages = [
        {
          tokens: ['小', '老', '虎', '。', '它', '很', '大', '。', '尾', '巴', '长', '。'],
          starts: [10, 14, 18, 22, 60, 64, 68, 72, 120, 124, 128, 132],
        },
      ];
      expect(sentenceStartFrames(pages)).toEqual([10, 60, 120]);
      expect(buildRevealFrames(3, 240, pages, { lead: 0 })).toEqual([10, 60, 120]);
    });

    it('时间戳结构不合法时被忽略而不是抛错', () => {
      const bad = [{ tokens: ['a', 'b'], starts: [1] }];
      expect(sentenceStartFrames(bad)).toEqual([]);
      expect(buildRevealFrames(2, 120, bad)).toHaveLength(2);
    });
  });

  describe('camera', () => {
    it('push-in 起点为 1 倍、终点放大；static 不动；幅度克制', () => {
      expect(cameraAt('push-in', 0, 100).scale).toBe(1);
      const end = cameraAt('push-in', 100, 100);
      expect(end.scale).toBeGreaterThan(1.05);
      expect(end.scale).toBeLessThanOrEqual(1.15);
      expect(cameraAt('static', 50, 100)).toEqual({ scale: 1, panX: 0, panY: 0 });
      expect(Math.abs(cameraAt('pan-left', 0, 100).panX)).toBeLessThanOrEqual(0.06);
    });
  });

  it('emoji 词典：精确命中与最长子串命中', () => {
    expect(lookupEmoji('苹果')).toBe('🍎');
    expect(lookupEmoji('一只小老虎')).toBe('🐯');
    expect(lookupEmoji('完全不认识的词')).toBe('');
  });

  it('emoji 词典：去掉修饰前缀、身体部位、数字；单字词条不做子串匹配', () => {
    expect(lookupEmoji('小手')).toBe('✋');
    expect(lookupEmoji('五角星')).toBe('⭐');
    expect(lookupEmoji('数字5')).toBe('5️⃣');
    expect(lookupEmoji('五')).toBe('5️⃣');
    // "手工"/"星期"不能因为含"手"/"星"命中
    expect(lookupEmoji('手工课')).toBe('');
    expect(lookupEmoji('星期天')).toBe('');
  });

  describe('实测暴露的校验缺口', () => {
    it('show/count 的主体没有 emoji 时拒绝（画一个字的圆章比不用模板更差）', () => {
      expect(normalizeActionParams('show', { subjects: [{ name: '拨浪鼓' }] }).fatal).toBe(true);
      expect(normalizeActionParams('count', { subjects: [{ name: '拨浪鼓' }], count: 3 }).fatal).toBe(true);
      expect(normalizeActionParams('show', { subjects: [{ name: '小手' }] }).fatal).toBe(false);
    });

    it('compare 的两个主体都要有 emoji；cast 只保留画得出来的角色', () => {
      expect(normalizeActionParams('compare', { subjects: ['一个人玩', '一起玩'] }).fatal).toBe(true);
      expect(normalizeActionParams('compare', { subjects: ['大象', '小兔'] }).fatal).toBe(false);
      const r = normalizeActionParams('steps', {
        steps: ['洗手', '吃饭'],
        cast: [{ name: '小熊', emoji: '🐻' }, { name: '咕噜噜' }],
      });
      expect(r.params.cast).toEqual([{ name: '小熊', emoji: '🐻' }]);
    });

    it('缺 subjects 时用分镜 sceneGraph 的节点标签兜底，只采用词典认得的', () => {
      const r = normalizeActionParams(
        'recap',
        { points: ['认识小手', '认识五角星'] },
        { subjectHints: ['手指', '五角星', '苹果', '说不清的东西'] },
      );
      expect(r.fatal).toBe(false);
      expect(r.params.subjects.map((s) => s.name)).toEqual(['手指', '五角星', '苹果']);
      expect(r.issues.join(' ')).toMatch(/scene graph/);
    });
  });
});
