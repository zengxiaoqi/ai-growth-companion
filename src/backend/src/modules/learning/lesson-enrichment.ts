import { createHash } from 'crypto';

/**
 * Deterministic enrichment helpers shared by the offline enrich CLI and its
 * tests. Planning/writeback are pure; synthesis and file IO live in the CLI.
 */

export interface NarrationAudioPlanEntry {
  /** 0-based index within the watch scene document. */
  sceneIndex: number;
  assetId: string;
  /** Path relative to the assets dir, e.g. `art_103/narration-1.mp3`. */
  path: string;
  url: string;
  title: string;
  narration: string;
  chars: number;
}

export interface SynthesizedNarrationEntry extends NarrationAudioPlanEntry {
  durationSec: number;
  bytes: number;
  sha256: string;
}

export interface EnrichmentStateCourse {
  contentHash: string;
  tier: 'rich' | 'l1';
  enrichedAt: string;
  assets: string[];
  voice?: string;
  error?: string;
}

export interface EnrichmentState {
  version: 1;
  updatedAt?: string;
  courses: Record<string, EnrichmentStateCourse>;
}

export interface PlanOptions {
  maxScenes?: number;
  minChars?: number;
}

const DEFAULT_MAX_SCENES = 3;
const DEFAULT_MIN_CHARS = 8;

export function sha256Of(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function sceneAudioUrl(scene: Record<string, any>): string {
  const media = scene?.media ?? scene?.visual?.media;
  const url = media?.audio?.url;
  return typeof url === 'string' ? url.trim() : '';
}

/** Watch scenes of an assembled structured lesson, in playback order. */
export function watchScenesOf(lesson: Record<string, any>): Record<string, any>[] {
  const steps = Array.isArray(lesson?.steps) ? lesson.steps : [];
  const watch = steps.find((step: any) => String(step?.id || '') === 'watch');
  const scenes = watch?.module?.scene?.scenes;
  return Array.isArray(scenes) ? scenes : [];
}

/**
 * Picks watch scenes that should get a synthesized narration track: they have
 * narration text but no audio yet. Scenes that already ship audio (licensed
 * recordings) are never overwritten.
 */
export function planNarrationAudio(
  lesson: Record<string, any>,
  courseId: string,
  options: PlanOptions = {},
): NarrationAudioPlanEntry[] {
  const maxScenes = options.maxScenes ?? DEFAULT_MAX_SCENES;
  const minChars = options.minChars ?? DEFAULT_MIN_CHARS;
  const entries: NarrationAudioPlanEntry[] = [];
  const scenes = watchScenesOf(lesson);
  for (const [index, scene] of scenes.entries()) {
    if (entries.length >= maxScenes) break;
    const narration = String(scene?.narration || '').trim();
    if (narration.length < minChars) continue;
    if (sceneAudioUrl(scene)) continue;
    const assetId = `${courseId}-narration-${index + 1}`;
    entries.push({
      sceneIndex: index,
      assetId,
      path: `${courseId}/narration-${index + 1}.mp3`,
      url: `/course-assets/${courseId}/narration-${index + 1}.mp3`,
      title: `${String(scene?.title || scene?.onScreenText || '场景').trim()}旁白`,
      narration,
      chars: narration.length,
    });
  }
  return entries;
}

/** Scene shell written back to `visualStory.scenes` when the JSON had none. */
function authoredSceneFromWatchScene(scene: Record<string, any>): Record<string, any> {
  const authored: Record<string, any> = {
    scene: String(scene?.title || scene?.onScreenText || '场景').trim(),
    narration: String(scene?.narration || '').trim(),
    durationSec: Number(scene?.durationSec) > 0 ? Number(scene.durationSec) : 12,
    sceneRole: String(scene?.sceneRole || 'content'),
  };
  const onScreen = String(scene?.onScreenText || '').trim();
  if (onScreen) authored.onScreenText = onScreen;
  const existingMedia = scene?.media ?? scene?.visual?.media;
  if (existingMedia && typeof existingMedia === 'object') {
    authored.media = existingMedia;
  }
  return authored;
}

/**
 * Writes synthesized narration media back into the course JSON. Authored
 * `visualStory.scenes` (>=3) are merged in place; otherwise a 3-scene story is
 * materialized from the assembled watch document so the adapter keeps it as-is.
 */
export function applyNarrationAudio(
  courseJson: Record<string, any>,
  lesson: Record<string, any>,
  synthesized: SynthesizedNarrationEntry[],
): Record<string, any> {
  if (synthesized.length === 0) return courseJson;

  const clone = JSON.parse(JSON.stringify(courseJson)) as Record<string, any>;
  const authoredScenes = Array.isArray(clone.visualStory?.scenes)
    ? clone.visualStory.scenes.filter((scene: any) => scene && typeof scene === 'object')
    : [];
  const scenes: Record<string, any>[] =
    authoredScenes.length >= 3
      ? authoredScenes
      : watchScenesOf(lesson).map(authoredSceneFromWatchScene);

  for (const entry of synthesized) {
    const scene = scenes[entry.sceneIndex];
    if (!scene) continue;
    const media =
      scene.media && typeof scene.media === 'object' ? { ...scene.media } : {};
    media.audio = {
      url: entry.url,
      durationSec: entry.durationSec,
      title: entry.title,
      licenseRef: `manifest#${entry.assetId}`,
    };
    scene.media = media;
  }

  clone.visualStory = {
    style: String(clone.visualStory?.style || 'colorful-educational'),
    ...clone.visualStory,
    scenes,
  };
  if (!String(clone.mediaPolicy || '').trim()) {
    clone.mediaPolicy = 'any_media';
  }
  return clone;
}

/** Rough fallback when the synthesizer cannot report duration (HTTP fallback). */
export function estimateNarrationDurationSec(chars: number, durationMs?: number): number {
  const reported = Number(durationMs) / 1000;
  if (Number.isFinite(reported) && reported >= 1) return Math.round(reported);
  return Math.max(4, Math.min(120, Math.round(chars * 0.18 + 1)));
}

export interface WatchSceneAudioAttachment {
  sceneIndex: number;
  url: string;
  durationSec: number;
  title: string;
  licenseRef: string;
}

/**
 * Attaches already-materialized narration audio to watch scenes of an assembled
 * lesson (AI-generated courses keep their audio under /uploads). Returns a
 * shallow-cloned lesson; the input is not mutated.
 */
export function attachWatchSceneAudio(
  lesson: Record<string, any>,
  attachments: WatchSceneAudioAttachment[],
): Record<string, any> {
  if (attachments.length === 0) return lesson;
  const clone = JSON.parse(JSON.stringify(lesson)) as Record<string, any>;
  const scenes = watchScenesOf(clone);
  for (const attachment of attachments) {
    const scene = scenes[attachment.sceneIndex];
    if (!scene) continue;
    const visual = scene.visual && typeof scene.visual === 'object' ? { ...scene.visual } : {};
    const media = visual.media && typeof visual.media === 'object' ? { ...visual.media } : {};
    media.audio = {
      url: attachment.url,
      durationSec: attachment.durationSec,
      title: attachment.title,
      licenseRef: attachment.licenseRef,
    };
    visual.media = media;
    scene.visual = visual;
  }
  return clone;
}

/**
 * Idempotency: skip a course when its current JSON hash matches a previously
 * enriched rich result. Callers still re-validate the gate before trusting it.
 */
export function shouldSkipEnrichment(
  state: EnrichmentState | null | undefined,
  courseId: string,
  contentHash: string,
  force = false,
): boolean {
  if (force) return false;
  const entry = state?.courses?.[courseId];
  return Boolean(
    entry &&
      !entry.error &&
      entry.tier === 'rich' &&
      entry.contentHash === contentHash,
  );
}