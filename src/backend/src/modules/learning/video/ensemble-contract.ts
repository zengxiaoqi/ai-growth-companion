/**
 * 演员群像（同一形象多个实例）的校验与摘除。
 *
 * 群像是一条数量声明：`actors[].count` 必须和旁白里的数字绑定。但它的失败
 * 策略与画板一致——**声明不成立就把 count 降回 1，不丢幕、不新增预检致命项**：
 * 数量写坏只影响这一幕"画几个"，而不是这一节课能不能出片。
 *
 * 这个模块和 figure-gate 一样有两个入口：
 *  1. 分镜工具：违约项回喂给创作模型重试一次；
 *  2. 装配闸门（enrichPayloadWithStoryboard）：课程包、缓存分镜、第三方来源
 *     也走同一条口径，最终进入渲染的 count 一定通过核对。
 */

import { quoteBindsNumber, rawActorLists } from './scene-contract';
import {
  ACTOR_INSTANCE_MAX,
  ACTOR_TOTAL_MAX,
  isEnsembleVerb,
} from './scene-interaction';

export type EnsembleAgeGroup = '3-4' | '5-6' | string | undefined;

/** 一条被摘掉的群像声明：按演员定位，reason 进入 generationNotes */
export type DroppedActorCount = {
  sceneIndex: number;
  title?: string;
  reasons: string[];
};

export type EnsembleAudit = {
  /** 回喂给分镜模型的问题码，如 `actor-count-quote:rabbit=3` */
  violations: string[];
  /** 应在原始声明里删掉 count/quote 的演员 */
  drops: Array<{ actor: string; reason: string }>;
};

type ActorRef = Record<string, any>;

const text = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim();

function actorKeyOf(entry: ActorRef): string {
  return (text(entry?.id) || text(entry?.label)).toLowerCase();
}

function actorTotalCap(ageGroup: EnsembleAgeGroup): number {
  return ACTOR_TOTAL_MAX[ageGroup === '3-4' ? '3-4' : '5-6'];
}

/**
 * 核对一幕的群像声明。只读原始 scene（performance / interaction），
 * 不要求契约模式开启——群像本身就是数量声明，任何时候都要能核对。
 */
export function auditEnsemble(
  scene: Record<string, any>,
  narration: string,
  ageGroup?: EnsembleAgeGroup,
): EnsembleAudit {
  const raw = scene && typeof scene === 'object' ? scene : {};
  const violations: string[] = [];
  const drops: Array<{ actor: string; reason: string }> = [];
  const dropKeys = new Set<string>();

  type Declared = {
    key: string;
    count: number;
    quote: string;
    ref: ActorRef;
    reason?: string;
  };
  const declared: Declared[] = [];
  const seen = new Set<string>();

  for (const list of rawActorLists(raw)) {
    const verbsOk = list.verbs.length > 0 && list.verbs.every(isEnsembleVerb);
    for (const item of list.actors) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as ActorRef;
      const key = actorKeyOf(entry);
      if (!key) continue;
      const hasCount = entry.count !== undefined && entry.count !== null && entry.count !== '';
      if (!hasCount) continue;
      const count = Number(entry.count);
      // 显式写 1 就是单演员默认值，不是群像声明
      if (Number.isFinite(count) && count <= 1) continue;
      const quote = text(entry.quote);
      const dedupe = `${key}|${count}|${quote}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);

      let reason: string | undefined;
      if (!Number.isInteger(count) || count < 2 || count > ACTOR_INSTANCE_MAX) {
        reason = `actor-count-invalid:${key}=${text(entry.count)}`;
      } else if (!verbsOk) {
        reason = `actor-count-verb:${list.verbs.join('/') || '?'}`;
      } else if (!quote) {
        reason = `actor-count-quote:${key}=${count}`;
      } else if (!quoteBindsNumber(narration || '', quote, count)) {
        reason = `actor-count-quote:${key}=${count}`;
      }
      declared.push({ key, count: Number.isFinite(count) ? count : 1, quote, ref: entry, ...(reason ? { reason } : {}) });
    }
  }

  const addDrop = (key: string, reason: string) => {
    if (!dropKeys.has(key)) {
      dropKeys.add(key);
      drops.push({ actor: key, reason });
    }
    if (!violations.includes(reason)) violations.push(reason);
  };

  const valid = declared.filter((item) => !item.reason);
  // 一幕最多一个群像主体：第二个只会让画面变成人群，也让总人数失控
  const ensembleKeys: string[] = [];
  for (const item of valid) {
    if (!ensembleKeys.includes(item.key)) ensembleKeys.push(item.key);
  }
  if (ensembleKeys.length > 1) {
    for (const key of ensembleKeys.slice(1)) {
      addDrop(key, `actor-count-multi:${ensembleKeys.join(',')}`);
    }
  }

  // 总人数按"每个演员一次"计（同一声明在共享表与动作里重复写只算一次）
  const uniqueCounts = new Map<string, number>();
  for (const list of rawActorLists(raw)) {
    for (const item of list.actors) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as ActorRef;
      const key = actorKeyOf(entry);
      if (!key) continue;
      const count = Number(entry.count);
      const value = Number.isInteger(count) && count >= 2 && count <= ACTOR_INSTANCE_MAX ? count : 1;
      uniqueCounts.set(key, Math.max(uniqueCounts.get(key) ?? 1, value));
    }
  }
  const total = [...uniqueCounts.values()].reduce((sum, value) => sum + value, 0);
  const cap = actorTotalCap(ageGroup);
  if (total > cap) {
    for (const key of ensembleKeys) {
      if (!dropKeys.has(key)) addDrop(key, `actor-count-total:${total}>${cap}`);
    }
  }

  for (const item of declared) {
    if (item.reason) addDrop(item.key, item.reason);
  }

  return { violations, drops };
}

/** 群像违约项（分镜工具的重试话术） */
export function ensembleViolations(
  scene: Record<string, any>,
  narration: string,
  ageGroup?: EnsembleAgeGroup,
): string[] {
  return auditEnsemble(scene, narration, ageGroup).violations;
}

/**
 * 装配闸门：把不成立的群像声明从原始 scene 里摘掉（count/quote 删除），
 * 并写入 generationNotes.actorCountDropped。返回诊断供日志/QA 证据使用。
 */
export function dropInvalidEnsembles(
  scenes: Array<Record<string, any>>,
  ageGroup?: EnsembleAgeGroup,
): DroppedActorCount[] {
  const dropped: DroppedActorCount[] = [];
  scenes.forEach((scene, sceneIndex) => {
    if (!scene || typeof scene !== 'object') return;
    const audit = auditEnsemble(scene, text(scene.narration), ageGroup);
    if (!audit.drops.length) return;
    const keys = new Set(audit.drops.map((drop) => drop.actor));
    for (const list of rawActorLists(scene)) {
      for (const item of list.actors) {
        if (!item || typeof item !== 'object') continue;
        const entry = item as ActorRef;
        if (!keys.has(actorKeyOf(entry))) continue;
        delete entry.count;
        delete entry.quote;
      }
    }
    const notes = (scene.generationNotes ??= {});
    const previous = Array.isArray(notes.actorCountDropped) ? notes.actorCountDropped : [];
    notes.actorCountDropped = [
      ...previous,
      ...audit.drops.map((drop) => `actor count dropped (${drop.reason})`),
    ];
    dropped.push({
      sceneIndex,
      ...(text(scene.title) ? { title: text(scene.title) } : {}),
      reasons: audit.drops.map((drop) => drop.reason),
    });
  });
  return dropped;
}
