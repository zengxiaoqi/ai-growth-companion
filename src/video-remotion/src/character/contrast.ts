/**
 * 角色配色的可读性规则。
 *
 * 头、躯干、尾巴都描了一圈同色深边（`shade(fur)`），唯独肢体是用粗线条
 * 画的，没有描边通道——小兔（fur #f2efe9 / belly #ffffff）站在浅色房间里，
 * 手臂和手掌整个糊进背景（任务 87/88 连续判"手臂几乎看不见"）。
 *
 * 这里把"同色深边"抽成纯函数，肢体据此在填色线下面多画一条更粗的底线，
 * 和封闭形状的描边是同一套规则，不针对某个角色写特例。
 */

/** 颜色压暗：给每个形状描一圈同色深边，角色不会糊进背景 */
export function shade(hex: string, k = 0.72): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const r = Math.round(((n >> 16) & 255) * k);
  const g = Math.round(((n >> 8) & 255) * k);
  const b = Math.round((n & 255) * k);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

/**
 * 肢体描边色。比封闭形状的 0.72 再深一档：底线只有一半露在填色线外，
 * 太浅就等于没画。
 */
export function limbRim(color: string): string {
  return shade(color, 0.58);
}
