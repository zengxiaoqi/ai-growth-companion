/* eslint-disable */
// 自动生成，请勿手改。来源：src/video-remotion/src/stage/scene-labels.ts
// 重生成：cd src/backend && npm run sync:three-stage
/**
 * 模板画面上实际出现的文字标签（唯一来源）。
 *
 * 为什么集中在这里而不是散落在各组件里：能力校验需要"模板画了什么文字"作为
 * 可核对的锚点。如果组件自己写一份、校验再抄一份，两边一定会漂移，校验就会
 * 对着一份不存在的标签放行。组件从这里取标签渲染，后端校验也从这里读。
 *
 * 只有 subjectSource=fixed 的模板需要非空标签：画面不说明自己画了什么的
 * 知识模板，后端无法确定性核对，不能作为原生模板保留（见 native-template-fit）。
 */

export const SCENE_LABELS = {
  'science.water-cycle': ['蒸发', '凝结', '降雨'],
  'science.day-night-cycle': ['白天', '黄昏', '夜晚', '黎明'],
  'science.plant-growth': ['种子', '发芽', '长叶', '开花'],
  'science.seasons-cycle': ['春', '夏', '秋', '冬'],
  'science.rainbow': ['外圈 · 红', '内圈 · 紫', '红', '橙', '黄', '绿', '青', '蓝', '紫'],
  'science.light-refraction': ['红', '橙', '黄', '绿', '青', '蓝', '紫'],
  'science.concept-card': [
    '铁钉被吸住',
    '慢慢靠近',
    '慢慢拉开',
    '距离变远',
    '吸力变小',
    '靠近磁极',
    '隔开仍能吸引',
    '磁极附近最强',
    '铁钉吸住',
    '慢慢拉开，观察变化',
    '距离越远，吸力越小',
    '隔开距离仍能吸引',
    '先观察，再提出一个问题',
    '铁钉吸住，木块吸不住',
    '磁铁能吸引铁制品',
    '先观察，再提问',
    '回忆过程，说出发现',
    '动手实验，记录变化',
  ],
  'art.color-mixing': ['红', '黄', '蓝', '绿', '橙', '紫', '棕', '青', '混合色'],
  'art.drawing-steps': ['画圆', '加眼睛', '加嘴巴', '画完成'],
  'art.explanation-card': [
    '观察主题的样子',
    '用简单的线条画轮廓',
    '添上主要的细节',
    '涂上喜欢的颜色',
    '小作品',
  ],
  'social.emotion-faces': ['开心', '难过', '生气', '惊讶', '快乐', '微笑'],
  'social.daily-routine': ['起床', '吃饭', '学习', '玩耍', '睡觉', '早上', '上午', '中午', '下午', '晚上'],
} as const satisfies Record<string, readonly string[]>;

export type LabeledTemplateId = keyof typeof SCENE_LABELS;

export function labelsOf(templateId: string): readonly string[] {
  return (SCENE_LABELS as Record<string, readonly string[]>)[templateId] || [];
}