import { graphemeWidth } from '../subtitle-timing';

/**
 * 字幕换页规则：渲染模板与可读性门禁必须用同一套口径。
 *
 * 背景：模板把每屏的露出帧算成"第一个字的发音帧提前 SUBTITLE_PRE_ROLL_FRAMES"，
 * 而门禁此前直接拿"第一个字的发音帧"当停留起点——两端差 6 帧，量出来的停留比
 * 孩子真正看到的长 0.2 秒；末屏又按场景收尾帧算，等于两套口径拼在一起。
 * 现在换页帧由后端算好随 props 下发（displayStart），模板与门禁都读它；
 * 老任务没有这个字段时，两边都退回同一套推导，行为与旧版一致。
 */

/** 换页提前几帧露出下一句（0.2s），给观众预读的时间 */
export const SUBTITLE_PRE_ROLL_FRAMES = 6;
/** 两屏之间至少隔多少帧，避免相邻两句挤在同一秒里来回翻 */
export const SUBTITLE_MIN_PAGE_FRAMES = 12;
/** 模板单行/行数上限：一屏超过 SUBTITLE_MAX_CHARS * SUBTITLE_MAX_LINES 会被判非法 */
export const SUBTITLE_MAX_CHARS = 26;
export const SUBTITLE_MAX_LINES = 2;
export const SUBTITLE_PAGE_CAPACITY = SUBTITLE_MAX_CHARS * SUBTITLE_MAX_LINES;

/** 与 subtitle-timing.ts / read-check.ts 的 NON_SPEECH 同一口径：标点、空白、符号不计入"要念的字" */
const NON_SPEECH = /[\s\p{P}\p{S}]/u;

export type SubtitlePageLike = {
  tokens: string[];
  starts: number[];
  /** 后端算好的露出帧（场景内相对帧）；缺省时按下面的推导回退 */
  displayStart?: number;
};

export const countSpeechChars = (tokens: string[]): number => {
  let count = 0;
  for (const token of tokens) {
    for (const ch of Array.from(String(token ?? ''))) {
      if (!NON_SPEECH.test(ch)) count += 1;
    }
  }
  return count;
};

/** 一屏占的排版宽度（字形数），与模板 tokenWidth 同口径 */
export const pageWidth = (tokens: string[]): number =>
  tokens.reduce((sum, token) => sum + graphemeWidth(String(token ?? '')), 0);

/**
 * 每屏的露出帧。优先用后端下发的 displayStart；没有就按模板的推导：
 * 首屏从 0 开始，其余屏 = max(上一屏露出帧 + 最小间隔, 第一个字发音帧 - 预读帧)。
 */
export function resolveDisplayStarts(
  pages: SubtitlePageLike[],
  options: { preRollFrames?: number; minPageFrames?: number } = {},
): number[] {
  const preRoll = options.preRollFrames ?? SUBTITLE_PRE_ROLL_FRAMES;
  const minPage = options.minPageFrames ?? SUBTITLE_MIN_PAGE_FRAMES;
  const out: number[] = [];
  for (let i = 0; i < pages.length; i += 1) {
    const explicit = Number(pages[i]?.displayStart);
    // 下发的换页帧必须单调；不单调说明这份数据不可信，退回推导（与模板同一口径）。
    if (Number.isFinite(explicit) && (i === 0 || Math.round(explicit) >= out[i - 1])) {
      out.push(Math.max(0, Math.round(explicit)));
      continue;
    }
    if (i === 0) {
      out.push(0);
      continue;
    }
    const first = Number(pages[i]?.starts?.[0]);
    const raw = Math.max(0, (Number.isFinite(first) ? Math.round(first) : 0) - preRoll);
    out.push(Math.max(out[i - 1] + minPage, raw));
  }
  return out;
}
