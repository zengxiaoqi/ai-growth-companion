import { readFileSync } from 'fs';
import * as path from 'path';

/**
 * Single source of truth for templates, read from `blender/registry.json`.
 *
 * The Python renderer (`blender/scene_registry.py`) and the backend
 * (`blender-job.ts`, verified by `blender-registry.spec.ts`) derive from the same
 * file. Nothing here may re-declare a template, a parameter or a range: the whole
 * point is that adding a template is one edit, not one edit per layer.
 */

export const WORKER_ROOT = path.resolve(__dirname, '..');

const REGISTRY_PATH = path.join(WORKER_ROOT, 'blender', 'registry.json');

export type ParamType = 'vec3' | 'number' | 'integer' | 'boolean' | 'object';

export interface ParamSpec {
  type: ParamType;
  /** Absent means the parameter is required in every job. */
  default?: unknown;
  min?: number | number[];
  max?: number | number[];
  fields?: Record<string, ParamSpec>;
}

export interface ConstraintSpec {
  type: 'minAxisDistance';
  params: [string, string];
  axis: number;
  min: number;
}

export interface TemplateSpec {
  id: string;
  blend: string;
  assetSetVersion: string;
  motion: string;
  actorId: string;
  propId: string;
  camera: string;
  defaultDurationFrames: number;
  partGroups: string[];
  params: Record<string, ParamSpec>;
  constraints: ConstraintSpec[];
}

export interface Registry {
  schemaVersion: number;
  templates: TemplateSpec[];
}

const PARAM_TYPES: ParamType[] = ['vec3', 'number', 'integer', 'boolean', 'object'];
const CONSTRAINT_TYPES = ['minAxisDistance'];
const TEMPLATE_KEYS = [
  'id',
  'blend',
  'assetSetVersion',
  'motion',
  'actorId',
  'propId',
  'camera',
  'defaultDurationFrames',
  'partGroups',
  'params',
  'constraints',
];

function assertParamSpec(spec: unknown, where: string): ParamSpec {
  if (!spec || typeof spec !== 'object') throw new Error(`registry ${where} must be an object`);
  const candidate = spec as ParamSpec;
  if (!PARAM_TYPES.includes(candidate.type)) {
    throw new Error(`registry ${where} must declare one of: ${PARAM_TYPES.join(', ')}`);
  }
  if (candidate.type === 'object') {
    const fields = candidate.fields;
    if (!fields || typeof fields !== 'object' || Object.keys(fields).length === 0) {
      throw new Error(`registry ${where} must declare non-empty fields`);
    }
    for (const [name, field] of Object.entries(fields)) {
      assertParamSpec(field, `${where}.${name}`);
    }
    return candidate;
  }
  if (candidate.type === 'boolean') return candidate;
  const bounds = candidate.type === 'vec3' ? 3 : 1;
  for (const key of ['min', 'max'] as const) {
    const value = candidate[key];
    const list = Array.isArray(value) ? value : [value];
    if (list.length !== bounds || list.some((item) => typeof item !== 'number' || !Number.isFinite(item))) {
      throw new Error(`registry ${where}.${key} must be ${bounds} finite number(s)`);
    }
  }
  return candidate;
}

export function loadRegistry(): Registry {
  const registry = JSON.parse(readFileSync(REGISTRY_PATH, 'utf8')) as Registry;
  if (!registry || !Array.isArray(registry.templates) || registry.templates.length === 0) {
    throw new Error('registry.json must declare a non-empty templates list');
  }
  const seen = new Set<string>();
  for (const template of registry.templates) {
    for (const key of TEMPLATE_KEYS) {
      if (!(key in template)) throw new Error(`registry template ${template?.id} is missing ${key}`);
    }
    if (seen.has(template.id)) throw new Error(`registry declares template ${template.id} twice`);
    seen.add(template.id);
    for (const [name, spec] of Object.entries(template.params)) {
      assertParamSpec(spec, `${template.id}.${name}`);
    }
    for (const constraint of template.constraints) {
      if (!CONSTRAINT_TYPES.includes(constraint?.type)) {
        throw new Error(`registry template ${template.id} declares an unknown constraint`);
      }
    }
  }
  return registry;
}

export const REGISTRY = loadRegistry();

export const TEMPLATES = new Map<string, TemplateSpec>(
  REGISTRY.templates.map((template) => [template.id, template]),
);

export const TEMPLATE_IDS = REGISTRY.templates.map((template) => template.id);

export const ASSET_SET_VERSIONS = Array.from(
  new Set(REGISTRY.templates.map((template) => template.assetSetVersion)),
);

/** Job parameters with the registry defaults applied, mirroring `resolve_params` in Python. */
export function resolveParams(
  template: TemplateSpec,
  params: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(template.params)) {
    const provided = params?.[name];
    if (provided !== undefined) resolved[name] = provided;
    else if (spec.default !== undefined) resolved[name] = spec.default;
  }
  return resolved;
}
