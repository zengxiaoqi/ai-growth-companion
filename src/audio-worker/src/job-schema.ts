import { z } from 'zod';

/**
 * Job contracts. The worker is the trust boundary: everything the backend sends is
 * re-validated here, and paths are only ever resolved relative to the artifact root.
 */

const relPath = z
  .string()
  .min(1)
  .max(400)
  .refine((value) => !value.includes('\0'), 'path must not contain NUL');

const jobId = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9._-]+$/, 'jobId must be filename-safe');

export const cueSchema = z
  .object({
    /** Film frame (0-based) of the visual hit this cue is bound to. */
    frame: z.number().int().min(0).max(200000),
    kind: z.enum(['beat', 'action', 'scene']),
    /** Closed-set key: motion preset, transform primitive, or '' for scene starts. */
    key: z.string().max(40),
  })
  .strict();

export const audioJobSchema = z
  .object({
    schemaVersion: z.literal(1),
    jobId,
    video: z.object({ path: relPath }).strict(),
    output: z.object({ path: relPath }).strict(),
    fps: z.number().int().min(1).max(120),
    durationFrames: z.number().int().min(1).max(200000),
    music: z.object({ enabled: z.boolean() }).strict(),
    foley: z.object({ enabled: z.boolean() }).strict(),
    /** Scene layout of the film, used for phrasing only (no timing is derived from it for cues). */
    scenes: z
      .array(
        z
          .object({
            startFrame: z.number().int().min(0).max(200000),
            durationFrames: z.number().int().min(1).max(200000),
          })
          .strict(),
      )
      .max(200),
    cues: z.array(cueSchema).max(5000),
  })
  .strict();

export type AudioJob = z.infer<typeof audioJobSchema>;

export const asrJobSchema = z
  .object({
    schemaVersion: z.literal(1),
    jobId,
    lang: z.enum(['auto', 'zh', 'en', 'ja', 'ko']).default('zh'),
    /** Whisper model name only; a local model directory is an operator setting, not job input. */
    model: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[A-Za-z0-9._-]+$/, 'model must be a model name, not a path')
      .optional(),
    threshold: z.number().min(0.5).max(1).default(0.92),
    lines: z
      .array(
        z
          .object({
            id: z
              .string()
              .min(1)
              .max(60)
              .regex(/^[A-Za-z0-9._-]+$/, 'line id must be filename-safe'),
            text: z.string().min(1).max(2000),
            path: relPath,
            /** Optional window inside `path` (seconds): several lines may share one film. */
            startSec: z.number().min(0).max(36000).optional(),
            durationSec: z.number().positive().max(36000).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();

export type AsrJob = z.infer<typeof asrJobSchema>;
