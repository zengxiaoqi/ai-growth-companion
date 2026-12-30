/**
 * 浅色角色的肢体可读性。
 *
 * 小兔（fur #f2efe9）站在浅色房间里，手臂与手掌没有描边，整段糊进背景
 * （任务 87/88 连续判"手臂几乎看不见"）。躯干/头/尾巴一直有同色深边，
 * 这里钉住"肢体描边对每个角色都成立"这条通用事实，而不是给兔子写特例。
 */
import { limbRim, shade } from '../../../video-remotion/src/character/contrast';
import { ACTOR_RIGS } from '../../src/modules/learning/video/action3d-registry';

const luminance = (hex: string): number => {
  const n = parseInt(hex.slice(1), 16);
  const channel = (c: number): number => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return (
    0.2126 * channel((n >> 16) & 255) +
    0.7152 * channel((n >> 8) & 255) +
    0.0722 * channel(n & 255)
  );
};

const contrast = (a: string, b: string): number => {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

describe('contrast / shade', () => {
  it('压暗保留色相、每通道不高于原色', () => {
    const rim = shade('#f2efe9', 0.58);
    expect(rim).toMatch(/^#[0-9a-f]{6}$/);
    const n = (hex: string): number => parseInt(hex.slice(1), 16);
    const src = n('#f2efe9');
    const out = n(rim);
    expect((out >> 16) & 255).toBeLessThanOrEqual((src >> 16) & 255);
    expect((out >> 8) & 255).toBeLessThanOrEqual((src >> 8) & 255);
    expect(out & 255).toBeLessThanOrEqual(src & 255);
  });

  it('非十六进制颜色原样返回，不抛错', () => {
    expect(shade('white')).toBe('white');
    expect(limbRim('oklch(1 0 0)')).toBe('oklch(1 0 0)');
  });
});

describe('contrast / 每个角色的肢体描边都看得见', () => {
  it('所有 fur 与它的描边色对比度 ≥ 1.5', () => {
    for (const rig of Object.values(ACTOR_RIGS)) {
      expect(contrast(rig.fur, limbRim(rig.fur))).toBeGreaterThanOrEqual(1.5);
    }
  });

  it('所有 belly（手掌/肚皮色）与它的描边色对比度 ≥ 1.5', () => {
    for (const [_id, rig] of Object.entries(ACTOR_RIGS)) {
      expect(contrast(rig.belly, limbRim(rig.belly))).toBeGreaterThanOrEqual(1.5);
    }
  });

  it('浅色兔子是这次的动机案例：旧的无描边状态接近看不见', () => {
    const rabbit = ACTOR_RIGS.rabbit;
    expect(contrast(rabbit.fur, limbRim(rabbit.fur))).toBeGreaterThan(2.5);
  });
});
