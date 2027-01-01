import { puppetPose, isStarfish } from '../../../video-remotion/src/scenes/puppet-motion';
describe('puppetPose', () => {
  it('limbs swing and body walks over time', () => {
    const a = puppetPose(0, 0, 600), b = puppetPose(1, 0, 600);
    expect(a.limbAngles).toHaveLength(5);
    expect(b.walkX).not.toBeCloseTo(a.walkX);
    expect(b.limbAngles[0]).not.toBeCloseTo(a.limbAngles[0]);
    expect(Math.abs(b.walkX)).toBeLessThanOrEqual(150);
  });
  it('recognizes starfish', () => { expect(isStarfish('海星')).toBe(true); expect(isStarfish('贝壳')).toBe(false); });
});
