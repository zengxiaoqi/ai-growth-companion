import { BlenderEligibilityPlanner } from './blender-eligibility';

function scene(overrides: Record<string, any> = {}) {
  return {
    id: 'scene-1',
    title: '小熊滑滑梯',
    narration: '小熊从滑梯上滑下来。',
    durationSec: 4,
    ...overrides,
  };
}

function withAction(action3d: Record<string, any>, overrides: Record<string, any> = {}) {
  return scene({
    interaction: { action3d, actorId: action3d.actorId, propId: action3d.propId },
    ...overrides,
  });
}

/** 当前提示词教的声明面：动作写在 performance.actions[] 上 */
function withPerformanceAction(action3d: Record<string, any>, overrides: Record<string, any> = {}) {
  return scene({
    performance: {
      actors: [{ id: action3d.actorId, label: '主角', role: 'helper' }],
      actions: [{ verb: action3d.motion, action3d }],
    },
    ...overrides,
  });
}

describe('BlenderEligibilityPlanner', () => {
  const planner = new BlenderEligibilityPlanner();

  it('keeps storyboards without scenes entirely in Remotion', () => {
    const plan = planner.plan(null);
    expect(plan.decisions).toEqual([]);
    expect(plan.blenderScenes).toEqual([]);
    expect(plan.errors).toEqual([]);
    expect(plan.hasBlenderScenes).toBe(false);
  });

  it('keeps scenes without action3d in Remotion with a traceable reason', () => {
    const plan = planner.plan({ scenes: [scene(), scene({ id: 'scene-2' })] });
    expect(plan.decisions).toEqual([
      { source: 'remotion', sceneId: 'scene-1', sceneIndex: 0, reason: 'no-action3d' },
      { source: 'remotion', sceneId: 'scene-2', sceneIndex: 1, reason: 'no-action3d' },
    ]);
    expect(plan.hasBlenderScenes).toBe(false);
  });

  it('maps bear slide scenes to the installed bear-slide template', () => {
    const plan = planner.plan({
      scenes: [
        scene({ id: 'intro' }),
        withAction({ motion: 'slide', actorId: 'bear', propId: 'slide' }, { id: 'slide-scene' }),
      ],
    });

    expect(plan.errors).toEqual([]);
    expect(plan.remotionScenes.map((item) => item.sceneId)).toEqual(['intro']);
    expect(plan.blenderScenes).toHaveLength(1);
    expect(plan.blenderScenes[0]).toMatchObject({
      source: 'blender',
      sceneId: 'slide-scene',
      sceneIndex: 1,
      templateId: 'bear-slide',
      durationFrames: 120,
      title: '小熊滑滑梯',
      narration: '小熊从滑梯上滑下来。',
      reason: 'action3d:slide:bear-slide',
    });
    expect(plan.blenderScenes[0].action).toMatchObject({
      motion: 'slide',
      actorId: 'bear',
      propId: 'slide',
    });
    expect(plan.decisions).toHaveLength(2);
  });

  it('maps bear dribble scenes to bear-dribble and derives frames from seconds', () => {
    const plan = planner.plan({
      scenes: [withAction({ motion: 'dribble', actorId: 'bear', propId: 'ball' }, { durationSec: 3 })],
    });

    expect(plan.errors).toEqual([]);
    expect(plan.blenderScenes[0]).toMatchObject({
      templateId: 'bear-dribble',
      durationFrames: 90,
      reason: 'action3d:dribble:bear-dribble',
    });
  });

  it('maps plant growth scenes to the plant-growth template', () => {
    const plan = planner.plan({
      scenes: [
        withAction(
          { motion: 'grow', actorId: 'plant', propId: 'pot' },
          { id: 'plant-scene', title: '种子发芽', narration: '种子慢慢发芽长大。', durationSec: 4 },
        ),
      ],
    });

    expect(plan.errors).toEqual([]);
    expect(plan.blenderScenes).toHaveLength(1);
    expect(plan.blenderScenes[0]).toMatchObject({
      sceneId: 'plant-scene',
      templateId: 'plant-growth',
      durationFrames: 120,
      reason: 'action3d:grow:plant-growth',
    });
    expect(plan.blenderScenes[0].action).toMatchObject({
      motion: 'grow',
      actorId: 'plant',
      propId: 'pot',
    });
  });

  it('rejects grow motion when the actor is not the plant rig', () => {
    const plan = planner.plan({
      scenes: [withAction({ motion: 'grow', actorId: 'bear', propId: 'pot' })],
    });

    expect(plan.hasBlenderScenes).toBe(false);
    expect(plan.errors[0]).toContain('no Blender template for actor "bear" motion "grow"');
  });

  it('maps magnet scenes to the magnet-attract template', () => {
    const plan = planner.plan({
      scenes: [
        withAction(
          {
            motion: 'attract',
            actorId: 'magnet',
            propId: 'magnet',
          },
          { id: 'magnet-scene', title: '磁铁吸铁', narration: '磁铁把铁做的东西吸了过来。', durationSec: 4 },
        ),
      ],
    });

    expect(plan.errors).toEqual([]);
    expect(plan.blenderScenes[0]).toMatchObject({
      sceneId: 'magnet-scene',
      templateId: 'magnet-attract',
      durationFrames: 120,
      reason: 'action3d:attract:magnet-attract',
    });
    expect(plan.blenderScenes[0].action).toMatchObject({
      motion: 'attract',
      actorId: 'magnet',
      propId: 'magnet',
    });
  });

  it('ignores numbers a declaration carries: geometry and params come from the registry', () => {
    const plan = planner.plan({
      scenes: [
        withAction({
          motion: 'slide',
          actorId: 'bear',
          propId: 'slide',
          start: [-99, 99, 99],
          end: [0, 0, 0],
          bounce: { periodFrames: 99, height: 9 },
          attract: { objects: 9, distance: 9, staggerFrames: 99 },
        }),
      ],
    });

    expect(plan.errors).toEqual([]);
    const action = plan.blenderScenes[0].action;
    expect(action.start).toEqual([0.66, 2.6, 0]);
    expect(action.end).toEqual([4.26, 0.3, 0]);
    expect(action).not.toHaveProperty('bounce');
    expect(action).not.toHaveProperty('attract');
  });

  it('rejects attract motion when the actor is not the magnet rig', () => {
    const plan = planner.plan({
      scenes: [withAction({ motion: 'attract', actorId: 'bear', propId: 'magnet' })],
    });

    expect(plan.hasBlenderScenes).toBe(false);
    expect(plan.errors[0]).toContain('no Blender template for actor "bear" motion "attract"');
  });

  it('clamps scene duration frames to the worker window', () => {
    const short = planner.plan({
      scenes: [withAction({ motion: 'slide', actorId: 'bear' }, { durationSec: 0.1 })],
    });
    expect(short.blenderScenes[0].durationFrames).toBe(24);

    const long = planner.plan({
      scenes: [withAction({ motion: 'slide', actorId: 'bear' }, { durationSec: 30 })],
    });
    expect(long.blenderScenes[0].durationFrames).toBe(240);
  });

  it('fails preflight for actors without an installed Blender template', () => {
    const plan = planner.plan({
      scenes: [withAction({ motion: 'slide', actorId: 'rabbit', propId: 'slide' })],
    });

    expect(plan.hasBlenderScenes).toBe(false);
    expect(plan.errors).toEqual([
      'scene 1: no Blender template for actor "rabbit" motion "slide"',
    ]);
  });

  it('fails preflight for unsupported motions and mismatched props', () => {
    const unsupported = planner.plan({
      scenes: [withAction({ motion: 'jump', actorId: 'bear' })],
    });
    expect(unsupported.errors[0]).toContain('is not supported by the registry');

    const mismatched = planner.plan({
      scenes: [withAction({ motion: 'slide', actorId: 'bear', propId: 'ball' })],
    });
    expect(mismatched.errors[0]).toContain('is not supported by the registry');
  });

  it('enforces BLENDER_MAX_SCENES and reports the configured ceiling', () => {
    const plan = planner.plan(
      {
        scenes: [
          withAction({ motion: 'slide', actorId: 'bear' }, { id: 's1' }),
          withAction({ motion: 'dribble', actorId: 'bear' }, { id: 's2' }),
        ],
      },
      { maxBlenderScenes: 1 },
    );

    expect(plan.hasBlenderScenes).toBe(true);
    expect(plan.blenderScenes).toHaveLength(2);
    expect(plan.errors).toEqual([
      'storyboard requires 2 Blender scenes, above BLENDER_MAX_SCENES=1',
    ]);
  });

  it('maps action3d declared on a performance action to the installed template', () => {
    const plan = planner.plan({
      scenes: [
        withPerformanceAction(
          {
            motion: 'attract',
            actorId: 'magnet',
            propId: 'magnet',
          },
          { id: 'magnet-scene', title: '磁铁吸铁', narration: '磁铁把铁做的东西吸了过来。' },
        ),
      ],
    });

    expect(plan.errors).toEqual([]);
    expect(plan.blenderScenes[0]).toMatchObject({
      sceneId: 'magnet-scene',
      templateId: 'magnet-attract',
      reason: 'action3d:attract:magnet-attract',
    });
    expect(plan.blenderScenes[0].action).toMatchObject({
      motion: 'attract',
      actorId: 'magnet',
    });
  });

  it('prefers the performance declaration when both declaration surfaces are filled', () => {
    const plan = planner.plan({
      scenes: [
        scene({
          id: 'both',
          interaction: { verb: 'slide', action3d: { motion: 'slide', actorId: 'bear' } },
          performance: {
            actors: [{ id: 'magnet', label: '磁铁', role: 'helper' }],
            actions: [{ verb: 'attract', action3d: { motion: 'attract', actorId: 'magnet' } }],
          },
        }),
      ],
    });

    expect(plan.errors).toEqual([]);
    expect(plan.blenderScenes.map((item) => item.templateId)).toEqual(['magnet-attract']);
  });

  it('still fails preflight when a performance declaration cannot be resolved', () => {
    const plan = planner.plan({
      scenes: [withPerformanceAction({ motion: 'jump', actorId: 'bear' }, { id: 'bad' })],
    });

    expect(plan.hasBlenderScenes).toBe(false);
    expect(plan.errors[0]).toContain('is not supported by the registry');
  });

  it('keeps unsupported scenes out of both decisions when action3d is invalid', () => {
    const plan = planner.plan({
      scenes: [
        scene({ id: 'plain' }),
        withAction({ motion: 'jump', actorId: 'bear' }, { id: 'bad' }),
      ],
    });

    expect(plan.decisions.map((item) => item.sceneId)).toEqual(['plain']);
    expect(plan.errors).toHaveLength(1);
  });
});
