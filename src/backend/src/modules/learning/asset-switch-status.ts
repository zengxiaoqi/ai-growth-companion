import { sceneContractMode } from './video/scene-contract-mode';

/** 最近一次文生图失败摘要（状态码/错误信息，不含凭据），供线上远程定位。 */
let lastImageError: string | undefined;
export function recordImageGenError(message: string): void {
  lastImageError = String(message || '').slice(0, 200);
}

/** 仅输出状态，不输出模型、地址或凭据。 */
export function assetSwitchStatus(
  llm: { isConfigured: boolean; visionModel?: string },
  env: Record<string, string | undefined> = process.env,
) {
  const mode = sceneContractMode(env);
  const status = (enabled: boolean) => enabled ? 'on' : 'off';
  const configured = (value: unknown) => value ? 'configured' : 'off';
  const assetGen = env.ASSET_GEN !== 'off' && llm.isConfigured;
  return {
    event: 'asset-switch-status',
    assetGen: status(assetGen),
    propGen: status(mode !== 'off'),
    sceneContractV2: status(mode === 'v2'),
    llm: configured(llm.isConfigured),
    imageGen: status(assetGen && Boolean(env.IMAGE_GEN_API_URL && env.IMAGE_GEN_API_KEY)),
    imageEndpoint: configured(env.IMAGE_GEN_API_URL),
    imageCredential: configured(env.IMAGE_GEN_API_KEY),
    imageModel: configured(env.IMAGE_GEN_MODEL),
    imageSize: configured(env.IMAGE_GEN_SIZE),
    imageTransparency: status(/^gpt-image/i.test(env.IMAGE_GEN_MODEL || 'gpt-image-1') && String(env.IMAGE_GEN_TRANSPARENT ?? 'on').toLowerCase() !== 'off'),
    videoQa: status(Boolean(llm.visionModel) && String(env.VIDEO_QA_GATE || 'block').trim().toLowerCase() !== 'off'),
    vision: configured(llm.visionModel),
    imageLastError: lastImageError || 'none',
  };
}
