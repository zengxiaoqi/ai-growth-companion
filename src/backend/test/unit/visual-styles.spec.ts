import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { AssetGenService } from '../../src/modules/learning/asset-gen.service';
import { LessonVideoQueueService } from '../../src/modules/learning/lesson-video-queue.service';
import { normalizeSceneContract } from '../../src/modules/learning/video/scene-contract';
import {
  attachPropArt,
  resolveLessonPropArt,
  type PropSvgSource,
} from '../../src/modules/learning/video/prop-resolver';
import {
  DEFAULT_VISUAL_STYLE_ID,
  VISUAL_STYLES,
  VISUAL_STYLE_IDS,
  VISUAL_STYLE_VERSION,
  normalizeVisualStyleId,
  resolveVisualStyle,
} from '../../src/modules/learning/video/visual-styles';

const VALID_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">' +
  '<circle cx="128" cy="128" r="90" fill="#FFB020" stroke="#334155" stroke-width="8"/>' +
  '<circle cx="100" cy="110" r="12" fill="#334155"/>' +
  '</svg>';

const legacyKey = (subject: string) =>
  createHash('sha1').update(`subject-icon:v2:${subject}`).digest('hex').slice(0, 16);

describe('visual-styles 风格表', () => {
  it('默认风格为 flat-outline，三个风格都带独立版本', () => {
    expect(DEFAULT_VISUAL_STYLE_ID).toBe('flat-outline');
    expect(VISUAL_STYLE_IDS).toEqual(['flat-outline', 'crayon-story', 'paper-cut']);
    expect(VISUAL_STYLE_VERSION).toBe('visual-style-v1');
    for (const id of VISUAL_STYLE_IDS) {
      const style = VISUAL_STYLES[id];
      expect(style.id).toBe(id);
      expect(style.version).toBeTruthy();
      expect(style.svgIntro('小蝌蚪')).toContain('小蝌蚪');
      expect(style.imageIntro('小蝌蚪')).toContain('小蝌蚪');
      expect(style.visionStyleRule).toContain('不是照片/3D');
    }
  });

  it('归一化：去空白大小写；非法值返回 null 并由 resolve 回退默认', () => {
    expect(normalizeVisualStyleId(' Crayon-Story ')).toBe('crayon-story');
    expect(normalizeVisualStyleId('unknown')).toBeNull();
    expect(normalizeVisualStyleId(undefined)).toBeNull();
    expect(resolveVisualStyle('unknown').id).toBe(DEFAULT_VISUAL_STYLE_ID);
    expect(resolveVisualStyle(undefined).id).toBe(DEFAULT_VISUAL_STYLE_ID);
  });
});

describe('P2-A 风格规格接入 asset-gen', () => {
  const envBackup = { ...process.env };

  beforeEach(() => {
    process.env.ASSET_GEN = 'on';
    delete process.env.IMAGE_GEN_API_URL;
    delete process.env.IMAGE_GEN_API_KEY;
    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
    jest.spyOn(fs, 'writeFile').mockResolvedValue(undefined as any);
    jest.spyOn(fs, 'readFile').mockRejectedValue(new Error('no manifest'));
    jest.spyOn(fs, 'access').mockRejectedValue(new Error('no cache'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...envBackup };
  });

  it('未声明风格：缓存键沿用旧公式，提示词与改造前逐字一致', async () => {
    const llm = { isConfigured: true, chatCompletion: jest.fn(async () => ({ content: VALID_SVG })) } as any;
    const service = new AssetGenService(llm);
    expect(service.cacheKey('小蝌蚪')).toBe(legacyKey('小蝌蚪'));
    expect(service.cacheKey('小蝌蚪', 'flat-outline')).toBe(legacyKey('小蝌蚪'));

    await service.generateSubjectIcon('小蝌蚪');
    const prompt = String(llm.chatCompletion.mock.calls[0][0][0].content);
    expect(prompt).toContain('为「小蝌蚪」画一个单独的扁平矢量儿童插画图标。');
    expect(prompt).toContain('- 扁平儿童插画风格：粗深色轮廓、圆润造型、纯色填充，颜色 ≤ 6 种');
  });

  it('声明非默认风格：缓存键带风格 id 与版本，提示词和 manifest 记录风格', async () => {
    const llm = { isConfigured: true, chatCompletion: jest.fn(async () => ({ content: VALID_SVG })) } as any;
    const service = new AssetGenService(llm);
    const crayon = service.cacheKey('小蝌蚪', 'crayon-story');
    const paper = service.cacheKey('小蝌蚪', 'paper-cut');
    expect(crayon).not.toBe(legacyKey('小蝌蚪'));
    expect(crayon).not.toBe(paper);
    expect(crayon).toBe(
      createHash('sha1')
        .update(
          `subject-icon:v2:crayon-story@${VISUAL_STYLES['crayon-story'].version}:小蝌蚪`,
        )
        .digest('hex')
        .slice(0, 16),
    );

    const result = await service.generateSubjectIcon('小蝌蚪', { styleId: 'crayon-story' });
    expect(result!.styleId).toBe('crayon-story');
    const prompt = String(llm.chatCompletion.mock.calls[0][0][0].content);
    expect(prompt).toContain('蜡笔绘本风儿童插画图标');
    expect(prompt).toContain(VISUAL_STYLES['crayon-story'].svgStyleLine);
    const manifestWrite = (fs.writeFile as jest.Mock).mock.calls.find((c: any[]) =>
      String(c[0]).includes('asset-manifest.json'),
    );
    const manifest = JSON.parse(String(manifestWrite![1]));
    expect(manifest.assets[0]).toMatchObject({
      subject: '小蝌蚪',
      styleId: 'crayon-story',
      styleVersion: VISUAL_STYLES['crayon-story'].version,
    });
  });

  it('vision 验收提示词随风格切换', async () => {
    const llm = {
      isConfigured: true,
      visionModel: 'vision-test',
      chatCompletion: jest
        .fn()
        .mockResolvedValueOnce({ content: VALID_SVG })
        .mockResolvedValueOnce({ content: '{"pass":true,"reason":"ok"}' }),
    } as any;
    const service = new AssetGenService(llm);
    await service.generateSubjectIcon('小蝌蚪', { styleId: 'paper-cut' });
    const visionSystem = String(llm.chatCompletion.mock.calls[1][0][0].content);
    expect(visionSystem).toContain(VISUAL_STYLES['paper-cut'].visionStyleRule);
  });
});

describe('P2-A 场景契约 styleId', () => {
  it('合法风格保留并归一化，非法值丢弃并记 style-invalid', () => {
    const ok = normalizeSceneContract({
      setting: { timeOfDay: 'day' },
      styleId: ' Crayon-Story ',
    });
    expect(ok.styleId).toBe('crayon-story');
    expect(ok.problems.map((p) => p.code)).not.toContain('style-invalid');

    const bad = normalizeSceneContract({
      setting: { timeOfDay: 'day' },
      styleId: 'oil-painting',
    });
    expect(bad.styleId).toBeUndefined();
    expect(bad.problems).toContainEqual(
      expect.objectContaining({
        code: 'style-invalid',
        detail: expect.stringContaining('oil-painting'),
      }),
    );
  });

  it('未声明 styleId 时契约不含该字段（默认路径不变）', () => {
    const contract = normalizeSceneContract({ setting: { timeOfDay: 'day' } });
    expect(contract).not.toHaveProperty('styleId');
  });
});

describe('P2-A 道具按风格分开解析', () => {
  it('同一道具不同风格分别生成，loadSvg 收到各自 styleId，attach 按幕贴回', async () => {
    const calls: Array<{ name: string; styleId?: string }> = [];
    const source: PropSvgSource = {
      async loadSvg(name, styleId) {
        calls.push({ name, styleId });
        return { markup: `<path data-style="${styleId || 'default'}" d="M0 0"/>`, canvas: 256 };
      },
    };
    const scenes: Array<{
      styleId?: string;
      props: Array<{ id: string; label: string; art?: any }>;
    }> = [
      { props: [{ id: '水桶', label: '水桶' }] },
      { styleId: 'crayon-story', props: [{ id: '水桶', label: '水桶' }] },
      { styleId: 'flat-outline', props: [{ id: '水桶', label: '水桶' }] },
    ];
    const art = await resolveLessonPropArt(scenes, source);
    expect(calls).toEqual([
      { name: '水桶', styleId: undefined },
      { name: '水桶', styleId: 'crayon-story' },
    ]);
    // 默认风格与显式 flat-outline 共用同一份，非默认风格单独一份
    expect(art.get('水桶')!.markup).toContain('default');
    expect(art.get('crayon-story:水桶')!.markup).toContain('crayon-story');

    attachPropArt(scenes, art);
    expect(scenes[0].props[0].art.markup).toContain('default');
    expect(scenes[1].props[0].art.markup).toContain('crayon-story');
    expect(scenes[2].props[0].art.markup).toContain('default');
  });
});

describe('P2-A 风格进入缓存 key', () => {
  const makeService = () => {
    const taskRepo = { update: jest.fn(), findOne: jest.fn(), save: jest.fn(), createQueryBuilder: jest.fn() };
    (taskRepo as any).manager = { transaction: jest.fn() };
    return new LessonVideoQueueService(
      taskRepo as any,
      { update: jest.fn(), findOne: jest.fn(), createQueryBuilder: jest.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
  };

  it('只收集非默认风格并去重排序，带风格版本', () => {
    const service = makeService() as any;
    const payload = {
      __storyboard: {
        scenes: [
          { styleId: 'flat-outline' },
          { styleId: 'paper-cut' },
          { visual: { styleId: 'crayon-story' } },
          { styleId: 'paper-cut' },
          { styleId: 'bogus' },
        ],
      },
      visualStory: { scenes: [{ styleId: 'crayon-story' }] },
    };
    expect(service.visualStyleCacheIds(payload)).toEqual([
      { id: 'crayon-story', version: VISUAL_STYLES['crayon-story'].version },
      { id: 'paper-cut', version: VISUAL_STYLES['paper-cut'].version },
    ]);
    expect(service.visualStyleCacheIds({ visualStory: { scenes: [{ styleId: 'flat-outline' }] } })).toEqual([]);
    expect(service.visualStyleCacheIds({})).toEqual([]);
  });

  it('声明非默认风格会改变 cacheKey，未声明/默认风格不引入风格维度', async () => {
    const service = makeService() as any;
    const content = { id: 99, updatedAt: new Date('2026-12-27T00:00:00Z') };
    const base = { visualStory: { scenes: [{ narration: '看，这是水桶。' }] } };
    const withCrayon = {
      visualStory: { scenes: [{ narration: '看，这是水桶。', styleId: 'crayon-story' }] },
    };
    const withDefault = {
      visualStory: { scenes: [{ narration: '看，这是水桶。', styleId: 'flat-outline' }] },
    };
    const keyBase = await service.computeCacheKey(content, base);
    const keyCrayon = await service.computeCacheKey(content, withCrayon);
    const keyDefault = await service.computeCacheKey(content, withDefault);
    expect(keyCrayon).not.toBe(keyBase);
    expect(keyDefault).not.toBe(keyBase); // payload 本身不同
    expect(service.visualStyleCacheIds(base)).toEqual([]);
    expect(service.visualStyleCacheIds(withDefault)).toEqual([]);
  });
});
