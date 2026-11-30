import {
  MAX_CONTRACT_SAMPLES,
  contractKeyframeSamples,
} from '../../src/modules/learning/video/contract-keyframes';
import { buildSceneTimeline } from '../../src/modules/learning/visual-qa.service';

describe('contractKeyframeSamples', () => {
  it('samples half a second after a state switch', () => {
    const samples = contractKeyframeSamples(
      { props: [{ state: { kind: 'split', pieces: 3, from: 60 } }] },
      10,
    );
    expect(samples).toEqual([6.5]);
  });

  it('samples the last track cell from action.track params', () => {
    const samples = contractKeyframeSamples(
      { template: 'action.track', templateParams: { cells: ['一', '二', '三'] } },
      10,
    );
    expect(samples).toEqual([8]);
  });

  it('samples the final part badge and a fully entered carrier', () => {
    expect(contractKeyframeSamples({ props: [{ parts: 5 }] }, 10)).toEqual([7.5]);
    expect(contractKeyframeSamples({ props: [{ place: 'in', anchor: '盒子' }] }, 10)).toEqual([5.5]);
  });

  it('keeps at most three samples in priority order', () => {
    const samples = contractKeyframeSamples(
      {
        props: [{ state: { kind: 'split', pieces: 2, from: 20 }, parts: 4 }, { place: 'on', anchor: '桌子' }],
        template: 'action.track',
        templateParams: { cells: ['a', 'b'] },
      },
      10,
    );
    expect(samples).toHaveLength(MAX_CONTRACT_SAMPLES);
    expect(samples).toEqual([2.5, 7.5, 8]);
  });

  it('drops samples that collide or fall outside the scene', () => {
    const collided = contractKeyframeSamples(
      { props: [{ state: { kind: 'open', shows: '盒子', from: 75 } }], template: 'action.track', templateParams: { cells: ['a', 'b'] } },
      10,
    );
    expect(collided).toEqual([8]);

    const outside = contractKeyframeSamples({ props: [{ state: { kind: 'split', pieces: 2, from: 99 } }] }, 4);
    expect(outside).toEqual([]);
  });

  it('returns nothing for scenes without a declaration', () => {
    expect(contractKeyframeSamples({ props: [{ id: 'apple' }] }, 10)).toEqual([]);
    expect(contractKeyframeSamples({}, 0)).toEqual([]);
  });
});

describe('buildSceneTimeline contract samples', () => {
  it('carries declaration-driven samples into the rendered timeline', () => {
    const timeline = buildSceneTimeline([
      {
        title: '切开苹果',
        narration: '把苹果切成两半',
        durationFrames: 300,
        props: [{ state: { kind: 'split', pieces: 2, from: 50 } }],
      },
      {
        title: '走格子',
        narration: '从第一格走到第二格',
        durationFrames: 300,
        template: 'action.track',
        templateParams: { cells: ['第一格', '第二格'] },
      },
    ]);
    expect(timeline[0].contractSamplesSec).toEqual([5.5]);
    expect(timeline[1].contractSamplesSec).toEqual([8]);
  });
});