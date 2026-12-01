/**
 * 画板闸门：在进入预检之前摘掉交付不出去的画板（figure）。
 *
 * 背景：渲染装配本来就会丢掉非法 figure、退回 sceneGraph / 演出 / 道具，
 * 但预检把"非法 figure / 超出安全区"当成整片失败——一张修不好的画板会连累
 * 其它画得出来的结构，最后整节课出不了片。
 *
 * 规则：几何不合理或贴出安全区的 figure 一律从分镜删除，并写进
 * `generationNotes.figureDropped`；其它视觉结构照常参与渲染。
 *
 * 纯数据变换，无 Nest/React 依赖；生成工具与队列装配共用同一份。
 */

import { normalizeRenderableFigure } from './figure-spec';

export type DroppedFigure = {
  sceneIndex: number;
  title?: string;
  reason: string;
};

type FigureScene = {
  title?: string;
  figure?: Record<string, unknown>;
  generationNotes?: Record<string, any>;
};

/**
 * 就地摘掉不可渲染的画板，返回被摘的幕清单。
 *
 * 同一份分镜会被多次经过（分镜工具 → 队列装配 → 参数修复重渲），
 * 已摘掉的幕没有 figure，不会重复记录。
 */
export function dropUnrenderableFigures(
  scenes: FigureScene[],
  accent?: string,
): DroppedFigure[] {
  const dropped: DroppedFigure[] = [];
  scenes.forEach((scene, sceneIndex) => {
    if (!scene?.figure) return;
    const result = normalizeRenderableFigure(scene.figure, accent);
    if (result.ok) {
      // 通过校验的画板顺手归一化，下游拿到的就是最终要渲染的那份
      scene.figure = result.spec as unknown as Record<string, unknown>;
      return;
    }
    delete scene.figure;
    // strictNullChecks=false 下判别联合不收窄，拒绝分支显式断言
    const { reason } = result as { reason: string };
    const notes = (scene.generationNotes ??= {});
    const previous = Array.isArray(notes.figureDropped) ? notes.figureDropped : [];
    notes.figureDropped = [...previous, `figure dropped (${reason})`];
    dropped.push({
      sceneIndex,
      ...(scene.title ? { title: scene.title } : {}),
      reason,
    });
  });
  return dropped;
}
