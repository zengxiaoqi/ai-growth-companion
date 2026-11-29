import * as path from 'path';
import { existsSync } from 'fs';

/**
 * Remotion 工程目录。
 *
 * 仓库里 `src/backend/video-remotion` 是指向 `src/video-remotion` 的 git symlink；
 * Windows 未开启 core.symlinks 时它会被检出成一个普通文本文件，直接拼接会失效。
 * 因此这里优先用 symlink，不存在时回退到仓库内真实目录。
 */
export function resolveRemotionProjectDir(): string {
  const backendDir = path.resolve(__dirname, '../../../..');
  const candidates = [
    path.join(backendDir, 'video-remotion'),
    path.resolve(backendDir, '..', 'video-remotion'),
  ];
  return candidates.find((dir) => existsSync(path.join(dir, 'package.json'))) ?? candidates[0];
}

export function resolveRemotionPublicDir(): string {
  return path.join(resolveRemotionProjectDir(), 'public');
}