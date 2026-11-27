import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveCourseAssetsDir } from '../../src/common/course-assets';

describe('resolveCourseAssetsDir', () => {
  const makeRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lingxi-assets-'));

  it('prefers CONTENT_DIR/assets when the manifest exists', () => {
    const root = makeRoot();
    const assetsDir = path.join(root, 'content', 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'manifest.json'), '{}');

    const resolved = resolveCourseAssetsDir({
      env: { CONTENT_DIR: path.join(root, 'content') } as NodeJS.ProcessEnv,
      cwd: path.join(root, 'backend'),
      moduleDir: path.join(root, 'backend', 'src', 'common'),
    });

    expect(resolved).toBe(assetsDir);
  });

  it('falls back to the module-relative content/assets folder', () => {
    const root = makeRoot();
    const assetsDir = path.join(root, 'content', 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'manifest.json'), '{}');
    const moduleDir = path.join(root, 'backend', 'src', 'common');
    fs.mkdirSync(moduleDir, { recursive: true });

    const resolved = resolveCourseAssetsDir({
      env: {} as NodeJS.ProcessEnv,
      cwd: path.join(root, 'backend'),
      moduleDir,
    });

    expect(resolved).toBe(assetsDir);
  });

  it('returns null when no manifest is present', () => {
    const root = makeRoot();
    const resolved = resolveCourseAssetsDir({
      env: {} as NodeJS.ProcessEnv,
      cwd: path.join(root, 'backend'),
      moduleDir: path.join(root, 'backend', 'src', 'common'),
    });

    expect(resolved).toBeNull();
  });
});