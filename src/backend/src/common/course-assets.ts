import { createHash } from 'crypto';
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

export interface CourseAssetManifestEntry {
  id: string;
  type: 'audio' | 'image';
  path: string;
  sha256: string;
  bytes?: number;
  durationSec?: number;
  sourceUrl?: string;
  license?: string;
  licenseUrl?: string;
  attribution?: string;
  appliesTo?: string[];
}

export interface CourseAssetManifest {
  version: number;
  generatedAt?: string;
  updatedAt?: string;
  assets: CourseAssetManifestEntry[];
}

export interface MediaAssetIssue {
  code: string;
  message: string;
}

export function loadCourseAssetManifest(assetsDir: string): CourseAssetManifest {
  const file = join(assetsDir, 'manifest.json');
  const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
  return {
    version: Number(parsed?.version) || 1,
    generatedAt: parsed?.generatedAt,
    updatedAt: parsed?.updatedAt,
    assets: Array.isArray(parsed?.assets) ? parsed.assets : [],
  };
}

/** Upserts entries by id and keeps the file stable for review (sorted by id). */
export function mergeManifestEntries(
  manifest: CourseAssetManifest,
  entries: CourseAssetManifestEntry[],
): CourseAssetManifest {
  const byId = new Map<string, CourseAssetManifestEntry>();
  for (const asset of manifest.assets) byId.set(String(asset.id), asset);
  for (const entry of entries) byId.set(String(entry.id), entry);
  return {
    ...manifest,
    assets: [...byId.values()].sort((a, b) => String(a.id).localeCompare(String(b.id))),
  };
}

function collectSceneMediaUrls(lesson: Record<string, any>): string[] {
  const urls = new Set<string>();
  const steps = Array.isArray(lesson?.steps) ? lesson.steps : [];
  for (const step of steps) {
    const scenes = step?.module?.scene?.scenes;
    if (!Array.isArray(scenes)) continue;
    for (const scene of scenes) {
      const media = scene?.media ?? scene?.visual?.media;
      for (const entry of [media?.audio, media?.image]) {
        const url = typeof entry?.url === 'string' ? entry.url.trim() : '';
        if (url) urls.add(url);
      }
    }
  }
  return [...urls];
}

const shaCache = new Map<string, string>();

function fileSha256(filePath: string): string {
  const cached = shaCache.get(filePath);
  if (cached) return cached;
  const hash = createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  shaCache.set(filePath, hash);
  return hash;
}

/**
 * Rich-tier asset check: every `/course-assets/...` URL referenced by a lesson
 * must exist on disk, and when the manifest lists it the sha256 must match.
 * URL prefixes outside `/course-assets/` are the gate's external-URL problem.
 */
export function verifyLessonMediaAssets(
  lesson: Record<string, any>,
  assetsDir: string,
): MediaAssetIssue[] {
  const issues: MediaAssetIssue[] = [];
  const urls = collectSceneMediaUrls(lesson);
  if (urls.length === 0) return issues;

  let manifest: CourseAssetManifest | null = null;
  try {
    manifest = loadCourseAssetManifest(assetsDir);
  } catch {
    manifest = null;
  }
  const byPath = new Map<string, CourseAssetManifestEntry>();
  for (const asset of manifest?.assets || []) byPath.set(String(asset.path), asset);

  for (const url of urls) {
    const prefix = '/course-assets/';
    if (!url.startsWith(prefix)) continue;
    const relative = decodeURIComponent(url.slice(prefix.length).split('?')[0]);
    const filePath = join(assetsDir, relative);
    if (!fs.existsSync(filePath)) {
      issues.push({ code: 'ASSET_MISSING', message: `媒体文件不存在：${relative}` });
      continue;
    }
    const entry = byPath.get(relative);
    if (entry?.sha256) {
      const actual = fileSha256(filePath);
      if (actual !== entry.sha256) {
        issues.push({
          code: 'ASSET_SHA_MISMATCH',
          message: `媒体文件 sha256 与 manifest 不一致：${relative}`,
        });
      }
    }
  }
  return issues;
}