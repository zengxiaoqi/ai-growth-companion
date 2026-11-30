/**
 * 契约关键帧：QA 抽帧必须覆盖"声明的那一下"，否则验收永远看不到它。
 *
 * 均匀抽帧会漏掉三类短事件：状态切换（split/open/empty/full 只在 from 之后
 * 才成立）、最后一个编号（部位/轨道格子按顺序出现，最后一格常落在均匀帧之间）、
 * 承载物完全进入（on/in 的道具在入场动画结束后才落定）。
 *
 * 这里只根据分镜声明的数据给出相对本幕起点的秒数，最多 3 个。渲染时刻来自
 * 同一份声明（state.from、cells、parts、place），不读中文旁白、不做主题判断。
 */

export const MAX_CONTRACT_SAMPLES = 3;

/** 与渲染层的默认节奏对齐：部位编号在 62% 时长前点亮，轨道最后一格约 80% */
const PARTS_LAST_AT = 0.75;
const TRACK_LAST_AT = 0.8;
const CARRIER_ENTERED_AT = 0.55;

export type ContractKeyframeScene = {
  props?: unknown;
  track?: unknown;
  template?: unknown;
  templateParams?: unknown;
};

const asRecord = (value: unknown): Record<string, any> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : null;

const propList = (props: unknown): Array<Record<string, any>> =>
  Array.isArray(props)
    ? props.map(asRecord).filter((item): item is Record<string, any> => item !== null)
    : [];

function trackCells(scene: ContractKeyframeScene): number {
  const direct = asRecord(scene.track);
  if (direct && Array.isArray(direct.cells)) return direct.cells.length;
  if (scene.template === 'action.track') {
    const params = asRecord(scene.templateParams);
    const nested = asRecord(params?.track) ?? params;
    if (nested && Array.isArray(nested.cells)) return nested.cells.length;
  }
  return 0;
}

/**
 * 返回相对本幕起点的抽样秒数（升序、去重、最多 MAX_CONTRACT_SAMPLES）。
 * 优先级：状态切换 > 轨道最后一格 > 最后一个部位 > 承载物完全进入。
 */
export function contractKeyframeSamples(
  scene: ContractKeyframeScene,
  durationSec: number,
): number[] {
  const duration = Number(durationSec);
  if (!Number.isFinite(duration) || duration <= 0) return [];

  const props = propList(scene.props);
  const stateFrom = props
    .map((prop) => asRecord(prop.state)?.from)
    .map((value) => Number(value))
    .find((value) => Number.isFinite(value));

  const candidates: number[] = [];
  if (stateFrom !== undefined) {
    const from = Math.min(99, Math.max(0, stateFrom));
    candidates.push(duration * (from / 100) + 0.5);
  }
  if (trackCells(scene) > 0) candidates.push(duration * TRACK_LAST_AT);
  if (props.some((prop) => Number(prop.parts) >= 1)) candidates.push(duration * PARTS_LAST_AT);
  if (props.some((prop) => prop.place === 'on' || prop.place === 'in')) {
    candidates.push(duration * CARRIER_ENTERED_AT);
  }

  const picked: number[] = [];
  for (const time of candidates) {
    if (!Number.isFinite(time) || time <= 0.25 || time >= duration - 0.25) continue;
    if (picked.some((seen) => Math.abs(seen - time) < 0.35)) continue;
    picked.push(time);
    if (picked.length >= MAX_CONTRACT_SAMPLES) break;
  }
  return picked.sort((a, b) => a - b);
}