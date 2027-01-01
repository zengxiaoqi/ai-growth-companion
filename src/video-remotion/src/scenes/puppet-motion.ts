// Puppet2D pose math: limb swing + walking path, pure for testing.
export interface PuppetPose {
  walkX: number; walkY: number; facing: 1 | -1;
  bodyTilt: number; squash: number; limbAngles: number[];
}
export function puppetPose(tSec: number, index: number, cellWidth: number): PuppetPose {
  const phase = tSec * 0.55 + index * 1.7;
  const amp = Math.min(150, cellWidth * 0.30);
  const walkX = Math.sin(phase) * amp;
  const facing = Math.cos(phase) >= 0 ? 1 : -1;
  const step = tSec * 5.2 + index * 1.3;
  return {
    walkX,
    walkY: -Math.abs(Math.sin(step)) * 22,
    facing,
    bodyTilt: Math.sin(step) * 5,
    squash: 1 + Math.sin(step * 2) * 0.045,
    limbAngles: [0,1,2,3,4].map(k => Math.sin(step + k * (Math.PI * 2 / 5)) * 16),
  };
}
export const isStarfish = (label: string) => /海星|starfish/i.test(label);
export const isShell = (label: string) => /贝壳|扇贝|shell/i.test(label);
