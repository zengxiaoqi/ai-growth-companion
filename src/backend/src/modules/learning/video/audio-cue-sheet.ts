import { MOTION_PRESETS } from './choreography';
import { TRANSFORM_PRIMITIVES, primitiveForSwell } from './transform-primitives';
import { toText } from './text';

/**
 * 声音栈的 cue 表：把"渲染时已经定死的画面事件"翻译成"第几帧该出哪一声"。
 *
 * 这里只做翻译，不做判断：帧号全部来自渲染层同一份数据（场景排布、编排拍、
 * 语义动作锚点、scenePlan），键全部来自两个封闭集。渲染器按键分派，编译层不
 * 从旁白文本里猜——所以这里出现任何一个"新词"，都意味着渲染层还没有对应实现。
 *
 * 为什么必须由最终 props 派生：dynamic-remotion 的拍与锚点在配音拿到词边界后
 * 会被重定时（beatFramesFromSpeech / buildActionAnchors），任何提前算好的 cue 表
 * 都会和成片错位。cue 表的唯一可信来源就是"渲染用的那份 props"。
 */

export type AudioCueKind = 'beat' | 'action' | 'scene';

export type AudioCue = {
  /** 成片帧号（0-based） */
  frame: number;
  kind: AudioCueKind;
  /** 封闭集键：动效预设 / 状态变化原语；scene 起点为空串 */
  key: string;
};

export type AudioCueSheetScene = {
  sceneId: string;
  /** 成片帧号 */
  startFrame: number;
  /** 场景占位帧数，与模板 Sequence 同口径 */
  durationFrames: number;
  narration: string;
  /** 该幕配音时长（帧）；没有配音时为 0 */
  speechFrames: number;
  /** 字幕页（场景内相对帧），readcheck 用 */
  subtitlePages: Array<{ tokens: string[]; starts: number[]; displayStart?: number }>;
};

export type AudioCueSheet = {
  fps: number;
  durationFrames: number;
  scenes: AudioCueSheetScene[];
  cues: AudioCue[];
  /** 画面里有事件、但键不在封闭集里的：只记录，不出声 */
  unmappedKeys: string[];
};

export type BuildAudioCueSheetOptions = {
  fps?: number;
  /** 每幕配音时长（帧），与 props.scenes 同序；缺省按 0 处理 */
  speechFrames?: number[];
};

/**
 * 整片级 cue 表：给"引擎不产出 cue 表"的路径用（固定 remotion / agent-remotion /
 * hyperframes / dsh / 第三方成片）。只有时长，没有旁白、字幕页和拍点。
 *
 * 母带、响度、黑场只需要时长，配乐按整片铺底；readcheck / asr / cuecheck 在这种
 * 表上没有可验对象，由门禁记 `skipped`——绝不能因为"没有页、没有行、没有 cue"
 * 就报通过。
 */
export function buildFilmLevelCueSheet(timing: { fps: number; durationFrames: number }): AudioCueSheet {
  const fps = Number(timing.fps) > 0 ? Number(timing.fps) : 30;
  const durationFrames = Math.max(1, Math.round(Number(timing.durationFrames) || 0));
  return {
    fps,
    durationFrames,
    scenes: [
      {
        sceneId: 'film',
        startFrame: 0,
        durationFrames,
        narration: '',
        speechFrames: 0,
        subtitlePages: [],
      },
    ],
    cues: [],
    unmappedKeys: [],
  };
}

/**
 * 场景占位帧数。必须与模板 `sceneStarts` / `<Sequence durationInFrames>` 同口径：
 * `Math.max(90, scene.durationFrames || 180)`。改这里就等于改成片排布。
 */
export function sceneSlotFrames(scene: unknown): number {
  return Math.max(90, Number((scene as any)?.durationFrames) || 180);
}

const MOTION_KEYS = new Set<string>(MOTION_PRESETS);
const PRIMITIVE_KEYS = new Set<string>(TRANSFORM_PRIMITIVES);

const asFrame = (value: unknown): number | undefined => {
  const frame = Number(value);
  return Number.isFinite(frame) ? Math.round(frame) : undefined;
};

const frameSpanStart = (value: unknown): number | undefined => {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  return asFrame(value[0]);
};

export function buildAudioCueSheet(
  props: { scenes?: unknown; durationFrames?: unknown } | null | undefined,
  options: BuildAudioCueSheetOptions = {},
): AudioCueSheet {
  const fps = options.fps ?? 30;
  const scenes = Array.isArray(props?.scenes) ? (props!.scenes as any[]) : [];

  let cursor = 0;
  const layout = scenes.map((scene, index) => {
    const durationFrames = sceneSlotFrames(scene);
    const entry = { scene, index, startFrame: cursor, durationFrames };
    cursor += durationFrames;
    return entry;
  });
  const durationFrames = Math.max(Number(props?.durationFrames) || 0, cursor);

  const cues: AudioCue[] = [];
  const seen = new Set<string>();
  const unmapped = new Set<string>();

  const push = (filmFrame: number, kind: AudioCueKind, key: string) => {
    if (filmFrame < 0 || filmFrame >= durationFrames) return;
    const id = `${filmFrame}|${kind}|${key}`;
    if (seen.has(id)) return;
    seen.add(id);
    cues.push({ frame: filmFrame, kind, key });
  };

  const pushRelative = (
    entry: { startFrame: number; durationFrames: number },
    frame: number | undefined,
    kind: AudioCueKind,
    key: string,
    known: Set<string>,
  ) => {
    if (frame === undefined) return;
    if (frame < 0 || frame >= entry.durationFrames) return;
    if (!known.has(key)) {
      unmapped.add(`${kind}:${key}`);
      return;
    }
    push(entry.startFrame + frame, kind, key);
  };

  for (const entry of layout) {
    const { scene } = entry;
    if (entry.index > 0) push(entry.startFrame, 'scene', '');

    for (const beat of Array.isArray(scene?.choreography?.beats) ? scene.choreography.beats : []) {
      pushRelative(entry, asFrame(beat?.startFrame), 'beat', String(beat?.motion ?? ''), MOTION_KEYS);
    }
    for (const beat of Array.isArray(scene?.scenePlan?.beats) ? scene.scenePlan.beats : []) {
      pushRelative(
        entry,
        frameSpanStart(beat?.frameSpan),
        'beat',
        String(beat?.motion ?? ''),
        MOTION_KEYS,
      );
    }
    for (const action of Array.isArray(scene?.scenePlan?.actions) ? scene.scenePlan.actions : []) {
      pushRelative(
        entry,
        frameSpanStart(action?.frameSpan),
        'action',
        String(action?.primitive ?? ''),
        PRIMITIVE_KEYS,
      );
    }

    // 语义动作锚点：只有"体量变化"的节点才对应一个原语，其余节点动作没有声音。
    if (scene?.anchorSigns !== false && scene?.actionAnchors && typeof scene.actionAnchors === 'object') {
      const nodes = Array.isArray(scene?.sceneGraph?.nodes) ? scene.sceneGraph.nodes : [];
      for (const node of nodes) {
        const primitive = primitiveForSwell(node?.swell);
        if (!primitive) continue;
        const anchor = scene.actionAnchors[node?.id];
        pushRelative(entry, asFrame(anchor?.start), 'action', primitive, PRIMITIVE_KEYS);
      }
    }
  }

  cues.sort((a, b) => a.frame - b.frame || a.kind.localeCompare(b.kind) || a.key.localeCompare(b.key));

  return {
    fps,
    durationFrames,
    scenes: layout.map((entry) => ({
      sceneId: String(entry.scene?.id || `scene-${entry.index + 1}`),
      startFrame: entry.startFrame,
      durationFrames: entry.durationFrames,
      // 与送进 TTS 的文本同一套归一化：ASR 回环的期望文本必须等于真正被念的内容。
      narration: toText(entry.scene?.narration),
      speechFrames: Math.max(0, Number(options.speechFrames?.[entry.index]) || 0),
      subtitlePages: (Array.isArray(entry.scene?.subtitlePages) ? entry.scene.subtitlePages : [])
        .map((page: any) => {
          const displayStart = Number(page?.displayStart);
          return {
            tokens: Array.isArray(page?.tokens) ? page.tokens.map((token: unknown) => String(token)) : [],
            starts: Array.isArray(page?.starts) ? page.starts.map((start: unknown) => Number(start) || 0) : [],
            // 换页帧必须原样带到门禁：门禁量的是渲染出来的停留窗口，
            // 自己再推一遍就会和模板的换页规则漂开。
            ...(Number.isFinite(displayStart) ? { displayStart: Math.round(displayStart) } : {}),
          };
        })
        .filter((page: { tokens: string[]; starts: number[] }) => page.tokens.length > 0),
    })),
    cues,
    unmappedKeys: [...unmapped].sort(),
  };
}
