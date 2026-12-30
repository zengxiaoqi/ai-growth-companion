import { promises as fs } from 'fs';
import { AssetGenService } from '../../src/modules/learning/asset-gen.service';
import { VisualAssetService } from '../../src/modules/learning/visual-asset.service';
import { assetSwitchStatus } from '../../src/modules/learning/asset-switch-status';

describe('asset stage zero observability', () => {
  let service: VisualAssetService;
  let append: jest.SpyInstance;
  const events = () => append.mock.calls.map((call) => JSON.parse(String(call[1])));
  beforeEach(() => {
    append = jest.spyOn(fs, 'appendFile').mockResolvedValue(undefined);
    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
    service = new VisualAssetService();
    jest.spyOn(service as any, 'loadVectorManifest').mockResolvedValue({ assets: [] });
    jest.spyOn(service as any, 'loadLocalManifest').mockResolvedValue({ assets: [] });
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['not-in-library', 'library-missing'],
    ['no-match', 'match-missing'],
    ['degraded-candidate', 'degraded-candidate'],
  ])('preserves attribution %s as category %s', async (reason, category) => {
    jest.spyOn(service as any, 'classifyMiss').mockResolvedValue({ reason, overlap: 2 });
    await (service as any).recordAssetMiss('主体', '主题', true, 'figure-subject', 'character', 'generated-svg');
    expect(events()[0]).toMatchObject({ category, reason, outcome: 'generated-rescued',
      subject: '主体', topic: '主题', role: 'figure-subject', sourceLayer: 'generated-svg', rescued: true });
  });

  it('records main, background and overlay misses without enabling providers', async () => {
    const resolve = jest.spyOn(service as any, 'resolveAsset').mockResolvedValue(null);
    await service.resolveSceneVisualAssets({ action: 'swim' }, '未知主体', undefined, { allowExternalAssets: false });
    expect(events().map((e) => e.kind)).toEqual(['character', 'background', 'overlay']);
    expect(events().every((e) => e.category === 'library-missing' && e.outcome === 'placeholder-final')).toBe(true);
    expect(resolve).toHaveBeenCalledTimes(3);
  });

  it('distinguishes external rescue from a final placeholder', async () => {
    jest.spyOn(service as any, 'resolveAsset').mockResolvedValue({ kind: 'character', provider: 'openverse', qualityScore: 80 });
    await service.resolveSceneVisualAssets({}, '未知主体');
    expect(events().every((e) => e.outcome === 'provider-rescued' && e.sourceLayer === 'openverse')).toBe(true);
  });

  it('covers graph, figure and disabled prop paths', async () => {
    await service.resolveGraphIcons({ nodes: [{ id: 'n', subject: '未知主体' }] } as any, '主题');
    await service.resolveFigureIcons({ shapes: [{ kind: 'subjectIcon', subject: '未知主体' }] } as any, '主题');
    await expect(service.loadPropSvg('未知主体')).resolves.toBeNull();
    expect(events().map((e) => e.role)).toEqual(['graph-node', 'figure-subject', 'prop']);
  });

  it('records svg prop rescue while preserving cache-only options', async () => {
    const loadSubjectSvg = jest.fn().mockResolvedValue({ markup: '<path/>', canvas: 256 });
    const props = new VisualAssetService({ isEnabled: false, loadSubjectSvg } as any);
    jest.spyOn(props as any, 'loadVectorManifest').mockResolvedValue({ assets: [] });
    jest.spyOn(props as any, 'loadLocalManifest').mockResolvedValue({ assets: [] });
    await props.loadPropSvg('未知主体', undefined, { allowExternalAssets: false });
    expect(loadSubjectSvg).toHaveBeenCalledWith('未知主体', undefined, { cacheOnly: true });
    expect(events()[0]).toMatchObject({ role: 'prop', outcome: 'generated-rescued', sourceLayer: 'generated-cache-svg' });
  });

  it('records generated figure rescue once per distinct subject', async () => {
    const generateSubjectIcon = jest.fn().mockResolvedValue({ staticPath: 'generated.png', layer: 'image' });
    const icons = new VisualAssetService({ isEnabled: true, generateSubjectIcon } as any);
    jest.spyOn(icons as any, 'loadVectorManifest').mockResolvedValue({ assets: [] });
    jest.spyOn(icons as any, 'loadLocalManifest').mockResolvedValue({ assets: [] });
    const figure = { shapes: [
      { kind: 'subjectIcon', subject: '未知主体' }, { kind: 'subjectIcon', subject: '未知主体' },
    ] } as any;
    await icons.resolveFigureIcons(figure, '主题');
    expect(generateSubjectIcon).toHaveBeenCalledTimes(1);
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ outcome: 'generated-rescued', sourceLayer: 'generated-image' });
    expect(figure.shapes.every((shape: any) => shape.iconSrc === 'generated.png')).toBe(true);
  });

  it('does not record successful library resolution', async () => {
    jest.spyOn(service as any, 'resolveVectorAsset').mockResolvedValue({ staticPath: 'library.svg' });
    await service.resolveGraphIcons({ nodes: [{ id: 'n', subject: '未知主体' }] } as any, '主题');
    expect(append).not.toHaveBeenCalled();
  });

  it('does not mix background attribution with character aliases', async () => {
    (service as any).loadVectorManifest.mockResolvedValue({ assets: [{ kind: 'character', role: 'test', aliases: ['未知主体'] }] });
    await (service as any).recordAssetMiss('未知主体', '', false, 'background', 'background');
    expect(events()[0].category).toBe('library-missing');
  });

  it.each(['classification', 'mkdir', 'append'])('isolates %s failures', async (failure) => {
    if (failure === 'classification') jest.spyOn(service as any, 'classifyMiss').mockRejectedValue(new Error('unreadable'));
    if (failure === 'mkdir') (fs.mkdir as jest.Mock).mockRejectedValue(new Error('readonly'));
    if (failure === 'append') append.mockRejectedValue(new Error('full'));
    await expect(service.resolveGraphIcons({ nodes: [{ id: 'n', subject: '未知主体' }] } as any, '主题')).resolves.toEqual({});
  });

  it('does not classify cancellation as a miss', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(service.loadPropSvg('未知主体', controller.signal)).rejects.toThrow();
    expect(append).not.toHaveBeenCalled();
  });

  it('records the existing generation-only activity fallback', async () => {
    const gen = new AssetGenService({ isConfigured: false } as any);
    jest.spyOn(gen, 'generateSubjectIcon').mockResolvedValue(null);
    await expect(gen.loadActivityImage('未知主体')).resolves.toBeNull();
    expect(events()[0]).toMatchObject({ category: 'generation-only', role: 'activity-image', outcome: 'placeholder-final' });
  });
});

describe('asset startup switches', () => {
  it('reports defaults without requiring an image credential for svg', () => {
    expect(assetSwitchStatus({ isConfigured: true }, {})).toMatchObject({
      assetGen: 'on', propGen: 'off', sceneContractV2: 'off', imageGen: 'off', vision: 'off',
    });
  });
  it.each(['off', 'OFF', 'false', ''])('matches existing ASSET_GEN semantics for %s', (value) => {
    expect(assetSwitchStatus({ isConfigured: true }, { ASSET_GEN: value }).assetGen).toBe(value === 'off' ? 'off' : 'on');
  });
  it('requires both prop flags and the llm for effective generation', () => {
    expect(assetSwitchStatus({ isConfigured: false }, { PROP_GEN: 'ON', SCENE_CONTRACT_V2: 'on', IMAGE_GEN_API_URL: 'secret', IMAGE_GEN_API_KEY: 'secret' }))
      .toMatchObject({ assetGen: 'off', propGen: 'on', sceneContractV2: 'on', imageGen: 'off', imageCredential: 'configured' });
    expect(assetSwitchStatus({ isConfigured: true }, { SCENE_CONTRACT_V2: 'on' }).sceneContractV2).toBe('off');
  });
  it('logs one structured startup line without configuration values', () => {
    const gen = new AssetGenService({ isConfigured: true, visionModel: 'private-model' } as any);
    const log = jest.spyOn((gen as any).logger, 'log').mockImplementation(() => undefined);
    gen.onApplicationBootstrap();
    expect(log).toHaveBeenCalledTimes(1);
    const value = JSON.parse(String(log.mock.calls[0][0]));
    expect(value.event).toBe('asset-switch-status');
    expect(Object.entries(value).filter(([key]) => key !== 'event').every(([, status]) => ['on', 'off', 'configured'].includes(String(status)))).toBe(true);
    expect(JSON.stringify(value)).not.toContain('private-model');
    log.mockRestore();
  });
});
