import type { AudioCueSheet } from './audio-cue-sheet';
import { countSpeechChars, resolveDisplayStarts } from './subtitle-display';

/**
 * 字幕可读性门禁（纯函数）：孩子能不能把一屏字看完。
 *
 * 规则（与设计 §5 一致）：
 * - 每屏停留 ≥ 屏内字数 ÷ 4.5 字/秒 + 1.5 秒（读完 + 看清）；
 * - 且 ≥ 该屏自己的语音时长 + 0.6 秒（字不能在被念完之前就被换走）；
 * - 末屏按场景收尾帧计。
 *
 * 两条款各挡一类缺陷：第一条挡"闪屏"，第二条挡"话没说完字先走"。只量停留时间，
 * 不判内容——内容对错由 ASR 回环和视觉 QA 负责。
 *
 * 量的是**渲染出来的窗口**：一屏从它露出那一帧（displayStart）到下一屏露出那一帧。
 * 早先按"第一个字的发音帧"当起点，比真实画面晚 6 帧（预读帧），等于把停留量长了
 * 0.2 秒；现在两端都用同一套换页口径（见 subtitle-display.ts）。
 */

export const READ_CHECK_CHARS_PER_SEC = 4.5;
export const READ_CHECK_SETTLE_SEC = 1.5;
export const READ_CHECK_TAIL_SEC = 0.6;

export type ReadCheckPage = {
  sceneId: string;
  pageIndex: number;
  chars: number;
  /** 该屏从露出到最后一个字念完的估算时长（帧） */
  speechFrames: number;
  requiredFrames: number;
  actualFrames: number;
  shortfallFrames: number;
};

export type ReadCheckResult = {
  passed: boolean;
  pages: ReadCheckPage[];
  violations: ReadCheckPage[];
  /** 有旁白但没有逐字时间轴的场景：模板会退回按字数估算，本门禁无法验证 */
  scenesWithoutSubtitles: string[];
};

export type ReadCheckOptions = {
  charsPerSec?: number;
  settleSec?: number;
  tailSec?: number;
};

/**
 * 一屏需要停多久。门禁与"插静音补停留"的规划器共用这一个函数：
 * 规则只写一遍，规划出来的停留和门禁量出来的停留不会各算各的。
 */
export function requiredDwellFrames(
  input: { chars: number; lastStart: number; displayStart: number; fps: number },
  options: ReadCheckOptions = {},
): { speechFrames: number; requiredFrames: number } {
  const fps = input.fps > 0 ? input.fps : 30;
  const charsPerSec = options.charsPerSec ?? READ_CHECK_CHARS_PER_SEC;
  const settleSec = options.settleSec ?? READ_CHECK_SETTLE_SEC;
  const tailSec = options.tailSec ?? READ_CHECK_TAIL_SEC;
  const charSec = 1 / charsPerSec;

  const spanFrames = Math.max(0, input.lastStart - input.displayStart);
  const speechFrames = Math.round(spanFrames + charSec * fps);
  const requiredFrames = Math.ceil(
    Math.max(input.chars * charSec + settleSec, speechFrames / fps + tailSec) * fps,
  );
  return { speechFrames, requiredFrames };
}

export function readCheck(sheet: AudioCueSheet, options: ReadCheckOptions = {}): ReadCheckResult {
  const fps = sheet.fps > 0 ? sheet.fps : 30;

  const pages: ReadCheckPage[] = [];
  const scenesWithoutSubtitles: string[] = [];

  for (const scene of sheet.scenes) {
    if (!scene.narration.trim()) continue;
    if (scene.subtitlePages.length === 0) {
      scenesWithoutSubtitles.push(scene.sceneId);
      continue;
    }

    const displayStarts = resolveDisplayStarts(scene.subtitlePages);

    scene.subtitlePages.forEach((page, pageIndex) => {
      const pageStart = displayStarts[pageIndex];
      const pageEnd =
        pageIndex + 1 < displayStarts.length ? displayStarts[pageIndex + 1] : scene.durationFrames;
      const actualFrames = Math.max(0, pageEnd - pageStart);

      const lastStart = Number(page.starts[page.starts.length - 1]);
      const chars = countSpeechChars(page.tokens);
      const { speechFrames, requiredFrames } = requiredDwellFrames(
        {
          chars,
          lastStart: Number.isFinite(lastStart) ? lastStart : pageStart,
          displayStart: pageStart,
          fps,
        },
        options,
      );

      pages.push({
        sceneId: scene.sceneId,
        pageIndex,
        chars,
        speechFrames,
        requiredFrames,
        actualFrames,
        shortfallFrames: Math.max(0, requiredFrames - actualFrames),
      });
    });
  }

  const violations = pages.filter((page) => page.shortfallFrames > 0);
  return {
    passed: violations.length === 0,
    pages,
    violations,
    scenesWithoutSubtitles,
  };
}
