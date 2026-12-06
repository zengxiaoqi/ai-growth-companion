import {
  beatFocusAt,
  focusEnvelope,
  type BeatCue,
} from '../../../video-remotion/src/character/beat-focus';

/**
 * 幕内逐句焦点：分镜的 beats 说明"这一句在讲谁"。
 * 时间窗是 [startFrame, endFrame)，强调包络固定入场 6 帧、收场 5 帧。
 */

const BEATS: BeatCue[] = [
  { focus: '积木', motion: 'fade-rise', startFrame: 0, endFrame: 60 },
  { focus: '积木', motion: 'swell', startFrame: 60, endFrame: 120 },
  { focus: '小熊', motion: 'focus-ring', startFrame: 120, endFrame: 180 },
];

describe('beatFocusAt', () => {
  it('按帧窗命中当前这一拍，结束时让给下一拍', () => {
    expect(beatFocusAt(BEATS, 0)?.focus).toBe('积木');
    expect(beatFocusAt(BEATS, 59)?.motion).toBe('fade-rise');
    expect(beatFocusAt(BEATS, 60)?.motion).toBe('swell');
    expect(beatFocusAt(BEATS, 120)?.focus).toBe('小熊');
    expect(beatFocusAt(BEATS, 179)?.motion).toBe('focus-ring');
  });

  it('帧窗之外、空数据、非法帧窗都返回 null', () => {
    expect(beatFocusAt(BEATS, 180)).toBeNull();
    expect(beatFocusAt(BEATS, -1)).toBeNull();
    expect(beatFocusAt(undefined, 10)).toBeNull();
    expect(beatFocusAt([], 10)).toBeNull();
    const broken = [{ startFrame: Number.NaN, endFrame: 20 }];
    expect(beatFocusAt(broken, 10)).toBeNull();
  });

  it('不重排、不合并：第一份命中即返回（分镜给的窗口是权威）', () => {
    const overlapping: BeatCue[] = [
      { focus: '小熊', motion: 'focus-ring', startFrame: 0, endFrame: 100 },
      { focus: '小兔', motion: 'spring-pop', startFrame: 50, endFrame: 150 },
    ];
    expect(beatFocusAt(overlapping, 70)?.focus).toBe('小熊');
  });
});

describe('focusEnvelope', () => {
  it('一拍之内：入场 6 帧亮起、中段全亮、收场 5 帧退去', () => {
    const cue = BEATS[0];
    expect(focusEnvelope(cue, -1).glow).toBe(0);
    expect(focusEnvelope(cue, 0).glow).toBeCloseTo(1 / 6, 5);
    expect(focusEnvelope(cue, 5).glow).toBe(1);
    expect(focusEnvelope(cue, 30).glow).toBe(1);
    expect(focusEnvelope(cue, 56).glow).toBeCloseTo(4 / 5, 5);
    expect(focusEnvelope(cue, 60).glow).toBe(0);
  });

  it('包络在拍内单调不减再单调不减地收：入场段递增、收场段递减', () => {
    const cue = BEATS[2];
    const enter = [0, 1, 2, 3, 4, 5].map((f) => focusEnvelope(cue, 120 + f).glow);
    for (let i = 1; i < enter.length; i += 1) expect(enter[i]).toBeGreaterThanOrEqual(enter[i - 1]);
    const exit = [176, 177, 178, 179].map((f) => focusEnvelope(cue, f).glow);
    for (let i = 1; i < exit.length; i += 1) expect(exit[i]).toBeLessThanOrEqual(exit[i - 1]);
  });

  it('只有 spring-pop / swell 回弹；环与运镜类身形不动', () => {
    expect(focusEnvelope({ focus: 'a', motion: 'spring-pop', startFrame: 0, endFrame: 60 }, 6).pop).toBeGreaterThan(0);
    expect(focusEnvelope({ focus: 'a', motion: 'swell', startFrame: 0, endFrame: 60 }, 6).pop).toBeGreaterThan(0);
    expect(focusEnvelope({ focus: 'a', motion: 'focus-ring', startFrame: 0, endFrame: 60 }, 6).pop).toBe(0);
    expect(focusEnvelope({ focus: 'a', motion: 'camera-push', startFrame: 0, endFrame: 60 }, 6).pop).toBe(0);
  });

  it('回弹是一次短促的凸起：中段回落到接近 0', () => {
    const cue: BeatCue = { focus: 'a', motion: 'spring-pop', startFrame: 0, endFrame: 90 };
    const early = focusEnvelope(cue, 6).pop;
    const late = focusEnvelope(cue, 40).pop;
    expect(early).toBeGreaterThan(0.04);
    expect(late).toBeLessThan(0.01);
  });

  it('没有当前拍就没有强调', () => {
    expect(focusEnvelope(null, 10)).toEqual({ glow: 0, pop: 0 });
  });
});
