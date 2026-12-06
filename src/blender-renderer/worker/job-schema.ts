import { z } from 'zod';

/**
 * Job contract for the Blender worker. This mirrors `blender/scene_registry.py`;
 * the Python validator remains the canonical gate, but the HTTP boundary re-checks
 * shape, ranges and the template/action pairing before touching a .blend file.
 */

const jobId = z
  .string()
  .min(1)
  .max(121)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/, 'jobId must be filename-safe');

const vec3 = z.tuple([
  z.number().finite().min(-2).max(6),
  z.number().finite().min(0.2).max(3.5),
  z.number().finite().min(-0.5).max(0.5),
]);

const slideParams = z
  .object({
    start: vec3.optional(),
    end: vec3.optional(),
  })
  .strict();

const dribbleParams = z
  .object({
    bounce: z
      .object({
        periodFrames: z.number().int().min(6).max(48),
        height: z.number().finite().min(0.2).max(1),
      })
      .strict()
      .optional(),
    ballRestY: z.number().finite().min(0.1).max(0.45).optional(),
  })
  .strict();

const actionBase = {
  startFrame: z.number().int().min(1),
  endFrame: z.number().int().min(1),
};

const growParams = z
  .object({
    bloom: z.boolean().optional(),
  })
  .strict();

const slideAction = z
  .object({
    kind: z.literal('slide'),
    actorId: z.literal('bear'),
    propId: z.literal('slide'),
    ...actionBase,
    params: slideParams.default({}),
  })
  .strict();

const dribbleAction = z
  .object({
    kind: z.literal('dribble'),
    actorId: z.literal('bear'),
    propId: z.literal('ball'),
    ...actionBase,
    params: dribbleParams.default({}),
  })
  .strict();

const growAction = z
  .object({
    kind: z.literal('grow'),
    actorId: z.literal('plant'),
    propId: z.literal('pot'),
    ...actionBase,
    params: growParams.default({}),
  })
  .strict();

const action = z.discriminatedUnion('kind', [slideAction, dribbleAction, growAction]);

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

const TEMPLATE_ACTIONS = {
  'bear-slide': { kind: 'slide', propId: 'slide', actorId: 'bear', assetSetVersion: 'bear-v1' },
  'bear-dribble': { kind: 'dribble', propId: 'ball', actorId: 'bear', assetSetVersion: 'bear-v1' },
  'plant-growth': { kind: 'grow', propId: 'pot', actorId: 'plant', assetSetVersion: 'plant-v1' },
} as const;

export const renderJobSchema = z
  .object({
    schemaVersion: z.literal(1),
    jobId,
    sceneId: z.string().min(1).max(120),
    templateId: z.enum(['bear-slide', 'bear-dribble', 'plant-growth']),
    assetSetVersion: z.enum(['bear-v1', 'plant-v1']),
    action,
    output,
    render,
  })
  .strict()
  .superRefine((job, ctx) => {
    const expected = TEMPLATE_ACTIONS[job.templateId];
    if (job.action.kind !== expected.kind) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['action', 'kind'],
        message: `action.kind must be ${expected.kind} for ${job.templateId}`,
      });
    }
    if (job.action.propId !== expected.propId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['action', 'propId'],
        message: `action.propId must be ${expected.propId} for ${job.templateId}`,
      });
    }
    if (job.action.actorId !== expected.actorId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['action', 'actorId'],
        message: `action.actorId must be ${expected.actorId} for ${job.templateId}`,
      });
    }
    if (job.assetSetVersion !== expected.assetSetVersion) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['assetSetVersion'],
        message: `assetSetVersion must be ${expected.assetSetVersion} for ${job.templateId}`,
      });
    }
    if (job.action.endFrame <= job.action.startFrame) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['action', 'endFrame'],
        message: 'endFrame must be greater than startFrame',
      });
    }
    if (job.action.startFrame > job.output.durationFrames) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['action', 'startFrame'],
        message: 'startFrame must not exceed durationFrames',
      });
    }
    if (job.action.endFrame > job.output.durationFrames) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['action', 'endFrame'],
        message: 'endFrame must not exceed durationFrames',
      });
    }
    if (job.action.kind === 'slide') {
      const start = job.action.params.start;
      const end = job.action.params.end;
      if (start && end && Math.abs(end[0] - start[0]) < 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['action', 'params'],
          message: 'slide start/end must be at least 1 world unit apart horizontally',
        });
      }
    }
  });

export type RenderJob = z.infer<typeof renderJobSchema>;

export function formatIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join('.') || 'job'}: ${issue.message}`).join('; ');
}
