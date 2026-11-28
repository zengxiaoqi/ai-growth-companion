/* eslint-disable */
// 自动生成，请勿手改。来源：src/video-remotion/src/stage/reveal.ts
// 重生成：cd src/backend && npm run sync:three-stage
/**
 * 揭示节拍：把"第 i 个元素什么时候出现"算成帧号。纯函数。
 *
 * 优先对齐旁白：TTS 词边界生成的 subtitlePages 里，每个 token 有真实起始帧。
 * 按标点切出句子起点，让第 i 个元素在"讲到它的那句话"开始时出现；
 * 没有时间戳（TTS 缺失/估算时长）就在场景时长内均匀铺开。
 */

export type SubtitlePageCueLike = { tokens: string[]; starts: number[] };

const SENTENCE_END = /^[。！？!?；;]+$/;

/** 每一句话的起始帧（升序）。tokens 与 starts 长度不一致的页被忽略。 */
export function sentenceStartFrames(pages?: SubtitlePageCueLike[]): number[] {
  const starts: number[] = [];
  let atSentenceStart = true;
  for (const page of pages || []) {
    if (!page || !Array.isArray(page.tokens) || !Array.isArray(page.starts)) continue;
    if (page.tokens.length === 0 || page.tokens.length !== page.starts.length) continue;
    for (let i = 0; i < page.tokens.length; i += 1) {
      const token = String(page.tokens[i] ?? '');
      const start = Number(page.starts[i]);
      if (!Number.isFinite(start)) continue;
      if (/^[\s，,、]+$/.test(token)) continue;
      if (SENTENCE_END.test(token)) {
        atSentenceStart = true;
        continue;
      }
      if (atSentenceStart) {
        starts.push(Math.max(0, Math.round(start)));
        atSentenceStart = false;
      }
    }
  }
  return starts;
}

/**
 * n 个元素的出现帧。结果单调不减，且都落在 [lead, duration - tail] 内，
 * 保证最后一个元素出现后至少还有 tail 帧让孩子看清。
 */
export function buildRevealFrames(
  count: number,
  durationFrames: number,
  pages?: SubtitlePageCueLike[],
  opts: { lead?: number; tail?: number } = {},
): number[] {
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return [];
  const duration = Math.max(1, Math.floor(durationFrames));
  const lead = opts.lead ?? Math.min(24, Math.floor(duration * 0.1));
  const tail = opts.tail ?? Math.min(60, Math.floor(duration * 0.25));
  const lo = Math.min(lead, duration - 1);
  const hi = Math.max(lo, duration - tail);

  const sentences = sentenceStartFrames(pages);
  let raw: number[];
  if (sentences.length >= 2) {
    // n 个元素映射到 m 句：第 i 个元素对应第 floor(i*m/n) 句
    raw = Array.from({ length: n }, (_, i) => sentences[Math.floor((i * sentences.length) / n)]);
  } else {
    raw = Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / Math.max(1, n));
  }

  let prev = lo;
  return raw.map((frame) => {
    const clamped = Math.min(hi, Math.max(lo, Math.round(frame)));
    prev = Math.max(prev, clamped);
    return prev;
  });
}
