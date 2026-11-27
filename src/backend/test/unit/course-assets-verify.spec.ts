import { promises as fsp } from 'fs';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import {
  loadCourseAssetManifest,
  mergeManifestEntries,
  verifyLessonMediaAssets,
} from '../../src/common/course-assets';

function sha(buffer: Buffer | string): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function makeAssetsDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lingxi-assets-verify-'));
}

function lessonWithMedia(urls: string[]): Record<string, any> {
  return {
    steps: [
      {
        id: 'watch',
        module: {
          scene: {
            scenes: urls.map((url, index) => ({
              id: `watch-scene-${index + 1}`,
              media: url.endsWith('.mp3') ? { audio: { url } } : { image: { url } },
            })),
          },
        },
      },
    ],
  };
}

describe('verifyLessonMediaAssets', () => {
  it('reports missing files and sha mismatches', () => {
    const assetsDir = makeAssetsDir();
    fs.mkdirSync(path.join(assetsDir, 'art_900'), { recursive: true });
    const goodPath = path.join(assetsDir, 'art_900', 'good.mp3');
    fs.writeFileSync(goodPath, Buffer.from('good-audio'));
    const badPath = path.join(assetsDir, 'art_900', 'bad.jpg');
    fs.writeFileSync(badPath, Buffer.from('actual-image'));
    fs.writeFileSync(
      path.join(assetsDir, 'manifest.json'),
      JSON.stringify({
        version: 1,
        assets: [
          { id: 'good', type: 'audio', path: 'art_900/good.mp3', sha256: sha('good-audio') },
          { id: 'bad', type: 'image', path: 'art_900/bad.jpg', sha256: sha('expected-image') },
        ],
      }),
    );

    const issues = verifyLessonMediaAssets(
      lessonWithMedia([
        '/course-assets/art_900/good.mp3',
        '/course-assets/art_900/bad.jpg',
        '/course-assets/art_900/missing.mp3',
      ]),
      assetsDir,
    );

    expect(issues.map((issue) => issue.code).sort()).toEqual([
      'ASSET_MISSING',
      'ASSET_SHA_MISMATCH',
    ]);
  });

  it('passes when files exist and hashes match', () => {
    const assetsDir = makeAssetsDir();
    fs.mkdirSync(path.join(assetsDir, 'art_901'), { recursive: true });
    const file = path.join(assetsDir, 'art_901', 'narration-1.mp3');
    fs.writeFileSync(file, Buffer.from('narration'));
    fs.writeFileSync(
      path.join(assetsDir, 'manifest.json'),
      JSON.stringify({
        version: 1,
        assets: [
          { id: 'n1', type: 'audio', path: 'art_901/narration-1.mp3', sha256: sha('narration') },
        ],
      }),
    );

    expect(
      verifyLessonMediaAssets(
        lessonWithMedia(['/course-assets/art_901/narration-1.mp3']),
        assetsDir,
      ),
    ).toEqual([]);
  });
});

describe('manifest helpers', () => {
  it('upserts entries by id and keeps ids sorted', () => {
    const base = {
      version: 1,
      assets: [
        { id: 'b', type: 'audio' as const, path: 'x/b.mp3', sha256: '1' },
        { id: 'a', type: 'audio' as const, path: 'x/a.mp3', sha256: '1' },
      ],
    };
    const merged = mergeManifestEntries(base, [
      { id: 'b', type: 'audio' as const, path: 'x/b2.mp3', sha256: '2' },
      { id: 'c', type: 'image' as const, path: 'x/c.jpg', sha256: '3' },
    ]);

    expect(merged.assets.map((asset) => asset.id)).toEqual(['a', 'b', 'c']);
    expect(merged.assets.find((asset) => asset.id === 'b')?.path).toBe('x/b2.mp3');
  });

  it('loads a manifest from disk', async () => {
    const assetsDir = makeAssetsDir();
    await fsp.writeFile(
      path.join(assetsDir, 'manifest.json'),
      JSON.stringify({ version: 2, assets: [] }),
    );

    expect(loadCourseAssetManifest(assetsDir).version).toBe(2);
  });
});