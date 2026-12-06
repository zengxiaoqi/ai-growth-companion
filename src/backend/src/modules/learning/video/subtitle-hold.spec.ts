import { buildAudioCueSheet } from './audio-cue-sheet';
import { readCheck } from './read-check';
import { planSubtitleHolds } from './subtitle-hold';

const FPS = 30;
const TICKS = 1e7;

/** 每个字一个词：词 i 从第 frames[i] 帧开始、持续 0.15 秒 */
const boundariesOf = (frames: number[]) =>
  frames.map((frame, index) => ({
    text: `字${index}`,
    offset: Math.round((frame / FPS) * TICKS),
    duration: Math.round(0.15 * TICKS),
  }));

const narrationOf = (pages: Array<{ tokens: string[] }>) =>
  pages.map((page) => page.tokens.join('')).join('');

describe('字幕停留规划', () => {
  const basePages = [
    { tokens: ['看，', '这', '是', '五', '角', '星。'], starts: [0, 6, 12, 18, 24, 30] },
    { tokens: ['它', '有', '五', '条', '边。'], starts: [40, 46, 52, 58, 64] },
  ];
  const baseWords = [
    [0, 1, 2, 3, 4, 5],
    [6, 7, 8, 9, 10],
  ];
  const baseBoundaries = boundariesOf([0, 6, 12, 18, 24, 30, 40, 46, 52, 58, 64]);

  it('页间插静音后每屏都停够，可读性门禁真的通过', () => {
    const plan = planSubtitleHolds({
      pages: basePages,
      words: baseWords,
      boundaries: baseBoundaries,
      fps: FPS,
      durationFrames: 100,
    });

    // 6 字需要 6÷4.5+1.5 ≈ 2.83 秒 = 85 帧，而下一屏首字在第 40 帧
    expect(plan.cuts).toHaveLength(1);
    expect(plan.cuts[0].gapFrames).toBe(51);
    // 切点落在上一页最后一个词的收尾，不劈词
    expect(plan.cuts[0].atTicks).toBe(baseBoundaries[5].offset + baseBoundaries[5].duration);

    const sheet = buildAudioCueSheet(
      {
        scenes: [
          {
            id: 'scene-1',
            narration: narrationOf(basePages),
            durationFrames: plan.durationFrames,
            subtitlePages: plan.pages,
          },
        ],
        durationFrames: plan.durationFrames,
      },
      { fps: FPS },
    );
    const result = readCheck(sheet);
    expect(result.violations).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('位移后的词边界跟着静音往后挪，场景时长覆盖末屏停留', () => {
    const plan = planSubtitleHolds({
      pages: basePages,
      words: baseWords,
      boundaries: baseBoundaries,
      fps: FPS,
      durationFrames: 100,
    });
    const shift = Math.round((51 / FPS) * TICKS);
    // 切点之前的词不动，之后的词整体后移
    expect(plan.boundaries[5].offset).toBe(baseBoundaries[5].offset);
    expect(plan.boundaries[6].offset).toBe(baseBoundaries[6].offset + shift);
    // 末屏露出帧 + 需要停留 = 场景时长下限；原时长不够时补收尾帧
    expect(plan.minDurationFrames).toBe(plan.pages[1].displayStart + 79);
    expect(plan.durationFrames).toBeGreaterThanOrEqual(plan.minDurationFrames);
    expect(plan.tailFrames).toBeGreaterThan(0);
  });

  it('页边界落在词内时先把边界挪到词边界，文本不丢字', () => {
    const pages = [
      { tokens: ['吹', '成', '一', '个', '大', '大', '的', '泡'], starts: [0, 6, 12, 18, 24, 30, 36, 42] },
      { tokens: ['泡', '越', '吹', '越', '大。'], starts: [48, 54, 60, 66, 72] },
    ];
    // 第 7 个词是「泡泡」，横跨两屏
    const words = [
      [0, 1, 2, 3, 4, 5, 6, 7],
      [7, 8, 9, 10, 11],
    ];
    const boundaries = boundariesOf([0, 6, 12, 18, 24, 30, 36, 42, 54, 60, 66, 72]);

    const plan = planSubtitleHolds({
      pages,
      words,
      boundaries,
      fps: FPS,
      durationFrames: 400,
    });

    expect(plan.unsafeBoundaries).toEqual([]);
    expect(plan.pages[0].tokens.join('')).toBe('吹成一个大大的泡泡');
    expect(plan.pages[1].tokens[0]).toBe('越');
    expect(plan.pages.map((page) => page.tokens.join('')).join('')).toBe(
      narrationOf(pages),
    );
  });

  it('挪不动（整个词比一屏还长）时不插静音，如实记为不安全', () => {
    const pages = [
      { tokens: ['泡'], starts: [0] },
      { tokens: ['泡', '糖'], starts: [6, 12] },
    ];
    const words = [[0], [0, 0]];
    const boundaries = boundariesOf([0]);

    const plan = planSubtitleHolds({
      pages,
      words,
      boundaries,
      fps: FPS,
      durationFrames: 300,
    });

    expect(plan.unsafeBoundaries).toContain(0);
    expect(plan.cuts).toEqual([]);
  });

  it('没有词边界或页为空时不动时间轴', () => {
    const plan = planSubtitleHolds({
      pages: basePages,
      words: baseWords,
      boundaries: [],
      fps: FPS,
      durationFrames: 300,
    });
    expect(plan.cuts).toEqual([]);
    expect(plan.durationFrames).toBe(300);
    expect(plan.pages.map((page) => page.tokens)).toEqual(basePages.map((page) => page.tokens));
    // 没有 displayStart 时按模板口径推导：首屏 0，第二屏 40 - 6
    expect(plan.pages.map((page) => page.displayStart)).toEqual([0, 34]);
  });

  it('末屏停不够时只延长场景，不动音频', () => {
    const plan = planSubtitleHolds({
      pages: [basePages[0]],
      words: [baseWords[0]],
      boundaries: baseBoundaries,
      fps: FPS,
      durationFrames: 60,
    });
    expect(plan.cuts).toEqual([]);
    expect(plan.tailFrames).toBeGreaterThan(0);
    expect(plan.durationFrames).toBe(85);
  });
});
