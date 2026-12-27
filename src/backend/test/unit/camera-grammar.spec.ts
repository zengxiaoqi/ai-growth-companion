import {
  CAMERA_AMPLITUDE_CAPS,
  CAMERA_GRAMMAR_VERSION,
  CAMERA_MOTION_RULES,
  cameraAt,
  cameraCuePushAt,
  deriveCameraCues,
  type CameraBeatCue,
} from '../../../video-remotion/src/stage/camera';

/**
 * 声明式镜头语法：拍动作 → 镜头 cue 的映射是唯一真源，
 * 幅度受 3-6 岁上限约束，推近曲线必须与旧 beatProgress 行为逐帧一致。
 */

/** 改造前模板里的 camera-push 公式，作为行为回归基准 */
function legacyPushAt(beats: CameraBeatCue[], frame: number, amplitude: number): number {
  let idx = -1;
  for (let i = 0; i < beats.length; i += 1) {
    if (frame >= beats[i].startFrame) idx = i;
    else break;
  }
  if (idx < 0) return 0;
  const current = beats[idx];
  if (current.motion !== 'camera-push') return 0;
  const span = Math.max(1, current.endFrame - current.startFrame);
  const progress = Math.max(0, Math.min(1, (frame - current.startFrame) / span));
  return 0.05 * amplitude * progress;
}

describe('camera grammar: deriveCameraCues', () => {
  const beats: CameraBeatCue[] = [
    { startFrame: 0, endFrame: 60, motion: 'camera-push', focus: '积木' },
    { startFrame: 60, endFrame: 120, motion: 'focus-ring', focus: '小熊' },
    { startFrame: 120, endFrame: 180, motion: 'camera-push', focus: '积木' },
  ];

  it('只给规则表里登记的拍动作派生 cue，其余拍保持静止', () => {
    expect(CAMERA_GRAMMAR_VERSION).toBe('camera-grammar-v1');
    expect(Object.keys(CAMERA_MOTION_RULES)).toEqual(['camera-push']);
    const cues = deriveCameraCues(beats, { ageAmplitude: 1 });
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({ startFrame: 0, endFrame: 60, move: 'push-in', focus: '积木' });
    expect(cues[1]).toMatchObject({ startFrame: 120, endFrame: 180, move: 'push-in' });
  });

  it('幅度 = 基准 × 年龄系数，并受 3-6 岁上限截断', () => {
    const push = (ageAmplitude?: number) =>
      deriveCameraCues([{ startFrame: 0, endFrame: 60, motion: 'camera-push' }], { ageAmplitude })[0]
        .amount;
    // 3-4 岁 1.25 / 5-6 岁 1.12（来自 ageMotionProfile）
    expect(push(1.25)).toBeCloseTo(0.0625);
    expect(push(1.12)).toBeCloseTo(0.056);
    // 缺省与非法系数按 1
    expect(push(undefined)).toBeCloseTo(0.05);
    expect(push(0)).toBeCloseTo(0.05);
    expect(push(Number.NaN)).toBeCloseTo(0.05);
    // 再大的年龄系数也不能突破上限
    expect(push(100)).toBe(CAMERA_AMPLITUDE_CAPS.push);
    expect(CAMERA_AMPLITUDE_CAPS).toEqual({ push: 0.12, pan: 0.06, drift: 0.012 });
  });

  it('接管帧是下一拍开场帧，最后一拍接管到 Infinity', () => {
    const cues = deriveCameraCues(beats, { ageAmplitude: 1 });
    expect(cues[0].activeUntilFrame).toBe(60);
    expect(cues[1].activeUntilFrame).toBe(Infinity);
  });

  it('空输入、无运镜拍都返回空数组', () => {
    expect(deriveCameraCues(undefined)).toEqual([]);
    expect(deriveCameraCues([])).toEqual([]);
    expect(deriveCameraCues([{ startFrame: 0, endFrame: 60, motion: 'focus-ring' }])).toEqual([]);
  });
});

describe('camera grammar: cameraCuePushAt', () => {
  it('与旧 beatProgress 公式逐帧一致（含拍间空隙与连续推近）', () => {
    const cases: Array<{ beats: CameraBeatCue[]; amplitude: number }> = [
      {
        beats: [
          { startFrame: 0, endFrame: 60, motion: 'camera-push' },
          { startFrame: 100, endFrame: 160, motion: 'focus-ring' },
        ],
        amplitude: 1.25,
      },
      {
        beats: [
          { startFrame: 0, endFrame: 30, motion: 'focus-ring' },
          { startFrame: 30, endFrame: 90, motion: 'camera-push' },
          { startFrame: 90, endFrame: 150, motion: 'camera-push' },
        ],
        amplitude: 1.12,
      },
      {
        beats: [
          { startFrame: 0, endFrame: 40, motion: 'camera-push' },
          { startFrame: 80, endFrame: 120, motion: 'camera-push' },
        ],
        amplitude: 1,
      },
    ];
    for (const { beats, amplitude } of cases) {
      const cues = deriveCameraCues(beats, { ageAmplitude: amplitude });
      for (let frame = -5; frame <= 200; frame += 1) {
        expect(cameraCuePushAt(cues, frame)).toBeCloseTo(legacyPushAt(beats, frame, amplitude), 10);
      }
    }
  });

  it('推近量始终不超过幅度上限', () => {
    const cues = deriveCameraCues([{ startFrame: 0, endFrame: 10, motion: 'camera-push' }], {
      ageAmplitude: 10,
    });
    for (const frame of [0, 5, 10, 50, 500]) {
      expect(cameraCuePushAt(cues, frame)).toBeLessThanOrEqual(CAMERA_AMPLITUDE_CAPS.push + 1e-12);
    }
  });

  it('空数据或非运镜拍时刻返回 0', () => {
    expect(cameraCuePushAt(undefined, 10)).toBe(0);
    expect(cameraCuePushAt([], 10)).toBe(0);
    const cues = deriveCameraCues([{ startFrame: 60, endFrame: 120, motion: 'camera-push' }], {
      ageAmplitude: 1,
    });
    expect(cameraCuePushAt(cues, 0)).toBe(0);
    expect(cameraCuePushAt(cues, 59)).toBe(0);
    expect(cameraCuePushAt(cues, 90)).toBeCloseTo(0.025);
  });
});

describe('cameraAt 复用同一份幅度上限', () => {
  it('推拉 ≤12%、平移 ≤6%，与 cameraAt 常驻口径一致', () => {
    const pushEnd = cameraAt('push-in', 30, 30);
    expect(pushEnd.scale).toBeCloseTo(1 + CAMERA_AMPLITUDE_CAPS.push);
    const panEnd = cameraAt('pan-right', 30, 30);
    expect(panEnd.scale).toBeCloseTo(1 + CAMERA_AMPLITUDE_CAPS.pan);
    expect(Math.abs(panEnd.panX)).toBeLessThanOrEqual(CAMERA_AMPLITUDE_CAPS.pan / 2 + 1e-12);
    expect(cameraAt('static', 15, 30)).toEqual({ scale: 1, panX: 0, panY: 0 });
  });
});
