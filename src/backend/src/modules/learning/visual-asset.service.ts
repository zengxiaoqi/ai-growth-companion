import { appendAssetMiss } from './asset-miss-log';
import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import {
  type AnimalSubjectConfig,
  ANIMAL_SUBJECTS,
  CN_ANIMAL_MAP,
  getOrCreateAnimalConfig,
  animalVariantAssetPath,
  inferAnimalFromText,
  inferAnimalVariant,
} from './animal-subjects.config';
import { LESSON_NODE_ASSET_FAMILIES } from './lesson-node-assets.config';
import { declaredEnvironmentOf } from './video/environment-declaration';
import type { SceneGraph } from './video/scene-graph';
import type { FigureSpec } from './video/figure-spec';
import { AssetGenService, LessonAssetBudget, stripSvgOuter, type SvgContentBox } from './asset-gen.service';
import { PROP_BUILTIN_CANVAS, PROP_BUILTIN_MARKUP } from './video/stage-pure/prop-builtin-markup';
import type { PropGeometry } from './video/prop-geometry';
import { findScenePlaceRule, inferScenePlaceName } from './video/scene-place';

export type VisualAssetKind = 'character' | 'background' | 'overlay';

/**
 * 素材缺失的三种归因。三者对应三种完全不同的动作，混在一起就只能靠猜：
 * 补素材 / 修匹配器 / 接受降级。
 */
export type AssetMissReason =
  /** 库里真的没有（青草、石头、树根）：只能补素材，任何算法都救不了 */
  | 'not-in-library'
  /** 库里有弱相关项（松树→大树、桃花→花朵）：能用，但语义会失真，得人来定 */
  | 'degraded-candidate'
  /** 库里有强相关项却没命中（叫法不同）：匹配器的问题 */
  | 'no-match';

export type AssetMissVerdict = {
  reason: AssetMissReason;
  nearestRole?: string;
  nearestAlias?: string;
  /** 去掉虚词后能对上的最长连续字数，1=弱相关，≥2=强相关 */
  overlap: number;
};

/**
 * 算相似度时跳过的字。它们几乎出现在任何词组里，算进相似度只会误判：
 * 「小燕子」和「小鸟」共用一个「小」就判成"有相关项"，实际上库里根本没有燕子。
 */
const NEUTRAL_CHARS = new Set('的了在是我有和就不都一个上也很到小大子们这那什么着会开出来去'.split(''));

const stripNeutral = (s: string) =>
  s
    .split('')
    .filter((c) => !NEUTRAL_CHARS.has(c))
    .join('');

/** 最长公共连续子串长度（去掉虚词后）。只用于归因，不参与匹配决策 */
export function longestCommonRun(a: string, b: string): number {
  const x = stripNeutral(a);
  const y = stripNeutral(b);
  if (!x || !y) return 0;
  let prev = new Array(y.length + 1).fill(0) as number[];
  let cur = new Array(y.length + 1).fill(0) as number[];
  let best = 0;
  for (let i = 1; i <= x.length; i += 1) {
    for (let j = 1; j <= y.length; j += 1) {
      cur[j] = x[i - 1] === y[j - 1] ? prev[j - 1] + 1 : 0;
      if (cur[j] > best) best = cur[j];
    }
    const swap = prev;
    prev = cur;
    cur = swap;
  }
  return best;
}

/**
 * 给一次素材缺失归因。
 *
 * 只做判定，不做映射——匹配器不该"猜最近的"，那是另一件事（降级映射），
 * 要单独开关、单独验收。这里只回答"这次 miss 该记到哪一栏"。
 *
 * 判据要收得很紧，否则中文单字会把所有东西串成一团：
 * 第一版只看"有没有公共字"，于是「荷花」撞上「梅花鹿」、「稻草人」撞上「草莓」、
 * 「水蒸气」撞上「水稻」，全被误判成"库里有近似项"。
 * 现在：两字以上连续重叠，或者去掉虚词后完全相等，才算"库里有"；
 * 单个字的别名（花/树/鸟/雪）只能当降级候选，而且要覆盖一半以上才算。
 */
export function classifyAssetMiss(
  subject: string,
  aliases: Array<{ role: string; alias: string }>,
): AssetMissVerdict {
  const q = stripNeutral(subject);
  if (!q) return { reason: 'not-in-library', overlap: 0 };

  let bestRank = 0;
  let bestCoverage = 0;
  let bestRun = 0;
  let nearestRole: string | undefined;
  let nearestAlias: string | undefined;

  for (const item of aliases) {
    const a = stripNeutral(item.alias);
    if (!a) continue;
    const run = longestCommonRun(subject, item.alias);
    if (run === 0) continue;
    const coverage = run / Math.max(q.length, a.length);
    let rank = 0;
    if (q === a || run >= 2) rank = 2;
    else if (a.length <= 2 && coverage >= 0.5) rank = 1;
    if (rank === 0) continue;
    if (rank > bestRank || (rank === bestRank && coverage > bestCoverage)) {
      bestRank = rank;
      bestCoverage = coverage;
      bestRun = run;
      nearestRole = item.role;
      nearestAlias = item.alias;
    }
  }

  if (bestRank === 2) return { reason: 'no-match', nearestRole, nearestAlias, overlap: bestRun };
  if (bestRank === 1) {
    return { reason: 'degraded-candidate', nearestRole, nearestAlias, overlap: bestRun };
  }
  return { reason: 'not-in-library', overlap: 0 };
}

export type VisualAssetLicense = {
  license: string;
  licenseUrl?: string;
  creator?: string;
  sourceUrl?: string;
  landingUrl?: string;
};

export type VisualAsset = VisualAssetLicense & {
  id: string;
  kind: VisualAssetKind;
  role: string;
  staticPath: string;
  provider: 'local' | 'vector' | 'openverse' | 'wikimedia' | 'kenney' | 'svgFallback' | 'generated';
  width?: number;
  height?: number;
  qualityScore: number;
};

export type SceneVisualAssetPlan = {
  mainCharacter?: VisualAsset;
  background?: VisualAsset;
  overlays: VisualAsset[];
  sourceProvider: string;
  licenseInfo?: VisualAssetLicense;
  qualityScore: number;
};

export type VisualAssetResolutionOptions = {
  allowExternalAssets?: boolean;
  /** 连续场景：文生图已配置时优先生成底图/抠图主体，矢量图标只作兜底 */
  preferGenerated?: boolean;
  /** 场景契约声明的视觉风格（生成素材时生效；缺省即默认风格） */
  styleId?: string;
  budget?: LessonAssetBudget;
};

export type SceneEnvironmentInput = {
  background?: string | { name?: string; label?: string };
  /**
   * 幕的时段档位（day/night/…）。"在哪儿"（background 的名字）和"什么时候"
   * 是两个事实：地点能定位到库里已有场景图时，靠它选白天还是夜晚那版。
   * 缺省即白天，和既有默认档位一致。
   */
  backgroundType?: string;
  overlays?: Array<string | { name?: string; label?: string }>;
};

/**
 * 两条装配链共用声明入口；普通交互道具仍由 prop-art 链负责。
 *
 * 声明怎么读只有一处实现（`declaredEnvironmentOf`）：读法与"声明是否已定下环境"
 * 的判定必须在同一边，否则素材链和场地解析会各读一套，又回到"声明传了一半"。
 */
export function sceneEnvironmentInput(scene: any): SceneEnvironmentInput {
  const declared = declaredEnvironmentOf(scene);
  const rawBackground = scene?.background ?? scene?.visual?.background;
  // 显式声明优先（#165）；没有声明时从幕文本读具体地点（#168）——
  // 老分镜和没写 background 的模型输出同样不能退回默认公园。
  // abstract 是「不发生在任何地方」的显式声明，连地点词都不该把它拉回某个场景。
  const background = declared.background || (rawBackground?.type === 'abstract'
    ? undefined
    : scenePlaceNameFromScene(scene));
  return {
    ...(background ? { background } : {}),
    ...(typeof rawBackground?.type === 'string' ? { backgroundType: rawBackground.type } : {}),
    overlays: declared.overlays,
  };
}

/**
 * 素材库已有地点 → 既有环境档位。`night` 只影响森林：库里有 forest-night 这一版，
 * 其它地点没有夜间素材，仍用同一张（渲染层会按时段压暗）。
 */
function roleForPlaceHabitat(
  habitat: 'forest' | 'grassland' | 'river' | 'night',
  night: boolean,
): string {
  if (habitat === 'river') return 'river';
  if (habitat === 'grassland') return 'grassland';
  return night || habitat === 'night' ? 'forest-night' : 'forest-day';
}

/**
 * 幕文本里的具体地点名。
 *
 * 背景生成链只在**声明了地点**时才发请求，而分镜只写 background.type（时段/
 * 室内外）。这两个事实中间差着"在哪儿"，所以在这里补上：显式声明的 name
 * 永远优先（见上），没有声明时按通用地点词表从这一幕自己的文本里读。
 * 读不到就是 undefined —— 保持"没有明确地点就不生成"。
 */
function scenePlaceNameFromScene(scene: any): string | undefined {
  return inferScenePlaceName([
    scene?.title,
    scene?.narration,
    scene?.onScreenText,
    scene?.visualDescription,
    scene?.imagePrompt,
    scene?.visualPrompt,
    scene?.caption ?? scene?.visual?.caption,
  ]) || undefined;
}

type ResolveSceneInput = SceneEnvironmentInput & {
  id?: string;
  title?: string;
  narration?: string;
  visualDescription?: string;
  assetKey?: string;
  assetTags?: string[];
  action?: string;
  habitat?: string;
};

type LocalManifest = {
  version?: number;
  assets?: VisualAsset[];
};

type AssetRequest = {
  topic?: string;
  kind: VisualAssetKind;
  role: string;
  query: string;
  tags: string[];
  minWidth: number;
  minHeight: number;
  /** 用于在素材库里做语义检索的原始文本（中文主题句），不参与网络查询 */
  searchText?: string;
  /**
   * exact=true：query 本身就是一个具体名词（关系图节点），要求别名精确命中。
   * 关闭单字别名过滤，否则「雨」「云」「火」这类单字概念永远检索不到；
   * 同时禁止长别名做子串匹配，避免「水蒸气」被匹配成「水」。
   */
  exact?: boolean;
  /** 场景显式声明的环境名：精确命中或生成/明示占位；未声明的默认档位走旧解析。 */
  declared?: boolean;
};

type VectorManifestAsset = {
  id: string;
  kind: VisualAssetKind;
  role: string;
  category?: string;
  staticPath: string;
  provider?: string;
  license?: string;
  licenseUrl?: string;
  creator?: string;
  sourceUrl?: string;
  aliases?: string[];
  tags?: string[];
  width?: number;
  height?: number;
  qualityScore?: number;
};

type VectorManifest = {
  version?: number;
  license?: VisualAssetLicense;
  assets?: VectorManifestAsset[];
};

type AnimalSubject = string;

/** 单次场景解析（一张关系图/一份画板）里允许的素材生成次数上限 */
const MAX_GEN_PER_CALL = 6;

/**
 * 明确缺图占位：写清「素材缺失」和素材原名，而不是无字圆圈，也不拿无关图片顶替。
 *
 * 背景是整块画面（16:9），按图标的比例画一张小卡片会被 `object-fit: contain`
 * 缩成中间一个小方块；所以占位画布跟着用途走，字在成片里仍然可读。
 * data URI 无需写盘；标签必须 XML 转义。
 */
export function environmentPlaceholder(kind: VisualAssetKind, displayName: string): string {
  const label = String(displayName || '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const [width, height] = kind === 'background' ? [1280, 720] : [256, 256];
  const boxSize = kind === 'background' ? 40 : 18;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">` +
    `<rect x="${boxSize / 2}" y="${boxSize / 2}" width="${width - boxSize}" height="${height - boxSize}" rx="16" ` +
    'fill="#fff4df" stroke="#a76b19" stroke-width="3" stroke-dasharray="12 7"/>' +
    `<text x="${width / 2}" y="${height / 2 - 12}" text-anchor="middle" font-size="${kind === 'background' ? 40 : 22}">素材缺失</text>` +
    `<text x="${width / 2}" y="${height / 2 + 44}" text-anchor="middle" font-size="${kind === 'background' ? 32 : 18}">${label}</text>` +
    '</svg>';
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

@Injectable()
export class VisualAssetService {
  private readonly logger = new Logger(VisualAssetService.name);
  private readonly publicDir = path.resolve(__dirname, '../../../../video-remotion/public');
  private readonly localManifestPath = path.join(
    this.publicDir,
    'assets',
    'lesson',
    'manifest.json',
  );
  private readonly generatedAssetDir = path.join(this.publicDir, '.generated', 'assets');
  private readonly vectorManifestPath = path.join(this.publicDir, 'assets', 'vector', 'manifest.json');
  private localManifestCache: LocalManifest | null | undefined;
  private vectorManifestCache: VectorManifest | null | undefined;

  /** assetGen 可选：单测直接 new VisualAssetService() 时不启用生成层 */
  constructor(private readonly assetGen?: AssetGenService) {}

  async resolveSceneVisualAssets(
    scene: ResolveSceneInput,
    topic: string,
    signal?: AbortSignal,
    options: VisualAssetResolutionOptions = {},
  ): Promise<SceneVisualAssetPlan> {
    signal?.throwIfAborted();
    const requests = this.buildAssetRequests(scene, topic);
    const resolved = await Promise.all(requests.map(async (request) => {
      const asset = await this.resolveAsset(request, signal, options);
      signal?.throwIfAborted();
      if (!asset) await this.recordAssetMiss(request.searchText || request.query, topic, false, request.role, request.kind, 'scene-providers');
      if (asset && ['openverse', 'wikimedia', 'kenney'].includes(asset.provider)) {
        await this.recordAssetMiss(request.searchText || request.query, topic, false, request.role, request.kind, asset.provider, 'provider-rescued');
      }
      return asset;
    }));
    signal?.throwIfAborted();
    const assets = resolved.filter(Boolean) as VisualAsset[];
    const mainCharacter = assets.find((asset) => asset.kind === 'character');
    const background = assets.find((asset) => asset.kind === 'background');
    const overlays = assets.filter((asset) => asset.kind === 'overlay');
    const requiresCharacter = requests.some(
      (request) => request.kind === 'character' && request.role !== 'vector-subject',
    );
    const primary = mainCharacter || (!requiresCharacter ? background : undefined) || overlays[0];
    const provider = primary?.provider || 'svgFallback';
    const resolvedQualityScore = Math.max(
      ...assets.map((asset) => asset.qualityScore),
      provider === 'svgFallback' ? 35 : 0,
    );
    const qualityScore = (requiresCharacter && !mainCharacter) || mainCharacter?.provider === 'svgFallback' ? 35 : resolvedQualityScore;

    return {
      mainCharacter,
      background,
      overlays,
      sourceProvider: provider,
      licenseInfo: primary
        ? {
            license: primary.license,
            licenseUrl: primary.licenseUrl,
            creator: primary.creator,
            sourceUrl: primary.sourceUrl,
            landingUrl: primary.landingUrl,
          }
        : undefined,
      qualityScore,
    };
  }

  private buildAssetRequests(scene: ResolveSceneInput, topic: string): AssetRequest[] {
    const source = `${topic} ${scene.title || ''} ${scene.narration || ''} ${
      scene.visualDescription || ''
    } ${(scene.assetTags || []).join(' ')}`;
    const animal = this.inferAnimalSubject(source, scene.assetKey);
    const action = scene.action || 'explore';
    const requests: AssetRequest[] = [];

    if (animal) {
      const role = this.roleForAnimalAction(animal, action);
      requests.push({
        topic,
        kind: 'character',
        role,
        query: animal,
        searchText: source,
        exact: true,
        tags: [animal, role, action, 'animal'],
        minWidth: 256,
        minHeight: 200,
      });
    } else {
      // 非动物主题（水果、器物、交通工具、植物…）也从矢量库取一个具体主体，
      // 让画面讲的是「那个东西」而不是几何图形；抽象主题匹配不到时会返回 null，
      // 仍然回落到代码绘制的示意图，因此不会把「水循环」硬贴成一张表情图。
      requests.push({
        kind: 'character',
        role: 'vector-subject',
        query: source,
        searchText: source,
        tags: [scene.assetKey || 'topic', ...(scene.assetTags || [])],
        minWidth: 256,
        minHeight: 200,
      });
    }

    requests.push(...this.buildEnvironmentRequests(scene, topic, true));
    return requests;
  }

  /**
   * 只读取显式名称；不把颜色、时段或旁白猜成具体场景/装饰。
   *
   * 「显式」包括从幕文本读出来的地点名（见 scene-place.ts）：对它有两种处理，
   * 取决于素材库有没有这个地点——
   *  - 库里已有（森林/草原/河边）：走既有环境档位，复用作者画好的本地场景图
   *    （含 forest-night 昼夜变体），不重新生成；
   *  - 库里没有（沙滩/海底/雪地…）：按名字精确检索，找不到就生成，
   *    再不行给带原名的「素材缺失」占位，绝不拿无关的公园图顶替。
   */
  private buildEnvironmentRequests(
    scene: ResolveSceneInput, topic: string, includeDefaults = false,
  ): AssetRequest[] {
    const nameOf = (value: SceneEnvironmentInput['background']) =>
      (typeof value === 'string' ? value : value?.name || value?.label || '').trim();
    const habitat = scene.habitat || 'forest';
    const action = scene.action || 'explore';
    const roleForHabitat = (value: string) =>
      // 海边/水下是独立一档：它既不是森林白天的空地，也不是河岸的草坡。
      value === 'sea'
        ? 'sea'
        : value === 'river' || action === 'swim'
          ? 'river'
          : value === 'night'
            ? 'forest-night'
            : value === 'grassland'
              ? 'grassland'
              : 'forest-day';
    const backgroundRole = roleForHabitat(habitat);
    const backgroundName = nameOf(scene.background);
    const place = backgroundName ? findScenePlaceRule(backgroundName) : undefined;
    // 库里已有的地点走它自己的环境档位。夜间是"什么时候"而不是"在哪儿"：
    // 「夜晚的森林」仍然要用 forest-night，不能被地点名抹成白天。
    const night = scene.backgroundType === 'night' || habitat === 'night';
    const placeRole = place?.habitat
      ? roleForPlaceHabitat(place.habitat, night)
      : undefined;
    const requests: AssetRequest[] = [];
    if (backgroundName || includeDefaults) requests.push({
      topic,
      kind: 'background',
      role: placeRole || backgroundName || backgroundRole,
      // 声明了具体名字就按名字找；只有默认档位才用它的既有查询词（英文场景描述）。
      query: backgroundName || this.queryForRole(backgroundRole),
      // 库里已有这个地点时是普通档位检索（可按别名命中，含昼夜变体）；
      // 库里没有时名字就是唯一事实：精确命中，否则生成/明示占位。
      exact: Boolean(backgroundName) && !placeRole,
      declared: Boolean(backgroundName) && !placeRole,
      tags: backgroundName
        ? [...(place?.habitat ? [place.habitat, placeRole!] : []), backgroundName]
        : [backgroundRole, 'forest', 'nature', habitat],
      minWidth: 1280,
      minHeight: 720,
    });

    const declaredOverlays = (scene.overlays || []).map(nameOf).filter(Boolean);
    const overlays = declaredOverlays.length ? declaredOverlays
      : includeDefaults && action === 'swim' ? ['water-splash'] : [];
    for (const name of new Set(overlays)) {
      const declared = declaredOverlays.includes(name);
      requests.push({
        topic,
        kind: 'overlay',
        role: name,
        query: declared ? name : 'water splash transparent cc0',
        exact: declared,
        declared,
        tags: declared ? [] : ['water', 'splash', 'overlay'],
        minWidth: 256,
        minHeight: 128,
      });
    }

    return requests;
  }

  async resolveSceneEnvironment(
    scene: SceneEnvironmentInput, topic: string, signal?: AbortSignal,
    options: VisualAssetResolutionOptions = {},
  ): Promise<Pick<SceneVisualAssetPlan, 'background' | 'overlays'>> {
    const assets = await Promise.all(this.buildEnvironmentRequests(scene, topic).map(
      (request) => this.resolveAsset(request, signal, options),
    ));
    return { background: assets.find((asset) => asset?.kind === 'background') || undefined,
      overlays: assets.filter((asset): asset is VisualAsset => asset?.kind === 'overlay') };
  }

  private async resolveAsset(
    request: AssetRequest,
    signal?: AbortSignal,
    options: VisualAssetResolutionOptions = {},
  ): Promise<VisualAsset | null> {
    signal?.throwIfAborted();
    if (request.kind !== 'character' && request.declared) {
      if (options.preferGenerated && request.kind === 'background'
        && this.assetGen?.imageGenConfigured) {
        const generated = await this.generateNamedAsset(request.query, request.topic || '',
          request.role, signal, options, request.query, request.kind);
        if (generated.provider !== 'svgFallback') return generated;
      }
      const exact = { ...request, exact: true };
      const local = await this.findLocalAsset(exact, true) ||
        await this.resolveVectorAsset(exact) || await this.resolveKenneyAsset(exact);
      if (local) return local;
      return this.generateNamedAsset(request.query, request.topic || '', request.role,
        signal, options, request.query, request.kind);
    }
    // 明确的外观变体先于模糊别名匹配：白玉蜗牛、条纹蜗牛、缩壳状态都必须
    // 命中各自的本课 SVG，不能因为都含 "snail" 又退回同一张 generic 素材。
    if (request.kind === 'character') {
      const variant = this.resolveLocalAnimalVariant(request);
      if (variant) return variant;
    }
    // 主体优先走统一矢量库：同一套作者、同一套配色，跨场景形象天然一致。
    // 背景仍走带版式的本地场景图，网络素材只作为最后的补充。
    if (request.kind === 'character') {
      const vector = await this.resolveVectorAsset(request);
      if (vector) return vector;
      // 非动物主题是「先在矢量库里找具体主体」，找不到就交给代码示意图。
      // 这里不再去 Openverse/Wikimedia 拿实拍照片：一次中文长句检索既不可控，
      // 也会让每个抽象场景白等两次网络超时。
      if (request.role === 'vector-subject') return null;
    }

    // 未声明的默认环境档位保持旧顺序：矢量库 → 本地 → 外部 → kenney，
    // 找不到就返回 null 让渲染器用代码背景，不生成、不占位、不烧预算。
    if (request.kind !== 'character') {
      const vector = await this.resolveVectorAsset(request);
      if (vector) return vector;
    }

    const local = await this.findLocalAsset(request);
    if (local) {
      this.logger.log(
        `[resolveAsset] role="${request.role}" resolved via local: ${local.staticPath}`,
      );
      return local;
    }

    if (request.kind === 'character' && request.tags.includes('animal')) {
      return this.generateCharacter(request.query, request.topic || '', request.role, signal, options);
    }

    if (options.allowExternalAssets === false) {
      const kenney = await this.resolveKenneyAsset(request);
      if (kenney) return kenney;
      this.logger.warn(
        `[resolveAsset] role="${request.role}" unresolved locally — external asset lookup disabled`,
      );
      return null;
    }

    this.logger.debug(`[resolveAsset] role="${request.role}" not found locally, trying Openverse`);

    const openverse = await this.resolveOpenverseAsset(request, signal);
    if (openverse) return openverse;

    const wikimedia = await this.resolveWikimediaAsset(request, signal);
    if (wikimedia) return wikimedia;

    const kenney = await this.resolveKenneyAsset(request);
    if (kenney) return kenney;

    this.logger.warn(
      `[resolveAsset] role="${request.role}" unresolved: all providers returned null`,
    );
    return null;
  }

  private resolveLocalAnimalVariant(request: AssetRequest): VisualAsset | null {
    const source = String(request.searchText || request.query || '');
    const animal = inferAnimalFromText(source);
    if (!animal) return null;
    const variant = inferAnimalVariant(source, animal.id);
    const staticPath = animalVariantAssetPath(animal.id, variant);
    if (!staticPath) return null;
    return {
      id: `${animal.id}-${variant}`,
      kind: 'character',
      role: request.role,
      staticPath,
      provider: 'local',
      license: 'cc0',
      creator: 'lingxi lesson assets',
      width: 512,
      height: 512,
      qualityScore: 96,
    };
  }

  /** 主角、交互演员与原生模板角色共用精确主体解析，不用弱相关图片冒充。 */
  async resolveActorAsset(
    actor: { id?: string; label?: string; assetSrc?: string }, topic: string,
    signal?: AbortSignal, options: VisualAssetResolutionOptions = {},
  ): Promise<VisualAsset> {
    signal?.throwIfAborted();
    const animal = inferAnimalFromText(actor.label || '', actor.id);
    const subject = animal?.id || String(actor.label || actor.id || '').trim();
    const request: AssetRequest = {
      kind: 'character', role: 'interaction-actor', query: subject,
      searchText: actor.label || subject, tags: [subject], exact: true,
      minWidth: 0, minHeight: 0,
    };
    if (actor.assetSrc) return this.characterAsset(actor.assetSrc, request.role, 'local');
    const local = this.resolveLocalAnimalVariant(request) ||
      await this.resolveVectorAsset(request) ||
      (animal ? await this.findLocalAsset({ ...request, role: animal.config.defaultRole }) : null);
    if (local) return local;
    return this.generateCharacter(subject, topic, request.role, signal, options);
  }

  /** 通用页传的是完整名称，不能用旁白子串识别（如“兔子玩偶”）。 */
  async resolveSlideSubject(
    label: string, topic: string, options: VisualAssetResolutionOptions,
  ): Promise<VisualAsset> {
    const key = label.toLowerCase();
    const animalId = Object.prototype.hasOwnProperty.call(CN_ANIMAL_MAP, key) ? CN_ANIMAL_MAP[key]
      : ANIMAL_SUBJECTS.find((animal) => animal.keywords.includes(key))?.id ||
        Object.values(CN_ANIMAL_MAP).find((id) => id === key);
    const request: AssetRequest = {
      kind: 'character', role: 'slide-item', query: label, tags: [], exact: true,
      minWidth: 0, minHeight: 0,
    };
    if (options.preferGenerated && this.assetGen?.imageGenConfigured) {
      const generated = await this.generateCharacter(
        animalId || label, topic, request.role, undefined, options, label);
      if (generated.provider !== 'svgFallback') return generated;
    }
    const local = await this.resolveVectorAsset(request) ||
      await this.resolveVectorAsset({ ...request, kind: 'overlay' }) ||
      (animalId && await this.resolveVectorAsset({ ...request, query: animalId })) ||
      await this.findLocalAsset({ ...request,
        role: animalId ? getOrCreateAnimalConfig(animalId).defaultRole : label,
      }, true);
    return local || this.generateCharacter(animalId || label, topic, request.role, undefined, options, label);
  }

  private characterAsset(src: string, role: string, provider: VisualAsset['provider']): VisualAsset {
    return { id: `${provider}-${role}`, kind: 'character', role, staticPath: src,
      provider, license: provider === 'generated' ? 'generated' : 'cc0',
      qualityScore: provider === 'svgFallback' ? 35 : 84 };
  }

  private async generateCharacter(
    subject: string, topic: string, role: string, signal: AbortSignal | undefined,
    options: VisualAssetResolutionOptions, displayName = subject,
  ): Promise<VisualAsset> {
    return this.generateNamedAsset(subject, topic, role, signal, options, displayName, 'character');
  }

  private async generateNamedAsset(
    subject: string, topic: string, role: string, signal: AbortSignal | undefined,
    options: VisualAssetResolutionOptions, displayName: string, kind: VisualAssetKind,
  ): Promise<VisualAsset> {
    let failureReason = 'generation-unavailable';
    let generated: Awaited<ReturnType<AssetGenService['generateSubjectIcon']>> = null;
    try {
      if (this.assetGen) {
        const opts = { signal, styleId: options.styleId, budget: options.budget,
          ...(kind !== 'character' ? { assetKind: kind, svgOnly: kind === 'overlay' } : {}),
          onFailure: (reason: string) => { failureReason = reason; } };
        // 不改总开关语义：off 时不读生成缓存；local 策略只读缓存。
        if (this.assetGen.isEnabled) {
          generated = await this.assetGen.generateSubjectIcon(subject, { ...opts, cacheOnly: true });
          if (!generated && options.allowExternalAssets !== false) {
            failureReason = 'generation-failed';
            generated = await this.assetGen.generateSubjectIcon(subject, opts);
          }
        } else failureReason = 'generation-disabled';
      }
    } catch {
      signal?.throwIfAborted();
      failureReason = 'generation-error';
    }
    signal?.throwIfAborted();
    await this.recordAssetMiss(subject, topic, Boolean(generated), role, kind,
      generated ? `generated-${generated.layer}` : 'generated',
      generated ? 'generated-rescued' : 'placeholder-final', generated ? undefined : failureReason);
    if (generated) return { ...this.characterAsset(generated.staticPath, role, 'generated'), kind };
    return { ...this.characterAsset(environmentPlaceholder(kind, displayName), role, 'svgFallback'), kind };
  }

  /**
   * 关系图/画板按节点解析外观。先尊重节点自己的“白玉/条纹/缩壳”描述，
   * 只有 generic 节点才继承整幕上下文，避免一个场景里的多个蜗牛互相污染。
   */
  private resolveExplicitAnimalVariant(subject: string, contextText?: string): string | null {
    const animal = inferAnimalFromText(subject);
    if (!animal) return null;
    const ownVariant = inferAnimalVariant(subject, animal.id);
    const variant =
      ownVariant === 'generic' ? inferAnimalVariant(contextText || '', animal.id) : ownVariant;
    return animalVariantAssetPath(animal.id, variant);
  }

  private async findLocalAsset(request: AssetRequest, exactRole = false): Promise<VisualAsset | null> {
    const manifest = await this.loadLocalManifest();
    const assets = manifest?.assets || [];

    const matchCriteria = (asset: VisualAsset) =>
      asset.kind === request.kind &&
      (!asset.provider || asset.provider === 'local') &&
      this.isAllowedLicense(asset.license) &&
      this.meetsMinimumSize(asset, request);

    const exactMatch = assets.find((asset) => matchCriteria(asset) && asset.role === request.role);
    if (exactMatch) {
      return {
        ...exactMatch,
        provider: exactMatch.provider || 'local',
        qualityScore: exactMatch.qualityScore || 88,
      };
    }

    const animalPrefix = request.role.split('-')[0];
    if (!exactRole && animalPrefix && animalPrefix !== request.role) {
      const prefixMatch = assets.find(
        (asset) => matchCriteria(asset) && asset.role.startsWith(animalPrefix + '-'),
      );
      if (prefixMatch) {
        this.logger.log(
          `[findLocalAsset] 请求 "${request.role}" 未精确匹配，使用前缀兜底 "${prefixMatch.role}"`,
        );
        return {
          ...prefixMatch,
          provider: prefixMatch.provider || 'local',
          qualityScore: (prefixMatch.qualityScore || 88) - 2,
        };
      }
    }

    return null;
  }

  private async resolveKenneyAsset(request: AssetRequest): Promise<VisualAsset | null> {
    const manifest = await this.loadLocalManifest();
    const assets = manifest?.assets || [];
    const match = assets.find(
      (asset) =>
        asset.kind === request.kind &&
        asset.role === request.role &&
        asset.provider === 'kenney' &&
        this.isAllowedLicense(asset.license) &&
        this.meetsMinimumSize(asset, request),
    );
    if (!match) return null;
    return {
      ...match,
      provider: 'kenney',
      qualityScore: match.qualityScore || 74,
    };
  }

  /**
   * 关系图节点先按“这一张卡在讲什么”选图，再按动物外观选图。
   * 同一个 subject="蜗牛壳" 在“长大 / 花纹 / 缩壳 / 啄裂”四张卡里必须不同；
   * 规则本身在 lesson-node-assets.config.ts 里，加概念只加数据。
   */
  private resolveNodeTeachingAsset(node: SceneGraph['nodes'][number], contextText = ''): string | null {
    const subject = String(node.subject || node.label || '').trim();
    const label = String(node.label || '').trim();
    const nodeSemantics = `${label} ${subject}`;
    const family = LESSON_NODE_ASSET_FAMILIES.find((item) => item.subject.test(nodeSemantics));
    if (!family) return null;
    if (family.variantAnimal) {
      const ownVariant = inferAnimalVariant(nodeSemantics, family.variantAnimal);
      if (ownVariant !== 'generic') return animalVariantAssetPath(family.variantAnimal, ownVariant);
    }
    if (family.skipNode && family.skipNode.test(nodeSemantics)) return null;
    const nodeHit = family.node?.find((rule) => rule.pattern.test(nodeSemantics));
    if (nodeHit) return nodeHit.asset;
    if (family.context && !(family.skipContext && family.skipContext.test(contextText))) {
      const contextHit = family.context.find((rule) => rule.pattern.test(contextText));
      if (contextHit) return contextHit.asset;
    }
    return family.defaultAsset || null;
  }

  /**
   * 给关系图的每个节点找图标。找不到不是错误——渲染器会用占位形状顶上，
   * 画面结构（关系、箭头、标签）依然成立，只是图标退化成首字。
   * 但每次 miss 都记一笔，这是素材库该往哪儿扩的唯一依据。
   */
  async resolveGraphIcons(
    graph: SceneGraph,
    topic: string,
    contextText?: string,
    signal?: AbortSignal,
    options: VisualAssetResolutionOptions = {},
  ): Promise<Record<string, string>> {
    signal?.throwIfAborted();
    const icons: Record<string, string> = {};
    const budget = { left: MAX_GEN_PER_CALL };
    await Promise.all(
      graph.nodes.map(async (node) => {
        // 节点语义先于 generic 外观；明确的白玉/条纹变体仍由节点自己的词优先决定。
        const teachingAsset = this.resolveNodeTeachingAsset(node, contextText);
        if (teachingAsset) {
          icons[node.id] = teachingAsset;
          return;
        }
        // 节点自己的外观优先级最高；只有 generic 时才继承整幕状态。
        // 这样“白玉蜗牛 vs 花蜗牛”不会因为旁白提到缩壳，两张卡一起变成缩壳造型。
        const explicitVariant = this.resolveExplicitAnimalVariant(node.subject, contextText);
        if (explicitVariant) {
          icons[node.id] = explicitVariant;
          return;
        }
        const variantRequest: AssetRequest = {
          kind: 'character',
          role: 'graph-node',
          query: node.subject,
          tags: [node.subject],
          minWidth: 0,
          minHeight: 0,
          searchText: node.subject,
          exact: true,
        };
        const variant = this.resolveLocalAnimalVariant(variantRequest);
        if (variant) {
          icons[node.id] = variant.staticPath;
          return;
        }
        const resolved = await this.resolveSubjectIcon(node.subject, topic, budget, signal, options);
        signal?.throwIfAborted();
        if (resolved?.src) {
          icons[node.id] = resolved.src;
          // 生成救回的 miss 仍记一笔（带 rescued 标记）：这是素材库该往哪儿扩的依据
          if (resolved.generated) await this.recordAssetMiss(node.subject, topic, true, 'graph-node', 'character', resolved.layer);
          return;
        }
        await this.recordAssetMiss(node.subject, topic, false, 'graph-node', 'character', 'vector', 'placeholder-final', resolved?.failureReason);
      }),
    );
    return icons;
  }

  /**
   * 受控画板的 subjectIcon 解析：与关系图节点同一条查找链
   * （矢量库精确命中 → 生成层），解析结果写回 shape.iconSrc。
   * 解析不到不报错——渲染器画占位圆，几何结构依然成立。
   */
  async resolveFigureIcons(
    figure: FigureSpec,
    topic: string,
    contextText?: string,
    signal?: AbortSignal,
    options: VisualAssetResolutionOptions = {},
  ): Promise<void> {
    signal?.throwIfAborted();
    const icons = figure.shapes.filter((s) => s.kind === 'subjectIcon');
    if (icons.length === 0) return;
    const budget = { left: MAX_GEN_PER_CALL };
    const subjects = [...new Set(icons.map((s) => (s.kind === 'subjectIcon' ? s.subject : '')))].filter(Boolean);
    const resolved = new Map<string, string>();
    await Promise.all(
      subjects.map(async (subject) => {
        const explicitVariant = this.resolveExplicitAnimalVariant(subject, contextText);
        if (explicitVariant) {
          resolved.set(subject, explicitVariant);
          return;
        }
        const variant = this.resolveLocalAnimalVariant({
          kind: 'character',
          role: 'figure-subject',
          query: subject,
          tags: [subject],
          minWidth: 0,
          minHeight: 0,
          searchText: subject,
          exact: true,
        });
        if (variant) {
          resolved.set(subject, variant.staticPath);
          return;
        }
        const hit = await this.resolveSubjectIcon(subject, topic, budget, signal, options);
        signal?.throwIfAborted();
        if (hit?.src) {
          resolved.set(subject, hit.src);
          if (hit.generated) await this.recordAssetMiss(subject, topic, true, 'figure-subject', 'character', hit.layer);
        } else {
          await this.recordAssetMiss(subject, topic, false, 'figure-subject', 'character', 'vector', 'placeholder-final', hit?.failureReason);
        }
      }),
    );
    for (const shape of icons) {
      if (shape.kind !== 'subjectIcon') continue;
      const src = resolved.get(shape.subject);
      if (src) shape.iconSrc = src;
    }
  }

  /**
   * 道具用的内联几何（不是文件路径）。
   *
   * 走的是和关系图节点同一条生成链（矢量库→LLM 现画→验收→磁盘缓存），
   * 区别只有两点：只接受层1（矢量）——文生图产物是白底位图，贴到草地上
   * 就是一块白方块；返回内联 markup——道具画在 `Puppet2D` 的 `<svg>` 里，
   * 世界坐标中塞不进 HTML `<Img>`，也没有异步加载的余地。
   *
   * 返回的 `box` 是光栅化后量出来的真实占位（内容高度/底边/水平中心），
   * 渲染层据此定尺寸与落点；缺省时渲染层退回"居中占七成"的老假设。
   *
   * 与 `resolveSubjectIcon` 一样：生成不可用/失败返回 null，调用方回退占位件。
   */
  async loadPropSvg(
    subject: string,
    signal?: AbortSignal,
    options: VisualAssetResolutionOptions = {},
  ): Promise<{
    markup: string;
    canvas: number;
    box?: SvgContentBox;
    geometry?: PropGeometry;
  } | null> {
    signal?.throwIfAborted();
    const request: AssetRequest = {
      kind: 'character',
      role: 'graph-node',
      query: subject,
      tags: [subject],
      minWidth: 0,
      minHeight: 0,
      searchText: subject,
      exact: true,
    };
    // 本课矢量资产必须先于生成层：补出来的"蜗牛/树叶"应与关系图里的同一主体
    // 同形同色，也不能因为 ASSET_GEN=off 就退化成首字占位件。
    const local =
      this.resolveLocalAnimalVariant(request) ||
      (await this.resolveVectorAsset(request)) ||
      (await this.resolveVectorAsset({ ...request, kind: 'overlay' }));
    if (local) {
      const inline = await this.inlineLocalSvg(local.staticPath);
      if (inline) return inline;
    }
    const cacheOnly = options.allowExternalAssets === false;
    if (!this.assetGen || (!this.assetGen.isEnabled && !cacheOnly)) {
      await this.recordAssetMiss(subject, '', false, 'prop', 'character', 'vector', 'placeholder-final', 'generation-disabled');
      return null;
    }
    const styleId = options.styleId;
    let failureReason = 'generation-failed';
    const styleOpts = { ...(styleId ? { styleId } : {}), ...(options.budget ? {
      budget: options.budget, onFailure: (reason: string) => { failureReason = reason; },
    } : {}) };
    let generatedSvg: Awaited<ReturnType<AssetGenService['loadSubjectSvg']>>;
    try {
      generatedSvg = signal
        ? await this.assetGen.loadSubjectSvg(subject, signal, { cacheOnly, ...styleOpts })
        : await this.assetGen.loadSubjectSvg(subject, undefined, { cacheOnly, ...styleOpts });
    } catch (error) {
      signal?.throwIfAborted();
      await this.recordAssetMiss(subject, '', false, 'prop', 'character', 'generated-svg', 'placeholder-final', 'generation-error');
      throw error;
    }
    signal?.throwIfAborted();
    await this.recordAssetMiss(subject, '', Boolean(generatedSvg), 'prop', 'character', cacheOnly ? 'generated-cache-svg' : 'generated-svg',
      generatedSvg ? 'generated-rescued' : 'placeholder-final', generatedSvg ? undefined : failureReason);
    return generatedSvg;
  }

  /** 内置道具的几何：markup 来自渲染层事实源，光栅化一次后缓存（§6.2） */
  async loadBuiltinPropSvg(
    id: string,
  ): Promise<{ markup: string; canvas: number; geometry?: PropGeometry } | null> {
    const key = String(id || '').trim().toLowerCase();
    const markup = PROP_BUILTIN_MARKUP[key];
    if (!markup) {
      await this.recordAssetMiss(key, '', false, 'builtin-prop', 'character', 'builtin');
      return null;
    }
    const cached = this.builtinGeometryCache.get(key);
    if (cached) return cached;
    const pending = (async () => {
      const inner = `<g transform="translate(${PROP_BUILTIN_CANVAS / 2} ${PROP_BUILTIN_CANVAS / 2})">${markup}</g>`;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PROP_BUILTIN_CANVAS} ${PROP_BUILTIN_CANVAS}" width="${PROP_BUILTIN_CANVAS}" height="${PROP_BUILTIN_CANVAS}">${inner}</svg>`;
      const geometry = this.assetGen?.measureSvgDetails(svg, PROP_BUILTIN_CANVAS).geometry;
      return { markup: inner, canvas: PROP_BUILTIN_CANVAS, ...(geometry ? { geometry } : {}) };
    })();
    this.builtinGeometryCache.set(key, pending);
    return pending;
  }

  private readonly builtinGeometryCache = new Map<
    string,
    Promise<{ markup: string; canvas: number; geometry?: PropGeometry } | null>
  >();

  private async inlineLocalSvg(
    staticPath: string,
  ): Promise<{ markup: string; canvas: number; box?: SvgContentBox; geometry?: PropGeometry } | null> {
    const filePath = path.resolve(this.publicDir, staticPath);
    if (!filePath.startsWith(this.publicDir + path.sep)) return null;
    try {
      const raw = await fs.readFile(filePath, 'utf-8');
      const inner = stripSvgOuter(raw);
      if (!inner) return null;
      const details = this.assetGen?.measureSvgDetails(raw, inner.canvas);
      return {
        ...inner,
        box: details?.box || undefined,
        ...(details?.geometry ? { geometry: details.geometry } : {}),
      };
    } catch (error: any) {
      this.logger.warn(
        `[loadPropSvg] 本地矢量读取失败 "${staticPath}": ${error?.message || 'unknown'}`,
      );
      return null;
    }
  }

  /**
   * 单个具体主体的图标查找：先矢量库（character/overlay 两栏精确命中），
   * miss 再走生成层。budget 限制单次场景解析里的生成次数——素材生成是
   * 加分项，不能让一张 20 节点的图把出片拖进分钟级等待。
   */
  private async resolveSubjectIcon(
    subject: string,
    topic: string,
    budget: { left: number },
    signal?: AbortSignal,
    options: VisualAssetResolutionOptions = {},
  ): Promise<{ src: string; generated: boolean; layer?: string; failureReason?: string } | null> {
    signal?.throwIfAborted();
    const base: AssetRequest = {
      kind: 'character',
      role: 'graph-node',
      query: subject,
      tags: [subject],
      minWidth: 0,
      minHeight: 0,
      searchText: subject,
      exact: true,
    };
    const hit =
      (await this.resolveVectorAsset(base)) ||
      (await this.resolveVectorAsset({ ...base, kind: 'overlay' }));
    if (hit) return { src: hit.staticPath, generated: false };

    if (options.allowExternalAssets === false) return null;

    let failureReason = 'generation-disabled';
    if (this.assetGen?.isEnabled && (options.budget || budget.left > 0)) {
      if (!options.budget) budget.left -= 1;
      failureReason = 'generation-failed';
      const shared = options.budget ? { budget: options.budget,
        onFailure: (reason: string) => { failureReason = reason; } } : {};
      const styleId = options.styleId;
      let generated: Awaited<ReturnType<AssetGenService['generateSubjectIcon']>>;
      try {
        generated = styleId
        ? await this.assetGen.generateSubjectIcon(subject, {
            ...(signal ? { signal } : {}),
            styleId,
            ...shared,
          })
        : signal || options.budget
          ? await this.assetGen.generateSubjectIcon(subject, { ...(signal ? { signal } : {}), ...shared })
          : await this.assetGen.generateSubjectIcon(subject);
      } catch {
        signal?.throwIfAborted();
        failureReason = 'generation-error';
      }
      if (generated) return { src: generated.staticPath, generated: true, layer: `generated-${generated.layer}` };
    } else if (this.assetGen?.isEnabled && budget.left <= 0) {
      this.logger.warn(
        `[resolveSubjectIcon] "${subject}" (topic=${topic}) generation budget exhausted — placeholder fallback`,
      );
      failureReason = 'budget-exhausted';
    }
    return { src: '', generated: false, failureReason };
  }

  private async recordAssetMiss(
    subject: string, topic: string, rescued = false, role = 'graph-node',
    kind: VisualAssetKind = 'character', sourceLayer = 'vector',
    outcome = rescued ? 'generated-rescued' : 'placeholder-final',
    failureReason?: string,
  ): Promise<void> {
    try {
      const verdict = await this.classifyMiss(subject, kind, role);
      const category = verdict.reason === 'no-match' ? 'match-missing'
        : verdict.reason === 'degraded-candidate' ? 'degraded-candidate' : 'library-missing';
      await appendAssetMiss({
        category,
        outcome,
        role,
        kind,
        sourceLayer,
        subject,
        topic,
        reason: verdict.reason,
        ...(failureReason ? { failureReason } : {}),
        ...(verdict.nearestRole ? { nearest: verdict.nearestRole } : {}),
        ...(verdict.nearestAlias ? { nearestAlias: verdict.nearestAlias } : {}),
        overlap: verdict.overlap,
        rescued,
      });
    } catch (error: any) {
      // 缺失记录是运营信号，不是出片依赖，写不进去不能拖垮渲染
      this.logger.debug(`[recordAssetMiss] failed to append: ${error?.message || 'unknown'}`);
    }
  }

  /** 按用途汇集候选；图标/道具允许 character 与 overlay，背景不混入角色。 */
  private async classifyMiss(subject: string, kind: VisualAssetKind, role: string): Promise<AssetMissVerdict> {
    const manifest = await this.loadVectorManifest();
    const aliases: Array<{ role: string; alias: string }> = [];
    const icon = ['graph-node', 'figure-subject', 'prop'].includes(role);
    for (const asset of manifest?.assets || []) {
      if (icon ? !['character', 'overlay'].includes(asset.kind) : asset.kind !== kind) continue;
      for (const alias of asset.aliases || asset.tags || []) {
        aliases.push({ role: asset.role, alias: String(alias) });
      }
    }
    const local = await this.loadLocalManifest();
    for (const asset of local?.assets || []) {
      if (asset.kind === kind) aliases.push({ role: asset.role, alias: asset.role });
    }
    return classifyAssetMiss(subject, aliases);
  }

  private async resolveVectorAsset(request: AssetRequest): Promise<VisualAsset | null> {
    const manifest = await this.loadVectorManifest();
    const assets = (manifest?.assets || []).filter((asset) => asset.kind === request.kind);
    if (assets.length === 0) return null;

    const query = String(request.query || '')
      .toLowerCase()
      .trim();
    const haystack = [request.searchText || '', request.query, ...request.tags]
      .join(' ')
      .toLowerCase();
    if (!haystack.trim()) return null;

    let best: VectorManifestAsset | null = null;
    let bestScore = 0;
    let bestAlias = '';

    for (const asset of assets) {
      const aliases = asset.aliases || asset.tags || [];
      let score = 0;
      let hitAlias = '';
      for (const alias of aliases) {
        const needle = String(alias).toLowerCase().trim();
        if (!needle) continue;
        // exact：query 本身就是一个具体名词（道具壳、关系图节点），别名必须
        // 完全相等。子串匹配会让「苹果树」以「苹果」命中，把一整棵树画成
        // 一颗苹果——道具 id 与素材名同形时这是最常见的错画。
        if (request.exact) {
          if (query !== needle) continue;
        } else {
          // 单字别名只在完全相等时才算命中：否则「水蒸气」会被判成「水」
          if (needle.length < 2) continue;
          if (!haystack.includes(needle)) continue;
        }
        const weighted = needle.length;
        if (weighted > score) {
          score = weighted;
          hitAlias = needle;
        }
      }
      if (score > bestScore) {
        best = asset;
        bestScore = score;
        bestAlias = hitAlias;
      }
    }

    if (!best) return null;

    this.logger.log(
      `[resolveVectorAsset] role="${request.role}" matched "${best.role}" via alias "${bestAlias}" (${best.staticPath})`,
    );

    return {
      id: best.id,
      kind: best.kind,
      role: best.role,
      staticPath: best.staticPath,
      provider: 'vector',
      license: best.license || manifest?.license?.license || 'mit',
      licenseUrl: best.licenseUrl || manifest?.license?.licenseUrl,
      creator: best.creator || manifest?.license?.creator,
      sourceUrl: best.sourceUrl || manifest?.license?.sourceUrl,
      width: best.width || 1024,
      height: best.height || 1024,
      qualityScore: best.qualityScore || 90,
    };
  }

  private async loadVectorManifest(): Promise<VectorManifest | null> {
    if (this.vectorManifestCache !== undefined) return this.vectorManifestCache;
    try {
      const raw = await fs.readFile(this.vectorManifestPath, 'utf-8');
      const parsed = JSON.parse(raw) as VectorManifest;
      this.vectorManifestCache = parsed;
      return parsed;
    } catch {
      this.vectorManifestCache = null;
      return null;
    }
  }

  private async loadLocalManifest(): Promise<LocalManifest | null> {
    if (this.localManifestCache !== undefined) return this.localManifestCache;
    try {
      const raw = await fs.readFile(this.localManifestPath, 'utf-8');
      const parsed = JSON.parse(raw) as LocalManifest;
      this.localManifestCache = parsed;
      return parsed;
    } catch {
      this.localManifestCache = null;
      return null;
    }
  }

  private async resolveOpenverseAsset(request: AssetRequest, signal?: AbortSignal): Promise<VisualAsset | null> {
    const endpoint =
      process.env.OPENVERSE_IMAGE_API_URL || 'https://api.openverse.engineering/v1/images/';
    const url = new URL(endpoint);
    url.searchParams.set('q', request.query);
    url.searchParams.set('license', 'cc0');
    url.searchParams.set('page_size', '12');
    url.searchParams.set('mature', 'false');

    try {
      let response: Response;
      try {
        response = await fetch(url, { signal });
      } catch (fetchError: any) {
        throw new Error(
          `network request failed: ${fetchError?.message || 'unknown'}${
            fetchError?.cause ? ` (cause: ${fetchError.cause})` : ''
          }`,
        );
      }
      if (!response.ok) throw new Error(`status ${response.status}`);
      const payload = (await response.json()) as any;
      const candidate = (payload?.results || []).find((item: any) => {
        const width = Number(item?.width) || 0;
        const height = Number(item?.height) || 0;
        return (
          this.isAllowedLicense(item?.license) &&
          item?.mature !== true &&
          width >= request.minWidth &&
          height >= request.minHeight &&
          typeof item?.url === 'string'
        );
      });
      if (!candidate) return null;

      return await this.downloadAndCacheAsset(request, {
        provider: 'openverse',
        url: candidate.url,
        landingUrl: candidate.foreign_landing_url,
        sourceUrl: candidate.url,
        license: candidate.license,
        licenseUrl: candidate.license_url,
        creator: candidate.creator,
        width: Number(candidate.width),
        height: Number(candidate.height),
      }, signal);
    } catch (error: any) {
      signal?.throwIfAborted();
      this.logger.warn(
        `[VisualAssetService] Openverse lookup failed for ${request.role}: ${
          error?.message || 'unknown'
        }`,
      );
      return null;
    }
  }

  private async resolveWikimediaAsset(request: AssetRequest, signal?: AbortSignal): Promise<VisualAsset | null> {
    const url = new URL('https://commons.wikimedia.org/w/api.php');
    url.searchParams.set('action', 'query');
    url.searchParams.set('format', 'json');
    url.searchParams.set('origin', '*');
    url.searchParams.set('generator', 'search');
    url.searchParams.set('gsrnamespace', '6');
    url.searchParams.set('gsrsearch', request.query);
    url.searchParams.set('gsrlimit', '10');
    url.searchParams.set('prop', 'imageinfo');
    url.searchParams.set('iiprop', 'url|mime|size|extmetadata');

    try {
      let response: Response;
      try {
        response = await fetch(url, { signal });
      } catch (fetchError: any) {
        throw new Error(
          `network request failed: ${fetchError?.message || 'unknown'}${
            fetchError?.cause ? ` (cause: ${fetchError.cause})` : ''
          }`,
        );
      }
      if (!response.ok) throw new Error(`status ${response.status}`);
      const payload = (await response.json()) as any;
      const pages = Object.values(payload?.query?.pages || {}) as any[];
      for (const page of pages) {
        const info = page?.imageinfo?.[0];
        const metadata = info?.extmetadata || {};
        const license = String(metadata?.LicenseShortName?.value || metadata?.License?.value || '');
        if (!this.isAllowedLicense(license)) continue;
        const width = Number(info?.width) || 0;
        const height = Number(info?.height) || 0;
        if (width < request.minWidth || height < request.minHeight) continue;
        if (!String(info?.mime || '').startsWith('image/')) continue;
        if (!info?.url || typeof info.url !== 'string') continue;

        return await this.downloadAndCacheAsset(request, {
          provider: 'wikimedia',
          url: info.url,
          landingUrl: metadata?.ObjectURL?.value,
          sourceUrl: info.url,
          license,
          licenseUrl: metadata?.LicenseUrl?.value,
          creator: metadata?.Artist?.value,
          width,
          height,
        }, signal);
      }
      return null;
    } catch (error: any) {
      signal?.throwIfAborted();
      this.logger.warn(
        `[VisualAssetService] Wikimedia lookup failed for ${request.role}: ${
          error?.message || 'unknown'
        }`,
      );
      return null;
    }
  }

  private async downloadAndCacheAsset(
    request: AssetRequest,
    source: {
      provider: 'openverse' | 'wikimedia';
      url: string;
      landingUrl?: string;
      sourceUrl?: string;
      license: string;
      licenseUrl?: string;
      creator?: string;
      width?: number;
      height?: number;
    },
    signal?: AbortSignal,
  ): Promise<VisualAsset | null> {
    signal?.throwIfAborted();
    if (!this.isAllowedLicense(source.license)) return null;

    // Guard against missing/invalid URL early to avoid TypeError in inferExtension
    if (!source.url || typeof source.url !== 'string') {
      this.logger.warn(
        `[VisualAssetService] skipping download for ${request.role}: missing or invalid source URL`,
      );
      return null;
    }

    let key: string;
    let extension: string;
    let relativePath: string;
    let outputDir: string;
    let outputPath: string;

    try {
      key = createHash('sha1')
        .update(`${source.provider}:${source.url}:${request.role}`)
        .digest('hex')
        .slice(0, 16);
      extension = this.inferExtension(source.url);
      relativePath = `.generated/assets/${key}/${request.role}${extension}`;
      outputDir = path.join(this.generatedAssetDir, key);
      outputPath = path.join(outputDir, `${request.role}${extension}`);
    } catch (setupError: any) {
      this.logger.warn(
        `[VisualAssetService] failed to prepare download paths for ${request.role}: ${
          setupError?.message || 'unknown'
        }`,
      );
      return null;
    }

    try {
      await fs.access(outputPath);
      const existing = await this.readGeneratedManifestEntry(relativePath);
      if (existing) {
        signal?.throwIfAborted();
        return existing;
      }
    } catch {
      // download below
    }

    try {
      let response: Response;
      try {
        response = await fetch(source.url, { signal });
      } catch (fetchError: any) {
        // Network errors (ECONNREFUSED, ENOTFOUND, DNS failures, etc.)
        // often surface as TypeError from undici/fetch
        throw new Error(
          `network request failed: ${fetchError?.message || 'unknown'}${
            fetchError?.cause ? ` (cause: ${fetchError.cause})` : ''
          }`,
        );
      }

      if (!response.ok) {
        throw new Error(`download status ${response.status}`);
      }
      const contentType = response.headers?.get?.('content-type') || '';
      if (!contentType.startsWith('image/') && !source.url.match(/\.(svg|png|jpe?g|webp)(\?|$)/i)) {
        throw new Error(`non-image content type ${contentType || 'unknown'}`);
      }

      let buffer: Buffer;
      try {
        buffer = Buffer.from(await response.arrayBuffer());
      } catch (bodyError: any) {
        throw new Error(`failed to read response body: ${bodyError?.message || 'unknown'}`);
      }

      if (buffer.length < 512) throw new Error('image payload too small');

      await fs.mkdir(outputDir, { recursive: true });
      signal?.throwIfAborted();
      await fs.writeFile(outputPath, buffer);
      signal?.throwIfAborted();

      const asset: VisualAsset = {
        id: `${source.provider}-${key}`,
        kind: request.kind,
        role: request.role,
        staticPath: relativePath,
        provider: source.provider,
        license: String(source.license).toLowerCase(),
        licenseUrl: source.licenseUrl,
        creator: this.stripHtml(source.creator),
        sourceUrl: source.sourceUrl || source.url,
        landingUrl: source.landingUrl,
        width: source.width,
        height: source.height,
        qualityScore: request.kind === 'background' ? 78 : 82,
      };
      await this.appendGeneratedManifest(asset);
      this.logger.log(
        `[VisualAssetService] cached ${request.role} from ${source.provider}, license=${asset.license}, path=${asset.staticPath}`,
      );
      return asset;
    } catch (error: any) {
      signal?.throwIfAborted();
      this.logger.warn(
        `[VisualAssetService] asset download failed for ${request.role} (${source.url}): ${
          error?.message || 'unknown'
        }`,
      );
      return null;
    }
  }

  private async readGeneratedManifestEntry(staticPath: string): Promise<VisualAsset | null> {
    try {
      const manifest = await this.readGeneratedManifest();
      return manifest.assets.find((asset) => asset.staticPath === staticPath) || null;
    } catch {
      return null;
    }
  }

  private async appendGeneratedManifest(asset: VisualAsset): Promise<void> {
    const manifest = await this.readGeneratedManifest();
    const assets = manifest.assets.filter((item) => item.staticPath !== asset.staticPath);
    assets.push({ ...asset, downloadedAt: new Date().toISOString() } as any);
    await fs.mkdir(this.generatedAssetDir, { recursive: true });
    await fs.writeFile(
      path.join(this.generatedAssetDir, 'asset-manifest.json'),
      JSON.stringify({ version: 1, assets }, null, 2),
      'utf-8',
    );
  }

  private async readGeneratedManifest(): Promise<{ assets: VisualAsset[] }> {
    try {
      const raw = await fs.readFile(
        path.join(this.generatedAssetDir, 'asset-manifest.json'),
        'utf-8',
      );
      const parsed = JSON.parse(raw);
      return { assets: Array.isArray(parsed.assets) ? parsed.assets : [] };
    } catch {
      return { assets: [] };
    }
  }

  private queryForRole(role: string): string {
    const queries: Record<string, string> = {
      'tiger-standing': 'tiger standing',
      'tiger-running': 'tiger running',
      'tiger-swimming': 'tiger swimming',
      'tiger-roaring': 'tiger roaring',
      'rabbit-standing': 'rabbit',
      'rabbit-eating': 'rabbit eating',
      'rabbit-jumping': 'rabbit jumping',
      'rabbit-listening': 'rabbit',
      'forest-day': 'sunlit forest landscape',
      'forest-night': 'night forest',
      grassland: 'grassland meadow',
      river: 'forest river',
      sea: 'sandy beach by the sea',
      'water-splash': 'water splash',
    };
    if (queries[role]) return queries[role];
    // For animal roles not in the hardcoded map, build a better query
    const animalMatch = role.match(
      /^([a-z]+(?:-[a-z]+)?)-(standing|running|swimming|eating|jumping|exploring|roaring|climbing)/,
    );
    if (animalMatch) {
      const animal = animalMatch[1];
      const verb = animalMatch[2] === 'standing' ? 'illustration cartoon' : animalMatch[2];
      return `${animal} animal ${verb} educational`;
    }
    return role.replace(/-/g, ' ');
  }

  private accentColorForAnimal(animalId: string): string | null {
    const config = ANIMAL_SUBJECTS.find((s) => s.id === animalId);
    return config?.accentColor ?? null;
  }

  private inferAnimalSubject(source: string, assetKey?: string): AnimalSubject | null {
    const result = inferAnimalFromText(source, assetKey);
    return result?.id ?? null;
  }

  private findAnimalConfig(animalId: string): AnimalSubjectConfig | undefined {
    return ANIMAL_SUBJECTS.find((s) => s.id === animalId);
  }

  private roleForAnimalAction(animal: AnimalSubject, action: string): string {
    const config = this.findAnimalConfig(animal);
    if (config) {
      return config.actionRoles[action] || config.defaultRole;
    }
    // Generic: "dolphin-jumping", "elephant-running", etc.
    return `${animal}-${action}`;
  }

  private meetsMinimumSize(asset: VisualAsset, request: AssetRequest): boolean {
    const width = Number(asset.width) || 0;
    const height = Number(asset.height) || 0;
    return width >= request.minWidth && height >= request.minHeight;
  }

  private inferExtension(url: string): string {
    if (!url || typeof url !== 'string') return '.jpg';
    const match = url.match(/\.(svg|png|jpe?g|webp)(?:\?|#|$)/i);
    if (!match) return '.jpg';
    const ext = match[1].toLowerCase();
    return ext === 'jpeg' ? '.jpg' : `.${ext}`;
  }

  private isAllowedLicense(value: unknown): boolean {
    const license = String(value || '').toLowerCase();
    return (
      license === 'cc0' ||
      license.includes('cc0') ||
      license.includes('public domain') ||
      license.includes('pdm') ||
      license.includes('cc by') ||
      license.includes('cc-by') ||
      license.includes('cc by-sa') ||
      license.includes('cc-by-sa') ||
      license.includes('attribution')
    );
  }

  private hasAny(source: string, terms: string[]): boolean {
    const lowered = source.toLowerCase();
    return terms.some((term) => lowered.includes(term.toLowerCase()));
  }

  private stripHtml(value?: string): string | undefined {
    if (!value) return undefined;
    return (
      String(value)
        .replace(/<[^>]+>/g, '')
        .trim() || undefined
    );
  }
}
