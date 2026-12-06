import {
  VIDEO_RENDER_ENGINES,
  type VideoRenderEngine,
} from '../../../database/entities/video-generation-task.entity';

/**
 * 队列内部尝试的引擎与对外请求的引擎是同一组值。保留别名是为了让测试与
 * 既有调用点不用区分"实体枚举"和"尝试链"。
 */
export type RenderAttemptEngine = VideoRenderEngine;

export const RENDER_ENGINE_VALUES: readonly VideoRenderEngine[] = VIDEO_RENDER_ENGINES;

export const BLENDER_ENGINE: VideoRenderEngine = 'blender-3d';

/**
 * 入口归一化：未知字符串一律回到 `auto`，与历史行为一致。
 * 这必须与 `VideoRenderEngine` 联合类型、创建 DTO 的 @IsIn 白名单保持同一份来源。
 */
export function normalizeRenderEngineValue(value: unknown): VideoRenderEngine {
  const raw = String(value || 'auto')
    .trim()
    .toLowerCase();
  return (RENDER_ENGINE_VALUES as readonly string[]).includes(raw)
    ? (raw as VideoRenderEngine)
    : 'auto';
}

/**
 * auto 模式下的默认引擎链：只走确定性的内置模板路径。
 *
 * agent-remotion 仍是显式实验开关；blender-3d 不进入默认链，避免在未完成
 * 人工验收的课程上自动切换到分钟级渲染。
 */
export function defaultRenderEngines(): RenderAttemptEngine[] {
  const base: RenderAttemptEngine[] = ['dynamic-remotion', 'remotion'];
  return String(process.env.VIDEO_AGENT_REMOTION || '')
    .trim()
    .toLowerCase() === 'on'
    ? ['agent-remotion', ...base]
    : base;
}

/** 显式引擎的尝试链。只有 auto 会落到默认链。 */
export function baseEngineOrderFor(engine: VideoRenderEngine): RenderAttemptEngine[] {
  if (engine === 'hyperframes') return ['hyperframes'];
  if (engine === 'remotion') return ['dynamic-remotion', 'remotion'];
  if (engine === 'dynamic-remotion') return ['dynamic-remotion'];
  if (engine === 'dsh') return ['dsh', 'dynamic-remotion', 'remotion', 'hyperframes'];
  if (engine === 'agent-remotion') {
    return ['agent-remotion', 'dynamic-remotion', 'remotion', 'hyperframes'];
  }
  // blender-3d 默认不偷偷换成 2D：失败的语义由队列按 BLENDER_FALLBACK 决定。
  if (engine === 'blender-3d') return ['blender-3d'];
  return defaultRenderEngines();
}

export function isBlenderEngine(engine: unknown): boolean {
  return normalizeRenderEngineValue(engine) === BLENDER_ENGINE;
}
