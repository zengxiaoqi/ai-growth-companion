import { z } from 'zod';
import {
  ASSET_SET_VERSIONS,
  TEMPLATES,
  TEMPLATE_IDS,
  resolveParams,
  type ParamSpec,
  type TemplateSpec,
} from './registry';

/**
 * Job contract for the Blender worker, derived from `blender/registry.json`.
 *
 * The Python validator (`blender/scene_registry.py`) enforces the same rules
 * again inside Blender; this boundary check exists so a malformed job never
 * reaches a .blend file. Nothing here may re-declare a template or a range.
 */

export const JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

const jobId = z
  .string()
  .min(1)
  .max(121)
  .regex(JOB_ID_PATTERN, 'jobId must be filename-safe');

const output = z
  .object({
    width: z.number().int().min(320).max(1920),
    height: z.number().int().min(180).max(1080),
    fps: z.literal(30),
    durationFrames: z.number().int().min(24).max(240),
    format: z.literal('png'),
    bitDepth: z.literal(8),
    framePattern: z.literal('frame-%04d.png'),
    colorSpace: z.literal('srgb'),
  })
  .strict()
  .refine((value) => value.width % 2 === 0 && value.height % 2 === 0, {
    message: 'width/height must be even',
  })
  .refine((value) => Math.abs(value.width / value.height - 16 / 9) <= 0.01, {
    message: 'aspect ratio must be 16:9',
  });

const render = z
  .object({
    quality: z.enum(['draft', 'standard', 'hero']),
    engine: z.enum(['cycles', 'eevee']),
    seed: z.number().int().min(0).max(2147483647),
    samples: z.number().int().min(1).max(256),
  })
  .strict();

const action = z
  .object({
    kind: z.string().min(1),
    actorId: z.string().min(1),
    propId: z.string().min(1),
    startFrame: z.number().int().min(1),
    endFrame: z.number().int().min(1),
    params: z.record(z.unknown()).default({}),
  })
  .strict();

function paramSchema(spec: ParamSpec): z.ZodTypeAny {
  switch (spec.type) {
    case 'vec3': {
      const min = spec.min as number[];
      const max = spec.max as number[];
      return z.tuple([
        z.number().finite().min(min[0]).max(max[0]),
        z.number().finite().min(min[1]).max(max[1]),
        z.number().finite().min(min[2]).max(max[2]),
      ]);
    }
    case 'number':
      return z.number().finite().min(spec.min as number).max(spec.max as number);
    case 'integer':
      return z.number().int().min(spec.min as number).max(spec.max as number);
    case 'boolean':
      return z.boolean();
    case 'object': {
      const shape: Record<string, z.ZodTypeAny> = {};
      for (const [name, field] of Object.entries(spec.fields ?? {})) {
        shape[name] = paramSchema(field);
      }
      return z.object(shape).strict();
    }
    default:
      throw new Error(`unknown param type: ${(spec as ParamSpec).type}`);
  }
}

/** Params as the job may omit them; the registry supplies every default. */
function paramsSchema(template: TemplateSpec): z.ZodTypeAny {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [name, spec] of Object.entries(template.params)) {
    const schema = paramSchema(spec);
    shape[name] = spec.default === undefined ? schema : schema.optional();
  }
  return z.object(shape).strict();
}

function issue(
  ctx: z.RefinementCtx,
  path: Array<string | number>,
  message: string,
): void {
  ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
}

export const renderJobSchema = z
  .object({
    schemaVersion: z.literal(1),
    jobId,
    sceneId: z.string().min(1).max(120),
    templateId: z.enum(TEMPLATE_IDS as [string, ...string[]]),
    assetSetVersion: z.enum(ASSET_SET_VERSIONS as [string, ...string[]]),
    action,
    output,
    render,
  })
  .strict()
  .superRefine((job, ctx) => {
    const template = TEMPLATES.get(job.templateId);
    if (!template) {
      issue(ctx, ['templateId'], `templateId must be one of: ${TEMPLATE_IDS.join(', ')}`);
      return;
    }
    if (job.action.kind !== template.motion) {
      issue(ctx, ['action', 'kind'], `action.kind must be ${template.motion} for ${template.id}`);
    }
    if (job.action.actorId !== template.actorId) {
      issue(ctx, ['action', 'actorId'], `action.actorId must be ${template.actorId} for ${template.id}`);
    }
    if (job.action.propId !== template.propId) {
      issue(ctx, ['action', 'propId'], `action.propId must be ${template.propId} for ${template.id}`);
    }
    if (job.assetSetVersion !== template.assetSetVersion) {
      issue(
        ctx,
        ['assetSetVersion'],
        `assetSetVersion must be ${template.assetSetVersion} for ${template.id}`,
      );
    }
    if (job.action.endFrame <= job.action.startFrame) {
      issue(ctx, ['action', 'endFrame'], 'endFrame must be greater than startFrame');
    }
    if (job.action.startFrame > job.output.durationFrames) {
      issue(ctx, ['action', 'startFrame'], 'startFrame must not exceed durationFrames');
    }
    if (job.action.endFrame > job.output.durationFrames) {
      issue(ctx, ['action', 'endFrame'], 'endFrame must not exceed durationFrames');
    }

    const parsedParams = paramsSchema(template).safeParse(job.action.params);
    if (!parsedParams.success) {
      for (const paramIssue of parsedParams.error.issues) {
        issue(ctx, ['action', 'params', ...paramIssue.path], paramIssue.message);
      }
      return;
    }

    const params = resolveParams(template, parsedParams.data as Record<string, unknown>);
    for (const constraint of template.constraints) {
      if (constraint.type !== 'minAxisDistance') {
        throw new Error(`unknown constraint type: ${constraint.type}`);
      }
      const left = params[constraint.params[0]];
      const right = params[constraint.params[1]];
      if (!Array.isArray(left) || !Array.isArray(right)) continue;
      const leftValue = left[constraint.axis];
      const rightValue = right[constraint.axis];
      if (typeof leftValue !== 'number' || typeof rightValue !== 'number') continue;
      if (Math.abs(rightValue - leftValue) < constraint.min) {
        issue(
          ctx,
          ['action', 'params'],
          `action.params.${constraint.params[0]}/${constraint.params[1]} must be at least ${constraint.min} apart on axis ${constraint.axis}`,
        );
      }
    }
  });

export type RenderJob = z.infer<typeof renderJobSchema>;

export function formatIssues(error: z.ZodError): string {
  return error.issues.map((item) => `${item.path.join('.') || 'job'}: ${item.message}`).join('; ');
}
