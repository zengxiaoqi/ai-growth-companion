import { findAnimalMentions } from '../animal-subjects.config';
import { ACTOR_RIGS } from './action3d-registry';
import {
  hasPuppetMotionCue,
  hasThreeMotionCue,
  normalizeSceneInteraction,
  normalizeScenePerformance,
  type SceneInteraction,
} from './scene-interaction';

/**
 * 旁白–演出闭合审计：旁白说了、这一幕的声明演不出来，就是一条"永远对不上的图文不符"。
 *
 * 为什么要有这一层：`auditSceneContract` 只核对"声明内部自洽"（数量/quote/场地），
 * 它看不见旁白里的角色和动作。实测任务 81 因此连过一次创作质量门（94 分）：
 * 旁白写"小熊一个人坐在角落"，演员表却是小熊/小兔/小猴三人并排；旁白写
 * "朋友一起玩"，演员表只有小熊。这类缺口下游只能靠 VLM 逐帧发现，代价是整片重渲。
 *
 * 判定依据都是**渲染器已经兑现的能力边界**，不是词表扩写：
 *  - 一幕只有一个执行者，其余声明演员站着（可鼓掌）；
 *  - 手里只画一个道具；
 *  - 只有声明的角色/道具会出现在画面里。
 */
export interface StagingProblem {
  code: string;
  detail: string;
}

type StagingScene = {
  props?: unknown;
  performance?: unknown;
  interaction?: unknown;
  animationTemplate?: unknown;
};

/** 承载动词：这三个才让道具"在手里"，其余动词只改动角色姿态 */
const CARRY_VERBS = new Set(['hold', 'handover', 'lift-together']);
/** 单人叙事声明：与"画面上还有别人"直接矛盾 */
const ALONE_RE = /一个人|独自一人|独自|孤单/;
/**
 * 群体活动声明。只收"必须有人在旁边一起做"的活动，排除面向镜头的"一起学习/
 * 一起看看"——那是老师对观众说的话，画面上不需要第二个身体。
 */
const TOGETHER_RE = /一起(?:玩|做|搭|笑|唱|跳|分享)|大家.{0,4}(?:一起|玩|笑|乐)|伙伴们|朋友们/;
/** 手持动词：旁白说"拿着/抱着"，画面就必须有一个被拿着的道具 */
const CARRY_RE = /(?:拿|抱|捧|举|握|拎|托)[着住起]?/;

function propName(prop: unknown): string {
  if (!prop || typeof prop !== 'object') return '';
  const record = prop as Record<string, unknown>;
  return String(record.name ?? record.label ?? '').trim();
}

/**
 * 审计一幕的旁白与声明是否闭合。
 *
 * 返回空数组表示"旁白没有提出画面兑现不了的声明"；只做高精度判定，
 * 宁可漏报也不把正常教学句子判成缺陷（重试一次分镜的成本是分钟级）。
 */
export function auditNarrationStaging(rawScene: unknown, narration: string): StagingProblem[] {
  const scene = (rawScene ?? {}) as StagingScene;
  const text = String(narration || '').trim();
  if (!text) return [];
  // 原生模板是这一幕的视觉主人：它的能力核对（templateReason/语义兑现）另有
  // 一套判据，这里按推导演出审计只会误报"模板画得出、演出声明没写"的幕。
  const template = scene.animationTemplate;
  if (template && typeof template === 'object' && (template as Record<string, unknown>).id) {
    return [];
  }

  const problems: StagingProblem[] = [];
  const props = Array.isArray(scene.props) ? scene.props : [];
  const handProps = props
    .filter((prop) => (prop as Record<string, unknown>)?.place === 'hand')
    .map(propName)
    .filter(Boolean);

  const performance = normalizeScenePerformance(scene.performance);
  const declaredInteraction = normalizeSceneInteraction(scene.interaction);
  const actions: SceneInteraction[] = performance?.actions ?? (declaredInteraction ? [declaredInteraction] : []);

  /** 声明演员（按 id 去重；同一人被多个动作继承时只算一次） */
  const cast = new Map<string, { id?: string; label?: string }>();
  for (const action of actions) {
    for (const actor of action.actors || []) {
      const key = String(actor.id || actor.label || '').toLowerCase();
      if (!key) continue;
      if (!cast.has(key)) cast.set(key, { id: actor.id, label: actor.label });
    }
  }
  const castList = [...cast.values()];
  const castNames = castList.map((actor) => actor.label).filter(Boolean) as string[];

  // 1) 手里只能画一个道具：其余会整件消失（实测"抱着积木和皮球"只出积木）
  if (handProps.length > 1) {
    problems.push({
      code: 'hand-prop-overflow',
      detail:
        `declares ${handProps.length} hand props (${handProps.join(', ')}) but the renderer draws only ONE ` +
        `held prop; put the others on the ground (place "floor"/"on") or move them to another scene`,
    });
  }

  // 2) 一幕的播放表只挂在一个人身上：多人 + 多动作 = 谁演哪个动作无从得知
  if (actions.length > 1 && castList.length > 1) {
    const named = castList.filter((actor) => actor.label && text.includes(actor.label));
    const duoSequence = actions.every((action) => CARRY_VERBS.has(action.verb));
    if (named.length >= 2 && !duoSequence) {
      problems.push({
        code: 'performance-cast-ambiguous',
        detail:
          `declares ${castList.length} actors and ${actions.length} actions naming ` +
          `${named.map((actor) => actor.label).join(', ')}, but one scene plays ONE character's action ` +
          `sequence and the others only stand; keep one character's actions per scene and split the rest`,
      });
    }
  }

  // 3) 旁白点名了没声明的动物 = 画面上不会出现这个角色
  if (actions.length > 0) {
    const declaredKeys = new Set<string>();
    for (const actor of castList) {
      if (actor.id) declaredKeys.add(actor.id.toLowerCase());
      if (actor.label) declaredKeys.add(actor.label);
    }
    const undeclared = findAnimalMentions(text).filter(
      (mention) => !declaredKeys.has(mention.id.toLowerCase()) && !declaredKeys.has(mention.label),
    );
    if (undeclared.length) {
      problems.push({
        code: 'narration-actor-undeclared',
        detail:
          `narration names ${undeclared.map((mention) => mention.label).join(', ')} but the cast is ` +
          `${castNames.join(', ') || 'empty'}; declare the character in performance.actors or remove it from narration`,
      });
    }
  }

  // 4) 人数叙词与演员表矛盾："一个人"配多人 / "大家一起"配一人
  if (castList.length >= 2) {
    const alone = ALONE_RE.exec(text);
    if (alone) {
      problems.push({
        code: 'narration-cast-mismatch',
        detail:
          `narration says "${alone[0]}" but ${castList.length} actors are declared; the renderer draws ` +
          `every declared actor beside the performer — reduce the cast or drop the "alone" claim`,
      });
    }
  }
  if (castList.length < 2) {
    const together = TOGETHER_RE.exec(text);
    if (together) {
      problems.push({
        code: 'narration-cast-mismatch',
        detail:
          `narration claims a group activity ("${together[0]}") but only ${castList.length} actor(s) are ` +
          `declared; declare the companions in performance.actors (they stand beside the performer) or ` +
          `remove the group claim`,
      });
    }
  }

  // 5) 旁白描述的动作没有声明：3D/攀爬类动作有明确线索，漏声明整幕就不动
  const verbs = new Set(actions.map((action) => action.verb));
  const threeMotion = hasThreeMotionCue(text);
  if (threeMotion) {
    if (!verbs.has(threeMotion) && !verbCarriesMotion(actions, threeMotion)) {
      problems.push({
        code: 'narration-action-undeclared',
        detail:
          `narration describes "${threeMotion}" but no ${threeMotion} action is declared; add it as the ` +
          `scene's action (slide needs propId "slide", dribble needs propId "ball")`,
      });
    }
  } else {
    const puppetMotion = hasPuppetMotionCue(text);
    if (puppetMotion === 'climb' && !verbs.has('climb')) {
      problems.push({
        code: 'narration-action-undeclared',
        detail: `narration describes climbing but no climb action is declared; add climb or remove the beat`,
      });
    }
  }

  // 6) 旁白说拿着/抱着某物，但这一幕没有任何承载声明 = 手里是空的
  const carries = actions.some((action) => CARRY_VERBS.has(action.verb));
  const propNames = props.map(propName).filter(Boolean);
  const mentionsProp = propNames.some((name) => text.includes(name));
  if (!carries && handProps.length === 0 && mentionsProp && CARRY_RE.test(text)) {
    problems.push({
      code: 'narration-carry-undeclared',
      detail:
        `narration says someone holds a declared prop but the scene has no hold/handover/lift action ` +
        `and no place "hand" prop; the hands will be empty`,
    });
  }

  // 7) 手上道具必须挂在执行者手上：旁白把承载归给同伴时，画面挂的却是执行者
  if (!carries && handProps.length > 0 && castList.length > 1) {
    const performer =
      castList.find(
        (actor) => !!actor.id && Object.prototype.hasOwnProperty.call(ACTOR_RIGS, actor.id.toLowerCase()),
      ) ?? castList[0];
    const holder = castList.find(
      (actor) =>
        actor !== performer &&
        !!actor.label &&
        holdsPropInText(text, actor.label, handProps, castNames),
    );
    if (holder) {
      problems.push({
        code: 'hand-prop-owner-mismatch',
        detail:
          `narration gives the held prop ${handProps.join(', ')} to ${holder.label}, but the performer is ` +
          `${performer.label || performer.id}; the renderer puts the hand prop in the performer's hands — ` +
          `make ${holder.label} this scene's performer (list it first with the carry action) or move the beat`,
      });
    }
  }

  // 8) 气泡台词必须是旁白里真实出现的话：气泡是"这一句旁白"的视图，
  //    模型自编的台词在画面上没有对应语音——孩子会看到一句没人念过的话。
  const spokenNarration = speakableText(text);
  const straySpeech = actions
    .map((action) => String(action.speech ?? '').trim())
    .find((speech) => {
      const needle = speakableText(speech);
      return !!needle && !spokenNarration.includes(needle);
    });
  if (straySpeech) {
    problems.push({
      code: 'speech-ungrounded',
      detail:
        `speech bubble says "${straySpeech}" but narration never says it; a bubble can only show words the ` +
        `narration actually speaks — quote the narration verbatim in speech, or remove the bubble`,
    });
  }

  return problems;
}

/** 引语对齐口径：标点/空白/符号不进 TTS 时间轴，比较时两侧都去掉（同渲染层 speech-window） */
const SPEECH_NOISE = /[\s\p{P}\p{S}]/gu;

function speakableText(value: string): string {
  return String(value || '').replace(SPEECH_NOISE, '');
}

/** 承载词的书写形式：捧/抱/拿/举/握/拎/托 + 着/住/起 */
const CARRY_WORD_RE = /(?:拿|抱|捧|举|握|拎|托)(?:着|住|起)?/;

/**
 * 旁白是否在 `label` 名下写出"某人拿某物"。
 *
 * 只在同一分句内做窗口匹配：名字 → 承载词 → 道具名。名字与承载词之间出现
 * 另一个声明演员时跳过（"小兔看着小熊捧着草莓"的主语是小熊），避免把旁观者
 * 判成持有者；重试一次分镜的成本是分钟级，误报会白白烧掉一次。
 */
function holdsPropInText(
  text: string,
  label: string,
  propNames: string[],
  castNames: string[],
): boolean {
  let from = 0;
  while (from < text.length) {
    const at = text.indexOf(label, from);
    if (at < 0) return false;
    from = at + label.length;
    const tail = text.slice(at + label.length);
    const clauseHead = tail.split(/[，。；！？、]/)[0] || '';
    const verb = CARRY_WORD_RE.exec(clauseHead);
    if (!verb) continue;
    const between = clauseHead.slice(0, verb.index);
    if (castNames.some((name) => name !== label && between.includes(name))) continue;
    const after = clauseHead.slice(verb.index + verb[0].length);
    if (propNames.some((name) => after.includes(name) || between.includes(name))) return true;
  }
  return false;
}

/** 三维动作也可以由动作的 action3d 声明兑现（部分入口只写 interaction.action3d） */
function verbCarriesMotion(actions: SceneInteraction[], motion: string): boolean {
  return actions.some(
    (action) =>
      action.verb === motion ||
      (action.action3d && String(action.action3d.motion || '').toLowerCase() === motion),
  );
}
