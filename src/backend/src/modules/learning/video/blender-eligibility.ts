import { resolveAction3D, type ResolvedAction3D } from './action3d-registry';
import {
  BLENDER_TEMPLATE_IDS,
  type BlenderTemplateId,
} from './blender-job';

/**
 * 场景资格判定（方案 §8.2）。
 *
 * 输入分镜与 action3d，输出每一幕走 Blender 还是继续 Remotion。规则只认
 * 注册表已支持的动作与 P1 已安装的 bear 模板：
 *  - 普通文字/关系图/白板幕继续 Remotion，这是设计内的混合成片；
 *  - 声明了 3D 动作却没有可用模板，属于 preflight 失败，不能用 2D 卡片冒充；
 *  - 所有选择都带 reason，供 QA evidence 追溯，渲染器不再二次猜主题。
 */

export interface BlenderPlannedScene {
  source: 'blender';
  sceneId: string;
  sceneIndex: number;
  templateId: BlenderTemplateId;
  action: ResolvedAction3D;
  durationFrames: number;
  title: string;
  narration: string;
  reason: string;
}

export interface RemotionSceneDecision {
  source: 'remotion';
  sceneId: string;
  sceneIndex: number;
  reason: string;
}

export type BlenderSceneDecision = BlenderPlannedScene | RemotionSceneDecision;

export interface BlenderScenePlan {
  decisions: BlenderSceneDecision[];
  blenderScenes: BlenderPlannedScene[];
  remotionScenes: RemotionSceneDecision[];
  errors: string[];
  hasBlenderScenes: boolean;
}

export interface BlenderEligibilityOptions {
  maxBlenderScenes?: number;
  maxDurationFrames?: number;
}

const SUPPORTED_ACTORS = new Set(['bear']);
const MIN_FRAMES = 24;
const MAX_FRAMES = 240;

function sceneIdOf(scene: Record<string, any>, index: number): string {
  const raw = typeof scene?.id === 'string' && scene.id.trim() ? scene.id.trim() : `scene-${index + 1}`;
  return raw.slice(0, 120);
}

function sceneDurationFrames(scene: Record<string, any>): number {
  const explicit = Number(scene?.durationFrames);
  if (Number.isFinite(explicit) && explicit > 0) {
    return Math.min(MAX_FRAMES, Math.max(MIN_FRAMES, Math.round(explicit)));
  }
  const seconds = Number(scene?.durationSec);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(MAX_FRAMES, Math.max(MIN_FRAMES, Math.round(seconds * 30)));
  }
  return 180;
}

function templateForActorAndMotion(actorId: string, motion: string): BlenderTemplateId | null {
  let templateId: BlenderTemplateId;
  if (motion === 'grow') {
    // 植物生长是无角色模板，actorId 只用于和 action3d 契约对齐。
    if (actorId !== 'plant') return null;
    templateId = 'plant-growth';
  } else if (motion === 'slide') {
    if (!SUPPORTED_ACTORS.has(actorId)) return null;
    templateId = 'bear-slide';
  } else if (motion === 'dribble') {
    if (!SUPPORTED_ACTORS.has(actorId)) return null;
    templateId = 'bear-dribble';
  } else {
    return null;
  }
  return (BLENDER_TEMPLATE_IDS as readonly string[]).includes(templateId) ? templateId : null;
}

export class BlenderEligibilityPlanner {
  plan(storyboard: { scenes?: unknown[] } | null | undefined, options: BlenderEligibilityOptions = {}): BlenderScenePlan {
    const scenes = Array.isArray(storyboard?.scenes) ? storyboard!.scenes : [];
    const maxBlenderScenes = Math.max(
      1,
      Math.round(
        options.maxBlenderScenes ??
          (Number(process.env.BLENDER_MAX_SCENES || 2) || 2),
      ),
    );
    const decisions: BlenderSceneDecision[] = [];
    const errors: string[] = [];

    scenes.forEach((raw, index) => {
      const scene = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
      const sceneId = sceneIdOf(scene, index);
      const interaction = scene.interaction && typeof scene.interaction === 'object' ? scene.interaction : null;
      const rawAction = interaction?.action3d;
      if (!rawAction) {
        decisions.push({
          source: 'remotion',
          sceneId,
          sceneIndex: index,
          reason: 'no-action3d',
        });
        return;
      }

      const motion = String(rawAction?.motion || interaction?.verb || '')
        .trim()
        .toLowerCase();
      const resolved = resolveAction3D(rawAction, {
        verb: interaction?.verb,
        actorId: rawAction?.actorId || interaction?.actors?.[0]?.id,
        propId: rawAction?.propId,
        sceneDurationFrames: sceneDurationFrames(scene),
      });
      if (!resolved) {
        errors.push(`scene ${index + 1}: action3d motion "${motion || 'unknown'}" is not supported by the registry`);
        return;
      }
      const templateId = templateForActorAndMotion(resolved.actorId, resolved.motion);
      if (!templateId) {
        if (
          (resolved.motion === 'slide' || resolved.motion === 'dribble') &&
          !SUPPORTED_ACTORS.has(resolved.actorId)
        ) {
          errors.push(
            `scene ${index + 1}: actor "${resolved.actorId}" has no installed Blender template (P1 supports bear)`,
          );
        } else {
          errors.push(
            `scene ${index + 1}: no Blender template for actor "${resolved.actorId}" motion "${resolved.motion}"`,
          );
        }
        return;
      }

      decisions.push({
        source: 'blender',
        sceneId,
        sceneIndex: index,
        templateId,
        action: resolved,
        durationFrames: sceneDurationFrames(scene),
        title: String(scene.title || scene.onScreenText || '').trim(),
        narration: String(scene.narration || '').trim(),
        reason: `action3d:${resolved.motion}:${templateId}`,
      });
    });

    const blenderScenes = decisions.filter((decision): decision is BlenderPlannedScene => decision.source === 'blender');
    if (blenderScenes.length > maxBlenderScenes) {
      errors.push(
        `storyboard requires ${blenderScenes.length} Blender scenes, above BLENDER_MAX_SCENES=${maxBlenderScenes}`,
      );
    }

    return {
      decisions,
      blenderScenes,
      remotionScenes: decisions.filter(
        (decision): decision is RemotionSceneDecision => decision.source === 'remotion',
      ),
      errors,
      hasBlenderScenes: blenderScenes.length > 0,
    };
  }
}
