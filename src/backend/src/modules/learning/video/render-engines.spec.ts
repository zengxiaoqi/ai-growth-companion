import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { VIDEO_RENDER_ENGINES } from '../../../database/entities/video-generation-task.entity';
import { CreateVideoTaskDto, QuickVideoGenerateDto } from '../learning.dto';
import {
  BLENDER_ENGINE,
  RENDER_ENGINE_VALUES,
  baseEngineOrderFor,
  defaultRenderEngines,
  isBlenderEngine,
  normalizeRenderEngineValue,
} from './render-engines';
import {
  engineBudgetEstimate,
  blenderJobEstimateMs,
  FINAL_OUTPUT_RESERVE_MS,
  VideoStageError,
} from '../video-reliability';
import { EnqueueTeachingVideoTool } from '../../../agent-framework/tools/impl/enqueue-teaching-video';

const savedAgentRemotion = process.env.VIDEO_AGENT_REMOTION;

afterEach(() => {
  if (savedAgentRemotion === undefined) delete process.env.VIDEO_AGENT_REMOTION;
  else process.env.VIDEO_AGENT_REMOTION = savedAgentRemotion;
});

describe('render engine sync points', () => {
  it('keeps the entity union, shared helper and DTO whitelist on one value set', async () => {
    expect(VIDEO_RENDER_ENGINES).toContain('blender-3d');
    expect(RENDER_ENGINE_VALUES).toEqual(VIDEO_RENDER_ENGINES);
    expect(BLENDER_ENGINE).toBe('blender-3d');

    const valid = await validate(plainToInstance(CreateVideoTaskDto, { engine: 'blender-3d' }));
    expect(valid).toHaveLength(0);

    const invalid = await validate(plainToInstance(CreateVideoTaskDto, { engine: 'not-an-engine' }));
    expect(invalid.map((error) => error.property)).toEqual(['engine']);

    const quick = await validate(
      plainToInstance(QuickVideoGenerateDto, {
        topic: '海洋动物',
        ageGroup: '4-5',
        renderEngine: 'blender-3d',
      }),
    );
    expect(quick).toHaveLength(0);

    const badQuick = await validate(
      plainToInstance(QuickVideoGenerateDto, {
        topic: '海洋动物',
        ageGroup: '4-5',
        renderEngine: 'not-an-engine',
      }),
    );
    expect(badQuick.map((error) => error.property)).toEqual(['renderEngine']);
  });

  it('normalizes engine values consistently', () => {
    expect(normalizeRenderEngineValue(' BLENDER-3D ')).toBe('blender-3d');
    expect(normalizeRenderEngineValue('Remotion')).toBe('remotion');
    expect(normalizeRenderEngineValue('unknown')).toBe('auto');
    expect(normalizeRenderEngineValue(null)).toBe('auto');
    expect(normalizeRenderEngineValue(undefined)).toBe('auto');
    expect(isBlenderEngine('Blender-3D')).toBe(true);
    expect(isBlenderEngine('auto')).toBe(false);
  });

  it('never selects blender-3d automatically', () => {
    delete process.env.VIDEO_AGENT_REMOTION;
    expect(defaultRenderEngines()).toEqual(['dynamic-remotion', 'remotion']);
    expect(baseEngineOrderFor('auto')).toEqual(['dynamic-remotion', 'remotion']);
    expect(baseEngineOrderFor('auto')).not.toContain('blender-3d');

    process.env.VIDEO_AGENT_REMOTION = 'on';
    expect(defaultRenderEngines()).toEqual(['agent-remotion', 'dynamic-remotion', 'remotion']);
  });

  it('gives explicit engines their documented attempt chains', () => {
    expect(baseEngineOrderFor('hyperframes')).toEqual(['hyperframes']);
    expect(baseEngineOrderFor('remotion')).toEqual(['dynamic-remotion', 'remotion']);
    expect(baseEngineOrderFor('dynamic-remotion')).toEqual(['dynamic-remotion']);
    expect(baseEngineOrderFor('dsh')).toEqual(['dsh', 'dynamic-remotion', 'remotion', 'hyperframes']);
    expect(baseEngineOrderFor('agent-remotion')).toEqual([
      'agent-remotion',
      'dynamic-remotion',
      'remotion',
      'hyperframes',
    ]);
    expect(baseEngineOrderFor('blender-3d')).toEqual(['blender-3d']);
  });

  it('exposes blender-3d in the agent tool schema and validates its input', () => {
    const tool = new EnqueueTeachingVideoTool({} as any);
    const enumValues = (tool.metadata.inputSchema as any).properties.engine.enum;
    expect(enumValues).toContain('blender-3d');
    expect((tool as any).normalizeEngine(' Blender-3D ')).toBe('blender-3d');
    expect((tool as any).normalizeEngine('not-an-engine')).toBeNull();
  });

  it('keeps the failure code union and budget estimates explicit', () => {
    const codes = [
      new VideoStageError('blender_unavailable', 'worker down'),
      new VideoStageError('blender_render_failed', 'render failed'),
      new VideoStageError('blender_budget_exhausted', 'budget exhausted', false),
    ];
    expect(codes.map((error) => error.code)).toEqual([
      'blender_unavailable',
      'blender_render_failed',
      'blender_budget_exhausted',
    ]);
    expect(codes[2].retryable).toBe(false);
    expect(FINAL_OUTPUT_RESERVE_MS).toBe(9 * 60 * 1000);

    expect(engineBudgetEstimate('blender-3d')).toBe(15 * 60 * 1000);
    expect(engineBudgetEstimate('unknown-engine')).toBe(5 * 60 * 1000);
    expect(blenderJobEstimateMs(90, 16, 1280)).toBe(1_152_000);
    expect(blenderJobEstimateMs(90, 16, 1920)).toBe(2_592_000);
    expect(blenderJobEstimateMs(1, 1, 1280)).toBe(19_201);
  });
});
