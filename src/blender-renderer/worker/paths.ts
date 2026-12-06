import { promises as fs } from 'fs';
import * as path from 'path';

/**
 * Every path handed to a client is relative to the artifact root. Absolute paths,
 * `..` segments and symlink escapes are refused, both when the worker reads its own
 * files and when it reports artifacts back.
 */
export async function resolveUnderRoot(root: string, rel: string): Promise<string> {
  if (rel.includes('\0')) throw new Error('path contains NUL');
  if (path.isAbsolute(rel) || /^[A-Za-z]:[\\/]/.test(rel) || rel.startsWith('\\\\')) {
    throw new Error(`absolute path not allowed: ${rel}`);
  }
  const segments = rel.split(/[\\/]+/);
  if (segments.some((segment) => segment === '..')) {
    throw new Error(`path escapes artifact root: ${rel}`);
  }
  const resolved = path.resolve(root, rel);
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`path escapes artifact root: ${rel}`);
  }
  await assertRealPathInsideRoot(root, resolved);
  return resolved;
}

async function assertRealPathInsideRoot(root: string, target: string): Promise<void> {
  const realRoot = await fs.realpath(root);
  let probe = target;
  for (;;) {
    try {
      const real = await fs.realpath(probe);
      const relative = path.relative(realRoot, real);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error(`symlink escapes artifact root: ${target}`);
      }
      return;
    } catch (error: any) {
      if (error?.code !== 'ENOENT') throw error;
      const parent = path.dirname(probe);
      if (parent === probe) throw new Error(`cannot resolve path: ${target}`);
      probe = parent;
    }
  }
}
