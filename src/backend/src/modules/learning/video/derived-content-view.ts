/**
 * 出片链路写回内容行时的派生视图边界。
 *
 * 缓存键的种子来自内容行：payload 由 `content.content` 的作者字段派生，另加 `content.updatedAt`。
 * 出片链路如果把自己算出来的分镜写回作者字段（videoLesson / visualStory / 标题等）并推进
 * `updatedAt`，下一次入队派生的 payload 与种子就带上了上一轮的渲染产物——cacheKey 每次都变，
 * 已完成的任务永远复用不到自己。
 *
 * 所以这里把两侧分开：
 * - 写：只落派生键（generatedStoryboard / renderedVideoLesson / renderedVisualStory），作者字段与
 *   updatedAt 一律不动（写回方负责显式保住 updatedAt）。
 * - 读：需要"真正到达渲染器的分镜"的读者走 withRenderedContentView，派生优先、作者兜底。
 */

export const RENDERED_VIDEO_LESSON_KEY = 'renderedVideoLesson';
export const RENDERED_VISUAL_STORY_KEY = 'renderedVisualStory';

const isPlainObject = (value: unknown): value is Record<string, any> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const parseJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

/**
 * 从渲染期 payload 提取派生视图；没有分镜或没有场景时返回 null（这一轮没有可写回的产物）。
 * 返回值只含派生键，绝不含作者字段。
 */
export function buildRenderedContentView(
  payload: Record<string, any> | null | undefined,
): Record<string, any> | null {
  if (!isPlainObject(payload)) return null;
  const storyboard = payload.__storyboard;
  const scenes = (payload.visualStory as any)?.scenes;
  if (!storyboard || !Array.isArray(scenes) || scenes.length === 0) return null;

  const view: Record<string, any> = { generatedStoryboard: storyboard };
  if (isPlainObject(payload.videoLesson)) {
    view[RENDERED_VIDEO_LESSON_KEY] = payload.videoLesson;
  }
  if (isPlainObject(payload.visualStory)) {
    view[RENDERED_VISUAL_STORY_KEY] = payload.visualStory;
  }
  return view;
}

/**
 * 读者侧：把派生视图顶到作者字段之上，让课程详情展示的仍是"真正渲染出来的分镜"。
 * 没有派生视图时原样返回（同一引用），不产生多余拷贝。
 */
export function withRenderedContentView<T>(content: T): T {
  if (!isPlainObject(content)) return content;
  const raw = (content as Record<string, any>).content;
  const parsed = typeof raw === 'string' ? parseJson(raw) : raw;
  if (!isPlainObject(parsed)) return content;

  const renderedVideoLesson = parsed[RENDERED_VIDEO_LESSON_KEY];
  const renderedVisualStory = parsed[RENDERED_VISUAL_STORY_KEY];
  const hasVideoLesson = isPlainObject(renderedVideoLesson);
  const hasVisualStory = isPlainObject(renderedVisualStory);
  if (!hasVideoLesson && !hasVisualStory) return content;

  return {
    ...(content as Record<string, any>),
    content: {
      ...parsed,
      ...(hasVideoLesson ? { videoLesson: renderedVideoLesson } : {}),
      ...(hasVisualStory ? { visualStory: renderedVisualStory } : {}),
    },
  } as T;
}
