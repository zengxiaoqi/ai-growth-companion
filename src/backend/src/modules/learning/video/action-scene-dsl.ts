/**
 * action.* 模板的分镜校验入口。
 *
 * LLM 给的 animationParams 可能缺主体、主题名写错、数量越界。这里用与渲染端
 * 同一份 normalizeActionParams（stage-pure 副本）把参数收敛成"渲染器一定画得出来"
 * 的形态；补不齐（缺了该动作必需的内容）就返回 null，调用方丢弃该模板、走旧路径，
 * 而不是把一屏空画面渲染出来再交给渲染后的 QA 去发现。
 */

import {
  actionModeOfTemplate,
  normalizeActionParams,
  type ActionParams,
} from './stage-pure/action-params';

export type ActionTemplateCheck =
  | { kind: 'not-action' }
  | { kind: 'ok'; params: ActionParams; issues: string[] }
  | { kind: 'rejected'; issues: string[] };

/** 判断并归一化一个模板选择。非 action.* 模板原样放行（kind: not-action）。 */
export function checkActionTemplate(
  templateId: unknown,
  rawParams: unknown,
  ctx: { title?: string; subjectHints?: string[] } = {},
): ActionTemplateCheck {
  const mode = actionModeOfTemplate(templateId);
  if (!mode) return { kind: 'not-action' };
  const result = normalizeActionParams(mode, rawParams, ctx);
  if (result.fatal) return { kind: 'rejected', issues: result.issues };
  return { kind: 'ok', params: result.params, issues: result.issues };
}
