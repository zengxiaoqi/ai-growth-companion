import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  discoverSkillDirectories,
  loadSkillsFromDirectory,
} from '../../src/agent-framework/skills/markdown-skill-loader';
import { SkillRegistryService } from '../../src/agent-framework/skills/skill-registry.service';
import { LoadSkillTool } from '../../src/agent-framework/tools/impl/load-skill';
import { ReadSkillResourceTool } from '../../src/agent-framework/tools/impl/read-skill-resource';
import { CourseGenerationAgentService } from '../../src/modules/learning/course-generation-agent.service';
import { SkillExecutor } from '../../src/agent-framework/skills/skill-executor';
import type { SkillDiagnostic } from '../../src/agent-framework/core';

const logger = { log: jest.fn(), warn: jest.fn() } as any;
const toolContext = (allowedSkillIds?: string[]) => ({
  ageGroup: '5-6',
  conversationId: 'skill-spec-test',
  extra: allowedSkillIds ? { allowedSkillIds } : {},
});

describe('Agent Skills specification compatibility', () => {
  let root: string;
  let skillsDir: string;

  beforeEach(() => {
    jest.clearAllMocks();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'lingxi-skills-'));
    skillsDir = path.join(root, 'skills');
    fs.mkdirSync(skillsDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const writeSkill = (
    name: string,
    frontmatter: string,
    body = '# Instructions',
    baseDir = skillsDir,
  ) => {
    const dir = path.join(baseDir, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\n${frontmatter}\n---\n\n${body}\n`);
    return dir;
  };

  const loadRegistry = async (dir = skillsDir) => {
    const registry = new SkillRegistryService();
    await registry.loadSkillDirectories([{ path: dir, origin: 'test', priority: 0 }]);
    return registry;
  };

  it('loads a minimal standard skill and defers its body', () => {
    writeSkill('minimal-skill', 'name: minimal-skill\ndescription: Minimal portable skill.');
    const diagnostics: SkillDiagnostic[] = [];
    const [definition] = loadSkillsFromDirectory(skillsDir, logger, diagnostics);

    expect(definition).toMatchObject({
      id: 'minimal-skill',
      name: 'minimal-skill',
      description: 'Minimal portable skill.',
      triggers: [],
      variables: [],
    });
    expect(definition.body).toBeUndefined();
    expect(diagnostics).toEqual([]);
  });

  it('parses Lingxi extensions and indexes standard resource directories', () => {
    const dir = writeSkill(
      'lesson-video',
      [
        'name: lesson-video',
        'description: Generate a lesson video when asked to create one.',
        'allowed-tools: readFile',
        'metadata:',
        '  lingxi:',
        '    triggers: [课程视频]',
        '    variables:',
        '      - { name: ageGroup, type: string, required: true }',
        '    requiredTools: [loadSkill]',
        '    ageGroups: ["3-4", "5-6"]',
      ].join('\n'),
    );
    for (const resource of [
      'references/workflow.md',
      'scripts/render.py',
      'assets/icon.png',
      'rules/legacy.md',
      'notes.txt',
    ]) {
      const target = path.join(dir, resource);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, resource);
    }

    const [definition] = loadSkillsFromDirectory(skillsDir, logger);
    expect(definition).toMatchObject({
      triggers: ['课程视频'],
      requiredTools: ['loadSkill'],
      allowedTools: ['readFile'],
      ageGroups: ['3-4', '5-6'],
      variables: [{ name: 'ageGroup', required: true }],
    });
    expect(definition.resources?.map((resource) => resource.path)).toEqual([
      'assets/icon.png',
      'notes.txt',
      'references/workflow.md',
      'rules/legacy.md',
      'scripts/render.py',
    ]);
    expect(definition.resources?.map((resource) => resource.kind)).toEqual([
      'asset',
      'document',
      'reference',
      'rule',
      'script',
    ]);
  });

  it('rejects missing descriptions and standard name-directory mismatches', () => {
    writeSkill('missing-description', 'name: missing-description');
    writeSkill('wrong-directory', 'name: another-name\ndescription: Mismatched name.');
    const diagnostics: SkillDiagnostic[] = [];

    expect(loadSkillsFromDirectory(skillsDir, logger, diagnostics)).toEqual([]);
    expect(diagnostics).toEqual([
      expect.objectContaining({ level: 'error', message: expect.stringContaining('description') }),
      expect.objectContaining({
        level: 'error',
        message: expect.stringContaining('does not match'),
      }),
    ]);
  });

  it('adapts legacy display names and top-level Lingxi fields with diagnostics', () => {
    writeSkill(
      'legacy-skill',
      'id: legacy-skill\nname: 旧版技能\ndescription: 旧版技能描述\ntriggers: [旧版]',
    );
    const diagnostics: SkillDiagnostic[] = [];
    const [definition] = loadSkillsFromDirectory(skillsDir, logger, diagnostics);

    expect(definition).toMatchObject({
      id: 'legacy-skill',
      name: '旧版技能',
      title: '旧版技能',
      triggers: ['旧版'],
    });
    expect(diagnostics).toEqual([
      expect.objectContaining({ level: 'warning', message: expect.stringContaining('Legacy') }),
      expect.objectContaining({ level: 'warning', message: expect.stringContaining('deprecated') }),
    ]);
  });

  it('discovers standard project, user and configured roots in precedence order', () => {
    const cwd = path.join(root, 'project', 'src', 'backend');
    const homeDir = path.join(root, 'home');
    const configuredA = path.join(root, 'configured-a');
    const configuredB = path.join(root, 'configured-b');
    fs.mkdirSync(cwd, { recursive: true });
    const sources = discoverSkillDirectories({
      cwd,
      homeDir,
      env: { SKILLS_DIR: `${configuredA}${path.delimiter}${configuredB}` },
      builtInDir: path.join(root, 'builtin'),
    });

    expect(sources.map((source) => source.origin)).toEqual([
      'builtin',
      'project-agents',
      'project-qoder',
      'project-agents',
      'project-qoder',
      'user-agents',
      'user-qoder',
      'legacy-project',
      'legacy-project',
      'configured',
      'configured',
    ]);
    expect(sources.slice(-2).map((source) => source.path)).toEqual([configuredA, configuredB]);
  });

  it('lets later sources override duplicate skills and records both origins', async () => {
    const first = path.join(root, 'first');
    const second = path.join(root, 'second');
    writeSkill('shared-skill', 'name: shared-skill\ndescription: First version.', 'first', first);
    writeSkill(
      'shared-skill',
      'name: shared-skill\ndescription: Second version.',
      'second',
      second,
    );
    const registry = new SkillRegistryService();
    await registry.loadSkillDirectories([
      { path: first, origin: 'first', priority: 0 },
      { path: second, origin: 'second', priority: 1 },
    ]);

    expect(registry.get('shared-skill')?.definition.source?.origin).toBe('second');
    expect(registry.getDiagnostics()).toEqual([
      expect.objectContaining({
        level: 'warning',
        message: expect.stringContaining('from first to second'),
      }),
    ]);
  });

  it('loads a SKILLS_DIR that points directly at one skill', async () => {
    const dir = writeSkill('direct-skill', 'name: direct-skill\ndescription: Direct skill.');
    const registry = await loadRegistry(dir);
    expect(registry.get('direct-skill')?.definition.sourceDir).toBe(dir);
  });

  it('reads paginated text resources and rejects traversal, directories and binary files', async () => {
    const dir = writeSkill('resource-skill', 'name: resource-skill\ndescription: Resource skill.');
    fs.mkdirSync(path.join(dir, 'references'));
    fs.writeFileSync(path.join(dir, 'references', 'long.md'), 'abcdefghij');
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'assets', 'image.png'), Buffer.from([0, 1, 2, 3]));
    const registry = await loadRegistry();
    const skill = registry.get('resource-skill')!;

    expect(skill.readResource!('references/long.md', { offset: 2, limit: 4 })).toMatchObject({
      content: 'cdef',
      offset: 2,
      nextOffset: 6,
      truncated: true,
      totalChars: 10,
    });
    expect(skill.readResource!('references/long.md', { offset: 6, limit: 4 }).content).toBe('ghij');
    expect(() => skill.readResource!('../outside.md')).toThrow('traversal');
    expect(() => skill.readResource!('/etc/passwd')).toThrow('relative');
    expect(() => skill.readResource!('references')).toThrow('not indexed');
    expect(() => skill.readResource!('assets/image.png')).toThrow('Binary');
  });

  it('rejects resources larger than 256 KiB', async () => {
    const dir = writeSkill('large-skill', 'name: large-skill\ndescription: Large resource.');
    fs.writeFileSync(path.join(dir, 'large.txt'), Buffer.alloc(256 * 1024 + 1, 65));
    const registry = await loadRegistry();
    expect(() => registry.get('large-skill')!.readResource!('large.txt')).toThrow(
      'Resource too large',
    );
  });

  it('selects skills by intent within wildcard and age-group scope', async () => {
    writeSkill(
      'course-pack-flow',
      'name: course-pack-flow\ndescription: 完整课程包生成工作流\nmetadata:\n  lingxi:\n    triggers: [课程包]\n    ageGroups: ["5-6"]',
    );
    writeSkill('story-generation', 'name: story-generation\ndescription: 教育故事');
    const registry = await loadRegistry();

    expect(
      registry.findByIntent('请生成课程包', ['*'], '5-6').map((skill) => skill.definition.id),
    ).toEqual(['course-pack-flow']);
    expect(registry.findByIntent('请生成课程包', ['*'], '3-4')).toEqual([]);
    expect(registry.findByIntent('', ['*'])).toEqual([]);
    expect(registry.findByIntent('天气不错', ['*'])).toEqual([]);
    expect(registry.findByIntent('课程包', [])).toEqual([]);
  });

  it('enforces server-owned skill scope in loading and resource tools', async () => {
    const dir = writeSkill('private-skill', 'name: private-skill\ndescription: Private skill.');
    fs.mkdirSync(path.join(dir, 'references'));
    fs.writeFileSync(path.join(dir, 'references', 'workflow.md'), 'workflow');
    const registry = await loadRegistry();
    const loadTool = new LoadSkillTool(registry);
    const resourceTool = new ReadSkillResourceTool(registry);

    const deniedLoad = await loadTool.execute(
      { skillId: 'private-skill' },
      toolContext(['other-skill']),
    );
    const deniedRead = await resourceTool.execute(
      { skillId: 'private-skill', path: 'references/workflow.md' },
      toolContext([]),
    );
    expect(deniedLoad.error).toContain('not allowed');
    expect(deniedRead.error).toContain('not allowed');
    expect((await loadTool.execute({ skillId: 'private-skill' }, toolContext())).error).toContain(
      'not allowed',
    );

    const allowedRead = await resourceTool.execute(
      { skillId: 'private-skill', path: 'references/workflow.md' },
      toolContext(['private-skill']),
    );
    expect(allowedRead.success).toBe(true);
    expect(allowedRead.data).toMatchObject({ content: 'workflow', path: 'references/workflow.md' });
  });

  it('returns the resource index when loading a skill', async () => {
    const dir = writeSkill('indexed-skill', 'name: indexed-skill\ndescription: Indexed skill.');
    fs.mkdirSync(path.join(dir, 'references'));
    fs.writeFileSync(path.join(dir, 'references', 'workflow.md'), 'workflow');
    const registry = await loadRegistry();
    const result = await new LoadSkillTool(registry).execute(
      { skillId: 'indexed-skill' },
      toolContext(['indexed-skill']),
    );

    expect(result.success).toBe(true);
    expect(result.data).toContain('references/workflow.md');
    expect(result.data).toContain('readSkillResource');
  });

  it('loads migrated built-in skills and renders course guidance after loading content', async () => {
    const builtInDir = path.resolve(process.cwd(), 'src/agent-framework/skills/definitions');
    const registry = await loadRegistry(builtInDir);
    expect(registry.get('quiz-generation')?.definition.variables).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'topic', required: true })]),
    );
    expect(registry.get('course-pack-flow')?.definition.chainTo).toBe('activity-validation');

    const service = new CourseGenerationAgentService(
      null as any,
      null as any,
      registry,
      new SkillExecutor(),
    );
    const prompt = (service as any).buildSystemPrompt(
      { ageGroup: '5-6', conversationId: 'course-test', messages: [], depth: 0 },
      '生成课程包',
    );
    expect(prompt).toContain('为{{ageGroup}}岁的孩子生成关于{{topic}}的完整课程包');
    expect(prompt).not.toContain('Best practices for Remotion');
  });
});
