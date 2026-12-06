/**
 * 对话气泡的时间窗：气泡是旁白的一句话在画面上的"视图"。
 *
 * 以前气泡只有一个出场比例（多动作幕用它避免剧透），出场后一直挂到整幕结束。
 * 孩子听到旁白已经说到下一句，画面上还挂着上一句的台词——"气泡跨旁白句子不
 * 消失"就是这么来的。更糟的是模型偶尔会自己编一句旁白里没有的台词，屏幕上
 * 出现一句没人念过的话。
 *
 * 这里用 TTS 词边界算出的 subtitlePages 作为唯一时间轴：
 *  - 台词在旁白里 → 窗口 = 第一个字被念到的帧 .. 说完那句的收尾帧；
 *  - 台词不在旁白里 → ungrounded，调用方不画（旁白是音轨，引语不能自造）；
 *  - 没有词边界（无配音的旧任务）→ untimed，调用方沿用旧的比例回退。
 *
 * 标点/空白/符号在两侧都忽略：TTS 只念字，引号与标点不进时间轴。
 */

export type SubtitlePageCue = { tokens: string[]; starts: number[] };

export type SpeechWindow =
  | { kind: 'timed'; from: number; until: number; page: number }
  | { kind: 'ungrounded' }
  | { kind: 'untimed' };

const NON_SPEECH = /[\s\p{P}\p{S}]/u;

function speakable(text: string | undefined): string {
  return Array.from(String(text ?? ''))
    .filter((ch) => !NON_SPEECH.test(ch))
    .join('');
}

type SpokenTimeline = {
  text: string;
  /** 每个可念的字在第几帧开始 */
  frames: number[];
  /** 每个字所在那一屏的收尾帧（下一屏首帧 / 场景末帧） */
  untils: number[];
  /** 每个字所在的字幕屏 */
  pages: number[];
};

/** 把逐字字幕页摊成"可念的字 + 发音帧 + 所在句收尾帧" */
function spokenTimeline(
  pages: SubtitlePageCue[] | undefined,
  durationFrames: number,
): SpokenTimeline | null {
  if (!Array.isArray(pages) || pages.length === 0) return null;
  const chars: Array<{ ch: string; frame: number; page: number }> = [];
  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    if (!page || !Array.isArray(page.tokens) || !Array.isArray(page.starts)) continue;
    const count = Math.min(page.tokens.length, page.starts.length);
    for (let k = 0; k < count; k += 1) {
      // token = 一个字形 + 尾随标点（与字幕轨同一口径）；只取能念的核心字
      let ch = '';
      for (const c of Array.from(String(page.tokens[k] ?? ''))) {
        if (!NON_SPEECH.test(c)) {
          ch = c;
          break;
        }
      }
      if (!ch) continue;
      const frame = Number(page.starts[k]);
      if (!Number.isFinite(frame)) continue;
      chars.push({ ch, frame, page: i });
    }
  }
  if (chars.length === 0) return null;
  // 每屏的收尾帧 = 下一屏第一个字的帧；最后一屏收在场景末尾
  const pageEnd = new Map<number, number>();
  for (let i = 0; i < pages.length; i += 1) {
    const next = chars.find((c) => c.page > i);
    pageEnd.set(i, next ? next.frame : Math.max(1, Math.floor(durationFrames)));
  }
  return {
    text: chars.map((c) => c.ch).join(''),
    frames: chars.map((c) => c.frame),
    untils: chars.map((c) => pageEnd.get(c.page) ?? Math.max(1, Math.floor(durationFrames))),
    pages: chars.map((c) => c.page),
  };
}

/**
 * 台词在一幕里的可见窗口（场景内相对帧）。
 *
 * 没有字幕时间轴时返回 untimed 而不是 ungrounded：老任务拿不到词边界，
 * 不能因此把气泡全部判死，调用方按旧规则回退。
 */
export function speechBubbleWindow(
  pages: SubtitlePageCue[] | undefined,
  speech: string | undefined,
  durationFrames: number,
): SpeechWindow {
  const needle = speakable(speech);
  if (!needle) return { kind: 'untimed' };
  const timeline = spokenTimeline(pages, durationFrames);
  if (!timeline) return { kind: 'untimed' };
  const at = timeline.text.indexOf(needle);
  if (at < 0) return { kind: 'ungrounded' };
  const last = at + needle.length - 1;
  const from = timeline.frames[at];
  // 至少留 1 帧可见，避免"说完最后一个字就整窗消失"导致一帧都抽不到
  const until = Math.max(from + 1, timeline.untils[last]);
  return { kind: 'timed', from, until, page: timeline.pages[at] };
}

/** 某一帧气泡该不该显示。untimed 交给调用方自己的回退条件。 */
export function speechBubbleVisibleAt(window: SpeechWindow, frame: number): boolean {
  if (window.kind === 'timed') return frame >= window.from && frame < window.until;
  return window.kind === 'untimed';
}
