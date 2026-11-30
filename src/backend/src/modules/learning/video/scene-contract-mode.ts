/**
 * 场景契约的读取入口。
 *
 * 为什么把 PROP_GEN 和 SCENE_CONTRACT_V2 合并成一个函数：分散读环境变量时，
 * 两边会各自解释"开了没有"。例如 PROP_GEN=on 时某处读 props、另一处不读，
 * 字段就会在某个中转点被静默丢掉。所有读取点只调这里，模式只有一个来源。
 */

export type SceneContractMode = 'off' | 'props' | 'v2';

type Env = Record<string, string | undefined>;

const isOn = (value: string | undefined): boolean =>
  String(value || '').toLowerCase() === 'on';

/**
 * - `off`：完全旧行为（不读 props、不读 setting）。
 * - `props`：只读 name/place/heightRatio/holder（v3 之前的声明式道具）。
 * - `v2`：state/count/parts/anchor/setting/templateReason/track 全部生效。
 */
export function sceneContractMode(env: Env = process.env): SceneContractMode {
  if (!isOn(env.PROP_GEN)) return 'off';
  return isOn(env.SCENE_CONTRACT_V2) ? 'v2' : 'props';
}

/**
 * SCENE_CONTRACT_V2 单独打开但 PROP_GEN 没开时，返回一条启动告警。
 * 不抛错：配置错误不应该让整个服务起不来，但也不能静默按 off 跑。
 */
export function sceneContractConfigWarning(env: Env = process.env): string | null {
  if (isOn(env.SCENE_CONTRACT_V2) && !isOn(env.PROP_GEN)) {
    return 'SCENE_CONTRACT_V2=on ignored because PROP_GEN is not on; scene contract mode is off';
  }
  return null;
}