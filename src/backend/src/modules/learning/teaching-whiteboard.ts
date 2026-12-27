import { inferWatchTemplateHint, sanitizeSceneDocument } from './lesson-scene';
import { declaredAction3D } from './video/scene-interaction';

export const MATH_WHITEBOARD_TEMPLATE_ID = 'math.whiteboard-explain';
export const SCIENCE_WHITEBOARD_TEMPLATE_ID = 'science.whiteboard-process';
export const SCIENCE_CONCEPT_TEMPLATE_ID = 'science.concept-card';
export const TEACHING_WHITEBOARD_RENDERER_VERSION = 'teaching-whiteboard-v10';

export type MathWhiteboardKind =
  | 'counting'
  | 'shapes'
  | 'number-line'
  | 'arithmetic'
  | 'comparison';

export type ScienceWhiteboardKind =
  | 'water-cycle'
  | 'plant-growth'
  | 'day-night'
  | 'seasons'
  | 'rainbow'
  | 'magnet'
  | 'states'
  | 'process';

type TeachingDomain = 'math' | 'science';

const DEFAULT_COLORS = ['#4DABF7', '#FFD43B', '#FF6B6B', '#6BCB77'];

const MATH_STEPS: Record<MathWhiteboardKind, string[]> = {
  counting: ['把学具摆整齐', '从左到右数一数', '给每个学具标数字', '说一说一共有几个'],
  shapes: ['画一个圆形', '添一个三角形', '再画一个正方形', '说一说它们的特点'],
  'number-line': ['画一条数轴', '标出起点和终点', '沿着数轴跳一跳', '说一说到达了哪里'],
  arithmetic: ['摆出左边的数量', '再摆出右边的数量', '把两部分合起来', '读一读加法算式'],
  comparison: ['摆出左边的数量', '再摆出右边的数量', '比一比哪边多', '用符号表示结果'],
};

const MATH_SUBTRACTION_STEPS = [
  '摆出左边的数量',
  '摆出要拿走的数量',
  '划掉拿走的学具',
  '读一读减法算式',
];

const SCIENCE_STEPS: Record<ScienceWhiteboardKind, string[]> = {
  'water-cycle': ['看一看地面上的水', '水受热变成水蒸气', '水蒸气在高空凝结成云', '云里的小水滴落下来'],
  'plant-growth': ['把种子种进土里', '种子吸水后开始发芽', '小苗长出茎和叶', '条件合适时继续生长'],
  'day-night': ['先观察地球', '转到面向太阳的一侧', '再转到背向太阳的一侧', '发现白天和黑夜交替'],
  seasons: ['春天花朵开放', '夏天枝叶茂盛', '秋天许多树叶变黄', '冬天有些地方会下雪'],
  rainbow: ['让阳光照向小水珠', '光进入水珠后发生折射', '不同颜色的光分开', '天空中可能出现彩虹'],
  magnet: ['观察磁铁的两端', '把铁钉靠近磁铁', '看看铁钉被吸住的现象', '说一说磁铁能吸引哪些物体'],
  states: ['观察冰的样子', '给冰慢慢加热', '冰融化成液态的水', '继续加热水会变成水蒸气'],
  process: ['先仔细观察现象', '动手做一个小实验', '记录看到的变化', '根据现象说一说发现'],
};

function toText(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function templateId(scene: Record<string, any>): string {
  return toText(
    scene?.visual?.templateId,
    toText(scene?.animationTemplate?.id, toText(scene?.animationTemplate)),
  );
}

function isTeachingWhiteboard(scene: Record<string, any>): boolean {
  return (
    templateId(scene) === MATH_WHITEBOARD_TEMPLATE_ID ||
    templateId(scene) === SCIENCE_WHITEBOARD_TEMPLATE_ID ||
    scene?.sceneRole === 'math-whiteboard-explain' ||
    scene?.sceneRole === 'science-whiteboard-process'
  );
}

const STORY_CHARACTER_IDS = new Set([
  'rabbit', 'bear', 'cat', 'dog', 'monkey', 'panda', 'penguin', 'elephant',
  'lion', 'giraffe', 'frog', 'butterfly', 'bee', 'snake', 'turtle', 'owl',
  'horse', 'cow', 'pig', 'chicken', 'squirrel', 'hedgehog', 'boy', 'girl', 'teacher',
]);

const STORY_CHARACTER_ALIASES: Array<[RegExp, string]> = [
  [/兔/, 'rabbit'], [/松鼠/, 'squirrel'], [/刺猬/, 'hedgehog'], [/熊猫/, 'panda'], [/熊/, 'bear'],
  [/猫/, 'cat'], [/狗/, 'dog'], [/猴/, 'monkey'], [/企鹅/, 'penguin'],
  [/大象/, 'elephant'], [/狮子/, 'lion'], [/长颈鹿/, 'giraffe'], [/蛙/, 'frog'],
  [/蝴蝶/, 'butterfly'], [/蜜蜂/, 'bee'], [/蛇/, 'snake'], [/乌龟/, 'turtle'], [/猫头鹰/, 'owl'],
  [/马/, 'horse'], [/牛/, 'cow'], [/猪/, 'pig'], [/小鸡/, 'chicken'],
  [/小明|男孩/, 'boy'], [/小红|女孩/, 'girl'], [/老师/, 'teacher'],
];

function characterAlias(value: string): string | undefined {
  if (STORY_CHARACTER_IDS.has(value)) return value;
  return STORY_CHARACTER_ALIASES.find(([pattern]) => pattern.test(value))?.[1];
}

function sceneParams(scene: Record<string, any>): Record<string, any> {
  const authored = scene?.animationTemplate;
  return [
    scene?.visual?.templateParams,
    authored && typeof authored === 'object' ? authored.params : undefined,
    scene?.animationParams,
    scene?.templateParams,
  ].find((value) => value && typeof value === 'object' && !Array.isArray(value)) || {};
}

function storyCharacters(scene: Record<string, any>): string[] {
  const actors: any[] = Array.isArray(scene?.performance?.actors) ? scene.performance.actors : [];
  const characters = actors.flatMap((actor: any): string[] => {
    const raw = typeof actor === 'string' ? actor : '';
    const id = toText(raw || actor?.id);
    const label = toText(raw || actor?.label || actor?.name);
    const alias = characterAlias(id) || characterAlias(label);
    return alias ? [alias] : [];
  });
  const narration = toText(scene?.narration);
  const mentioned = STORY_CHARACTER_ALIASES
    .map(([pattern, id]) => ({ id, index: narration.search(pattern) }))
    .filter((match) => match.index >= 0)
    .sort((left, right) => left.index - right.index)
    .map((match) => match.id);
  return Array.from(new Set<string>([...characters, ...mentioned])).slice(0, 8);
}

function setSceneTemplate(
  scene: Record<string, any>,
  animationTemplate: { id: string; params: Record<string, any> },
): Record<string, any> {
  const visual = scene?.visual && typeof scene.visual === 'object' ? scene.visual : {};
  return {
    ...scene,
    animationTemplate,
    animationParams: animationTemplate.params,
    visual: {
      ...visual,
      templateId: animationTemplate.id,
      templateParams: animationTemplate.params,
      background: visual.background || { type: 'indoor', themeColor: '#F7F1E3' },
    },
  };
}

function sharingRecipients(context: Record<string, any>, characters: string[], count: number): string[] {
  const narration = toText(context?.narration);
  const handover = narration.match(/(?:分给|送给|递给)[^。]*?[：:]([^。]+)/)?.[1] || '';
  const recipients = STORY_CHARACTER_ALIASES
    .map(([pattern, id]) => ({ id, index: handover.search(pattern) }))
    .filter((match) => match.index >= 0)
    .sort((left, right) => left.index - right.index)
    .map((match) => match.id);
  const actors: any[] = Array.isArray(context?.performance?.actors) ? context.performance.actors : [];
  const giverActor = actors.find((actor) => actor?.role === 'giver');
  const giver = giverActor
    ? characterAlias(toText(giverActor?.id)) || characterAlias(toText(giverActor?.label || giverActor?.name))
    : undefined;
  const handoverIndex = narration.search(/(?:送给|分给|递给|分享)/);
  const beforeHandover = handoverIndex >= 0 ? narration.slice(0, handoverIndex) : '';
  const inferredGiver = STORY_CHARACTER_ALIASES
    .map(([pattern, id]) => ({ id, index: beforeHandover.search(pattern) }))
    .filter((match) => match.index >= 0)
    .sort((left, right) => right.index - left.index)[0]?.id;
  const resolvedGiver = giver || inferredGiver;
  const ordered = resolvedGiver
    ? [resolvedGiver, ...characters.filter((character) => character !== resolvedGiver)]
    : characters;
  const fallback = ordered.filter((character) => character !== resolvedGiver);
  const resolved = (recipients.length > 0 ? recipients : fallback).slice(0, count);
  while (resolved.length < count) resolved.push('friend');
  return resolved;
}

function remainingClauseHasResult(text: string, result: number): boolean {
  const clauses = text.match(/(?:还剩|剩下|剩余)[^。！？]*/g) || [];
  return clauses.some((clause) => parseNumbers(clause).includes(result));
}

function normalizeCountingMathScene(
  scene: Record<string, any>,
  context: Record<string, any>,
  topic: string,
  authored: Record<string, any>,
): Record<string, any> {
  const text = sceneText(context);
  const targetCount = clampInt(Number(authored.targetCount), 5, 1, 10);
  const objectType = toText(authored.objectType, /苹果/.test(`${topic} ${text}`) ? 'apple' : 'star');
  const characters = storyCharacters(context);
  const showBasket = authored.showBasket === true || /篮|筐/.test(text) || (Array.isArray(context?.props) && context.props.some((prop: Record<string, any>) =>
    /篮|筐/.test(toText(prop?.name || prop?.label)),
  ));
  const countLabel = toText(
    authored.countLabel,
    toText(
      scene?.onScreenText || scene?.caption,
      toText(context?.onScreenText || context?.caption, `一共有${targetCount}个${objectType === 'apple' ? '苹果' : '学具'}`),
    ),
  );
  const expression = parseExpression(topic) || parseExpression(text);
  const sharing = expression?.operation === 'subtraction'
    && targetCount === expression.right
    && /(送出|分给|递给|拿走|请.{0,8}吃)/.test(text);
  const remaining = expression?.operation === 'subtraction'
    && targetCount === expression.left - expression.right
    && remainingClauseHasResult(text, expression.left - expression.right);
  const initialCount = sharing ? clampInt(expression?.left ?? targetCount + 2, targetCount + 2, 1, 10) : targetCount;
  const params: Record<string, any> = {
    ...authored,
    targetCount,
    objectType,
    countLabel,
    ...(characters.length > 0 ? { characters } : {}),
    ...(showBasket ? { showBasket: true } : {}),
    ...(sharing ? {
      share: true,
      initialCount,
      remainingCount: initialCount - targetCount,
      recipients: sharingRecipients(context, characters, targetCount),
      ...(expression ? { equation: `${expression.left} - ${expression.right} = ${expression.left - expression.right}` } : {}),
    } : {}),
  };
  if (remaining && expression) {
    delete params.share;
    delete params.initialCount;
    delete params.remainingCount;
    delete params.recipients;
    params.equation = `${expression.left} - ${expression.right} = ${expression.left - expression.right}`;
  }
  return setSceneTemplate(scene, {
    id: 'math.counting-objects',
    params,
  });
}

function normalizeMathScene(
  scene: Record<string, any>,
  context: Record<string, any>,
  topic: string,
): Record<string, any> {
  const id = templateId(context);
  const authored = sceneParams(context);
  const text = sceneText(context);
  const expression = parseExpression(topic) || parseExpression(text);

  if (id === MATH_WHITEBOARD_TEMPLATE_ID) {
    if (
      expression?.operation === 'subtraction' &&
      !/白板讲解|写成算式|被减数|减去的数|读一读算式|左边摆|再拿走/.test(text) &&
      remainingClauseHasResult(text, expression.left - expression.right)
    ) {
      const result = expression.left - expression.right;
      return normalizeCountingMathScene(
        { ...scene, onScreenText: `还剩 ${result} 个苹果`, caption: `还剩 ${result} 个苹果` },
        context,
        topic,
        { targetCount: result, objectType: 'apple', countLabel: `还剩 ${result} 个苹果` },
      );
    }
    const params = buildTeachingWhiteboardParams('math', `${topic} ${text}`, topic);
    const onScreenText = params.kind === 'arithmetic'
      ? `${params.left} ${params.operation === 'subtraction' ? '−' : '+'} ${params.right} = ${params.operation === 'subtraction' ? params.left - params.right : params.left + params.right}`
      : topic;
    return setSceneTemplate({
      ...scene,
      narration: buildMathNarration(params.kind as MathWhiteboardKind, params),
      onScreenText,
      caption: onScreenText,
    }, { id, params });
  }

  if (id === 'math.counting-objects') {
    return normalizeCountingMathScene(scene, context, topic, authored);
  }

  if (id === 'math.number-line') {
    const hint = inferWatchTemplateHint(context, 'math', topic);
    const params = { ...(hint.templateParams || {}) };
    const numberLineNarrated = /数字线|数轴|往回跳|跳到/.test(text);
    if (expression?.operation === 'subtraction') {
      params.equation = `${expression.left} - ${expression.right} = ${expression.left - expression.right}`;
    }
    if (expression?.operation === 'subtraction' && /苹果/.test(`${topic} ${text}`) && !numberLineNarrated) {
      params.objectType = 'apple';
      params.showObjects = true;
    }
    if (numberLineNarrated) {
      delete params.showObjects;
      const characters = storyCharacters(context);
      if (characters.length > 0) params.character = characters[0];
    }
    return setSceneTemplate(scene, {
      id: hint.templateId,
      params,
    });
  }

  const isStory = /^(?:language\.(?:story-scene|whiteboard-story)|dynamic\.story-scene)$/.test(id);
  if (isStory && /苹果/.test(`${topic} ${text}`)) {
    if (expression?.operation === 'subtraction' && /(送出|分给|递给|拿走|请.{0,8}吃)/.test(text)) {
      return normalizeCountingMathScene(scene, context, topic, {
        targetCount: expression.right,
        objectType: 'apple',
      });
    }
    if (expression?.operation === 'subtraction' && remainingClauseHasResult(text, expression.left - expression.right)) {
      const result = expression.left - expression.right;
      return normalizeCountingMathScene(scene, context, topic, {
        targetCount: result,
        objectType: 'apple',
        countLabel: `还剩 ${result} 个苹果`,
      });
    }
    const quantity = text.match(/(\d+|[零一二两三四五六七八九十]+)\s*个[^。！？]{0,6}(?:苹果|果子)/)?.[0] || '';
    const counted = parseNumbers(quantity)[0] ?? expression?.left ?? 5;
    if (quantity) {
      return normalizeCountingMathScene(scene, context, topic, {
        targetCount: counted,
        objectType: 'apple',
      });
    }
    if (
      expression &&
      /(小秘密|算式|这就是|原来.*(?:减|加)|(?:减|加).*等于)/.test(text) &&
      !/(你也|试一试|再见|开心|学会)/.test(text)
    ) {
      return normalizeMathScene(scene, {
        ...context,
        animationTemplate: { id: MATH_WHITEBOARD_TEMPLATE_ID, params: {} },
        visual: { ...(context.visual || {}), templateId: MATH_WHITEBOARD_TEMPLATE_ID, templateParams: {} },
      }, topic);
    }
  }
  return scene;
}

type ScienceConceptMode = 'observe' | 'materials' | 'experiment' | 'summary';
type ScienceConceptPlan = { mode: ScienceConceptMode; focus?: 'attract' | 'distance' };

function scienceConceptPlan(total: number): ScienceConceptPlan[] {
  return Array.from({ length: total }, (_, index) => {
    if (index === 0) return { mode: 'observe' };
    if (index === total - 1) return { mode: 'summary' };
    if (index === 2) return { mode: 'experiment', focus: 'attract' };
    if (index === 1) return { mode: 'materials' };
    return { mode: 'experiment', focus: 'distance' };
  });
}

function scienceConceptSteps(kind: string, plan: ScienceConceptPlan): string[] {
  const { mode } = plan;
  if (kind !== 'magnet') {
    return mode === 'observe'
      ? ['仔细观察现象', '说一说看到了什么', '提出一个小问题']
      : mode === 'summary'
        ? ['回忆实验过程', '说出主要发现', '讲一讲为什么']
        : ['动手试一试', '记录看到的变化', '比较前后的不同'];
  }
  if (mode === 'observe') return ['观察磁铁的两端', '认识 N 极和 S 极', '把铁钉靠近磁铁'];
  if (mode === 'materials') return ['试一试铁钉', '再试一试木块', '比较两次现象'];
  if (plan.focus === 'distance') return ['把铁钉慢慢拉开', '观察吸力变小', '说一说距离的影响'];
  return ['把铁钉移近磁极', '观察铁钉被吸住', '隔开距离再吸引'];
}

function scienceConceptNarration(kind: string, plan: ScienceConceptPlan): string {
  const { mode } = plan;
  if (kind !== 'magnet') {
    return mode === 'observe'
      ? '先仔细观察看到的现象，把最奇怪的地方说出来，再提出一个可以用实验验证的小问题。'
      : mode === 'summary'
        ? '回忆刚才的观察和实验，说出主要发现，再说一说这个现象为什么会发生。'
        : '动手做一个小实验，一次只改变一个条件，记录看到的变化，再比较实验前后的不同。';
  }
  if (mode === 'observe') return '先看一看磁铁的两端，它们叫磁极，分别标着 N 和 S。把铁钉慢慢靠近磁铁，会发生什么变化呢？';
  if (mode === 'materials') return '分别把铁钉和木块靠近磁铁。铁钉会被吸住，木块却不会。磁铁并不是能吸住所有东西。';
  if (plan.focus === 'distance') return '铁钉被吸住以后，把它慢慢拉开。铁钉仍会被吸引，但吸力会变小。距离越远，吸力越弱。';
  if (mode === 'experiment') return '把铁钉靠近磁极，铁钉会被吸住。再让它与磁极隔开一段距离，磁铁仍然能够吸引铁钉。';
  return '回顾一下：磁铁能吸引铁钉，不能吸住木块；磁铁周围的磁力在磁极附近最强。';
}

function scienceConceptTitle(kind: string, plan: ScienceConceptPlan, subject: string): string {
  const { mode } = plan;
  if (kind === 'magnet') {
    if (mode === 'observe') return '观察：磁铁的两极';
    if (mode === 'materials') return '实验：铁钉和木块';
    if (plan.focus === 'distance') return '实验：拉远后的吸力';
    if (mode === 'experiment') return '实验：靠近会被吸住';
    return '回顾：磁铁的小秘密';
  }
  return `${mode === 'observe' ? '观察' : mode === 'summary' ? '回顾' : '探索'}：${subject}`;
}

function normalizeScienceScene(
  scene: Record<string, any>,
  context: Record<string, any>,
  canonicalParams: Record<string, any>,
  subject: string,
  plan: ScienceConceptPlan,
): Record<string, any> {
  const existing = templateId(context);
  if (
    existing === SCIENCE_WHITEBOARD_TEMPLATE_ID ||
    scene?.sceneRole === 'science-whiteboard-process'
  ) return scene;
  const kind = toText(canonicalParams.kind, 'process');
  const title = scienceConceptTitle(kind, plan, subject);
  const onScreenText = kind === 'magnet'
    ? plan.mode === 'observe'
      ? 'N 极和 S 极'
      : plan.mode === 'materials'
        ? '铁钉：吸住｜木块：吸不住'
        : plan.mode === 'experiment'
          ? plan.focus === 'distance' ? '距离越远，吸力越小' : '靠近磁极：铁钉被吸住'
          : '磁铁能吸引铁制品'
    : title.replace(/^[^：]+：/, '');
  return setSceneTemplate({
    ...scene,
    title,
    scene: title,
    narration: scienceConceptNarration(kind, plan),
    onScreenText,
    caption: title,
  }, {
    id: SCIENCE_CONCEPT_TEMPLATE_ID,
    params: {
      ...sceneParams(context),
      domain: 'science',
      kind,
      subject,
      mode: plan.mode,
      ...(plan.focus ? { focus: plan.focus } : {}),
      steps: scienceConceptSteps(kind, plan),
      colors: canonicalParams.colors,
      paper: canonicalParams.paper,
    },
  });
}

function sceneText(scene: Record<string, any>): string {
  return [
    scene?.title,
    scene?.scene,
    scene?.shot,
    scene?.narration,
    scene?.visualDescription,
    scene?.visualPrompt,
    scene?.imagePrompt,
    scene?.onScreenText,
    scene?.caption,
  ]
    .map((value) => toText(value))
    .join(' ');
}

const CHINESE_DIGITS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function parseNumberToken(token: string): number {
  if (/^\d+$/.test(token)) return Number(token);
  if (token === '十') return 10;
  const tens = token.match(/^([一二两三四五六七八九])?十([一二三四五六七八九])?$/);
  if (tens) {
    return (tens[1] ? CHINESE_DIGITS[tens[1]] : 1) * 10 + (tens[2] ? CHINESE_DIGITS[tens[2]] : 0);
  }
  return Number([...token].map((char) => CHINESE_DIGITS[char] ?? '').join(''));
}

function parseNumbers(text: string): number[] {
  const arabic = text.match(/\d+/g);
  if (arabic) return arabic.map(Number).filter((value) => Number.isFinite(value));
  const tokens = text.match(/[零一二两三四五六七八九十]+/g) || [];
  return tokens.map(parseNumberToken).filter((value) => Number.isFinite(value));
}

type MathExpression = {
  left: number;
  right: number;
  operation: 'addition' | 'subtraction';
};

function parseExpression(text: string): MathExpression | null {
  const number = '(?:\\d+|[零一二两三四五六七八九十]+)';
  const match = text.match(
    new RegExp(`(${number})\\s*([+＋-]|加(?:上)?|减(?:去)?)\\s*(${number})`),
  );
  if (!match) return null;
  return {
    left: parseNumberToken(match[1]),
    right: parseNumberToken(match[3]),
    operation: /[-减]/.test(match[2]) ? 'subtraction' : 'addition',
  };
}

function parseRange(text: string): [number, number] | null {
  const number = '(?:\\d+|[零一二两三四五六七八九十]+)';
  const match = text.match(new RegExp(`从\\s*(${number})\\s*到\\s*(${number})`));
  return match ? [parseNumberToken(match[1]), parseNumberToken(match[2])] : null;
}

function clampInt(value: number, fallback: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

export function inferMathWhiteboardKind(text: string): MathWhiteboardKind {
  if (parseExpression(text)) return 'arithmetic';
  if (/(形状|圆形|三角|方形|图形|长方|正方|梯形|菱形)/.test(text)) return 'shapes';
  if (/(数轴|排序|顺序|相邻|倒数|规律|从.{0,4}到)/.test(text)) return 'number-line';
  if (/(加法|减法|一共|还剩|分成|加上|减去)/.test(text) || parseExpression(text)) {
    return 'arithmetic';
  }
  if (/(比大小|多少|比较|大于|小于)/.test(text)) return 'comparison';
  return 'counting';
}

export function inferScienceWhiteboardKind(text: string): ScienceWhiteboardKind {
  if (/(水循环|蒸发|凝结|降雨|下雨|云|水汽)/.test(text)) return 'water-cycle';
  if (/(植物|种子|发芽|开花|生长|树|草|叶子|蔬菜)/.test(text)) return 'plant-growth';
  if (/(昼夜|白天|黑夜|地球|太阳|月亮|自转)/.test(text)) return 'day-night';
  if (/(四季|季节|春夏秋冬|天气)/.test(text)) return 'seasons';
  if (/(彩虹|七色|折射|分光|水珠|棱镜)/.test(text)) return 'rainbow';
  if (/(磁铁|磁场|吸铁|钉子)/.test(text)) return 'magnet';
  if (/(三态|冰|水蒸气|融化|凝固|加热|水的变化)/.test(text)) return 'states';
  return 'process';
}

function buildMathNarration(kind: MathWhiteboardKind, params: Record<string, any>): string {
  if (kind === 'shapes') {
    return '先画一个圆圆的圆形，再添一个有直边的三角形，最后画一个四条边一样长的正方形。看一看，圆形没有尖角，三角形有三条边，正方形有四条一样长的边。';
  }
  if (kind === 'number-line') {
    return `先画一条数轴，标出${params.start}和${params.end}。从${params.start}出发，沿着数轴一格一格向前跳，最后到达${params.end}。数轴上的数字越往右越大，我们也可以用数轴表示数量的变化。`;
  }
  if (kind === 'arithmetic') {
    if (params.operation === 'subtraction') {
      const result = params.left - params.right;
      return `左边摆${params.left}个学具，再拿走${params.right}个学具。数一数还剩几个，一共还剩${result}个。读一读算式：${params.left}减${params.right}等于${result}。`;
    }
    return `左边摆${params.left}个学具，右边再摆${params.right}个学具。把两部分合起来数一数，一共是${params.left + params.right}个。读一读算式：${params.left}加${params.right}等于${params.left + params.right}。`;
  }
  if (kind === 'comparison') {
    const relation = params.left > params.right ? '大于' : params.left < params.right ? '小于' : '等于';
    return `左边摆${params.left}个学具，右边摆${params.right}个学具。把它们一一对应，比一比哪边多、哪边少。最后得出结论：${params.left}${relation}${params.right}。`;
  }
  return `先把学具一个一个摆整齐，再从左到右按顺序数一数。每数一个，就在下面写上对应的数字。数到最后是${params.count}，所以这里一共有${params.count}个学具。`;
}

function buildScienceNarration(kind: ScienceWhiteboardKind): string {
  if (kind === 'water-cycle') {
    return '地面上的水受热后会变成水蒸气，水蒸气升到较冷的高空会凝结成小水滴，许多小水滴聚在一起形成云。云里的小水滴长大后落下来，就是降雨。水就这样在自然界中循环。';
  }
  if (kind === 'plant-growth') {
    return '种子在合适的温度和水分条件下会吸水、萌发，先长出小根，再长出小芽。小芽逐渐长成有茎和叶的小苗，之后还能继续长大。植物生长需要水、光照和适宜的温度。';
  }
  if (kind === 'day-night') {
    return '地球不停地自转。地球转向太阳的一侧时，我们这里看到太阳，是白天；转向背向太阳的一侧时，我们这里看到夜空，是黑夜。地球自转一周，白天和黑夜大约交替一次。';
  }
  if (kind === 'seasons') {
    return '春天气温回升，许多植物开花；夏天阳光充足，枝叶长得茂盛；秋天天气转凉，许多树的树叶变黄、落下；冬天有些地方气温很低，还会下雪。四季会一年一年地循环。';
  }
  if (kind === 'rainbow') {
    return '阳光照进小水珠时会发生折射，不同颜色的光偏折的角度不同，于是分散开来。有时阳光从我们背后照来，眼前有水滴，就可能看到由多种颜色组成的彩虹。';
  }
  if (kind === 'magnet') {
    return '把铁钉靠近磁铁，铁钉会被磁铁吸住。磁铁并不是能吸住所有东西，铁制品会被吸引。观察时可以说：磁铁能吸引铁钉，但不能吸住木块。';
  }
  if (kind === 'states') {
    return '冰是固态的水。给冰慢慢加热，冰会融化成液态的水；继续加热，水会变成看不见的水蒸气。冰、水和水蒸气都是水的不同形态，这些变化与温度有关。';
  }
  return '先仔细观察看到的现象，再动手做一个小实验。实验时一次只改变一个条件，把看到的变化记录下来。最后根据记录说出发现，遇到不懂的问题还可以继续查一查、试一试。';
}

export function buildTeachingWhiteboardParams(
  domain: TeachingDomain,
  text: string,
  subject = '',
): Record<string, any> {
  const source = toText(text);
  const normalizedSubject = toText(subject, source).slice(0, 18) || '今天的小知识';
  const params: Record<string, any> = {
    domain,
    subject: normalizedSubject,
    colors: DEFAULT_COLORS,
    lineColor: '#3B3228',
    paper: '#F7F1E3',
  };

  if (domain === 'math') {
    const kind = inferMathWhiteboardKind(source);
    const expression = parseExpression(normalizedSubject) || parseExpression(source);
    const subjectNumbers = parseNumbers(normalizedSubject);
    const numbers = expression ? [expression.left, expression.right] : subjectNumbers.length > 0 ? subjectNumbers : parseNumbers(source);
    params.kind = kind;
    params.steps = MATH_STEPS[kind];
    if (kind === 'counting') {
      params.count = clampInt(numbers[0] ?? 5, 5, 1, 10);
    } else if (kind === 'number-line') {
      const range = parseRange(source);
      params.start = clampInt(range ? range[0] : numbers[0] ?? 1, 1, 0, 10);
      params.end = clampInt(range ? range[1] : numbers[1] ?? 4, 4, 0, 10);
      if (params.end < params.start) [params.start, params.end] = [params.end, params.start];
    } else if (kind === 'arithmetic' || kind === 'comparison') {
      params.left = clampInt(expression ? expression.left : numbers[0] ?? 2, 2, 1, 5);
      params.right = clampInt(expression ? expression.right : numbers[1] ?? 3, 3, 1, 5);
      if (kind === 'arithmetic') {
        params.operation =
          expression?.operation || (/减法|减去|还剩/.test(source) ? 'subtraction' : 'addition');
        if (params.operation === 'subtraction') {
          const requestedRight = params.right;
          params.right = Math.min(params.right, params.left);
          if (params.right !== requestedRight) params.subject = `${params.left}减${params.right}`;
          params.steps = MATH_SUBTRACTION_STEPS;
        }
      }
    }
    return params;
  }

  const kind = inferScienceWhiteboardKind(source);
  params.kind = kind;
  params.steps = SCIENCE_STEPS[kind];
  return params;
}

function buildNarration(domain: TeachingDomain, params: Record<string, any>): string {
  return domain === 'math'
    ? buildMathNarration(params.kind as MathWhiteboardKind, params)
    : buildScienceNarration(params.kind as ScienceWhiteboardKind);
}

function buildWhiteboardScene(
  domain: TeachingDomain,
  source: Record<string, any>,
  pack: Record<string, any>,
): { scene: Record<string, any>; shot: Record<string, any> } {
  const template =
    domain === 'math' ? MATH_WHITEBOARD_TEMPLATE_ID : SCIENCE_WHITEBOARD_TEMPLATE_ID;
  const sceneRole = domain === 'math' ? 'math-whiteboard-explain' : 'science-whiteboard-process';
  const subject = toText(pack?.topic, toText(pack?.title, '今天的小知识')).slice(0, 18);
  const sourceDescription = [subject, sceneText(source)].join(' ');
  const params = buildTeachingWhiteboardParams(domain, sourceDescription, subject);
  const steps = params.steps as string[];
  const title = `白板讲解：${subject}`;
  const sourceShot = toText(source.shot, toText(source.scene, title));
  const shotTitle =
    sourceShot === title || sourceShot.endsWith('（白板示范）')
      ? sourceShot
      : `${sourceShot}（白板示范）`;
  const narration = buildNarration(domain, params);
  const visualPrompt =
    domain === 'math'
      ? `A clean children's whiteboard demonstrating ${params.kind} for the topic ${subject}, bold simple outlines, bright crayon colors, no text`
      : `A clean children's whiteboard demonstrating the ${params.kind} process for the topic ${subject}, bold simple outlines, bright crayon colors, no text`;
  const shared = {
    title,
    narration,
    visualDescription: visualPrompt,
    visualPrompt,
    imagePrompt: visualPrompt,
    onScreenText: subject,
    caption: subject,
    durationSec: 18,
    sceneRole,
  };

  const clean = (value: Record<string, any>): Record<string, any> => {
    const next = { ...(value || {}) };
    delete next.performance;
    delete next.interaction;
    delete next.props;
    delete next.figure;
    delete next.sceneGraph;
    delete next.beats;
    delete next.scene;
    delete next.shot;
    return next;
  };

  const visual = {
    templateId: template,
    templateParams: params,
    background: {
      type: 'indoor',
      themeColor: params.paper,
      accentColor: domain === 'math' ? '#4D96FF' : '#6BCB77',
    },
    items: steps.map((label) => ({ label })),
  };

  return {
    scene: {
      ...clean(source),
      ...shared,
      id: template,
      scene: title,
      animationTemplate: { id: template, params },
      animationParams: params,
      visual,
    },
    shot: {
      ...clean(source),
      ...shared,
      id: template,
      scene: title,
      shot: shotTitle,
      animationTemplate: { id: template, params },
      animationParams: params,
      visual,
    },
  };
}

function buildWatchDocument(
  scenes: Record<string, any>[],
  existing?: Record<string, any>,
): Record<string, any> | null {
  const document = sanitizeSceneDocument(
    {
      ...(existing || {}),
      stepType: 'watch',
      mode: 'playback',
      scenes,
    },
    'watch',
    'playback',
  );
  return document ? { ...document, scenes: document.scenes } : null;
}

function alignScenesAndShots(
  scenes: Record<string, any>[],
  shots: Record<string, any>[],
): { scenes: Record<string, any>[]; shots: Record<string, any>[] } {
  const nextScenes = [...scenes];
  const nextShots = [...shots];

  if (nextScenes.length === 0) {
    nextScenes.push(
      ...nextShots.map((shot, index) => ({
        ...shot,
        scene: toText(shot.title, toText(shot.shot, `场景${index + 1}`)),
      })),
    );
  }
  if (nextShots.length === 0) {
    nextShots.push(
      ...nextScenes.map((scene, index) => ({
        ...scene,
        shot: toText(scene.title, toText(scene.scene, `场景${index + 1}`)),
      })),
    );
  }
  while (nextScenes.length < nextShots.length) {
    const index = nextScenes.length;
    const shot = nextShots[index];
    nextScenes.push({
      ...shot,
      scene: toText(shot.title, toText(shot.shot, `场景${index + 1}`)),
    });
  }
  while (nextShots.length < nextScenes.length) {
    const index = nextShots.length;
    const scene = nextScenes[index];
    nextShots.push({
      ...scene,
      shot: toText(scene.title, toText(scene.scene, `场景${index + 1}`)),
    });
  }
  return { scenes: nextScenes, shots: nextShots };
}

function shouldEnsureTeachingWhiteboard(pack: Record<string, any>, domain: TeachingDomain): boolean {
  if (domain === 'math') return true;
  const topic = toText(pack?.topic, toText(pack?.title));
  if (inferScienceWhiteboardKind(topic) !== 'process') return true;
  return /(实验|过程|原理|传播|溶解|融化|凝固|蒸发|现象|磁|声音|光|电|力|运动|浮力|冷|热|水的变化)/.test(
    topic,
  );
}

function buildSupportingScene(
  domain: TeachingDomain,
  params: Record<string, any>,
  subject: string,
  source: Record<string, any>,
  index: number,
  reviewIndex = 0,
): { scene: Record<string, any>; shot: Record<string, any> } {
  const scienceMode: ScienceConceptMode = (['materials', 'experiment', 'summary'] as const)[
    reviewIndex % 3
  ];
  const title = domain === 'science'
    ? scienceConceptTitle(toText(params.kind, 'process'), { mode: scienceMode }, subject)
    : `回顾一下：${subject}`;
  const sourceShot = toText(source.shot, toText(source.scene, title));
  const baseShot = sourceShot.replace(/（白板示范）$/, '');
  const shotTitle = domain === 'science' ? title : baseShot.startsWith('白板讲解') ? title : `${baseShot}（回顾）`;
  const sourceText = [subject, sceneText(source)].join(' ');
  let animationTemplate: { id: string; params: Record<string, any> } | undefined;
  let narration = domain === 'science'
    ? scienceConceptNarration(toText(params.kind, 'process'), { mode: scienceMode })
    : buildNarration(domain, params);
  let onScreenText = domain === 'science' ? title.replace(/^[^：]+：/, '') : subject;
  let items: Array<Record<string, any>> = [];

  if (domain === 'science') {
    animationTemplate = {
      id: SCIENCE_CONCEPT_TEMPLATE_ID,
      params: {
        ...params,
        subject,
        mode: scienceMode,
        steps: scienceConceptSteps(toText(params.kind, 'process'), { mode: scienceMode }),
      },
    };
    items = animationTemplate.params.steps.map((label: string) => ({ label }));
  }

  if (domain === 'math') {
    if (params.kind === 'comparison') {
      const relation = params.left > params.right ? '>' : params.left < params.right ? '<' : '=';
      onScreenText = `${params.left} ${relation} ${params.right}`;
      narration = `再比一比：左边有${params.left}个，右边有${params.right}个，所以${onScreenText}。`;
      items = [{ label: onScreenText }];
    } else if (params.kind === 'arithmetic') {
      const subtraction = params.operation === 'subtraction';
      const result = subtraction ? params.left - params.right : params.left + params.right;
      const symbol = subtraction ? '−' : '+';
      onScreenText = `${params.left} ${symbol} ${params.right} = ${result}`;
      narration = subtraction
        ? `再检查一次：从${params.left}个学具里拿走${params.right}个，还剩${result}个。读一读，${params.left}减${params.right}等于${result}。`
        : `再检查一次：把${params.left}个和${params.right}个合起来，一共是${result}个。读一读，${params.left}加${params.right}等于${result}。`;
      if (subtraction && result >= 0) {
        animationTemplate = {
          id: 'math.number-line',
          params: {
            startNum: params.left,
            endNum: result,
            highlightNum: result,
            hopSequence: Array.from({ length: params.left - result + 1 }, (_, step) => params.left - step),
            character: /兔子|小兔/.test(sourceText) ? 'rabbit' : 'frog',
          },
        };
      } else if (result > 0) {
        animationTemplate = {
          id: 'math.counting-objects',
          params: {
            targetCount: result,
            objectType: /苹果/.test(sourceText) ? 'apple' : 'star',
            ...(/苹果/.test(sourceText) ? { showBasket: true } : {}),
          },
        };
      }
      items = [{ label: onScreenText }];
    } else if (params.kind === 'number-line') {
      animationTemplate = {
        id: 'math.number-line',
        params: {
          startNum: params.start,
          endNum: params.end,
          highlightNum: params.end,
          hopSequence: params.end >= params.start
            ? Array.from({ length: params.end - params.start + 1 }, (_, step) => params.start + step)
            : Array.from({ length: params.start - params.end + 1 }, (_, step) => params.start - step),
          character: /兔子|小兔/.test(sourceText) ? 'rabbit' : 'frog',
        },
      };
      onScreenText = `${params.start} → ${params.end}`;
      items = [{ label: onScreenText }];
    } else if (params.kind === 'counting') {
      animationTemplate = {
        id: 'math.counting-objects',
        params: {
          targetCount: params.count,
          objectType: /苹果/.test(sourceText) ? 'apple' : 'star',
        },
      };
      onScreenText = `一共有${params.count}个`;
      items = [{ label: onScreenText }];
    }
  }

  if (!animationTemplate) {
    items = (params.steps || []).map((label: string) => ({ label }));
  }

  const shared = {
    title,
    narration,
    onScreenText,
    caption: onScreenText,
    durationSec: 18,
  };
  const visual = {
    ...(animationTemplate
      ? {
          templateId: animationTemplate.id,
          templateParams: animationTemplate.params,
        }
      : {}),
    background: { type: 'indoor', themeColor: params.paper },
    items,
  };
  const clean = (value: Record<string, any>): Record<string, any> => {
    const next = { ...(value || {}) };
    delete next.animationTemplate;
    delete next.animationParams;
    delete next.sceneRole;
    if (next.id === MATH_WHITEBOARD_TEMPLATE_ID || next.id === SCIENCE_WHITEBOARD_TEMPLATE_ID) {
      delete next.id;
    }
    return next;
  };

  return {
    scene: {
      ...clean(source),
      ...shared,
      ...(!source.id ? { id: `${domain}-review-${index + 1}` } : {}),
      scene: title,
      ...(animationTemplate ? { animationTemplate, animationParams: animationTemplate.params } : {}),
      visual,
    },
    shot: {
      ...clean(source),
      ...shared,
      ...(!source.id ? { id: `${domain}-review-${index + 1}` } : {}),
      scene: title,
      shot: shotTitle,
      ...(animationTemplate ? { animationTemplate, animationParams: animationTemplate.params } : {}),
      visual,
    },
  };
}

/**
 * 绑定在旁白上的画面声明：描述的是"这段旁白里出现的东西"。旁白被白板/回顾卡改写后
 * 它们就描述了一段孩子听不到的话——任务 902 第 2 幕旁白换成"先画一条数轴"，却留着
 * 旧旁白的"手掌 parts:5"，白板模板兑现不了 parts 而让位，画面画成了手掌。
 * setting（时段）、voiceRole（音色）与旁白内容无关，不在此列。
 */
export const NARRATION_BOUND_FIELDS = [
  'props',
  'performance',
  'interaction',
  'figure',
  'sceneGraph',
  'beats',
  'track',
  'generationNotes',
] as const;

export function stripNarrationBoundDeclarations(scene: Record<string, any>): Record<string, any> {
  const next = { ...(scene || {}) };
  for (const field of NARRATION_BOUND_FIELDS) delete next[field];
  return next;
}

/** 旁白是否被改写（原本有旁白、现在换成了别的） */
export function narrationRewritten(original: string, scene: Record<string, any>): boolean {
  const next = toText(scene?.narration);
  return !!original && !!next && original !== next;
}

function isMathTopic(text: string): boolean {
  return /(数学|算术|算式|加法|减法|加减|数轴|数一数|数数|比较.{0,4}大小|圆形|三角形|正方形|图形|等于)/.test(text)
    || parseExpression(text) !== null;
}

export function ensureTeachingWhiteboards(pack: Record<string, any>): Record<string, any> {
  if (!pack || typeof pack !== 'object') return pack;

  const topic = toText(pack?.topic, toText(pack?.title, '今天的小知识'));
  const declaredDomain = toText(pack.domain);
  const domain: TeachingDomain | null = declaredDomain === 'math' || declaredDomain === 'science'
    ? declaredDomain
    : isMathTopic(topic) ? 'math' : null;
  if (!domain) return pack;
  if ((declaredDomain === 'math' || declaredDomain === 'science') && !shouldEnsureTeachingWhiteboard(pack, domain)) {
    return pack;
  }
  const scenes = Array.isArray(pack.visualStory?.scenes) ? pack.visualStory.scenes : [];
  const shots = Array.isArray(pack.videoLesson?.shots) ? pack.videoLesson.shots : [];
  if (scenes.length === 0 && shots.length === 0) return pack;
  // 显式声明三维动作的课程由 Blender 接管，白板归一化会改写旁白和场景字段，
  // 把声明的 action3d 丢掉，导致资格判定看不到可渲染的 3D 幕。
  if ([...scenes, ...shots].some((scene) => declaredAction3D(scene))) return pack;

  const aligned = alignScenesAndShots(scenes, shots);
  // 白板/回顾卡会改写旁白；改写前的旁白用来判定哪些幕的画面声明已经失效
  const originalSceneNarration = aligned.scenes.map((scene) => toText(scene?.narration));
  const originalShotNarration = aligned.shots.map((shot) => toText(shot?.narration));
  const topicExpression = parseExpression(topic);
  const whiteboardCount = aligned.scenes.filter(isTeachingWhiteboard).length;
  const hasCanonicalMathWhiteboard = domain === 'math' && topicExpression && whiteboardCount === 1 &&
    aligned.scenes.some((scene) => {
      const params = sceneParams(scene);
      return params.left === topicExpression.left &&
        params.right === topicExpression.right &&
        params.operation === topicExpression.operation;
    });
  const preserveExisting = (declaredDomain !== domain && aligned.scenes.some(isTeachingWhiteboard)) ||
    hasCanonicalMathWhiteboard;
  let whiteboard: { scene: Record<string, any>; shot: Record<string, any> } | null = null;
  if (!preserveExisting) {
    const sceneWhiteboardIndex = aligned.scenes.findIndex(isTeachingWhiteboard);
    const shotWhiteboardIndex = aligned.shots.findIndex(isTeachingWhiteboard);
    const existingIndex = sceneWhiteboardIndex >= 0 ? sceneWhiteboardIndex : shotWhiteboardIndex;
    const index = existingIndex >= 0 ? existingIndex : aligned.scenes.length >= 3 ? 1 : 0;
    const sceneSource = aligned.scenes[index] || {};
    const shotSource = aligned.shots[index] || {};
    const source = isTeachingWhiteboard(sceneSource)
      ? { ...shotSource, ...sceneSource }
      : isTeachingWhiteboard(shotSource)
        ? { ...sceneSource, ...shotSource }
        : { ...shotSource, ...sceneSource };
    whiteboard = buildWhiteboardScene(domain, source, pack);
    aligned.scenes[index] = whiteboard.scene;
    aligned.shots[index] = whiteboard.shot;

    let reviewIndex = 0;
    aligned.scenes.forEach((scene, duplicateIndex) => {
      if (duplicateIndex === index) return;
      const shot = aligned.shots[duplicateIndex] || {};
      if (!isTeachingWhiteboard(scene) && !isTeachingWhiteboard(shot)) return;
      const duplicateSource = isTeachingWhiteboard(scene)
        ? { ...shot, ...scene }
        : { ...scene, ...shot };
      const supporting = buildSupportingScene(
        domain,
        whiteboard!.scene.animationTemplate.params,
        whiteboard!.scene.title.replace(/^白板讲解：/, ''),
        duplicateSource,
        duplicateIndex,
        reviewIndex,
      );
      reviewIndex += 1;
      aligned.scenes[duplicateIndex] = supporting.scene;
      aligned.shots[duplicateIndex] = supporting.shot;
    });
  }

  if (domain === 'math') {
    const sourceScenes = [...aligned.scenes];
    const sourceShots = [...aligned.shots];
    aligned.scenes = sourceScenes.map((scene, index) =>
      normalizeMathScene(scene, { ...sourceShots[index], ...sourceScenes[index] }, topic),
    );
    aligned.shots = sourceShots.map((shot, index) =>
      normalizeMathScene(shot, { ...sourceShots[index], ...sourceScenes[index] }, topic),
    );
  }

  if (domain === 'science') {
    const subject = topic.slice(0, 18);
    const sourceScenes = [...aligned.scenes];
    const sourceShots = [...aligned.shots];
    const supportCount = sourceScenes.filter((scene) => !isTeachingWhiteboard(scene)).length;
    const plans = scienceConceptPlan(supportCount);
    let supportIndex = 0;
    const scenePlans = sourceScenes.map((scene) =>
      isTeachingWhiteboard(scene) ? null : plans[supportIndex++],
    );
    aligned.scenes = sourceScenes.map((scene, sceneIndex) =>
      isTeachingWhiteboard(scene)
        ? scene
        : normalizeScienceScene(
            scene,
            { ...(sourceShots[sceneIndex] || {}), ...sourceScenes[sceneIndex] },
            whiteboard!.scene.animationTemplate.params,
            subject,
            scenePlans[sceneIndex]!,
          ),
    );
    aligned.shots = sourceShots.map((shot, shotIndex) =>
      isTeachingWhiteboard(shot)
        ? shot
        : normalizeScienceScene(
            shot,
            { ...(sourceShots[shotIndex] || {}), ...sourceScenes[shotIndex] },
            whiteboard!.scene.animationTemplate.params,
            subject,
            scenePlans[shotIndex]!,
          ),
    );
  }

  // 旁白被白板/回顾卡改写的幕：旧旁白的画面声明（道具、演出、画板…）一并失效
  aligned.scenes = aligned.scenes.map((scene, index) =>
    narrationRewritten(originalSceneNarration[index], scene)
      ? stripNarrationBoundDeclarations(scene)
      : scene,
  );
  aligned.shots = aligned.shots.map((shot, index) =>
    narrationRewritten(originalShotNarration[index], shot) ? stripNarrationBoundDeclarations(shot) : shot,
  );

  const storyboardScenes = domain === 'math' && Array.isArray(pack.__storyboard?.scenes)
    ? pack.__storyboard.scenes.map((storyboardScene: Record<string, any>, index: number) => {
        const visualScene = aligned.scenes[index] || {};
        const shot = aligned.shots[index] || {};
        const base = { ...storyboardScene, ...shot, ...visualScene };
        base.performance = storyboardScene.performance || shot.performance || visualScene.performance;
        base.props = storyboardScene.props || shot.props || visualScene.props;
        const context = {
          ...base,
          visual: visualScene.visual || shot.visual || storyboardScene.visual || base.visual,
        };
        const normalized = normalizeMathScene(base, context, topic);
        // 上面把分镜的 props/performance 补回来，是为了旁白没变的幕不丢声明；
        // 旁白被改写的幕补回来就成了"数轴旁白 + 手掌道具"（任务 902 第 2 幕）
        return narrationRewritten(toText(storyboardScene?.narration), normalized)
          ? stripNarrationBoundDeclarations(normalized)
          : normalized;
      })
    : null;

  const hasWatch = Object.prototype.hasOwnProperty.call(pack, 'watch');
  const hasWatchScene = Object.prototype.hasOwnProperty.call(pack, 'watchScene');
  const watchDocument =
    hasWatch || hasWatchScene
      ? buildWatchDocument(aligned.scenes, hasWatch ? pack.watch?.scene : pack.watchScene)
      : null;

  return {
    ...pack,
    ...(declaredDomain !== domain ? { domain } : {}),
    ...(storyboardScenes
      ? { __storyboard: { ...(pack.__storyboard || {}), scenes: storyboardScenes } }
      : {}),
    ...(watchDocument && hasWatch
      ? { watch: { ...(pack.watch || {}), scene: watchDocument } }
      : {}),
    ...(watchDocument && hasWatchScene ? { watchScene: watchDocument } : {}),
    visualStory: { ...(pack.visualStory || {}), scenes: aligned.scenes },
    videoLesson: {
      ...(pack.videoLesson || {}),
      shots: aligned.shots,
      durationSec: aligned.shots.reduce(
        (sum, shot) => sum + (Number(shot?.durationSec) || 12),
        0,
      ),
    },
  };
}
