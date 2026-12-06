import type { SubtitlePageCue, WordBoundary } from '../subtitle-timing';
import { requiredDwellFrames } from './read-check';
import {
  SUBTITLE_MIN_PAGE_FRAMES,
  SUBTITLE_PAGE_CAPACITY,
  SUBTITLE_PRE_ROLL_FRAMES,
  countSpeechChars,
  pageWidth,
  resolveDisplayStarts,
} from './subtitle-display';

/**
 * 字幕停留规划：让每屏字在画面上停够"孩子能读完"的时间，办法是在页与页之间
 * 插一段真实静音，而不是把门禁常数调松。
 *
 * 为什么必须动音频：可读性门禁要求"每屏停留 ≥ 字数 ÷ 4.5 字/秒 + 1.5 秒"，
 * 实测一页 24 字需要 6.8 秒，而旁白念完它只要 4.6 秒——差的 2 秒只能靠"念完这句
 * 停一下"补出来。Edge TTS 不接受 SSML <break>（实测直接拒单），所以静音由 ffmpeg
 * 在词与词之间拼接。
 *
 * 为什么切点必须在词边界上：切在一个词中间会把那个词劈成两半（前半截念完、后半截
 * 隔两秒才出来）。分屏按标点切时天然落在词边界上，但按字数上限硬切时会落在词内
 * （实测 233 个页边界里有 1 个把"泡泡"劈开），所以先把页边界挪到词边界上——这本身
 * 也是应该修的缺陷：一屏字幕不该把一个词拆成两屏。
 *
 * 规划器是纯函数：输入字幕页 + 词边界，输出"在哪插多少帧静音、每屏露出帧、位移后的
 * 词边界、场景至少要多长"。真正的音频拼接在 narration-splice.ts。
 */

export type SubtitleHoldInput = {
  pages: SubtitlePageCue[];
  /** 每个 token 的核心字落在第几个词边界上（没对上为 -1），与 pages 的 token 一一对应 */
  words: number[][];
  boundaries: WordBoundary[];
  fps?: number;
  /** 当前场景时长（帧）；用于算末屏要补多少收尾帧 */
  durationFrames?: number;
};

export type SubtitleHoldCut = {
  /** 切点（原始音频 tick，100ns）：上一页最后一个词的收尾 */
  atTicks: number;
  /** 在这个切点插入多少帧静音 */
  gapFrames: number;
};

export type SubtitleHoldPage = {
  tokens: string[];
  starts: number[];
  /** 这一屏在第几帧露出（场景内相对帧），模板与门禁都读它 */
  displayStart: number;
};

export type SubtitleHoldPlan = {
  pages: SubtitleHoldPage[];
  cuts: SubtitleHoldCut[];
  /** 位移后的词边界：锚点、拍定时都要用它，否则会和插过静音的音频错位 */
  boundaries: WordBoundary[];
  /** 场景时长下限（帧）：末屏也要停够 */
  minDurationFrames: number;
  /** 建议的场景时长（帧）：已含插入的静音与末屏收尾 */
  durationFrames: number;
  /** 末屏之后要补的收尾帧（不动音频，只延长场景） */
  tailFrames: number;
  /** 没能挪到词边界、因此不插静音的页边界下标（门禁会如实报出来） */
  unsafeBoundaries: number[];
};

const TICKS_PER_SECOND = 1e7;

/** 停留算法版本：进缓存 key，算法变了旧成片必须重出。 */
export const SUBTITLE_HOLD_VERSION = 'subtitle-hold-v1';

type FlatToken = { token: string; start: number; word: number };

/** 输入不完整（没有页、没有词边界、token 与 starts 不齐）时不规划，保持原样。 */
function planWithoutHolds(input: SubtitleHoldInput): SubtitleHoldPlan {
  const pages = Array.isArray(input.pages) ? input.pages : [];
  const durationFrames = Math.max(1, Math.floor(Number(input.durationFrames) || 0));
  const displayStarts = resolveDisplayStarts(pages);
  return {
    pages: pages.map((page, index) => ({
      tokens: (page.tokens || []).map((token) => String(token)),
      starts: (page.starts || []).map((start) => Math.max(0, Math.round(Number(start) || 0))),
      displayStart: displayStarts[index],
    })),
    cuts: [],
    boundaries: Array.isArray(input.boundaries) ? input.boundaries : [],
    minDurationFrames: durationFrames,
    durationFrames,
    tailFrames: 0,
    unsafeBoundaries: [],
  };
}

/** 把落在词内的页边界挪到词边界上；挪不动（会超容量或把某一页清空）的记为不安全。 */
function realignBoundariesAtWords(
  flat: FlatToken[],
  bounds: number[],
): { bounds: number[]; unsafe: Set<number> } {
  const next = [...bounds];
  const unsafe = new Set<number>();
  for (let k = 0; k + 2 < next.length; k += 1) {
    const at = next[k + 1];
    const prevWord = flat[at - 1]?.word;
    const nextWord = flat[at]?.word;
    if (prevWord === undefined || nextWord === undefined) continue;
    if (prevWord < 0 || nextWord < 0) {
      // 有一侧没对上词边界：切点位置未知，宁可不插静音
      unsafe.add(k);
      continue;
    }
    if (prevWord !== nextWord) continue;

    let forward = at;
    while (forward < flat.length && flat[forward].word === prevWord) forward += 1;
    let backward = at - 1;
    while (backward > 0 && flat[backward - 1].word === prevWord) backward -= 1;

    const widthOf = (from: number, to: number) =>
      pageWidth(flat.slice(from, to).map((item) => item.token));

    const forwardOk = forward < flat.length && widthOf(next[k], forward) <= SUBTITLE_PAGE_CAPACITY;
    const backwardOk =
      backward > next[k] && widthOf(backward, next[k + 2]) <= SUBTITLE_PAGE_CAPACITY;

    if (forwardOk && (!backwardOk || forward - at <= at - backward)) next[k + 1] = forward;
    else if (backwardOk) next[k + 1] = backward;
    else unsafe.add(k);
  }
  return { bounds: next, unsafe };
}

export function planSubtitleHolds(input: SubtitleHoldInput): SubtitleHoldPlan {
  const pages = Array.isArray(input.pages) ? input.pages : [];
  const boundaries = Array.isArray(input.boundaries) ? input.boundaries : [];
  if (pages.length === 0 || boundaries.length === 0) return planWithoutHolds(input);

  const flat: FlatToken[] = [];
  const bounds: number[] = [0];
  for (let p = 0; p < pages.length; p += 1) {
    const page = pages[p];
    const tokens = Array.isArray(page?.tokens) ? page.tokens : [];
    const starts = Array.isArray(page?.starts) ? page.starts : [];
    if (tokens.length === 0 || tokens.length !== starts.length) return planWithoutHolds(input);
    tokens.forEach((token, k) => {
      flat.push({
        token: String(token),
        start: Math.max(0, Math.round(Number(starts[k]) || 0)),
        word: Number(input.words?.[p]?.[k] ?? -1),
      });
    });
    bounds.push(flat.length);
  }

  const fps = Number(input.fps) > 0 ? Number(input.fps) : 30;
  const { bounds: aligned, unsafe } = realignBoundariesAtWords(flat, bounds);
  const pageCount = aligned.length - 1;

  const pageTokens: string[][] = [];
  const pageStarts: number[][] = [];
  const pageWords: number[][] = [];
  for (let i = 0; i < pageCount; i += 1) {
    const slice = flat.slice(aligned[i], aligned[i + 1]);
    pageTokens.push(slice.map((item) => item.token));
    pageStarts.push(slice.map((item) => item.start));
    pageWords.push(slice.map((item) => item.word));
  }

  const cuts: SubtitleHoldCut[] = [];
  const displayStarts: number[] = [];
  const insertedBeforePage: number[] = [];
  let inserted = 0;
  let minDurationFrames = 1;

  for (let i = 0; i < pageCount; i += 1) {
    insertedBeforePage.push(inserted);
    const starts = pageStarts[i].map((start) => start + inserted);
    const displayStart =
      i === 0
        ? 0
        : Math.max(
            displayStarts[i - 1] + SUBTITLE_MIN_PAGE_FRAMES,
            starts[0] - SUBTITLE_PRE_ROLL_FRAMES,
          );
    displayStarts.push(displayStart);

    const { requiredFrames } = requiredDwellFrames({
      chars: countSpeechChars(pageTokens[i]),
      lastStart: starts[starts.length - 1],
      displayStart,
      fps,
    });

    if (i + 1 >= pageCount) {
      minDurationFrames = displayStart + requiredFrames;
      break;
    }

    // 下一屏露出帧要落在"这一屏露出 + 停够"之后；露出帧 = 第一个字发音帧 - 预读帧，
    // 而静音插在两屏之间，所以下一页的 token 起点会整体后移 gapFrames。
    const nextFirst = pageStarts[i + 1][0] + inserted;
    const gapFrames = Math.max(
      0,
      displayStart + requiredFrames + SUBTITLE_PRE_ROLL_FRAMES - nextFirst,
    );
    const lastWord = pageWords[i][pageWords[i].length - 1];
    const nextWord = pageWords[i + 1][0];
    const boundary = boundaries[lastWord];
    const cuttable =
      lastWord >= 0 &&
      lastWord !== nextWord &&
      boundary !== undefined &&
      Number.isFinite(Number(boundary.offset));

    if (gapFrames <= 0) continue;
    if (!cuttable) {
      unsafe.add(i);
      continue;
    }
    cuts.push({
      atTicks: Math.round((Number(boundary.offset) || 0) + (Number(boundary.duration) || 0)),
      gapFrames,
    });
    inserted += gapFrames;
  }

  const shiftedBoundaries: WordBoundary[] = boundaries.map((boundary) => {
    const offset = Number(boundary?.offset) || 0;
    let shift = 0;
    for (const cut of cuts) {
      if (cut.atTicks <= offset) shift += Math.round((cut.gapFrames / fps) * TICKS_PER_SECOND);
    }
    return {
      text: String(boundary?.text ?? ''),
      offset: offset + shift,
      duration: Number(boundary?.duration) || 0,
    };
  });

  const planPages: SubtitleHoldPage[] = pageTokens.map((tokens, i) => {
    const shift = insertedBeforePage[i] ?? 0;
    let previous = 0;
    const starts = pageStarts[i].map((start, k) => {
      const shifted = Math.max(0, start + shift);
      const clamped = k === 0 ? shifted : Math.max(shifted, previous);
      previous = clamped;
      return clamped;
    });
    return { tokens, starts, displayStart: displayStarts[i] };
  });

  const currentDuration = Math.max(1, Math.floor(Number(input.durationFrames) || 0));
  const durationFrames = Math.max(currentDuration + inserted, minDurationFrames);

  return {
    pages: planPages,
    cuts,
    boundaries: shiftedBoundaries,
    minDurationFrames,
    durationFrames,
    tailFrames: Math.max(0, durationFrames - currentDuration - inserted),
    unsafeBoundaries: [...unsafe].sort((a, b) => a - b),
  };
}
