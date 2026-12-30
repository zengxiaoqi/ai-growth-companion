import { promises as fs } from 'fs';
import * as path from 'path';

// Keep discovery and manual registration behind the same fail-closed policy.
export const HOST_TOOL_NAMES = new Set(['executeCommand', 'readFile', 'writeFile', 'patchFile']);

export function hostToolsEnabled(): boolean {
  return process.env.AI_HOST_TOOLS_ENABLED === 'true';
}

function allowedRoots(): string[] {
  const configured = process.env.AI_HOST_TOOLS_ROOTS;
  if (configured === undefined) {
    return [path.resolve(process.cwd(), 'storage', 'ai-host-tools')];
  }
  const roots: unknown = JSON.parse(configured);
  if (
    !Array.isArray(roots) ||
    roots.length === 0 ||
    roots.some((root) => typeof root !== 'string' || !path.isAbsolute(root) || root.includes('\0'))
  ) {
    throw new Error('AI_HOST_TOOLS_ROOTS must be a non-empty JSON array of absolute paths');
  }
  return roots.map((root: string) => path.resolve(root));
}

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

// Resolve the nearest existing ancestor for new files/directories. lstat first
// ensures a dangling symlink fails closed instead of being treated as missing.
async function realPathWithMissingTail(target: string): Promise<string> {
  try {
    await fs.lstat(target);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const parent = path.dirname(target);
    if (parent === target) throw error;
    return path.join(await realPathWithMissingTail(parent), path.basename(target));
  }
  try {
    return await fs.realpath(target);
  } catch {
    throw new Error('Path rejected: cannot resolve existing path (possibly a dangling symlink)');
  }
}

/** Validate both the normalized path and its physical location, including new files. */
export async function resolveHostToolPath(input: string): Promise<string> {
  if (!input || input.includes('\0')) throw new Error('Path rejected: invalid path');
  const target = path.resolve(input);
  const realTarget = await realPathWithMissingTail(target);
  for (const root of allowedRoots()) {
    if (!isWithin(root, realTarget)) continue;
    const realRoot = await realPathWithMissingTail(root);
    // A replaced root must not redirect the authority granted by configuration.
    if (realRoot !== root || !isWithin(realRoot, realTarget)) {
      throw new Error('Path rejected: symbolic link escapes allowed root');
    }
    return realTarget;
  }
  throw new Error('Path rejected: path must be within an allowed host-tool root');
}

export function hostToolEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}
