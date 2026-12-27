/**
 * 场景时间轴单一真源。
 *
 * 字幕页、字幕停留（静音拼接）、语义动作锚点、拍定时、镜头 cue 都从同一份
 * 时间轴派生：先 plan（在音频拼接前算好字幕页与停留方案），再 finalize
 * （拿到最终音频时长/静音拼接结果后收敛时长、锚点、拍帧窗与镜头 cue）。
 *
 * 为什么拆两阶段：静音拼接必须在写音频文件前知道切点，而"音频最终多长"
 * 只有拼完才量得准；但两者是同一份规划的两步，不各算一套。
 * 渲染端只消费 finalize 的结果，不再自己推导镜头幅度或拍时间。
 */
import { buildSubtitleCues, type SubtitleCues, type WordBoundary } from '../subtitle-timing';
import { planSubtitleHolds, type SubtitleHoldPlan } from './subtitle-hold';
import {
  auditFlowOrder,
  buildActionAnchors,
  summarizeActionAnchors,
  type ActionAnchorTable,
  type AnchorNode,
} from '../action-anchors';
import { ageMotionProfile, beatFramesFromSpeech, type Beat } from './choreography';
import { deriveCameraCues, type CameraCue } from './stage-pure/camera';

export const SCENE_TIMELINE_VERSION = 'scene-timeline-v1';

export type TimelineBeat = Beat & { startFrame: number; endFrame: number };

export type SceneTimelineDraft = {
  version: typeof SCENE_TIMELINE_VERSION;
  fps: number;
  narration: string;
  boundaries: WordBoundary[];
  /** 音频原始时长（帧）：字幕对齐与停留规划的基准 */
  audioDurationFrames: number;
  /** 分镜估算时长（帧）：只在字幕对齐失败时兜底 */
  estimatedDurationFrames: number;
  cues: SubtitleCues | null;
  /** 停留方案（无论是否要插静音）；是否生效由 finalize 的 holdApplied 决定 */
  hold: SubtitleHoldPlan | null;
};

export type PlanSceneTimelineInput = {
  narration: string;
  boundaries?: WordBoundary[];
  audioDurationFrames: number;
  estimatedDurationFrames?: number;
  /** 关掉字幕停留（SUBTITLE_HOLD=off）：仍算字幕页，不规划停留 */
  holdEnabled?: boolean;
  fps?: number;
};

export function planSceneTimeline(input: PlanSceneTimelineInput): SceneTimelineDraft {
  const fps = Number(input.fps) > 0 ? Number(input.fps) : 30;
  const boundaries = Array.isArray(input.boundaries) ? input.boundaries : [];
  const audioDurationFrames = Math.max(0, Math.floor(Number(input.audioDurationFrames) || 0));
  const estimatedDurationFrames = Math.max(
    0,
    Math.floor(Number(input.estimatedDurationFrames) || 0),
  );
  const cues = buildSubtitleCues(String(input.narration || ''), boundaries, {
    fps,
    sceneFrames: audioDurationFrames,
  });
  let hold: SubtitleHoldPlan | null = null;
  if (cues && input.holdEnabled !== false) {
    const plan = planSubtitleHolds({
      pages: cues.pages,
      words: cues.words,
      boundaries,
      fps,
      durationFrames: audioDurationFrames,
    });
    // 没有切点、没有末屏补时、也没有页边界被挪动时，停留规划与原始时间轴等价，不必下发
    if (plan.cuts.length > 0 || plan.tailFrames > 0 || plan.unsafeBoundaries.length > 0) {
      hold = plan;
    }
  }
  return {
    version: SCENE_TIMELINE_VERSION,
    fps,
    narration: String(input.narration || ''),
    boundaries,
    audioDurationFrames,
    estimatedDurationFrames,
    cues,
    hold,
  };
}

export type TimelineDegradation =
  | { kind: 'action-anchors-unmatched'; detail: string }
  | { kind: 'beat-retime-fallback'; detail: string };

export type FinalizeSceneTimelineInput = {
  /**
   * 最终音频时长（帧）：拼过静音后是实测时长，没拼时等于 draft.audioDurationFrames。
   * 缺省取 draft.audioDurationFrames。
   */
  audioDurationFrames?: number;
  /**
   * 停留方案是否生效。缺省：有方案且不需要插静音（只有末屏补时/页边界调整）时生效；
   * 需要插静音的方案必须由调用方拼接成功后显式传 true，失败则传 false（整条退回原始时间轴）。
   */
  holdApplied?: boolean;
  graphNodes?: AnchorNode[];
  graphRelation?: string;
  beats?: TimelineBeat[];
  /** 年龄幅度系数；缺省按 ageGroup 查 ageMotionProfile */
  ageAmplitude?: number;
  ageGroup?: string;
};

export type FinalizedSceneTimeline = {
  version: typeof SCENE_TIMELINE_VERSION;
  fps: number;
  durationFrames: number;
  cues: SubtitleCues | null;
  hold: SubtitleHoldPlan | null;
  subtitlePages: Array<{ tokens: string[]; starts: number[]; displayStart?: number }>;
  /** 下游（锚点、拍重排）应使用的词边界：插过静音时是位移后的边界 */
  wordBoundaries: WordBoundary[];
  actionAnchors: ActionAnchorTable | null;
  anchorStats: ReturnType<typeof summarizeActionAnchors> | null;
  flowDrift: string[];
  beats: TimelineBeat[];
  beatRetimed: boolean;
  cameraCues: CameraCue[];
  degradations: TimelineDegradation[];
};

export function finalizeSceneTimeline(
  draft: SceneTimelineDraft,
  input: FinalizeSceneTimelineInput = {},
): FinalizedSceneTimeline {
  const fps = draft.fps;
  const cues = draft.cues;
  const holdApplied =
    input.holdApplied ?? (draft.hold !== null && draft.hold.cuts.length === 0);
  const hold = holdApplied ? draft.hold : null;
  const audioDurationFrames = Math.max(
    0,
    Math.floor(Number(input.audioDurationFrames ?? draft.audioDurationFrames) || 0),
  );

  // 时长：拿到时间轴后以语音为准（语音 + 0.3s 入画 + 0.5s 收尾，且不低于 6s）。
  // 字幕对齐失败时不动时长——那时字幕还在按整屏估算铺满，画面提前切走会更错。
  const baseDuration = cues
    ? Math.max(90, audioDurationFrames)
    : Math.max(draft.estimatedDurationFrames, audioDurationFrames);
  const durationFrames = hold ? Math.max(baseDuration, hold.minDurationFrames) : baseDuration;

  const subtitlePages = cues ? (hold ? hold.pages : cues.pages) : [];
  const wordBoundaries = hold ? hold.boundaries : draft.boundaries;
  const degradations: TimelineDegradation[] = [];

  // 语义动作锚点：只在有字幕页且声明了图节点时算；命中不了就整条不下发（null），
  // 模板回退 storyProgress——不做部分下发，否则同一屏会出现两套时间轴。
  const graphNodes = Array.isArray(input.graphNodes) ? input.graphNodes : [];
  let actionAnchors: ActionAnchorTable | null = null;
  let anchorStats: ReturnType<typeof summarizeActionAnchors> | null = null;
  let flowDrift: string[] = [];
  if (cues && graphNodes.length > 0) {
    const anchors = buildActionAnchors(graphNodes, subtitlePages, {
      durationFrames,
      boundaries: wordBoundaries,
      fps,
    });
    anchorStats = summarizeActionAnchors(graphNodes, anchors);
    if (anchorStats.anchored > 0) {
      actionAnchors = anchors;
      flowDrift = auditFlowOrder(graphNodes, anchors, {
        relation: String(input.graphRelation || ''),
      }).drift;
    } else if (anchorStats.total > 0) {
      degradations.push({
        kind: 'action-anchors-unmatched',
        detail: anchorStats.missed.join('/'),
      });
    }
  }

  // 拍的定时：有词边界就按"这句话真正说了多久"排；对不上就整体保留原分配。
  const sourceBeats = Array.isArray(input.beats) ? input.beats : [];
  let beats: TimelineBeat[] = sourceBeats.map((beat) => ({ ...beat }));
  let beatRetimed = false;
  if (cues && beats.length > 0) {
    const retimed = beatFramesFromSpeech(beats, draft.narration, wordBoundaries, {
      sceneFrames: durationFrames,
      fps,
    });
    if (retimed) {
      beats = beats.map((beat, i) => ({
        ...beat,
        startFrame: retimed[i].startFrame,
        endFrame: retimed[i].endFrame,
      }));
      beatRetimed = true;
    } else {
      degradations.push({ kind: 'beat-retime-fallback', detail: `beats=${beats.length}` });
    }
  }

  // 镜头是节奏的派生物：从最终拍时间轴派生，不在渲染端另算幅度。
  const ageAmplitude =
    input.ageAmplitude ?? (input.ageGroup ? ageMotionProfile(input.ageGroup).amplitude : undefined);
  const cameraCues = deriveCameraCues(beats, { ageAmplitude });

  return {
    version: SCENE_TIMELINE_VERSION,
    fps,
    durationFrames,
    cues,
    hold,
    subtitlePages,
    wordBoundaries,
    actionAnchors,
    anchorStats,
    flowDrift,
    beats,
    beatRetimed,
    cameraCues,
    degradations,
  };
}
