/**
 * 段落续接的高度规则（`video-remotion/src/character/pose.ts` 的
 * `sequenceCarryY`）。
 *
 * 这条规则只能靠算术守住：画面上的差别是"坐下"还是"悬空半米"，
 * 抽帧能看，但不该每次都靠人眼。任务 96 scene-2 的 blocker 就是
 * `[speak, sit]` 把坐姿的 0.28 抬回了站姿的 0.66。
 */
import { FEET_GROUND_EPS, sequenceCarryY } from '../../../video-remotion/src/character/pose';

describe('sequenceCarryY 段落高度继承', () => {
  const STAND = 0.66;

  it('上一段踩在地上：高度不继承，让本段自己的姿态决定（站→坐）', () => {
    // speak 收尾 root=0.66、脚在世界 0.04（站着），sit 起点 root=0.28
    expect(sequenceCarryY(STAND, 0.28, 0.04)).toBe(0);
  });

  it('上一段爬到高处：高度继承，下一段不会掉回地面（爬顶→指认）', () => {
    // climb 收尾 root=1.5、脚在 0.88（离地），point 起点 root=0.66
    expect(sequenceCarryY(1.5, STAND, 0.88)).toBeCloseTo(1.5 - STAND);
  });

  it('第一段没有 cursor，永不继承', () => {
    expect(sequenceCarryY(null, 0.28, 0.9)).toBe(0);
  });

  it('容差边界：恰好等于 FEET_GROUND_EPS 仍算踩地', () => {
    expect(sequenceCarryY(STAND, 0.28, FEET_GROUND_EPS)).toBe(0);
    expect(sequenceCarryY(STAND, 0.28, FEET_GROUND_EPS + 0.01)).toBeCloseTo(STAND - 0.28);
  });
});
