/**
 * 旁白主体缺口：两段提示词。
 * 提示词文本不受方案 §0.1 的"零中文字面量"约束（同 scene-contract-prompt.ts）。
 */

export function buildSubjectExtractionPrompt(
  scenes: Array<{ index: number; narration: string }>,
): string {
  return [
    '## 任务：抽取旁白里必须出现在画面上的主体',
    '下面是一节幼儿课程每一幕的旁白。对每一幕，列出旁白里点名的、孩子应该在画面里看到的具体主体：',
    '人物、动物、实物都算。',
    '规则：',
    '- 每一项必须是该幕旁白里逐字出现的原文片段，不改写、不合并、不翻译，长度不超过 8 个字；',
    '- 只列这一幕的画面正在展示或演出的主体。引号里转述的台词中的说话人、"比如…"一类讲解里举的例子、',
    '  只是被提到名字而不在场的人或物，都不要列；',
    '- 不要列抽象概念、动作、形容词、数量词、纯背景地点；',
    '- 同一个主体只列一次；没有就给空数组。',
    '输出严格 JSON：{"scenes":[{"index":<原 index>,"subjects":["原文片段", ...]}]}，不要输出其它内容。',
    JSON.stringify(scenes),
  ].join('\n');
}

export type SubjectGapView = {
  index: number;
  title?: string;
  narration: string;
  props: unknown[];
  actors: unknown[];
  /** 当前动作是否存在：没有 performance 时，补角色必须连同动作一起给 */
  hasPerformance: boolean;
  gaps: string[];
};

export function buildSubjectRepairPrompt(
  contractPrompt: string,
  views: SubjectGapView[],
  verbs: readonly string[],
): string {
  return [
    contractPrompt,
    '## 修复任务：补齐旁白点名、但分镜没有声明的主体',
    '下面每一幕的旁白点名了 gaps 里的主体，但 props / performance.actors 都没有声明它们，渲染时孩子会听到却看不到。',
    '逐幕补全：',
    '- 实物写进 props：返回该幕**完整的** props 列表（最多 3 个，保留已有且仍需要的项）；',
    '- 人物/动物写进 actors（最多 3 个，保留已有项）：id 用英文小写名词（如 bear / rabbit），label 用旁白里的叫法，',
    '  role 取 helper / giver / receiver / speaker / target；',
    `- hasPerformance 为 false 的幕没有动作可以承载角色：同时返回 actions（1-3 个，按时间先后，verb 只能取 ${verbs.join(' | ')}），`,
    '  动作要与旁白一致，拿不准就用 cheer 或 speak；',
    '- 名字取旁白里的说法；声明了 count / parts / state 就必须带 quote（旁白原文片段，且恰好含那个数）；',
    '- 容量放不下全部 gaps 时，优先保留正在被动作、数量或状态描述的主体，其余忽略；',
    '- 不要修改旁白，不要输出旁白。',
    '输出严格 JSON：{"scenes":[{"index":<原 index>,"props":[...],"actors":[{"id","label","role"}],"actions":[{"verb","propId?","speech?"}]}]}，不要输出其它内容。',
    JSON.stringify(views),
  ].join('\n\n');
}
