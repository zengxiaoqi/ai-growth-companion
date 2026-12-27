import { resolveAction3D, type ResolvedAction3D } from './action3d-registry';
import {
  templateForActorAndMotion,
  type BlenderTemplateId,
} from './blender-templates';
import { declaredAction3D } from './scene-interaction';

/**
 * 场景资格判定（方案 §8.2）。
 *
 * 输入分镜与 action3d，输出每一幕走 Blender 还是继续 Remotion。规则只认模板注册表
 * （blender-templates.ts 的 BLENDER_TEMPLATES，与 worker 的 registry.json 逐项对账）里
 * 登记的 actor + motion 组合：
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
      // 声明面统一：performance.actions[].action3d 与旧的 interaction.action3d 都算声明
      const declared = declaredAction3D(scene);
      if (!declared) {
        decisions.push({
          source: 'remotion',
          sceneId,
          sceneIndex: index,
          reason: 'no-action3d',
        });
        return;
      }

      const { action, action3d: rawAction } = declared;
      const motion = String(rawAction?.motion || action?.verb || '')
        .trim()
        .toLowerCase();
      const resolved = resolveAction3D(rawAction, {
        verb: action?.verb,
        actorId: rawAction?.actorId || action?.actors?.[0]?.id,
        propId: rawAction?.propId,
        sceneDurationFrames: sceneDurationFrames(scene),
      });
      if (!resolved) {
        errors.push(`scene ${index + 1}: action3d motion "${motion || 'unknown'}" is not supported by the registry`);
        return;
      }
      const templateId = templateForActorAndMotion(resolved.actorId, resolved.motion);
      if (!templateId) {
        errors.push(
          `scene ${index + 1}: no Blender template for actor "${resolved.actorId}" motion "${resolved.motion}"`,
        );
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
