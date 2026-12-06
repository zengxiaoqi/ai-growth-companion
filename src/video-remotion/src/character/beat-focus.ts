/**
 * 幕内逐句焦点：分镜的 beats 是"每一句旁白在讲谁"。
 *
 * 画板与关系图舞台一直按拍讲解（讲到哪个主体，哪个主体亮），表演舞台却把
 * 整幕折成一条动作：旁白说到第三句时画面和第二句相同，孩子们不知道此刻该
 * 看谁。beats 的 focus 已经写在分镜里，这里只负责把它读成"当前这一帧被
 * 点名的主体 + 强调包络"，强调落在哪里由调用方按自己的命名空间决定。
 *
 * 不猜名字：focus 与已声明的演员 label / 道具 name 精确相等才等于点名；
 * 不相等就是这一拍不强调——错配不该被别名规则掩盖。
 */

export type BeatCue = {
  focus?: string;
  motion?: string;
  startFrame: number;
  endFrame: number;
};

const ENTER_FRAMES = 6;
const EXIT_FRAMES = 5;
const POP_FRAMES = 18;

/** 当前帧落在哪一拍。窗口是 [startFrame, endFrame)，与字幕时间轴同一口径。 */
export function beatFocusAt(cues: BeatCue[] | undefined, frame: number): BeatCue | null {
  if (!Array.isArray(cues)) return null;
  for (const cue of cues) {
    if (!Number.isFinite(cue.startFrame) || !Number.isFinite(cue.endFrame)) continue;
    if (frame >= cue.startFrame && frame < cue.endFrame) return cue;
  }
  return null;
}

/**
 * 强调包络。glow 负责"被点名的光池/环"，pop 负责短促回弹（0 表示不弹）。
 *
 * 入场 6 帧、收场 5 帧是固定值而不是按拍长比例：一拍只有 1 秒时按比例出场
 * 会变成一帧跳变；一拍 4 秒时按比例又会拖成半拍的高亮——强调只该是"提一下"。
 */
export function focusEnvelope(
  cue: BeatCue | null,
  frame: number,
): { glow: number; pop: number } {
  if (!cue) return { glow: 0, pop: 0 };
  const span = Math.max(1, cue.endFrame - cue.startFrame);
  const elapsed = frame - cue.startFrame;
  if (elapsed < 0 || elapsed >= span) return { glow: 0, pop: 0 };
  const enter = Math.min(1, (elapsed + 1) / ENTER_FRAMES);
  const exit = Math.min(1, (cue.endFrame - frame) / EXIT_FRAMES);
  const glow = Math.max(0, Math.min(1, Math.min(enter, exit)));
  // 只有"弹/涨"类动作才有回弹；环与运镜类只给光池，身形不动
  const bouncy = cue.motion === 'spring-pop' || cue.motion === 'swell';
  const pop = bouncy
    ? 0.05 * Math.sin(Math.PI * Math.min(1, elapsed / Math.min(POP_FRAMES, span)))
    : 0;
  return { glow, pop };
}
