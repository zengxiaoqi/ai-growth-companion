/**
 * 原生模板仲裁：一幕带了已知模板 ID 时，这个模板能不能画出"这一幕的主角"。
 *
 * 背景（2026-11-29 复测，任务 52/53）：动态引擎的渲染分支里原生模板排在
 * puppet / 3D / 关系图之前，只要分镜带任何已知模板，`buildDynamicSceneProps`
 * 推导出的演出就整幕作废；而 `language.story-scene` 参数全可选，`params: {}`
 * 会落到"小男孩 + 树 + 房子"的默认值；`action.*` 的主体又可能和旁白里的角色
 * 毫无关系。QA 的规则是"旁白主体必须在画面里"，这三处都被判 blocker。
 *
 * 规则：
 *  - 只仲裁"主体由参数决定"的模板：`language.story-scene` 与 `action.*`。
 *    白板、水循环这类本身承载知识的模板保持原优先级，不受影响。
 *  - 能补就补：story-scene 的 characters/items、action.* 的主角条（cast）。
 *  - 补不了就让位（yield）：模板改成非原生 ID，渲染落到推导出的演出舞台。
 *
 * 纯函数，无 Nest/React 依赖，可直接单测。
 */

import { ANIMAL_EMOJI_MAP } from '../animal-subjects.config';
import {
  actionModeOfTemplate,
  normalizeActionParams,
  type ActionParams,
  type ActionSubject,
} from './stage-pure/action-params';
import { lookupEmoji } from './stage-pure/emoji-lexicon';
import type { DeclaredSemantics } from './stage-pure/contract-capabilities';
import { checkTemplateFit } from './native-template-fit';
import { undrawableCharacters, undrawableItems } from './render-drawability';
import { CARRY_VERBS } from './scene-interaction';

/** 让位后使用的模板 ID：不在渲染路由表里，所以不会被当作原生模板 */
export const YIELDED_TEMPLATE_ID = 'dynamic.story-scene';

export const STORY_SCENE_TEMPLATE_ID = 'language.story-scene';

export type CastMember = { id: string; label: string };

export type ArbitrationInput = {
  /** 装配方承诺为全部角色下发图片或显式缺图占位；否则仍按内置词表核对。 */
  resolvesCharacterAssets?: boolean;
  template: string;
  templateParams?: Record<string, any>;
  /** 本幕主角：演出动作的角色 + 旁白点名的角色，按出现顺序去重 */
  cast: CastMember[];
  /** 本幕道具（分镜声明或推导）的名称 */
  propLabels?: string[];
  /** 关系图节点标签 */
  graphLabels?: string[];
  title?: string;
  /**
   * 本幕推导舞台实际演出的角色（2D 全身 / 3D / 矢量演员）。
   * story-scene 只有舞台覆盖**全部**主角时才让位：舞台只演了小熊就放弃 story-scene，
   * 旁白点名的小兔会从画面里消失（任务 57 场景 4：让位后只有小鸭，小兔缺席）。
   */
  derivedStageCast?: CastMember[];
  /**
   * 本幕有能演出来的动作演出（滑梯 / 拍球 / 双人递物…）。
   * action.* 是教学卡，演出已经在演同一件事时让位——否则孩子看到的是卡片，
   * 而不是旁白说的"滑下来""递过去"（任务 57 场景 2/3）。
   */
  hasActionPerformance?: boolean;
  /**
   * 推导舞台的主动作（`composePerformance(...).primary.verb`）。
   * story-scene 画不出滑梯/拍球/递接/攀爬这类舞台动作，声明了就必须让位。
   */
  coreActionVerb?: string;
  /**
   * 本幕旁白。action.* 的步骤/主体文字必须与它有交集，知识模板的
   * templateReason 也按它核对（必须是旁白原文片段）。不提供时只做能力核对
   * （TopicVideo 等没有本幕旁白的调用方）。
   */
  sceneNarration?: string;
  /** 模型从本幕旁白里摘出的引用；知识模板/参数化模板的内容核对依据 */
  templateReason?: string;
  /** 本幕声明的契约语义；渲染器兑现不了就让位 */
  declaredSemantics?: DeclaredSemantics;
  /** 本幕文字（标题+旁白+画面描述+屏幕字），仅日志/兼容保留 */
  sceneText?: string;
  /** 整节课主题（已不参与模板判断，保留字段避免破坏调用方） */
  topic?: string;
};

export type ArbitrationResult = {
  template: string;
  templateParams?: Record<string, any>;
  decision: 'keep' | 'filled' | 'yield';
  reason?: string;
};

const MAX_CAST = 3;

/**
 * story-scene 演不出来的动作：舞台动作（3D 滑梯/拍球）、双人递接、攀爬。
 * 这些动作的语义是"身体在做什么"，静态人物 + 物品摆一排画不出来；
 * 声明了舞台动作就必须把这一幕交给推导舞台。
 */
const STORY_SCENE_ACTION_BLOCKERS = new Set<string>([
  'slide',
  'dribble',
  ...CARRY_VERBS,
  'climb',
]);

function isStageActionVerb(verb: string | undefined): boolean {
  return !!verb && STORY_SCENE_ACTION_BLOCKERS.has(verb);
}

/** 角色的 emoji：先按动物 id 查，再按中文名查 */
export function castEmoji(member: CastMember): string {
  return ANIMAL_EMOJI_MAP[member.id] || lookupEmoji(member.label) || '';
}

/** 名条用短名："小熊乐乐" 保留，过长截到 4 个字 */
const castName = (label: string) => String(label || '').trim().slice(0, 4);

const textsOf = (params: ActionParams): ActionSubject[] => [
  ...params.subjects,
  ...params.groups.flatMap((group) => group.items),
  ...params.steps.map((step) => ({ name: step.text, emoji: step.emoji })),
  ...params.stages.map((stage) => ({ name: stage.text, emoji: stage.emoji })),
  ...params.options.map((option) => ({ name: option.text, emoji: option.emoji })),
  { name: params.cause.text, emoji: params.cause.emoji },
  { name: params.effect.text, emoji: params.effect.emoji },
  ...params.points.map((point) => ({ name: point, emoji: '' })),
  ...(params.track
    ? [
        ...(params.track.runner
          ? [{ name: params.track.runner, emoji: emojiOfName(params.track.runner) }]
          : []),
        ...params.track.cells.map((cell) => ({ name: cell, emoji: emojiOfName(cell) })),
      ]
    : []),
];

/** 一个名字（中文名、英文 id 或 emoji 本身）对应的 emoji */
const emojiOfName = (name: string): string => ANIMAL_EMOJI_MAP[name] || lookupEmoji(name) || '';

/** 某个名字是不是指这个角色：id 相同、名字互相包含，或 emoji 相同 */
function nameMatches(name: string, member: CastMember, emoji = castEmoji(member)): boolean {
  const text = String(name || '').trim();
  const label = member.label.trim();
  if (!text) return false;
  if (text === member.id) return true;
  if (label && (text.includes(label) || label.includes(text))) return true;
  const other = emojiOfName(text);
  return !!emoji && !!other && other === emoji;
}

/** 画面上已经有这个角色了吗 */
function isCovered(member: CastMember, shown: ActionSubject[]): boolean {
  const emoji = castEmoji(member);
  return shown.some(
    (item) => nameMatches(item.name, member, emoji) || (!!emoji && !!item.emoji && item.emoji === emoji),
  );
}

/** 两个主角是不是同一个人：id 相同，或名字互相包含（"小熊"/"小熊乐乐"） */
function sameActor(a: CastMember, b: CastMember): boolean {
  if (a.id && b.id && a.id.toLowerCase() === b.id.toLowerCase()) return true;
  const left = a.label.trim();
  const right = b.label.trim();
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

const PUNCTUATION = /[\s，。！？、；：“”‘’（）《》…—,.!?;:"'·~\-()]/g;
const stripPunctuation = (text: string): string => String(text || '').replace(PUNCTUATION, '');

/** 最长公共子序列长度：中文改写常插字（"排队"↔"排好队"），纯子串匹配太硬 */
function lcsLength(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      dp[i][j] =
        a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1] + 1
          : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp[a.length][b.length];
}

/**
 * 两段文字是否有交集：去标点后互为子串，或较短一方的大部分字按顺序出现在另一方
 * （"五根手指" ⊂ "一只手有五根手指"；"抹肥皂" ↔ "抹上香皂"）。
 * 阈值 0.6 是刻意保守的："小熊"与"小兔"只共用一个"小"，不能算同一主体。
 */
export function textsIntersect(a: string, b: string): boolean {
  const left = stripPunctuation(a).toLowerCase();
  const right = stripPunctuation(b).toLowerCase();
  if (left.length < 2 || right.length < 2) return false;
  if (left.includes(right) || right.includes(left)) return true;
  const shorter = Math.min(left.length, right.length);
  const common = lcsLength(left, right);
  return common >= 2 && common / shorter >= 0.6;
}

/** action.* 画在画面上的文字：这类文字必须能在本幕旁白里找到 */
function contentTextsOf(params: ActionParams): string[] {
  return [
    ...params.subjects.flatMap((subject) => [subject.name]),
    ...params.steps.map((step) => step.text),
    ...params.stages.map((stage) => stage.text),
    ...params.groups.flatMap((group) => group.items.flatMap((item) => [item.name])),
    params.question,
    ...params.options.map((option) => option.text),
    params.cause.text,
    params.effect.text,
    ...params.points,
    ...(params.track ? [...params.track.cells, params.track.runner || ''] : []),
  ]
    .map((item) => String(item || '').trim())
    .filter(Boolean);
}

const uniqueStrings = (values: unknown[], limit: number): string[] => {
  const out: string[] = [];
  for (const value of values) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text && !out.includes(text)) out.push(text);
    if (out.length >= limit) break;
  }
  return out;
};

function arbitrateStoryScene(input: ArbitrationInput): ArbitrationResult {
  // 本幕的核心动作是舞台动作：story-scene 画不出"滑下来/递过去/爬上去"，
  // 保留它等于把动作整段删掉。动作优先于"角色是否齐全"——少一个背景角色
  // 仍能看到旁白讲的动作，反过来则两个都丢。
  if (input.hasActionPerformance && isStageActionVerb(input.coreActionVerb)) {
    return {
      template: YIELDED_TEMPLATE_ID,
      decision: 'yield',
      reason: `core action ${input.coreActionVerb} needs the derived stage; story-scene cannot draw it`,
    };
  }
  const stageCast = input.derivedStageCast || [];
  if (stageCast.length > 0 && input.cast.length > 0) {
    const uncoveredByStage = input.cast.filter(
      (member) => !stageCast.some((shown) => sameActor(shown, member)),
    );
    if (uncoveredByStage.length === 0) {
      return {
        template: YIELDED_TEMPLATE_ID,
        decision: 'yield',
        reason: 'scene already has a derived character stage covering its cast',
      };
    }
  }
  const params = { ...(input.templateParams || {}) };
  const original = JSON.stringify(params);
  const characters = uniqueStrings(Array.isArray(params.characters) ? params.characters : [], 4);
  // 主角没在 characters 里就补进去：旁白讲小熊，画面里就得有小熊
  for (const member of input.cast) {
    if (characters.length >= 4) break;
    if (!characters.some((name) => nameMatches(name, member))) {
      characters.push(member.label);
    }
  }
  let items = uniqueStrings(Array.isArray(params.items) ? params.items : [], 4);
  if (items.length === 0) {
    items = uniqueStrings(
      [...(input.propLabels || []), ...(input.graphLabels || [])].filter(
        (label) => !input.cast.some((member) => nameMatches(label, member)),
      ),
      3,
    );
  }
  if (characters.length === 0 && items.length === 0) {
    return {
      template: YIELDED_TEMPLATE_ID,
      decision: 'yield',
      reason: 'story-scene has no characters or items; default boy+tree+house would be off-topic',
    };
  }
  // 可画性：模板补得进名字不等于画得出来。items/角色落在词表外时，story-scene
  // 只会画无字灰圆——这正是任务 75 的 blocker。画不出就让位给推导结构。
  const missingItems = undrawableItems(items);
  if (missingItems.length > 0) {
    return {
      template: YIELDED_TEMPLATE_ID,
      decision: 'yield',
      reason: `story-scene cannot draw items: ${missingItems.join('/')}`,
    };
  }
  // 只核对旁白点名的动物主角：params.characters 里的普通人名（小明/小雨）
  // 由 story-scene 画成通用小朋友，属于可接受的"人"形象，不因此整幕让位。
  const missingCast = undrawableCharacters(input.cast);
  if (missingCast.length > 0 && !input.resolvesCharacterAssets) {
    return {
      template: YIELDED_TEMPLATE_ID,
      decision: 'yield',
      reason: `story-scene cannot depict cast: ${missingCast
        .map((member) => member.label || member.id)
        .join('/')}`,
    };
  }
  if (characters.length) params.characters = characters;
  else delete params.characters;
  if (items.length) params.items = items;
  const changed = JSON.stringify(params) !== original;
  return {
    template: input.template,
    templateParams: params,
    decision: changed ? 'filled' : 'keep',
  };
}

function arbitrateAction(input: ArbitrationInput, mode: NonNullable<ReturnType<typeof actionModeOfTemplate>>): ArbitrationResult {
  const result = normalizeActionParams(mode, input.templateParams, {
    title: input.title,
    subjectHints: [...(input.graphLabels || []), ...(input.propLabels || [])],
  });
  if (result.fatal) {
    return {
      template: YIELDED_TEMPLATE_ID,
      decision: 'yield',
      reason: result.issues.join('; '),
    };
  }
  const params = result.params;
  const fit = checkTemplateFit(input.template, {
    templateReason: input.templateReason,
    narration: input.sceneNarration,
    params: params as unknown as Record<string, any>,
    declaredSemantics: input.declaredSemantics,
  });
  if (!fit.fit) {
    return {
      template: YIELDED_TEMPLATE_ID,
      decision: 'yield',
      reason: `${fit.reason}: ${fit.detail}`,
    };
  }
  // 步骤/主体文字必须在本幕旁白里出现：图文不符的卡片不如让位给演出或标准页
  const narration = String(input.sceneNarration || '').trim();
  if (narration) {
    const contentTexts = contentTextsOf(params);
    if (contentTexts.length > 0 && !contentTexts.some((item) => textsIntersect(item, narration))) {
      return {
        template: YIELDED_TEMPLATE_ID,
        decision: 'yield',
        reason: `action content (${contentTexts.slice(0, 3).join('/')}) does not appear in this scene narration`,
      };
    }
  }
  // 本幕的演出已经在演同一件事（滑梯、拍球、递物）：卡片不能把它顶掉
  if (input.hasActionPerformance) {
    return {
      template: YIELDED_TEMPLATE_ID,
      decision: 'yield',
      reason: 'scene already has an action performance; an action card would replace it',
    };
  }
  const shown = textsOf(params);
  const uncovered = input.cast.filter((member) => !isCovered(member, shown)).slice(0, MAX_CAST);
  if (uncovered.length === 0) {
    return { template: input.template, templateParams: params as any, decision: 'keep' };
  }
  const missingEmoji = uncovered.filter((member) => !castEmoji(member));
  if (missingEmoji.length > 0) {
    // 画不出这个角色：与其画一张没有他的卡片，不如让推导出的演出舞台来画
    return {
      template: YIELDED_TEMPLATE_ID,
      decision: 'yield',
      reason: `cast ${missingEmoji.map((member) => member.label).join('/')} has no glyph`,
    };
  }
  const cast = uncovered.map((member) => ({ name: castName(member.label), emoji: castEmoji(member) }));
  return {
    template: input.template,
    templateParams: { ...params, cast } as any,
    decision: 'filled',
  };
}

/** 对一幕做仲裁。契约能力先于主体覆盖仲裁，两者都记录可解释的原因。 */
export function arbitrateNativeTemplate(input: ArbitrationInput): ArbitrationResult {
  // 1) 能力核对：本幕声明的语义，模板的 consumes 兑现不了就让位。
  //    这里不传 templateReason，避免内容开关影响能力判断。
  const capabilityFit = checkTemplateFit(input.template, {
    declaredSemantics: input.declaredSemantics,
    requireReason: false,
  });
  if (!capabilityFit.fit) {
    return {
      template: YIELDED_TEMPLATE_ID,
      decision: 'yield',
      reason: `${capabilityFit.reason}: ${capabilityFit.detail}`,
    };
  }

  const mode = actionModeOfTemplate(input.template);
  if (mode) return arbitrateAction(input, mode);
  if (input.template === STORY_SCENE_TEMPLATE_ID) return arbitrateStoryScene(input);

  // 2) 引用 + 能力核对：知识模板/参数化模板画的内容必须被旁白原文引用。
  //    story-scene 的主体由仲裁器从 cast 填充，不在这里做内容核对。
  const fit = checkTemplateFit(input.template, {
    templateReason: input.templateReason,
    narration: input.sceneNarration,
    params: input.templateParams,
    declaredSemantics: input.declaredSemantics,
  });
  if (!fit.fit) {
    return {
      template: YIELDED_TEMPLATE_ID,
      decision: 'yield',
      reason: `${fit.reason}: ${fit.detail}`,
    };
  }
  return { template: input.template, templateParams: input.templateParams, decision: 'keep' };
}

/** 收集一幕的主角：演出里的角色优先，再补旁白点名的角色；按 id 去重 */
export function collectSceneCast(sources: Array<Array<{ id?: string; label?: string }> | undefined>): CastMember[] {
  const out: CastMember[] = [];
  for (const list of sources) {
    for (const actor of list || []) {
      const id = String(actor?.id || '').trim();
      const label = String(actor?.label || '').trim();
      if (!id || !label) continue;
      if (out.some((member) => member.id === id)) continue;
      out.push({ id, label });
    }
  }
  return out;
}
