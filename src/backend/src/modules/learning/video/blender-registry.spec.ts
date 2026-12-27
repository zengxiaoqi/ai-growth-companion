import { promises as fs } from 'fs';
import * as path from 'path';
import { validateBlenderJob } from './blender-job';
import {
  BLENDER_TEMPLATES,
  MOTION_CATALOG,
  deriveMotionCatalog,
  isDeclarable,
  type BlenderTemplateSpec,
} from './blender-templates';
import { ACTION3D_MOTIONS, action3dPropsOf } from './scene-interaction';

/**
 * 后端镜像表与 worker 注册表逐项对账。
 *
 * 后端单独部署，不能在运行时读 `registry.json`，所以 `blender-templates.ts` 保留一张
 * 镜像表；这张表一旦漂移，后端就会构造出 worker 拒绝的 Job（或放过 worker 会拒绝的
 * Job）。这里直接读同一份 registry.json 与共享契约语料，把三层校验器的判定钉在一起。
 *
 * 契约层（scene-interaction / action3d-registry）不再手抄任何 per-motion 知识：
 * 词表、prop、默认几何与时长都由镜像表派生，下面顺带钉住这条派生链。
 */

const RENDERER_ROOT = path.resolve(__dirname, '../../../../../blender-renderer');
const REGISTRY_PATH = path.join(RENDERER_ROOT, 'blender', 'registry.json');
const CORPUS_PATH = path.join(RENDERER_ROOT, 'test', 'fixtures', 'contract-cases.json');

interface RegistryParam {
  type: string;
  default?: unknown;
  min?: number | number[];
  max?: number | number[];
  fields?: Record<string, RegistryParam>;
}

interface RegistryTemplate {
  id: string;
  assetSetVersion: string;
  motion: string;
  actorId: string;
  propId: string;
  defaultDurationFrames: number;
  params: Record<string, RegistryParam>;
  constraints: unknown[];
}

function normalizeParam(spec: RegistryParam): Record<string, unknown> {
  const normalized: Record<string, unknown> = { type: spec.type };
  if ('default' in spec) normalized.default = spec.default;
  if (spec.type === 'object') {
    normalized.fields = Object.fromEntries(
      Object.entries(spec.fields ?? {}).map(([name, field]) => [name, normalizeParam(field)]),
    );
  } else if (spec.type !== 'boolean') {
    normalized.min = spec.min;
    normalized.max = spec.max;
  }
  return normalized;
}

describe('blender registry mirror', () => {
  let registry: { templates: RegistryTemplate[] };
  let corpus: { cases: Array<{ name: string; expectValid: boolean; job: unknown }> };

  beforeAll(async () => {
    registry = JSON.parse(await fs.readFile(REGISTRY_PATH, 'utf8'));
    corpus = JSON.parse(await fs.readFile(CORPUS_PATH, 'utf8'));
  });

  it('declares exactly the templates the worker registry declares', () => {
    expect(BLENDER_TEMPLATES.map((template) => template.id).sort()).toEqual(
      registry.templates.map((template) => template.id).sort(),
    );
  });

  it('mirrors every template contract field for field', () => {
    for (const template of registry.templates) {
      const mirror = BLENDER_TEMPLATES.find((candidate) => candidate.id === template.id);
      expect(mirror).toBeDefined();
      expect({
        assetSetVersion: mirror!.assetSetVersion,
        motion: mirror!.motion,
        actorId: mirror!.actorId,
        propId: mirror!.propId,
        defaultDurationFrames: mirror!.defaultDurationFrames,
      }).toEqual({
        assetSetVersion: template.assetSetVersion,
        motion: template.motion,
        actorId: template.actorId,
        propId: template.propId,
        defaultDurationFrames: template.defaultDurationFrames,
      });
      expect(
        Object.fromEntries(
          Object.entries(mirror!.params).map(([name, spec]) => [name, normalizeParam(spec as RegistryParam)]),
        ),
      ).toEqual(
        Object.fromEntries(
          Object.entries(template.params).map(([name, spec]) => [name, normalizeParam(spec)]),
        ),
      );
      expect(mirror!.constraints).toEqual(template.constraints);
    }
  });

  it('agrees with the shared contract corpus', () => {
    expect(corpus.cases.length).toBeGreaterThan(0);
    for (const testCase of corpus.cases) {
      expect({ name: testCase.name, valid: validateBlenderJob(testCase.job).ok }).toEqual({
        name: testCase.name,
        valid: testCase.expectValid,
      });
    }
  });

  /**
   * 契约层不再声明参数范围（声明面只有意图，范围只在注册表里）。这里钉住派生链：
   * 词表、prop、默认时长全部来自镜像表，镜像表加一行就自动进入声明面。
   */
  it('derives the declarable motion catalog from the mirror', () => {
    const declarable = BLENDER_TEMPLATES.filter(isDeclarable);
    expect(ACTION3D_MOTIONS).toEqual([...new Set(declarable.map((template) => template.motion))]);
    for (const template of declarable) {
      expect(action3dPropsOf(template.motion)).toContain(template.propId);
      const entry = MOTION_CATALOG.find((candidate) => candidate.motion === template.motion);
      expect(entry?.durationFrames).toBe(template.defaultDurationFrames);
    }
  });

  it('keeps a template out of the declaration surface while it is not declarable', () => {
    const hidden = BLENDER_TEMPLATES.filter((template) => !isDeclarable(template));
    for (const template of hidden) {
      expect(ACTION3D_MOTIONS).not.toContain(template.motion);
      expect(action3dPropsOf(template.motion)).toEqual([]);
    }
  });

  it('keeps defaults identical across templates that share a motion', () => {
    const byMotion = new Map<string, BlenderTemplateSpec[]>();
    for (const template of BLENDER_TEMPLATES) {
      byMotion.set(template.motion, [...(byMotion.get(template.motion) ?? []), template]);
    }
    for (const [motion, templates] of byMotion) {
      const [first, ...rest] = templates;
      for (const other of rest) {
        expect({ motion, other: other.defaultDurationFrames }).toEqual({
          motion,
          other: first.defaultDurationFrames,
        });
        expect({ motion, other: other.params }).toEqual({ motion, other: first.params });
      }
    }
  });

  it('turns a new template row into a declarable motion without contract code', () => {
    const synthetic: BlenderTemplateSpec[] = [
      {
        id: 'rocket-launch',
        assetSetVersion: 'rocket-v1',
        motion: 'launch',
        actorId: 'rocket',
        propId: 'rocket',
        defaultDurationFrames: 72,
        params: {
          start: { type: 'vec3', default: [0, 0, 0], min: [-1, 0, -1], max: [1, 1, 1] },
          end: { type: 'vec3', default: [0, 3, 0], min: [-1, 0, -1], max: [1, 4, 1] },
        },
        constraints: [],
      },
    ];
    expect(deriveMotionCatalog(synthetic)).toEqual([
      {
        motion: 'launch',
        propIds: ['rocket'],
        durationFrames: 72,
        start: [0, 0, 0],
        end: [0, 3, 0],
      },
    ]);
  });
});
