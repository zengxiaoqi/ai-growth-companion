import { promises as fs, readFileSync } from 'fs';
import { join } from 'path';
import { transpileModule, JsxEmit, ModuleKind } from 'typescript';
import { AssetGenService, LessonAssetBudget } from '../../src/modules/learning/asset-gen.service';
import { RemotionRenderService } from '../../src/modules/learning/remotion-render.service';
import { VisualAssetService } from '../../src/modules/learning/visual-asset.service';
import { VideoGenerationAgentService } from '../../src/modules/learning/video-generation-agent.service';

/** 执行真实 story-scene / SlideScene 组件；只替换 React 元素工厂及 Remotion 的帧/静态路径运行时。 */
function renderScene(data: any, generic = false): any {
  const source = readFileSync(join(__dirname,
    generic ? '../../../video-remotion/src/scenes/SlideScene.tsx' :
      '../../../video-remotion/src/scenes/animated/language/StorySceneScene.tsx'), 'utf8');
  const js = transpileModule(source, { compilerOptions: {
    jsx: JsxEmit.React, module: ModuleKind.CommonJS, esModuleInterop: true,
  } }).outputText;
  const exports: any = {};
  const createElement = (type: any, props: any, ...children: any[]) =>
    generic && typeof type === 'function' ? type(props) : { type, props, children };
  const runtime = (name: string) => {
    if (name === 'react') return { createElement };
    if (name === 'remotion') return {
      Img: 'Img', AbsoluteFill: 'AbsoluteFill', staticFile: (src: string) => `/static/${src}`,
      useCurrentFrame: () => 60, useVideoConfig: () => ({ fps: 30, width: 1280, height: 720 }),
      interpolate: () => 1, spring: () => 1,
    };
    return {
      SUBTITLE_BAR_HEIGHT: 100, SPRING_CONFIGS: {}, PALETTE: {}, FONT_SIZES: {}, FONT_FAMILY: 'sans-serif',
      staggerDelay: () => 0, resolveSvgItem: () => ({ shape: 'generic', label: '' }),
      builtinPropIdFor: () => undefined,
    };
  };
  new Function('require', 'exports', js)(runtime, exports);
  if (generic) return exports.SlideScene({ data, index: 0 });
  return exports.StorySceneScene({ data, width: 1920, height: 1080 });
}

function imageSources(node: any): string[] {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(imageSources);
  return [...(node.type === 'Img' ? [node.props.src] : []), ...imageSources(node.children)];
}

describe('stage 1 animal protagonists and actors', () => {
  let gen: AssetGenService;
  let visual: VisualAssetService;
  let generate: jest.SpyInstance;
  let append: jest.SpyInstance;
  const original = process.env.ASSET_GEN;
  const events = () => append.mock.calls.map((call) => JSON.parse(call[1]));
  beforeEach(() => {
    delete process.env.ASSET_GEN;
    gen = new AssetGenService({ isConfigured: true } as any);
    jest.spyOn(gen as any, 'readCache').mockResolvedValue(null);
    generate = jest.spyOn(gen as any, 'generate').mockImplementation(async (...args: any[]) => ({
      staticPath: `.generated/assets/generated/${args[1]}.svg`, layer: 'svg', provider: 'generated',
    }));
    visual = new VisualAssetService(gen);
    jest.spyOn(visual as any, 'loadVectorManifest').mockResolvedValue({ assets: [] });
    // 本组只制造角色 miss；默认环境在真实本地库里已有，不能让背景抢角色预算。
    jest.spyOn(visual as any, 'loadLocalManifest').mockResolvedValue({ assets: [
      { kind: 'background', role: 'forest-day', staticPath: 'forest.svg', provider: 'local',
        license: 'cc0', width: 1920, height: 1080 },
    ] });
    jest.spyOn(visual as any, 'resolveOpenverseAsset').mockResolvedValue(null);
    jest.spyOn(visual as any, 'resolveWikimediaAsset').mockResolvedValue(null);
    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
    append = jest.spyOn(fs, 'appendFile').mockResolvedValue(undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (original === undefined) delete process.env.ASSET_GEN;
    else process.env.ASSET_GEN = original;
  });

  const makeAgent = (visual: VisualAssetService) => new VideoGenerationAgentService(
    { getToolDefinitions: () => [] } as any, {} as any, {} as any,
    { getSkillsForAgent: () => [] } as any, visual,
  );
  const storyboard = () => ({
    title: '认识动物海星', topic: '认识动物海星', domain: 'science',
    totalDurationSec: 12, sceneCount: 2,
    scenes: [1, 2].map((n) => ({
      id: `s${n}`, sequence: n, title: '海星', concept: '海星',
      narration: '海星有五条腕。', visualDescription: '沙滩上的海星',
      onScreenText: '海星', durationSec: 6,
      animationTemplate: { id: 'language.story-scene', params: { characters: ['海星'], items: [] } },
    })),
  });

  const quickScene = {
    title: '海星', narration: '小熊发现海星和贝壳。', onScreenText: '海星',
    animationTemplate: { id: 'dynamic.story-scene' },
    performance: { actors: [{ id: 'bear', label: '小熊' }] },
    props: [{ name: '海星' }, { name: '贝壳' }],
  };
  const topicSlides = async (payload: Record<string, unknown>) => {
    const renderer = new RemotionRenderService({} as any, {} as any, visual);
    jest.spyOn(renderer as any, 'generateNarrationAudioFiles').mockImplementation(async data => data);
    const result = await renderer.resolveComposition({ topic: '海星', ...payload });
    expect(result.compositionId).toBe('TopicVideo');
    return result.inputProps.slides;
  };

  it('draws quick-video props and actors on the generic page after story arbitration yields', async () => {
    (visual as any).loadVectorManifest.mockResolvedValue({ assets: [
      { kind: 'character', role: 'bear', aliases: ['bear'], staticPath: 'bear.svg' },
    ] });
    const slides = await topicSlides({ visualStory: { scenes: [quickScene, quickScene] } });
    for (const slide of slides) {
      expect(slide.animationTemplate).toBeUndefined();
      expect(slide.layout).toBe('hero');
      expect(JSON.stringify(slide)).not.toMatch(/🐒|🐰/);
      expect(slide.items.map((item: any) => item.label)).toEqual(['海星', '贝壳', '小熊']);
      const tree = renderScene(slide, true);
      expect(imageSources(tree)).toEqual(['/static/.generated/assets/generated/starfish.svg',
        '/static/.generated/assets/generated/贝壳.svg', '/static/bear.svg']);
      expect(JSON.stringify(tree)).toMatch(/"alt":"海星","style":\{"width":3\d\d/);
    }
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('shows the original subject name when generation fails on the quick-video path', async () => {
    generate.mockRejectedValue(new Error('offline'));
    const [slide] = await topicSlides({ visualStory: { scenes: [quickScene] } });
    const sources = imageSources(renderScene(slide, true));
    expect(sources).toHaveLength(3);
    ['海星', '贝壳', '小熊'].forEach((label, index) => {
      expect(decodeURIComponent(sources[index])).toContain('素材缺失');
      expect(decodeURIComponent(sources[index])).toContain(label);
    });
  });

  it('consumes cached images and named placeholders on grid/list without local-policy generation', async () => {
    (gen as any).readCache.mockImplementation(async (...args: any[]) =>
      args.includes('starfish') ? { staticPath: 'cached.svg', layer: 'svg' } : null);
    const slides = await topicSlides({ assetPolicy: 'local', watchScene: { scenes: [
      { title: '观察', visual: { items: ['贝壳', '海星'], characters: ['小熊'] } },
      { title: '比较', visual: { items: ['兔子玩偶'] } },
    ] } });
    expect(slides.map((slide: any) => slide.layout)).toEqual(['grid', 'list']);
    expect(JSON.stringify(slides)).not.toMatch(/🐒|🐰/);
    const [shell, star, bear, toy] = slides.flatMap((slide: any) => imageSources(renderScene(slide, true)));
    expect(star).toBe('/static/cached.svg');
    for (const [src, label] of [[shell, '贝壳'], [bear, '小熊'], [toy, '兔子玩偶']]) {
      expect(src).toMatch(/^data:image/);
      expect(decodeURIComponent(src)).toContain('素材缺失');
      expect(decodeURIComponent(src)).toContain(label);
    }
    expect(generate).not.toHaveBeenCalled();
  });

  it('rescues a real-library-missing starfish and actually draws it in the native template', async () => {
    const mainResolve = jest.spyOn(visual, 'resolveSceneVisualAssets');
    const actorResolve = jest.spyOn(visual, 'resolveActorAsset');
    const manifest = await makeAgent(visual).generateRemotionComposition(storyboard() as any);
    const scenes = manifest.props.scenes as any[];
    for (const scene of scenes) {
      expect(scene.visualAssets.character).toMatchObject({ provider: 'generated',
        staticPath: '.generated/assets/generated/starfish.svg' });
      expect(scene.template).toBe('language.story-scene');
      expect(scene.characterAssets['海星']).toBe(scene.visualAssets.characterAssetSrc);
      const tree = renderScene({ title: scene.title, characterAssets: scene.characterAssets,
        animationTemplate: { id: scene.template, params: scene.templateParams } });
      expect(imageSources(tree)).toContain('/static/.generated/assets/generated/starfish.svg');
    }
    // 这两幕的画面描述都写了「沙滩上的海星」：地点背景也会被生成（同课同地点只画一次），
    // 角色本身仍然只有一次生成。
    const generationKind = (call: any[]) => call[2]?.assetKind;
    const backgrounds = generate.mock.calls.filter((call) => generationKind(call) === 'background');
    expect(backgrounds.map((call) => call[1])).toEqual(['海边沙滩']);
    expect(generate.mock.calls.filter((call) => generationKind(call) !== 'background'))
      .toHaveLength(1);
    const shared = mainResolve.mock.calls[0][3]!.budget;
    expect(shared).toBeInstanceOf(LessonAssetBudget);
    expect(mainResolve.mock.calls.every((call) => call[3]!.budget === shared)).toBe(true);
    expect(actorResolve.mock.calls.every((call) => call[3]!.budget === shared)).toBe(true);
    expect(events()).toEqual(expect.arrayContaining([expect.objectContaining({
      subject: 'starfish', outcome: 'generated-rescued', rescued: true,
    })]));
    const code = manifest.files.find((f) => f.path === 'GeneratedLesson.tsx')!.content;
    expect(code).toContain('characterAssets: scene.characterAssets');
  });

  it('shares six generation attempts across scenes, actors, graph and props; failures stay deduplicated', async () => {
    const budget = new LessonAssetBudget();
    const options = { budget };
    await Promise.all(Array.from({ length: 12 }, () =>
      visual.resolveActorAsset({ id: 'starfish', label: '海星' }, '海洋', undefined, options)));
    expect(generate).toHaveBeenCalledTimes(1);
    await visual.resolveGraphIcons({ nodes: [{ id: 'n', subject: '岩石' }] } as any, '海洋', '', undefined, options);
    // 道具同样经过真正 AssetGen 预算闸门；这里不读实际文件。
    jest.spyOn(fs, 'readFile').mockResolvedValue('<svg viewBox="0 0 256 256"><circle r="20"/><rect width="10" height="10"/></svg>' as any);
    await visual.loadPropSvg('水桶', undefined, options);
    await Promise.all(['珊瑚', '海葵', '贝壳'].map((label) =>
      visual.resolveActorAsset({ label }, '海洋', undefined, options)));
    const plan = await visual.resolveSceneVisualAssets({ assetKey: 'starfish' }, '海星', undefined, options);
    expect(plan.mainCharacter?.provider).toBe('generated');
    expect(generate).toHaveBeenCalledTimes(6);
    expect(budget.left).toBe(0);
    const missing = await visual.resolveActorAsset({ label: '海草' }, '海洋', undefined, options);
    expect(missing.provider).toBe('svgFallback');
    expect(decodeURIComponent(missing.staticPath)).toContain('素材缺失');
    expect(events()).toEqual(expect.arrayContaining([expect.objectContaining({
      subject: '海草', outcome: 'placeholder-final', failureReason: 'budget-exhausted',
    })]));
    const final = await visual.resolveSceneVisualAssets({ assetKey: 'jellyfish' }, '水母', undefined, options);
    expect(final.mainCharacter?.provider).toBe('svgFallback');
    expect(final.qualityScore).toBe(35);
    expect(events()).toEqual(expect.arrayContaining([expect.objectContaining({
      subject: 'jellyfish', outcome: 'placeholder-final', failureReason: 'budget-exhausted',
    })]));
  });

  it('deduplicates declared equivalent animal names across SVG props and actors, but separates styles and lessons', async () => {
    const budget = new LessonAssetBudget();
    await gen.generateSubjectIcon('海星', { budget, svgOnly: true });
    await visual.resolveActorAsset({ label: '海星' }, '', undefined, { budget });
    expect(generate).toHaveBeenCalledTimes(1);
    await gen.generateSubjectIcon('海星', { budget, styleId: 'paper-cut' });
    // 另一个课级上下文必须独立；非默认风格也单独占一个主体预算。
    await gen.generateSubjectIcon('海星', { budget: new LessonAssetBudget() });
    expect(budget.left).toBe(4);
    expect(generate).toHaveBeenCalledTimes(3);
  });

  it('keeps the actual SVG rejection reason in the final JSONL failure and does not retry within the lesson', async () => {
    generate.mockRestore();
    jest.spyOn(gen, 'imageGenConfigured', 'get').mockReturnValue(false);
    const draw = jest.spyOn(gen as any, 'drawSvgOnce').mockResolvedValue({ ok: false, reason: 'invalid geometry' });
    const options = { budget: new LessonAssetBudget() };
    await visual.resolveActorAsset({ label: '海星' }, '', undefined, options);
    await visual.resolveActorAsset({ label: '海星' }, '', undefined, options);
    expect(draw).toHaveBeenCalledTimes(2); // 原有一画 + 一次反馈重画，不是两个预算任务。
    expect(events().every((event) => event.outcome === 'placeholder-final' &&
      event.failureReason.includes('invalid geometry'))).toBe(true);
    expect(options.budget.left).toBe(5);
  });

  it('continues a failed SVG-only prop at the image layer for actors without redrawing or charging twice', async () => {
    generate.mockRestore();
    const draw = jest.spyOn(gen as any, 'drawAcceptedSvg').mockResolvedValue(null);
    jest.spyOn(gen, 'imageGenConfigured', 'get').mockReturnValue(true);
    const image = jest.spyOn(gen as any, 'generateImage').mockResolvedValue(Buffer.from('mock-image'));
    jest.spyOn(gen as any, 'visionAccept').mockResolvedValue({ pass: true });
    jest.spyOn(gen as any, 'save').mockResolvedValue({ staticPath: 'generated.png', layer: 'image' });
    const budget = new LessonAssetBudget();
    await expect(gen.generateSubjectIcon('海星', { svgOnly: true, budget })).resolves.toBeNull();
    const actors = await Promise.all(Array.from({ length: 4 }, () =>
      gen.generateSubjectIcon('starfish', { budget })));
    expect(actors.every((icon) => icon?.staticPath === 'generated.png')).toBe(true);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(image).toHaveBeenCalledTimes(1);
    expect(budget.left).toBe(5);
    await expect(gen.generateSubjectIcon('海星', { svgOnly: true, budget })).resolves.toBeNull();
  });

  it.each(['null', 'throw'])('generation %s becomes a labelled placeholder and a unified failure event', async (mode) => {
    if (mode === 'throw') generate.mockRejectedValue(new Error('provider unavailable'));
    else generate.mockResolvedValue(null);
    const budget = new LessonAssetBudget();
    const options = { budget };
    const plan = await visual.resolveSceneVisualAssets({ assetKey: 'starfish' }, '海星', undefined, options);
    expect(plan.mainCharacter?.provider).toBe('svgFallback');
    expect(decodeURIComponent(plan.mainCharacter!.staticPath)).toContain('素材缺失');
    const actor = await visual.resolveActorAsset({ id: 'starfish', label: '海星' }, '海洋', undefined, options);
    const tree = renderScene({ title: '海星', characterAssets: { 海星: actor.staticPath },
      animationTemplate: { params: { characters: ['海星'] } } });
    expect(imageSources(tree)).toContain(actor.staticPath);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(events().filter((e) => e.subject === 'starfish').every((e) =>
      e.outcome === 'placeholder-final' && e.failureReason.startsWith('generation-'))).toBe(true);
  });

  it('reads generation cache without budget cost, but never generates under local policy or ASSET_GEN=off', async () => {
    const budget = new LessonAssetBudget();
    budget.left = 0;
    (gen as any).readCache.mockResolvedValue({ staticPath: 'cached.svg', layer: 'svg' });
    expect((await visual.resolveActorAsset({ label: '海星' }, '', undefined, { budget })).staticPath).toBe('cached.svg');
    expect(generate).not.toHaveBeenCalled();
    (gen as any).readCache.mockResolvedValue(null);
    const local = await visual.resolveActorAsset({ label: '海星' }, '', undefined, { allowExternalAssets: false });
    expect(local.provider).toBe('svgFallback');
    expect(events().at(-1).failureReason).toBe('cache-miss-local-policy');
    process.env.ASSET_GEN = 'off';
    const disabled = await visual.resolveActorAsset({ label: '海星' }, '');
    expect(disabled.provider).toBe('svgFallback');
    expect(events().at(-1).failureReason).toBe('generation-disabled');
    expect(generate).not.toHaveBeenCalled();
  });

  it('does not substitute a weakly related library image or count cancellation as a miss', async () => {
    (visual as any).loadVectorManifest.mockResolvedValue({ assets: [
      { kind: 'character', role: 'fish', aliases: ['fish', '鱼'], staticPath: 'wrong-fish.svg' },
    ] });
    const actor = await visual.resolveActorAsset({ id: 'starfish', label: '海星' }, '海洋');
    expect(actor.staticPath).not.toBe('wrong-fish.svg');
    const before = events().length;
    const controller = new AbortController();
    controller.abort();
    await expect(visual.resolveActorAsset({ label: '海星' }, '', controller.signal)).rejects.toThrow();
    expect(events()).toHaveLength(before);
  });
});
