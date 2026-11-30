import { extractJsonObject } from '../../../agent-framework/core';
import type { FigureRepairLlm } from './figure-repair';
import { auditSceneContract, stripPunctuation } from './scene-contract';
import { SCENE_CONTRACT_PROMPT } from './scene-contract-prompt';
import {
  INTERACTION_VERBS,
  TERMINAL_MOTIONS,
  VERB_AS_MOTION,
  normalizeScenePerformance,
} from './scene-interaction';
import { findSubjectGaps, normalizeSubjectQuotes } from './subject-gap';
import {
  buildSubjectExtractionPrompt,
  buildSubjectRepairPrompt,
  type SubjectGapView,
} from './subject-gap-prompt';

/**
 * 旁白主体缺口回修（≤1 轮抽取 + ≤1 轮补全）。
 *
 * 为什么放在分镜生成末端、而不是装配期：
 *  - 补主体要改分镜（props / actors），装配期没有分镜回炉的预算和持久化语义；
 *  - 整份重掷只会让别处变差（见 generate-video-content 的留优注释），缺口是"定点"问题。
 *
 * 守则（与 figure-repair 同构）：
 *  - 只跑一次，不随生成重试循环叠加；
 *  - 补全结果必须重新过 sanitizeScene（由调用方注入 rebuild），不绕过白名单；
 *  - 只在缺口真的变少、且契约问题没有变多时才接受，否则保留原分镜；
 *  - 任何一步失败都返回"无改动"，绝不让修复把可用分镜弄丢。
 */

type SceneLike = {
  title?: string;
  narration: string;
  props?: unknown[];
  performance?: Record<string, unknown>;
  animationTemplate?: { id?: string; params?: Record<string, any> };
  [key: string]: unknown;
};

export type SubjectGapReport = {
  sceneIndex: number;
  /** 回修前旁白点名但未声明的主体 */
  before: string[];
  /** 回修后仍未声明的主体（可观测：成片里这些主体会缺席） */
  after: string[];
  repaired: boolean;
};

/**
 * 预算按思考型模型给：输出本身只有几百字，但推理可能吃掉数千 token。
 * 实测抽取在 3000 上限下约 1/3 的调用 ~36s 后返回空串（finish_reason=length，正文为空）。
 */
const EXTRACTION_MAX_TOKENS = 12000;
const REPAIR_MAX_TOKENS = 16000;

const STREAM_OPTIONS = (model?: string, maxTokens = EXTRACTION_MAX_TOKENS) => ({
  temperature: 0.1,
  maxTokens,
  model,
});

async function askJson(
  llm: FigureRepairLlm,
  prompt: string,
  options: { temperature?: number; maxTokens?: number; model?: string },
): Promise<any | null> {
  try {
    const raw =
      typeof llm.generateStreaming === 'function'
        ? await llm.generateStreaming(prompt, undefined, options)
        : await llm.generateJson(prompt, undefined, options);
    return extractJsonObject(raw);
  } catch {
    return null;
  }
}

/** 空返回/坏 JSON 再试一次：单票失败会让整课失去共识，代价远大于一次重试 */
async function askJsonWithRetry(
  llm: FigureRepairLlm,
  prompt: string,
  options: { temperature?: number; maxTokens?: number; model?: string },
): Promise<any | null> {
  return (await askJson(llm, prompt, options)) ?? askJson(llm, prompt, options);
}

function contractProblemCount(scene: SceneLike): number {
  return auditSceneContract(
    scene,
    scene.narration,
    scene.animationTemplate?.id,
    scene.animationTemplate?.params,
  ).problems.length;
}

/** 抽取投票次数：多次独立抽取都认定的主体才算缺口候选 */
export const SUBJECT_EXTRACTION_VOTES = 2;

/**
 * 多次抽取的交集（按去标点后的文本比较）。任何一次抽取失败（非 JSON）都视为
 * "没有共识"，整课不产生缺口——宁可漏修，也不按单次结果去改分镜。
 */
function agreedQuotes(extractions: any[], scenes: SceneLike[]): Map<number, string[]> {
  const perRun = extractions.map((extracted) => {
    const byScene = new Map<number, string[]>();
    const list: any[] = Array.isArray(extracted?.scenes) ? extracted.scenes : [];
    for (const item of list) {
      const index = Math.trunc(Number(item?.index));
      if (!Number.isInteger(index) || index < 0 || index >= scenes.length) continue;
      byScene.set(index, normalizeSubjectQuotes(item?.subjects, scenes[index].narration));
    }
    return Array.isArray(extracted?.scenes) ? byScene : null;
  });
  const agreed = new Map<number, string[]>();
  if (perRun.some((run) => run === null)) return agreed;
  const [first, ...rest] = perRun as Map<number, string[]>[];
  for (const [index, quotes] of first) {
    const kept = quotes.filter((quote) =>
      rest.every((run) =>
        (run.get(index) ?? []).some((other) => stripPunctuation(other) === stripPunctuation(quote)),
      ),
    );
    if (kept.length) agreed.set(index, kept);
  }
  return agreed;
}

/**
 * 回修只负责"让缺席的角色出现"，不引入新的布景依赖：
 * 只收二维骨架能直接演、且不是终态的动作（能力表推导，不手写动词名）；
 * propId 必须指向本幕已声明的道具。三维动作（滑、拍球）需要专门的布景道具，
 * 由写分镜的那一次推理负责，回修里出现就说明模型在硬凑动作。
 */
const REPAIR_VERBS = INTERACTION_VERBS.filter((verb) => {
  const motion = VERB_AS_MOTION[verb];
  return !!motion && !TERMINAL_MOTIONS.has(motion);
});

function repairActionAllowed(action: unknown, propNames: Set<string>): boolean {
  const a = action && typeof action === 'object' ? (action as Record<string, unknown>) : null;
  if (!a || !(REPAIR_VERBS as readonly string[]).includes(String(a.verb))) return false;
  if (a.action3d) return false;
  const propId = String(a.propId ?? '').trim();
  return !propId || propNames.has(propId);
}

function propNamesOf(props: unknown): Set<string> {
  const names = new Set<string>();
  for (const prop of Array.isArray(props) ? props : []) {
    const p = prop && typeof prop === 'object' ? (prop as Record<string, unknown>) : null;
    const name = String(p?.name ?? '').trim();
    if (name) names.add(name);
  }
  return names;
}

/**
 * 把补丁里的 actors / actions 合成一份 performance。
 *
 * 角色只能经由 performance 进画面：已有动作时只替换演员表；没有动作时
 * 必须连同动作一起给，并且整份要能通过下游同一个 normalizeScenePerformance——
 * 过不了就不补角色（只留道具补丁），绝不交出一份渲染层会丢弃的演出。
 */
function patchedPerformance(
  current: Record<string, unknown> | undefined,
  patch: any,
  props: unknown,
): Record<string, unknown> | undefined {
  const actors = Array.isArray(patch?.actors) ? patch.actors.slice(0, 3) : [];
  if (!actors.length) return undefined;
  const currentActions = Array.isArray(current?.actions) ? (current!.actions as unknown[]) : [];
  let actions: unknown[] = currentActions;
  if (!currentActions.length) {
    const proposed = Array.isArray(patch?.actions) ? patch.actions.slice(0, 3) : [];
    const names = propNamesOf(props);
    // 有一个动作不合规就整份不收：挑着留会把"切开→吃"演成"吃"，顺序和语义都丢了
    if (!proposed.length || !proposed.every((a: unknown) => repairActionAllowed(a, names))) {
      return undefined;
    }
    actions = proposed;
  }
  const next = { ...(current ?? {}), actors, actions };
  return normalizeScenePerformance(next) ? next : undefined;
}

/**
 * @param rebuild 把「原分镜 + 补丁」重新过 sanitizeScene 得到候选场景；返回 null 表示补丁不可用
 * @returns 新的场景数组（未改动的幕保持原引用）与逐幕报告
 */
export async function closeSubjectGaps<T extends SceneLike>(
  llm: FigureRepairLlm,
  scenes: T[],
  rebuild: (index: number, patch: { props?: unknown[]; performance?: Record<string, unknown> }) => T | null,
  model?: string,
): Promise<{ scenes: T[]; reports: SubjectGapReport[] }> {
  const unchanged = { scenes, reports: [] as SubjectGapReport[] };
  if (!scenes.length) return unchanged;

  // 1) 抽取：只给旁白，不给分镜声明——独立于"写分镜的那一次推理"，避免同一处遗漏被复述。
  //    跑两次取交集：实测同一段旁白（字形讲解里夹一句台词）三次抽取结果各不相同，
  //    单次抽取的误报会让本不该有角色的幕被补上角色、原生模板因此让位。
  //    两次都认定的主体才算"旁白要求画面出现"。
  const extractionPrompt = buildSubjectExtractionPrompt(
    scenes.map((scene, index) => ({ index, narration: scene.narration })),
  );
  const extractions = await Promise.all(
    Array.from({ length: SUBJECT_EXTRACTION_VOTES }, () =>
      askJsonWithRetry(llm, extractionPrompt, STREAM_OPTIONS(model, EXTRACTION_MAX_TOKENS)),
    ),
  );
  const quotesByScene = agreedQuotes(extractions, scenes);

  const gapsByScene = new Map<number, string[]>();
  scenes.forEach((scene, index) => {
    const gaps = findSubjectGaps(scene, quotesByScene.get(index) ?? []);
    if (gaps.length) gapsByScene.set(index, gaps);
  });
  if (!gapsByScene.size) return unchanged;

  // 2) 补全：只对有缺口的幕发一次
  const views: SubjectGapView[] = [...gapsByScene].map(([index, gaps]) => {
    const scene = scenes[index];
    const actors = scene.performance && Array.isArray((scene.performance as any).actors)
      ? ((scene.performance as any).actors as unknown[])
      : [];
    return {
      index,
      title: scene.title,
      narration: scene.narration,
      props: scene.props ?? [],
      actors,
      hasPerformance: Boolean(
        scene.performance &&
          Array.isArray((scene.performance as any).actions) &&
          (scene.performance as any).actions.length,
      ),
      gaps,
    };
  });
  const repaired = await askJson(
    llm,
    buildSubjectRepairPrompt(SCENE_CONTRACT_PROMPT, views, REPAIR_VERBS),
    STREAM_OPTIONS(model, REPAIR_MAX_TOKENS),
  );
  const patches: any[] = Array.isArray(repaired?.scenes) ? repaired.scenes : [];
  const patchByIndex = new Map<number, any>();
  for (const patch of patches) {
    const index = Math.trunc(Number(patch?.index));
    if (gapsByScene.has(index)) patchByIndex.set(index, patch);
  }

  // 3) 验收：缺口变少且契约问题不增，才接受
  const nextScenes = [...scenes];
  const reports: SubjectGapReport[] = [];
  for (const [index, before] of gapsByScene) {
    const patch = patchByIndex.get(index);
    let after = before;
    let accepted = false;
    if (patch) {
      const props = Array.isArray(patch.props) ? patch.props : scenes[index].props;
      const performance = patchedPerformance(scenes[index].performance, patch, props);
      const candidate = rebuild(index, {
        ...(Array.isArray(patch.props) ? { props: patch.props } : {}),
        ...(performance ? { performance } : {}),
      });
      if (candidate) {
        const candidateGaps = findSubjectGaps(candidate, quotesByScene.get(index) ?? []);
        if (
          candidateGaps.length < before.length &&
          contractProblemCount(candidate) <= contractProblemCount(scenes[index])
        ) {
          nextScenes[index] = candidate;
          after = candidateGaps;
          accepted = true;
        }
      }
    }
    reports.push({ sceneIndex: index, before, after, repaired: accepted });
  }
  return { scenes: nextScenes, reports };
}
