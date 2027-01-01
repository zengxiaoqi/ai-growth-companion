import { promises as fs, readFileSync } from 'fs';
import { join } from 'path';
import { transpileModule, JsxEmit, ModuleKind } from 'typescript';
import { AssetGenService, LessonAssetBudget } from '../../src/modules/learning/asset-gen.service';
import { RemotionRenderService } from '../../src/modules/learning/remotion-render.service';
import { VisualAssetService, sceneEnvironmentInput } from '../../src/modules/learning/visual-asset.service';
import { validateGeneratedSvg } from '../../src/modules/learning/asset-gen.service';

/** 执行真实 SlideScene：只替换 React 元素工厂与 Remotion 的帧/静态路径运行时。 */
function renderSlide(data: any): any {
  const source = readFileSync(
    join(__dirname, '../../../video-remotion/src/scenes/SlideScene.tsx'),
    'utf8',
  );
  const js = transpileModule(source, {
    compilerOptions: { jsx: JsxEmit.React, module: ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const exports: any = {};
  const createElement = (type: any, props: any, ...children: any[]) =>
    typeof type === 'function' ? type(props) : { type, props, children };
  const runtime = (name: string) => {
    if (name === 'react') return { createElement };
    if (name === 'remotion') {
      return {
        Img: 'Img', AbsoluteFill: 'AbsoluteFill', staticFile: (src: string) => `/static/${src}`,
        useCurrentFrame: () => 20, useVideoConfig: () => ({ fps: 30, width: 1280, height: 720 }),
        interpolate: () => 1, spring: () => 1,
      };
    }
    return {
      SUBTITLE_BAR_HEIGHT: 100, SPRING_CONFIGS: {}, PALETTE: {}, FONT_SIZES: {}, FONT_FAMILY: 'sans-serif',
      staggerDelay: () => 0, resolveSvgItem: () => ({ shape: 'generic', label: '' }),
      builtinPropIdFor: () => undefined,
    };
  };
  new Function('require', 'exports', js)(runtime, exports);
  return exports.SlideScene({ data, index: 0 });
}

function imageSources(node: any): string[] {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(imageSources);
  return [...(node.type === 'Img' ? [node.props.src] : []), ...imageSources(node.children)];
}

describe('stage 2 named backgrounds and overlays', () => {
  let gen: AssetGenService;
  let visual: VisualAssetService;
  let generate: jest.SpyInstance;
  let append: jest.SpyInstance;
  const original = process.env.ASSET_GEN;
  const events = () => append.mock.calls.map((call) => JSON.parse(String(call[1])));
  const generatedIcon = (subject: string, layer: 'svg' | 'image' = 'svg') => ({
    staticPath: `.generated/assets/generated/${subject}.${layer}`, layer, provider: 'generated',
  });

  beforeEach(() => {
    delete process.env.ASSET_GEN;
    gen = new AssetGenService({ isConfigured: true } as any);
    jest.spyOn(gen as any, 'readCache').mockResolvedValue(null);
    generate = jest.spyOn(gen as any, 'generate').mockImplementation(
      async (_key: string, subject: string, style: any) =>
        generatedIcon(subject, style?.assetKind === 'overlay' ? 'svg' : 'svg'),
    );
    visual = new VisualAssetService(gen);
    jest.spyOn(visual as any, 'loadVectorManifest').mockResolvedValue({ assets: [] });
    // 空的本地库：默认环境素材也不存在，所有请求都会走到生成/占位。
    jest.spyOn(visual as any, 'loadLocalManifest').mockResolvedValue({ assets: [] });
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

  const environment = { background: '海底珊瑚礁', overlays: ['飘落的花瓣'] };

  it('generates a named background and named overlays, then feeds them to the renderer', async () => {
    const plan = await visual.resolveSceneEnvironment(environment, '海洋', undefined, {
      budget: new LessonAssetBudget(),
    });

    expect(plan.background).toMatchObject({
      provider: 'generated',
      kind: 'background',
      staticPath: '.generated/assets/generated/海底珊瑚礁.svg',
    });
    expect(plan.overlays.map((asset) => asset.staticPath)).toEqual([
      '.generated/assets/generated/飘落的花瓣.svg',
    ]);
    expect(plan.overlays[0].kind).toBe('overlay');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(events().every((event) => event.outcome === 'generated-rescued')).toBe(true);

    const tree = renderSlide({
      title: '海底', bgColor: '#fff', accentColor: '#0ff', layout: 'hero',
      narration: '海底有珊瑚礁。', backgroundAssetSrc: plan.background!.staticPath,
      overlayAssetSrc: plan.overlays.map((asset) => asset.staticPath),
    });
    expect(imageSources(tree)).toEqual([
      '/static/.generated/assets/generated/海底珊瑚礁.svg',
      '/static/.generated/assets/generated/飘落的花瓣.svg',
    ]);
  });

  it('tells the generator a background is a full scene, not a centered icon', async () => {
    // 本例要看真实绘制提示词：撤掉 generate mock，LLM 换成返回合法 SVG 的假客户端。
    generate.mockRestore();
    jest.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
    (gen as any).llmClient = {
      isConfigured: true,
      chatCompletion: jest.fn().mockResolvedValue({
        content: '<svg viewBox="0 0 256 256"><rect x="0" y="0" width="256" height="256" fill="#7fd4ff"/><circle cx="128" cy="128" r="60" fill="#ff8a5c"/></svg>',
        finishReason: 'stop',
      }),
    };
    await gen.generateSubjectIcon('海底珊瑚礁', { assetKind: 'background' });
    const prompt = (gen as any).llmClient.chatCompletion.mock.calls[0][0][0].content as string;
    expect(prompt).toContain('完整的儿童视频场景背景');
    expect(prompt).toContain('不透明的完整环境底色');
    expect(prompt).not.toContain('背景透明（不要画背景矩形）');

    (gen as any).llmClient.chatCompletion.mockClear();
    await gen.generateSubjectIcon('飘落的花瓣', { assetKind: 'overlay', svgOnly: true });
    const overlayPrompt = (gen as any).llmClient.chatCompletion.mock.calls[0][0][0].content as string;
    expect(overlayPrompt).toContain('背景透明');
    expect(overlayPrompt).not.toContain('完整的儿童视频场景背景');
  });

  it('keeps background, overlay and character caches in separate slots', () => {
    const character = gen.cacheKey('海底珊瑚礁');
    expect(gen.cacheKey('海底珊瑚礁', undefined, 'character')).toBe(character);
    expect(gen.cacheKey('海底珊瑚礁', undefined, 'background')).not.toBe(character);
    expect(gen.cacheKey('海底珊瑚礁', undefined, 'overlay')).not.toBe(character);
    expect(gen.cacheKey('海底珊瑚礁', undefined, 'overlay')).not.toBe(
      gen.cacheKey('海底珊瑚礁', undefined, 'background'),
    );
  });

  it('never substitutes an unrelated library image for a named background', async () => {
    (visual as any).loadLocalManifest.mockResolvedValue({ assets: [
      { kind: 'background', role: 'forest-day', staticPath: 'forest.svg', provider: 'local',
        license: 'cc0', width: 1920, height: 1080 },
    ] });
    (visual as any).loadVectorManifest.mockResolvedValue({ assets: [
      { kind: 'background', role: 'forest', aliases: ['森林'], staticPath: 'forest-vector.svg' },
    ] });

    const plan = await visual.resolveSceneEnvironment({ background: '海底珊瑚礁' }, '海洋');

    expect(plan.background).toMatchObject({ provider: 'generated' });
    expect(plan.background!.staticPath).not.toContain('forest');
  });

  it('uses the exact local background before spending a generation', async () => {
    (visual as any).loadLocalManifest.mockResolvedValue({ assets: [
      { kind: 'background', role: '海底珊瑚礁', staticPath: 'assets/lesson/backgrounds/reef.svg',
        provider: 'local', license: 'cc0', width: 1920, height: 1080 },
    ] });
    const plan = await visual.resolveSceneEnvironment({ background: '海底珊瑚礁' }, '海洋');
    expect(plan.background).toMatchObject({ provider: 'local', staticPath: 'assets/lesson/backgrounds/reef.svg' });
    expect(generate).not.toHaveBeenCalled();
  });

  it.each(['null', 'throw'])(
    'writes a labelled background placeholder when generation returns %s',
    async (mode) => {
      if (mode === 'throw') generate.mockRejectedValue(new Error('provider unavailable'));
      else generate.mockResolvedValue(null);

      const plan = await visual.resolveSceneEnvironment(environment, '海洋');
      const placeholder = plan.background!;
      expect(placeholder.provider).toBe('svgFallback');
      expect(placeholder.kind).toBe('background');
      const svg = decodeURIComponent(placeholder.staticPath);
      expect(placeholder.staticPath.startsWith('data:image/svg+xml,')).toBe(true);
      expect(svg).toContain('素材缺失');
      expect(svg).toContain('海底珊瑚礁');
      // 占位按 16:9 画布生成：整块背景用 contain 铺开时字仍可读。
      expect(svg).toContain('viewBox="0 0 1280 720"');
      // 占位是图形，不能把「素材缺失」四个字写成会被 SVG 校验拒掉的元素。
      expect(validateGeneratedSvg(svg).ok).toBe(false);
      expect(plan.overlays[0].provider).toBe('svgFallback');
      expect(events().filter((event) => event.kind === 'background')).toEqual([
        expect.objectContaining({
          subject: '海底珊瑚礁', outcome: 'placeholder-final', rescued: false,
          failureReason: mode === 'throw' ? 'generation-error' : 'generation-failed',
        }),
      ]);
      // 显式占位是最终产物，不能再退回任何外部/无关图片。
      expect((visual as any).resolveOpenverseAsset).not.toHaveBeenCalled();
      expect((visual as any).resolveWikimediaAsset).not.toHaveBeenCalled();
    },
  );

  it('reads the generation cache without generating, and clears the placeholder under local policy', async () => {
    const budget = new LessonAssetBudget();
    (gen as any).readCache.mockImplementation(async (...args: any[]) =>
      args.includes('海底珊瑚礁') ? { staticPath: 'cached-reef.svg', layer: 'svg' } : null);

    const cached = await visual.resolveSceneEnvironment({ background: '海底珊瑚礁' }, '海洋', undefined, {
      budget, allowExternalAssets: false,
    });
    expect(cached.background).toMatchObject({ provider: 'generated', staticPath: 'cached-reef.svg' });
    expect(generate).not.toHaveBeenCalled();

    (gen as any).readCache.mockResolvedValue(null);
    const local = await visual.resolveSceneEnvironment({ background: '海底珊瑚礁' }, '海洋', undefined, {
      budget, allowExternalAssets: false,
    });
    expect(local.background).toMatchObject({ provider: 'svgFallback', kind: 'background' });
    expect(decodeURIComponent(local.background!.staticPath)).toContain('海底珊瑚礁');
    expect(events().at(-1)?.failureReason).toBe('cache-miss-local-policy');
    expect(generate).not.toHaveBeenCalled();
  });

  it('leaves scenes without a declared environment untouched', async () => {
    const plan = await visual.resolveSceneEnvironment(sceneEnvironmentInput({ title: '没有环境' }), '海洋');
    expect(plan.background).toBeUndefined();
    expect(plan.overlays).toEqual([]);
    expect(generate).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it('keeps the existing default background and swim overlay for the quick-video path', async () => {
    (visual as any).loadLocalManifest.mockResolvedValue({ assets: [
      { kind: 'background', role: 'river', staticPath: 'river.svg', provider: 'local',
        license: 'cc0', width: 1920, height: 1080 },
      { kind: 'overlay', role: 'water-splash', staticPath: 'splash.svg', provider: 'local',
        license: 'cc0', width: 512, height: 256 },
    ] });
    const plan = await visual.resolveSceneVisualAssets({ action: 'swim' }, '游泳');
    expect(plan.background).toMatchObject({ role: 'river', provider: 'local' });
    expect(plan.overlays[0]).toMatchObject({ role: 'water-splash', provider: 'local' });
    expect(generate).not.toHaveBeenCalled();
  });

  it('consumes declared environments on the TopicVideo slide path', async () => {
    const renderer = new RemotionRenderService({} as any, {} as any, visual);
    jest.spyOn(renderer as any, 'generateNarrationAudioFiles').mockImplementation(async (data) => data);
    const result = await renderer.resolveComposition({
      topic: '海洋',
      visualStory: {
        scenes: [{
          title: '海底珊瑚礁', narration: '小鱼住在珊瑚礁里。', durationSec: 6,
          visual: { background: { name: '海底珊瑚礁' }, overlays: [{ name: '飘落的花瓣' }] },
        }],
      },
    });
    const [slide] = result.inputProps.slides;
    expect(slide.backgroundAssetSrc).toBe('.generated/assets/generated/海底珊瑚礁.svg');
    expect(slide.overlayAssetSrc).toEqual(['.generated/assets/generated/飘落的花瓣.svg']);
    expect(imageSources(renderSlide(slide))).toContain('/static/.generated/assets/generated/海底珊瑚礁.svg');
  });
});
