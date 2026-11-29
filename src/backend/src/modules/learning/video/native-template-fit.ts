/**
 * 原生"知识模板"与本幕 / 本课是否对得上——生成校验、preflight、渲染仲裁共用的唯一规则。
 *
 * 背景（2026-11-28 第三轮复测，任务 54/55/56）：preflight 把"模板词表与场景文字/主题不符"
 * 当成整任务致命错误，生成侧又只校验 action.* 参数，`social.emotion-faces` 带 `{}`
 * 能过生成、随后在 preflight 判死。三次入队全部止步 preflight，渲染端的仲裁一次都没执行。
 *
 * 现在的分工：
 *  - 规则只在这里定义一次；
 *  - 不匹配的后果是"这一幕不用这个模板"（让位给推导出的演出 / 标准页），不是整任务失败；
 *  - 原因拆成 scene-text（这一幕没讲这个东西）和 topic（这节课不是讲这个的），日志可解释。
 *
 * 纯函数，无 Nest 依赖。
 */

/** 模板画的是固定内容，旁白必须讲到它，否则画面和声音对不上 */
export const TEMPLATE_TOPIC_PATTERNS: Record<string, RegExp> = {
  'science.water-cycle': /水循环|蒸发|凝结|降水|水汽|云|雨/,
  'science.day-night-cycle': /昼夜|白天|黑夜|日出|日落|地球自转/,
  'science.plant-growth': /植物|种子|发芽|生长|开花|树|花/,
  'science.seasons-cycle': /四季|春夏秋冬|季节/,
  'science.rainbow': /彩虹/,
  'science.light-refraction': /折射|放大镜|棱镜|光线|光的折射/,
  'art.color-mixing': /颜色|混色|调色|红.*黄|黄.*蓝|蓝.*红/,
  'art.drawing-steps': /画画|绘画|简笔画|折纸|手工/,
  'math.counting-objects': /计数|数数|数一数|数量|几个|多少|一共/,
  'math.shape-builder':
    /形状|圆形|三角形|正方形|长方形|图形|五角星|星形|多边形|菱形|梯形|椭圆|爱心|圆圈/,
  'math.number-line': /数轴|加减|加法|减法|数数/,
  'math.abacus': /算盘|计算|加减/,
  'social.emotion-faces': /情绪|心情|感受|开心|高兴|快乐|难过|伤心|生气|害怕|表情/,
  'social.daily-routine': /作息|习惯|刷牙|洗脸|睡觉|起床|日常/,
};

/** 数学领域级别的主题判断：宽泛的数学单元下，任意 math.* 模板都可能是某一幕的合理选择 */
export const MATH_DOMAIN_TOPIC = /数|算|形|图|加|减|比|量|分|序|规律|数学|计/;

/** 社会领域级别的主题判断：分享/交朋友这类课里，讲感受的一幕配情绪脸是合理的 */
export const SOCIAL_DOMAIN_TOPIC =
  /情绪|朋友|分享|合作|礼貌|家庭|习惯|安全|幼儿园|规则|轮流|帮助|作息|节日|社交|相处/;

export type TemplateFitReason = 'scene-text' | 'topic';

export type TemplateFitResult = {
  fit: boolean;
  /** fit=false 时给出 */
  reason?: TemplateFitReason;
  detail?: string;
};

/** 这个模板是否受"内容必须对得上"规则约束（参数化 / 白板类模板不受约束） */
export function isContentBoundTemplate(templateId: string): boolean {
  return Object.prototype.hasOwnProperty.call(TEMPLATE_TOPIC_PATTERNS, templateId);
}

/**
 * 判断一幕的知识模板是否可用。
 *  - scene-text：本幕文字必须命中模板词表（模板画的东西得是旁白讲的东西）。
 *  - topic：科学/艺术类现象彼此不可替换，整节课主题也要命中；math.* / social.* 只要求
 *    主题属于本领域（"认识数字5"里一幕讲五角星、"学会分享"里一幕讲开心，都合理）。
 */
export function checkNativeTemplateFit(
  templateId: string,
  input: { sceneText: string; topic: string },
): TemplateFitResult {
  const pattern = TEMPLATE_TOPIC_PATTERNS[templateId];
  if (!pattern) return { fit: true };
  const sceneText = String(input.sceneText || '');
  const topic = String(input.topic || '');

  if (!pattern.test(sceneText)) {
    return {
      fit: false,
      reason: 'scene-text',
      detail: `scene text does not mention what ${templateId} draws`,
    };
  }
  const topicFits =
    pattern.test(topic) ||
    (templateId.startsWith('math.') && MATH_DOMAIN_TOPIC.test(topic)) ||
    (templateId.startsWith('social.') && SOCIAL_DOMAIN_TOPIC.test(topic));
  if (!topicFits) {
    return {
      fit: false,
      reason: 'topic',
      detail: `lesson topic "${topic}" is not about what ${templateId} draws`,
    };
  }
  return { fit: true };
}
