import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { promises as fs, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import { RenderWhiteboardVideoTool } from '../../src/agent-framework/tools/impl/render-whiteboard-video';
import { courseDesignerDefinition } from '../../src/agent-framework/agents/definitions/course-designer.agent';
import { SkillRegistryService } from '../../src/agent-framework/skills/skill-registry.service';

jest.mock('child_process', () => ({ spawn: jest.fn() }));

const context = { ageGroup: '5-6', conversationId: 'test', extra: {} };
const annotation = {
  canvas: { width: 640, height: 360 },
  sceneDurationMs: 2000,
  elements: [
    {
      sequence: 1,
      region: { x: 10, y: 10, width: 100, height: 100 },
      reveal: { startMs: 0, durationMs: 1500 },
    },
  ],
};

describe('RenderWhiteboardVideoTool', () => {
  let root: string;
  let skillDir: string;
  let tool: RenderWhiteboardVideoTool;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    jest.clearAllMocks();
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'whiteboard-agent-'));
    skillDir = path.join(root, 'skill');
    const workDir = path.join(root, 'work');
    await fs.mkdir(path.join(skillDir, 'scripts'), { recursive: true });
    await fs.mkdir(path.join(skillDir, '.venv', 'Scripts'), { recursive: true });
    await fs.mkdir(workDir, { recursive: true });
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), '# test');
    await fs.writeFile(path.join(skillDir, 'scripts', 'render_stream_whiteboard.py'), '');
    await fs.writeFile(path.join(skillDir, '.venv', 'Scripts', 'python.exe'), '');
    await fs.writeFile(path.join(workDir, 'scene.png'), Buffer.from('image'));
    await fs.writeFile(path.join(workDir, 'scene.annotation.json'), JSON.stringify(annotation));
    process.env.SRT_WHITEBOARD_AGENT_ENABLED = 'true';
    process.env.SRT_WHITEBOARD_SKILL_DIR = skillDir;
    process.env.SRT_WHITEBOARD_WORK_DIR = workDir;
    process.env.SRT_WHITEBOARD_PYTHON = path.join(skillDir, '.venv', 'Scripts', 'python.exe');
    tool = new RenderWhiteboardVideoTool();
    (spawn as jest.Mock).mockImplementation((_python: string, args: string[]) => {
      const child = new EventEmitter() as any;
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = jest.fn();
      setImmediate(() => {
        writeFileSync(args[3], 'video');
        child.emit('close', 0);
      });
      return child;
    });
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    await fs.rm(root, { recursive: true, force: true });
  });

  const args = {
    imagePath: 'scene.png',
    annotationPath: 'scene.annotation.json',
    outputName: 'scene-01',
    confirmed: true,
  };

  it('is opt-in and requires explicit human confirmation', async () => {
    delete process.env.SRT_WHITEBOARD_AGENT_ENABLED;
    expect((await tool.execute(args, context)).success).toBe(false);
    process.env.SRT_WHITEBOARD_AGENT_ENABLED = 'true';
    expect((await tool.execute({ ...args, confirmed: false }, context)).error).toContain(
      '明确确认',
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it('rejects traversal and invalid output names before spawning Python', async () => {
    expect((await tool.execute({ ...args, imagePath: '../outside.png' }, context)).success).toBe(
      false,
    );
    expect((await tool.execute({ ...args, outputName: '../outside' }, context)).success).toBe(
      false,
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it('validates annotation geometry and sequence', async () => {
    await fs.writeFile(
      path.join(process.env.SRT_WHITEBOARD_WORK_DIR!, 'scene.annotation.json'),
      JSON.stringify({ ...annotation, elements: [{ ...annotation.elements[0], sequence: 2 }] }),
    );
    expect((await tool.execute(args, context)).error).toContain('sequence');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('renders confirmed assets without a shell and forwards the threshold', async () => {
    const result = await tool.execute({ ...args, matchBgThreshold: 96, bareTip: true }, context);
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      videoPath: expect.stringMatching(/renders[\\/]scene-01\.mp4$/),
      fileSize: 5,
      matchBgThreshold: 96,
    });
    expect(spawn).toHaveBeenCalledWith(
      expect.stringMatching(/python\.exe$/),
      expect.arrayContaining(['--match-bg-threshold', '96', '--bare-tip']),
      expect.objectContaining({ shell: false }),
    );
  });

  it('registers the moved skill through SKILLS_DIR and allows it for course-designer', async () => {
    process.env.SKILLS_DIR = '../../skills';
    const registry = new SkillRegistryService();
    await registry.onModuleInit();
    const skill = registry.get('srt-whiteboard-animation');
    expect(skill?.definition).toMatchObject({
      triggers: expect.arrayContaining(['白板动画']),
      requiredTools: ['renderWhiteboardVideo'],
      ageGroups: ['3-4', '5-6'],
    });
    expect(skill?.definition.sourceDir).toBe(
      path.resolve(process.cwd(), '../../skills/srt-whiteboard-animation'),
    );
    expect(courseDesignerDefinition.allowedTools).toContain('renderWhiteboardVideo');
    expect(courseDesignerDefinition.allowedSkills).toContain('srt-whiteboard-animation');
  });
});
