import * as path from 'path';
import { loadSkillsFromDirectory } from '../../src/agent-framework/skills/markdown-skill-loader';
import { SkillRegistryService } from '../../src/agent-framework/skills/skill-registry.service';
import { SkillExecutor } from '../../src/agent-framework/skills/skill-executor';
import { courseDesignerDefinition } from '../../src/agent-framework/agents/definitions/course-designer.agent';
import { videoGeneratorDefinition } from '../../src/agent-framework/agents/definitions/video-generator.agent';

describe('Remotion skill registration', () => {
  const logger = {
    log: jest.fn(),
    warn: jest.fn(),
  } as any;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('loads and renders remotion-video-creation from the rules skill directory', async () => {
    const repoSkillsDir = path.resolve(process.cwd(), '../../skills');
    const definitions = loadSkillsFromDirectory(repoSkillsDir, logger);

    const remotionSkills = definitions.filter(
      (definition) => definition.id === 'remotion-video-creation',
    );
    expect(remotionSkills).toHaveLength(1);

    const registry = new SkillRegistryService();
    await registry.loadSkillDirectories([{ path: repoSkillsDir, origin: 'test', priority: 0 }]);
    const remotionSkill = registry.get('remotion-video-creation')!;
    expect(path.normalize(remotionSkill.definition.sourceDir || '')).toBe(
      path.normalize(path.join(repoSkillsDir, 'remotion-video-creation')),
    );
    expect(remotionSkill.definition.resources?.map((resource) => resource.path)).toEqual(
      expect.arrayContaining(['rules/assets.md', 'rules/images.md', 'rules/compositions.md']),
    );

    remotionSkill.ensureContentLoaded?.();
    const rendered = new SkillExecutor().renderSkillForPrompt(remotionSkill.definition);
    expect(rendered).toContain('<Img');
    expect(rendered).toContain('staticFile');
    expect(rendered).toContain('Importing assets in Remotion');
  });

  it('keeps course-designer pointed at the Remotion rules skill only', () => {
    expect(courseDesignerDefinition.allowedSkills).toContain('remotion-video-creation');
    expect(courseDesignerDefinition.allowedSkills).not.toContain('remotion-video-creation-agent');
  });

  it('keeps video-generator with no allowed skills (agent-TSX path removed, unified vector library)', () => {
    // 92fd63f 起 video-generator 不再挂 remotion agent 技能，素材统一走矢量库
    expect(videoGeneratorDefinition.allowedSkills).toEqual([]);
    expect(videoGeneratorDefinition.allowedSkills).not.toContain('remotion-video-creation');
    expect(videoGeneratorDefinition.allowedSkills).not.toContain('remotion-video-creation-agent');
  });
});
