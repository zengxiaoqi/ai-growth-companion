import {
  SCENE_TIMELINE_VERSION,
  finalizeSceneTimeline,
  planSceneTimeline,
  type TimelineBeat,
} from '../../src/modules/learning/video/scene-timeline';

const TICKS = 1e7;
/** 每句 30 字：超过单屏容量（26 字 × 2 行）时按标点切成两屏，且每屏需要补停留 */
const LONG_A = '一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉';
const LONG_B = '东西南北上下左右前后里外大小多少高低长短远近早晚今明';
const LONG_NARRATION = LONG_A + '。' + LONG_B + '。';
const LONG_FRAMES = 180;
const FPS = 30;
const PUNCT = /[。，、！？；：!?,.;:]/;

/**
 * 每个字一个词的 TTS 边界：默认每字 0.1 秒（3 帧），可按字加停顿。
 * 直接写成时间，便于构造"读得快、需要补停留"和"两句之间停顿"的场景。
 */
function speech(narration: string, options: { perChar?: number; gaps?: Record<number, number> } = {}) {
  const perChar = options.perChar ?? 0.1;
  const chars = Array.from(narration).filter((ch) => !PUNCT.test(ch) && !/\s/.test(ch));
  let t = 0;
  return chars.map((ch, i) => {
    t += options.gaps?.[i] ?? 0;
    const word = { text: ch, offset: Math.round(t * TICKS), duration: Math.round(perChar * TICKS) };
    t += perChar;
    return word;
  });
}

function beatsOf(startFrames: number[], endFrames: number[], motions: string[]): TimelineBeat[] {
  return startFrames.map((startFrame, i) => ({
    sentenceIndex: i,
    motion: motions[i] as TimelineBeat['motion'],
    startFrame,
    endFrame: endFrames[i],
  }));
}

describe('scene-timeline: planSceneTimeline', () => {
  it('对齐失败（无词边界）时不出字幕页也不规划停留', () => {
    const draft = planSceneTimeline({
      narration: '甲乙丙。丁戊己。',
      boundaries: [],
      audioDurationFrames: 180,
      estimatedDurationFrames: 240,
      fps: FPS,
    });
    expect(draft.version).toBe(SCENE_TIMELINE_VERSION);
    expect(draft.cues).toBeNull();
    expect(draft.hold).toBeNull();

    const timeline = finalizeSceneTimeline(draft, {
      ageGroup: '3-4',
      beats: beatsOf([0, 120], [120, 240], ['focus-ring', 'camera-push']),
    });
    // 没拿到时间轴时不动估算时长
    expect(timeline.durationFrames).toBe(240);
    expect(timeline.subtitlePages).toEqual([]);
    expect(timeline.beatRetimed).toBe(false);
    expect(timeline.beats.map((b) => b.startFrame)).toEqual([0, 120]);
    // 镜头仍按 3-4 岁幅度从拍派生
    expect(timeline.cameraCues).toHaveLength(1);
    expect(timeline.cameraCues[0].startFrame).toBe(120);
    expect(timeline.cameraCues[0].amount).toBeCloseTo(0.0625);
  });

  it('关掉停留时仍产出字幕页与词边界，但不规划停留', () => {
    const draft = planSceneTimeline({
      narration: LONG_NARRATION,
      boundaries: speech(LONG_NARRATION),
      audioDurationFrames: LONG_FRAMES,
      holdEnabled: false,
      fps: FPS,
    });
    expect(draft.cues).not.toBeNull();
    expect(draft.hold).toBeNull();
    expect(draft.cues?.pages.length).toBeGreaterThanOrEqual(2);
  });

  it('需要补停留时规划切点，且可因拼接失败整条退回原始时间轴', () => {
    const boundaries = speech(LONG_NARRATION);
    const draft = planSceneTimeline({
      narration: LONG_NARRATION,
      boundaries,
      audioDurationFrames: LONG_FRAMES,
      fps: FPS,
    });
    expect(draft.hold).not.toBeNull();
    expect(draft.hold!.cuts.length).toBe(1);

    // 拼接失败：holdApplied=false → 不下发 hold 页，词边界与时长保持原样
    const failed = finalizeSceneTimeline(draft, {
      audioDurationFrames: LONG_FRAMES,
      holdApplied: false,
    });
    expect(failed.hold).toBeNull();
    expect(failed.subtitlePages).toEqual(draft.cues!.pages);
    expect(failed.wordBoundaries).toBe(draft.boundaries);
    expect(failed.durationFrames).toBe(Math.max(90, LONG_FRAMES));

    // 拼接成功：页带 displayStart、词边界位移、时长覆盖末屏停留
    const splicedFrames = LONG_FRAMES + draft.hold!.cuts[0].gapFrames;
    const applied = finalizeSceneTimeline(draft, {
      audioDurationFrames: splicedFrames,
      holdApplied: true,
    });
    expect(applied.hold).not.toBeNull();
    expect(applied.subtitlePages).toEqual(draft.hold!.pages);
    expect(applied.wordBoundaries).toBe(draft.hold!.boundaries);
    expect(applied.durationFrames).toBe(Math.max(splicedFrames, draft.hold!.minDurationFrames));
    expect(applied.durationFrames).toBeGreaterThanOrEqual(draft.hold!.minDurationFrames);
  });

  it('拍按词边界重排，镜头 cue 从重排后的拍派生', () => {
    const narration = '甲乙丙。丁戊己。';
    // 第二句之前停 0.5 秒：拍界应落在停顿之后
    const boundaries = speech(narration, { gaps: { 3: 0.5 } });
    const draft = planSceneTimeline({
      narration,
      boundaries,
      audioDurationFrames: 90,
      fps: FPS,
    });
    const timeline = finalizeSceneTimeline(draft, {
      audioDurationFrames: 90,
      holdApplied: false,
      ageAmplitude: 1.12,
      beats: beatsOf([0, 60], [60, 90], ['focus-ring', 'camera-push']),
    });
    expect(timeline.beatRetimed).toBe(true);
    expect(timeline.beats[0].startFrame).toBe(0);
    // 前三个字 0.3s，停 0.5s 后第四个字在第 0.8s = 第 24 帧开始，而不是 60 帧
    expect(timeline.beats[1].startFrame).toBe(24);
    expect(timeline.cameraCues).toHaveLength(1);
    expect(timeline.cameraCues[0].startFrame).toBe(timeline.beats[1].startFrame);
    expect(timeline.cameraCues[0].endFrame).toBe(timeline.beats[1].endFrame);
    expect(timeline.cameraCues[0].amount).toBeCloseTo(0.056);
  });

  it('词边界对不上句子时整体保留原拍窗，不部分重排', () => {
    const narration = '甲乙丙。丁戊己。';
    const draft = planSceneTimeline({
      narration,
      boundaries: speech(narration),
      audioDurationFrames: 90,
      fps: FPS,
    });
    // 两拍指向同一句 → 重排后起点相同，必须整体回退
    const timeline = finalizeSceneTimeline(draft, {
      audioDurationFrames: 90,
      holdApplied: false,
      beats: [
        { sentenceIndex: 0, motion: 'focus-ring', startFrame: 0, endFrame: 40 },
        { sentenceIndex: 0, motion: 'camera-push', startFrame: 40, endFrame: 90 },
      ],
    });
    expect(timeline.beatRetimed).toBe(false);
    expect(timeline.beats.map((b) => b.startFrame)).toEqual([0, 40]);
    expect(timeline.beats.map((b) => b.endFrame)).toEqual([40, 90]);
    expect(timeline.degradations).toContainEqual({
      kind: 'beat-retime-fallback',
      detail: 'beats=2',
    });
  });

  it('动作锚点按旁白定位节点；全都没命中就整条不下发并记录降级', () => {
    const narration = '这是五角星。它有五条边。';
    const draft = planSceneTimeline({
      narration,
      boundaries: speech(narration, { perChar: 0.2 }),
      audioDurationFrames: 120,
      fps: FPS,
    });
    const matched = finalizeSceneTimeline(draft, {
      audioDurationFrames: 120,
      holdApplied: false,
      graphNodes: [
        { id: 'star', label: '五角星' },
        { id: 'edge', label: '五条边' },
      ],
      graphRelation: 'chain',
    });
    expect(matched.actionAnchors?.star).toBeDefined();
    expect(matched.actionAnchors?.edge).toBeDefined();
    expect(matched.anchorStats?.anchored).toBe(2);
    expect(matched.flowDrift).toEqual([]);
    // 锚点与拍都使用同一份最终词边界（这里未插静音 = 原始边界）
    expect(matched.wordBoundaries).toBe(draft.boundaries);

    const unmatched = finalizeSceneTimeline(draft, {
      audioDurationFrames: 120,
      holdApplied: false,
      graphNodes: [{ id: 'moon', label: '月亮' }],
    });
    expect(unmatched.actionAnchors).toBeNull();
    expect(unmatched.anchorStats).toMatchObject({ total: 1, anchored: 0 });
    expect(unmatched.degradations).toContainEqual({
      kind: 'action-anchors-unmatched',
      detail: '月亮',
    });
  });

  it('停留生效时锚点与拍都使用位移后的词边界与最终时长', () => {
    const draft = planSceneTimeline({
      narration: LONG_NARRATION,
      boundaries: speech(LONG_NARRATION),
      audioDurationFrames: LONG_FRAMES,
      fps: FPS,
    });
    const splicedFrames = LONG_FRAMES + draft.hold!.cuts[0].gapFrames;
    const timeline = finalizeSceneTimeline(draft, {
      audioDurationFrames: splicedFrames,
      holdApplied: true,
      beats: beatsOf([0, 90], [90, splicedFrames], ['camera-push', 'focus-ring']),
    });
    expect(timeline.beats[0].startFrame).toBe(0);
    expect(timeline.beats[0].endFrame).toBeGreaterThan(30);
    expect(timeline.cameraCues[0].endFrame).toBe(timeline.beats[0].endFrame);
    expect(timeline.cameraCues[0].activeUntilFrame).toBe(timeline.beats[1].startFrame);
  });
});
