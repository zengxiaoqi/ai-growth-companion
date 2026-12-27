/**
 * Blender 模板镜像表与动作目录派生。
 *
 * 为什么单独一个叶子模块：契约层（scene-interaction / action3d-registry）要从这张表
 * 派生「能声明什么动作、每个动作配什么布景、默认几何与时长」，Job 层（blender-job）
 * 要用同一张表构造与校验 Job。两边都依赖它，它谁也不依赖——契约层引用 Job 层会绕成环。
 *
 * 镜像表与 `src/blender-renderer/blender/registry.json` 逐项对账
 * （见 `blender-registry.spec.ts`）。后端单独部署、不能读 worker 的包，所以保留这张表；
 * 表里多一个模板就是多一处声明，契约层与 Job 层的所有 per-motion 知识都由它派生。
 */

export type BlenderParamType = 'vec3' | 'number' | 'integer' | 'boolean' | 'object';

export interface BlenderParamSpec {
  readonly type: BlenderParamType;
  /** 缺省表示 Job 必须显式给出该参数 */
  readonly default?: unknown;
  readonly min?: number | readonly number[];
  readonly max?: number | readonly number[];
  readonly fields?: Readonly<Record<string, BlenderParamSpec>>;
}

export interface BlenderConstraintSpec {
  readonly type: 'minAxisDistance';
  readonly params: readonly [string, string];
  readonly axis: number;
  readonly min: number;
}

export interface BlenderTemplateSpec {
  readonly id: string;
  readonly assetSetVersion: string;
  readonly motion: string;
  readonly actorId: string;
  readonly propId: string;
  readonly defaultDurationFrames: number;
  /**
   * 契约是否把这个动作暴露给分镜（默认 true）。它是**契约策略**，不是渲染事实，
   * 所以只存在于后端镜像，不写进 registry.json：模板能渲染不等于该让模型声明。
   */
  readonly declarable?: boolean;
  readonly params: Readonly<Record<string, BlenderParamSpec>>;
  readonly constraints: readonly BlenderConstraintSpec[];
}

/** registry.json 的后端镜像；字段与范围必须逐项一致（见 blender-registry.spec.ts）。 */
export const BLENDER_TEMPLATES = [
  {
    id: 'bear-slide',
    assetSetVersion: 'bear-v1',
    motion: 'slide',
    actorId: 'bear',
    propId: 'slide',
    defaultDurationFrames: 90,
    params: {
      start: {
        type: 'vec3',
        default: [0.66, 2.6, 0],
        min: [-2, 0.2, -0.5],
        max: [6, 3.5, 0.5],
      },
      end: {
        type: 'vec3',
        default: [4.26, 0.3, 0],
        min: [-2, 0.2, -0.5],
        max: [6, 3.5, 0.5],
      },
    },
    constraints: [{ type: 'minAxisDistance', params: ['start', 'end'], axis: 0, min: 1 }],
  },
  {
    id: 'bear-dribble',
    assetSetVersion: 'bear-v1',
    motion: 'dribble',
    actorId: 'bear',
    propId: 'ball',
    defaultDurationFrames: 96,
    params: {
      bounce: {
        type: 'object',
        default: { periodFrames: 18, height: 0.62 },
        fields: {
          periodFrames: { type: 'integer', min: 6, max: 48 },
          height: { type: 'number', min: 0.2, max: 1 },
        },
      },
      ballRestY: { type: 'number', default: 0.27, min: 0.1, max: 0.45 },
    },
    constraints: [],
  },
  {
    id: 'plant-growth',
    assetSetVersion: 'plant-v1',
    motion: 'grow',
    actorId: 'plant',
    propId: 'pot',
    defaultDurationFrames: 120,
    params: {
      bloom: { type: 'boolean', default: true },
    },
    constraints: [],
  },
  {
    id: 'magnet-attract',
    assetSetVersion: 'magnet-v1',
    motion: 'attract',
    actorId: 'magnet',
    propId: 'magnet',
    defaultDurationFrames: 96,
    params: {
      objects: { type: 'integer', default: 2, min: 1, max: 3 },
      distance: { type: 'number', default: 1.6, min: 0.8, max: 2.5 },
      staggerFrames: { type: 'integer', default: 12, min: 0, max: 30 },
    },
    constraints: [],
  },
  {
    // 模板资产已就位（worker 可渲染），但是否让分镜声明这个动作取决于 A/B 结论：
    // `declarable: false` 期间契约不暴露它，改成 true 不需要改任何代码。
    id: 'water-cycle',
    assetSetVersion: 'water-v1',
    motion: 'cycle',
    actorId: 'water',
    propId: 'water',
    defaultDurationFrames: 240,
    declarable: false,
    params: {
      drops: { type: 'integer', default: 6, min: 1, max: 8 },
      rain: { type: 'integer', default: 8, min: 1, max: 12 },
    },
    constraints: [],
  },
] as const satisfies readonly BlenderTemplateSpec[];

export type BlenderTemplateId = (typeof BLENDER_TEMPLATES)[number]['id'];

/** 镜像表里登记过的全部动作（含未暴露给分镜的） */
export type BlenderMotion = (typeof BLENDER_TEMPLATES)[number]['motion'];

export const BLENDER_TEMPLATE_IDS: readonly BlenderTemplateId[] = BLENDER_TEMPLATES.map(
  (template) => template.id,
);

export const BLENDER_TEMPLATES_BY_ID: ReadonlyMap<string, BlenderTemplateSpec> = new Map(
  BLENDER_TEMPLATES.map((template) => [template.id, template]),
);

/** 未登记的组合一律返回 null，由调用方报错，不落到"最后一个已知分支"。 */
export function templateForActorAndMotion(actorId: string, motion: string): BlenderTemplateId | null {
  const match = BLENDER_TEMPLATES.find(
    (template) => template.motion === motion && template.actorId === actorId,
  );
  return match?.id ?? null;
}

/** 缓存键只知道 motion：同一 motion 可能有多个模板，全部计入，未登记的返回空数组。 */
export function templateIdsForMotion(motion: string): BlenderTemplateId[] {
  return BLENDER_TEMPLATES.filter((template) => template.motion === motion).map(
    (template) => template.id,
  );
}

/**
 * 一个动作在契约层的全部知识：能配哪些布景、默认几何与默认时长。
 *
 * `start` / `end` / `bounce` / `ballRestY` 是三维舞台的**几何约定**（起点、终点、
 * 弹跳、静置高度），不是某个动作的专属知识：任何模板都可以在 params 里声明它们，
 * 目录按名字读取，没声明就留空——默认引擎的三维舞台只演它认识的那几个动作
 * （见 scene-interaction 的 STAGE_3D_MOTIONS）。
 */
export interface MotionCatalogEntry {
  readonly motion: string;
  readonly propIds: readonly string[];
  readonly durationFrames: number;
  readonly start: [number, number, number];
  readonly end: [number, number, number];
  readonly bounce?: { periodFrames: number; height: number };
  readonly ballRestY?: number;
}

function vec3Default(
  params: Readonly<Record<string, BlenderParamSpec>>,
  name: string,
): [number, number, number] | undefined {
  const value = params[name]?.default;
  if (!Array.isArray(value) || value.length !== 3) return undefined;
  const numbers = value.map((item) => Number(item));
  if (numbers.some((item) => !Number.isFinite(item))) return undefined;
  return [numbers[0], numbers[1], numbers[2]];
}

function numberDefault(
  params: Readonly<Record<string, BlenderParamSpec>>,
  name: string,
): number | undefined {
  const value = params[name]?.default;
  const numeric = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(numeric) ? numeric : undefined;
}

function bounceDefault(
  params: Readonly<Record<string, BlenderParamSpec>>,
): { periodFrames: number; height: number } | undefined {
  const value = params.bounce?.default;
  if (!value || typeof value !== 'object') return undefined;
  const source = value as Record<string, unknown>;
  const periodFrames = Number(source.periodFrames);
  const height = Number(source.height);
  if (!Number.isFinite(periodFrames) || !Number.isFinite(height)) return undefined;
  return { periodFrames, height };
}

/**
 * 契约策略：模板是否暴露给分镜。镜像表里 `declarable` 缺省即 true。
 *
 * 单独导出是因为 `BLENDER_TEMPLATES` 是字面量联合类型，直接读 `template.declarable`
 * 在没写这个字段的模板上会编译失败；策略只有这一处定义。
 */
export function isDeclarable(template: BlenderTemplateSpec): boolean {
  return template.declarable !== false;
}

/**
 * 从模板列表派生动作目录：契约层的词表、prop 映射、默认几何与时长全部来自这里。
 *
 * 纯函数，测试可以喂合成模板——「加一行数据就自动获得声明面」由它保证。
 * 只收可声明的模板；同一 motion 有多个模板时取第一个的默认值，
 * 「同 motion 的默认值必须一致」由 spec 断言，派生本身不做抛错判断。
 */
export function deriveMotionCatalog(
  templates: readonly BlenderTemplateSpec[],
): MotionCatalogEntry[] {
  const byMotion = new Map<string, { first: BlenderTemplateSpec; propIds: string[] }>();
  for (const template of templates) {
    if (!isDeclarable(template)) continue;
    const existing = byMotion.get(template.motion);
    if (existing) {
      if (!existing.propIds.includes(template.propId)) existing.propIds.push(template.propId);
      continue;
    }
    byMotion.set(template.motion, { first: template, propIds: [template.propId] });
  }

  return [...byMotion.entries()].map(([motion, { first, propIds }]) => {
    const params = first.params;
    const bounce = bounceDefault(params);
    const ballRestY = numberDefault(params, 'ballRestY');
    return {
      motion,
      propIds: [...propIds],
      durationFrames: first.defaultDurationFrames,
      start: vec3Default(params, 'start') ?? [0, 0, 0],
      end: vec3Default(params, 'end') ?? [0, 0, 0],
      ...(bounce ? { bounce } : {}),
      ...(ballRestY === undefined ? {} : { ballRestY }),
    };
  });
}

/** 契约层看到的动作目录：镜像表里 `declarable` 的那些模板，按登记顺序。 */
export const MOTION_CATALOG: readonly MotionCatalogEntry[] = deriveMotionCatalog(BLENDER_TEMPLATES);

/** 三维画面能建出来的实物（布景 mesh），来自全部模板 */
export const BLENDER_PROP_IDS: readonly string[] = [
  ...new Set(BLENDER_TEMPLATES.map((template) => template.propId)),
];
