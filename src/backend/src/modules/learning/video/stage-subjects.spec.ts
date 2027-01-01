import {
  splitStageSubjects,
  stageSubjectLayout,
  STAGE_CANVAS,
  STAGE_SUBJECT_MIN_HEIGHT_RATIO,
} from './stage-subjects';
import { VideoGenerationAgentService } from '../video-generation-agent.service';
import * as fs from 'fs';
import * as path from 'path';

describe('stage subjects（命名主体不许降级成右下角小图标）', () => {
  it('主体图形高度至少占画面高度 28%，且摆在主舞台两侧', () => {
    const layout = stageSubjectLayout(2);
    expect(layout).toHaveLength(2);
    for (const placement of layout) {
      expect(placement.heightPx).toBeGreaterThanOrEqual(
        STAGE_SUBJECT_MIN_HEIGHT_RATIO * STAGE_CANVAS.height,
      );
      expect(placement.top).toBeGreaterThan(0);
      expect(placement.top + placement.heightPx).toBeLessThan(STAGE_CANVAS.height);
    }
    expect(layout[0].position).toBe('right');
    expect(layout[1].position).toBe('left');
  });

  it('可画主体上台、画不出来的人名留名条、已上台/配角不重复', () => {
    const split = splitStageSubjects({
      cast: [
        { id: 'starfish', label: '海星' },
        { id: 'shell', label: '贝壳' },
        { label: '老师' },
        { id: 'boy', label: '小海' },
        { id: 'bear', label: '小熊' },
      ],
      drawnIds: ['boy'],
      guestIds: ['bear'],
      depictable: (member) => ['starfish', 'shell'].includes(member.id || ''),
    });
    expect(split.subjects.map((s) => s.label)).toEqual(['海星', '贝壳']);
    expect(split.bystanders.map((s) => s.label)).toEqual(['老师']);
  });

  it('装配：讲海星的幕，海星进 stageSubjects 并解析素材，不进 bystanders', async () => {
    const stubVisual = {
      resolveSceneVisualAssets: async () => ({
        mainCharacter: undefined,
        background: undefined,
        overlays: [],
        sourceProvider: 'svgFallback',
        qualityScore: 35,
      }),
      resolveGraphIcons: async () => ({}),
      resolveFigureIcons: async () => ({}),
      resolveActorAsset: async (actor: any) => ({
        staticPath: `assets/vector/animals/${actor.id || 'x'}.svg`,
        provider: 'vector',
        qualityScore: 80,
      }),
      loadPropSvg: async () => null,
      loadBuiltinPropSvg: async () => null,
      resolveSceneEnvironment: async () => ({ background: undefined, overlays: [] }),
    } as any;
    const service = new VideoGenerationAgentService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      stubVisual,
    );
    const storyboard = {
      topic: '海星',
      title: '认识海星',
      domain: 'science',
      scenes: [
        {
          title: '海边的小海星',
          narration: '小海在海边发现了一只粉色的海星，它静静地贴在沙滩上。',
          visualDescription:
            'a boy named Xiaohai stands on a sandy beach, pointing at a pink starfish on the sand',
          onScreenText: '发现海星',
          durationSec: 8,
          setting: { timeOfDay: 'day', venue: 'riverside' },
          performance: {
            actors: [{ id: 'boy', label: '小海', role: 'speaker' }],
            actions: [{ verb: 'point', propId: '海星' }],
          },
        },
      ],
    } as any;
    const scenes = await service.buildDynamicSceneProps(storyboard, {
      topic: '海星',
      ageGroup: '5-6',
      domain: 'science',
    });
    const interaction = scenes[0].interaction as any;
    expect(interaction.stageSubjects?.map((s: any) => s.label)).toContain('海星');
    const starfish = interaction.stageSubjects.find((s: any) => s.label === '海星');
    expect(starfish.heightPx).toBeGreaterThanOrEqual(
      STAGE_SUBJECT_MIN_HEIGHT_RATIO * STAGE_CANVAS.height,
    );
    expect(starfish.assetSrc).toContain('starfish');
    expect(interaction.bystanders?.map((s: any) => s.label) || []).not.toContain('海星');
    // 海边沙滩的环境判定：habitat 必须是 sea，不能落回森林/草地
    expect((scenes[0] as any).habitat).toBe('sea');
  });
  it('生成模板不引用后端类型名（否则 dynamic 引擎 TS 检查失败整条降级）', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '..', 'video-generation-agent.service.ts'),
      'utf8',
    );
    // StageSubjectPlacement 只存在于后端 stage-subjects.ts；模板字符串里
    // 出现它会让 GeneratedLesson.tsx 编译失败（task13 实测）。
    expect(source).not.toContain('StageSubjectPlacement');
    expect(source).toContain('stageSubjects');
  });
});
