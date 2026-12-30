import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = join(__dirname, '../../scripts/docker-entrypoint.sh');

describe('Docker persistent asset mounts', () => {
  let root: string;
  let vector: string;
  let seed: string;
  let generated: string;
  let storage: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'lingxi-volume-'));
    vector = join(root, 'vector');
    seed = join(root, 'seed');
    generated = join(root, 'generated');
    storage = join(root, 'storage');
    [vector, seed, generated, storage].forEach((path) => mkdirSync(path));
    writeFileSync(join(seed, 'manifest.json'), '{"seed":true}');
    writeFileSync(join(seed, 'seed.svg'), '<svg/>');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('seeds an empty vector volume from the image backup', () => {
    execFileSync('sh', [script], {
      env: { ...process.env, VECTOR_DIR: vector, VECTOR_SEED_DIR: seed, GENERATED_DIR: generated, STORAGE_DIR: storage, ASSET_OWNER: `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`, LINGXI_SKIP_EXEC: '1' },
    });
    expect(readFileSync(join(vector, 'manifest.json'), 'utf8')).toContain('seed');
    expect(readFileSync(join(vector, 'seed.svg'), 'utf8')).toBe('<svg/>');
  });

  it('does not overwrite an already populated vector volume', () => {
    writeFileSync(join(vector, 'manifest.json'), '{"existing":true}');
    execFileSync('sh', [script], {
      env: { ...process.env, VECTOR_DIR: vector, VECTOR_SEED_DIR: seed, GENERATED_DIR: generated, STORAGE_DIR: storage, ASSET_OWNER: `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`, LINGXI_SKIP_EXEC: '1' },
    });
    expect(readFileSync(join(vector, 'manifest.json'), 'utf8')).toContain('existing');
    expect(() => readFileSync(join(vector, 'seed.svg'))).toThrow();
  });

  it.each(['docker-compose.instabox.yml', 'docker-compose.prod.yml'])(
    'declares all three named mounts in %s',
    (file) => {
      const compose = readFileSync(join(__dirname, '../../../../', file), 'utf8');
      expect(compose).toContain('backend-vector:/video-remotion/public/assets/vector');
      expect(compose).toContain('backend-generated:/video-remotion/public/.generated');
      expect(compose).toContain('backend-storage:/app/storage');
      expect(compose).toContain('user: root');
    },
  );
});
