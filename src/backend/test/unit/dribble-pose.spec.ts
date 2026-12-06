/**
 * 拍球的静止帧可读性。
 *
 * 画面好不好看只能靠抽帧看，但"球和手掌是不是永远贴在一起"是算得出来的：
 * 任务 83 scene-4 的 blocker 就是三帧里球都在掌心里，QA 判成"抱着球"。
 * 这里钉住两条几何事实——最低点留有可见间隙、最高点才接触。
 */
import { BALL_RADIUS, dribblePose, type MotionInput } from '../../../video-remotion/src/character/pose';

const input: MotionInput = {
  motion: 'dribble',
  durationFrames: 90,
  bounce: { periodFrames: 18, height: 0.62 },
};

/** 手掌在世界坐标里的高度（pose 的手是髋部相对坐标） */
function handWorldY(frame: number): number {
  const { pose } = dribblePose(input, frame);
  return pose.root[1] + pose.handR[1];
}

function gap(frame: number): number {
  const { ball } = dribblePose(input, frame);
  return handWorldY(frame) - (ball[1] + BALL_RADIUS);
}

describe('dribblePose / 手与球的分离', () => {
  it('球在最低点时，手掌与球顶之间有明显间隙', () => {
    // frame 0 / 18 是周期边界，lift=0（球贴地）
    expect(gap(0)).toBeGreaterThan(0.2);
    expect(gap(18)).toBeCloseTo(gap(0), 5);
  });

  it('球在最高点时手掌接触球顶', () => {
    // 周期 18，phase=0.5 在 frame 9：lift=1
    expect(Math.abs(gap(9))).toBeLessThanOrEqual(0.05);
  });

  it('整周期里手掌高于球顶，不会穿进球里', () => {
    for (let frame = 0; frame < 18; frame += 1) {
      expect(gap(frame)).toBeGreaterThan(-0.02);
    }
  });
});
