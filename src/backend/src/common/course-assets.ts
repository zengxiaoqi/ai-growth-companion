import * as fs from 'fs';
import { join, resolve } from 'path';

export interface CourseAssetsResolveOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  moduleDir?: string;
}

/**
 * Locates `src/content/assets` for the `/course-assets` static route. Mirrors the
 * seeder's content-dir candidates so dev (`src/backend` cwd) and the compiled
 * server (`dist/`) resolve to the same repo folder. The manifest is the marker:
 * a bare assets folder without it is not served.
 */
export function resolveCourseAssetsDir(
  options: CourseAssetsResolveOptions = {},
): string | null {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const moduleDir = options.moduleDir ?? __dirname;
  const candidates = [
    env.CONTENT_ASSETS_DIR,
    env.CONTENT_DIR ? join(env.CONTENT_DIR, 'assets') : '',
    resolve(moduleDir, '..', '..', '..', 'content', 'assets'),
    resolve(cwd, '../content/assets'),
    resolve(cwd, 'src/content/assets'),
  ].filter(Boolean) as string[];
  for (const dir of candidates) {
    if (fs.existsSync(join(dir, 'manifest.json'))) return dir;
  }
  return null;
}