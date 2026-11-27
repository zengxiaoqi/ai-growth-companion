import {
  applyNarrationAudio,
  attachWatchSceneAudio,
  estimateNarrationDurationSec,
  planNarrationAudio,
  shouldSkipEnrichment,
  watchScenesOf,
  type SynthesizedNarrationEntry,
} from '../../src/modules/learning/lesson-enrichment';

function makeLesson(scenes: Array<Record<string, any>>): Record<string, any> {
  return {
    steps: [{ id: 'watch', module: { scene: { scenes } } }],
    parentGuide: {},
  };
}

describe('planNarrationAudio', () => {
  it('plans scenes with narration and no audio, capped and skipping short text', () => {
    const lesson = makeLesson([
      { id: 'watch-scene-1', title: '欢迎', narration: '欢迎来到这门课，我们一起开始。', visual: {} },
      { id: 'watch-scene-2', title: '听', narration: '短', visual: {} },
      {
        id: 'watch-scene-3',
        title: '认识',
        narration: '我们一起来认识这个主题的内容。',
        visual: { media: { audio: { url: '/course-assets/x/a.mp3' } } },
      },
      { id: 'watch-scene-4', title: '学习', narration: '第一件重要的事情是这样做的。', visual: {} },
      { id: 'watch-scene-5', title: '练习', narration: '第二件重要的事情要记住哦。', visual: {} },
      { id: 'watch-scene-6', title: '总结', narration: '今天学了这么多，真棒。', visual: {} },
    ]);

    const plan = planNarrationAudio(lesson, 'art_900');

    expect(plan.map((entry) => entry.sceneIndex)).toEqual([0, 3, 4]);
    expect(plan[0]).toMatchObject({
      assetId: 'art_900-narration-1',
      path: 'art_900/narration-1.mp3',
      url: '/course-assets/art_900/narration-1.mp3',
    });
  });

  it('returns empty when watch step is missing', () => {
    expect(planNarrationAudio({ steps: [] }, 'x')).toEqual([]);
  });

  it('reads scenes through watchScenesOf', () => {
    expect(watchScenesOf(makeLesson([{ narration: 'a' }]))).toHaveLength(1);
  });
});

function synthesized(sceneIndex: number, courseId = 'art_900'): SynthesizedNarrationEntry {
  return {
    sceneIndex,
    assetId: `${courseId}-narration-${sceneIndex + 1}`,
    path: `${courseId}/narration-${sceneIndex + 1}.mp3`,
    url: `/course-assets/${courseId}/narration-${sceneIndex + 1}.mp3`,
    title: `场景${sceneIndex + 1}旁白`,
    narration: '旁白文本',
    chars: 12,
    durationSec: 5,
    bytes: 1000,
    sha256: 'abc',
  };
}

describe('applyNarrationAudio', () => {
  it('materializes a visualStory from watch scenes when none is authored', () => {
    const lesson = makeLesson([
      { title: '欢迎', narration: '欢迎来到这门课。', onScreenText: '欢迎', durationSec: 10 },
      { title: '认识', narration: '认识这个主题。', durationSec: 12, sceneRole: 'content' },
      { title: '总结', narration: '今天的课就到这里。', durationSec: 10 },
    ]);
    const courseJson = { id: 'art_900', content: [] };

    const enriched = applyNarrationAudio(courseJson, lesson, [synthesized(0), synthesized(1)]);

    expect(enriched.visualStory.scenes).toHaveLength(3);
    expect(enriched.visualStory.scenes[0].media.audio.url).toBe(
      '/course-assets/art_900/narration-1.mp3',
    );
    expect(enriched.visualStory.scenes[0].media.audio.licenseRef).toBe(
      'manifest#art_900-narration-1',
    );
    expect(enriched.visualStory.scenes[2].media).toBeUndefined();
    expect(enriched.mediaPolicy).toBe('any_media');
  });

  it('merges into authored scenes and keeps existing media and policy', () => {
    const lesson = makeLesson([
      { title: '欢迎', narration: '欢迎。' },
      { title: '认识', narration: '认识。' },
      { title: '总结', narration: '总结。' },
    ]);
    const courseJson = {
      id: 'music_001',
      mediaPolicy: 'audio_required',
      visualStory: {
        style: 'watercolor',
        scenes: [
          { scene: '欢迎', narration: '欢迎。', media: { image: { url: '/course-assets/x/i.jpg' } } },
          { scene: '认识', narration: '认识。' },
          { scene: '总结', narration: '总结。' },
        ],
      },
    };

    const enriched = applyNarrationAudio(courseJson, lesson, [synthesized(1, 'music_001')]);

    expect(enriched.visualStory.style).toBe('watercolor');
    expect(enriched.visualStory.scenes[0].media.image.url).toBe('/course-assets/x/i.jpg');
    expect(enriched.visualStory.scenes[1].media.audio.url).toContain('narration-2.mp3');
    expect(enriched.mediaPolicy).toBe('audio_required');
  });

  it('returns the original JSON when nothing was synthesized', () => {
    const courseJson = { id: 'x' };
    expect(applyNarrationAudio(courseJson, makeLesson([]), [])).toBe(courseJson);
  });
});

describe('shouldSkipEnrichment', () => {
  const state = {
    version: 1 as const,
    courses: {
      art_900: {
        contentHash: 'hash-1',
        tier: 'rich' as const,
        enrichedAt: '2026-01-01T00:00:00.000Z',
        assets: ['a'],
      },
    },
  };

  it('skips unchanged rich courses only', () => {
    expect(shouldSkipEnrichment(state, 'art_900', 'hash-1')).toBe(true);
    expect(shouldSkipEnrichment(state, 'art_900', 'hash-2')).toBe(false);
    expect(shouldSkipEnrichment(state, 'art_901', 'hash-1')).toBe(false);
    expect(shouldSkipEnrichment(state, 'art_900', 'hash-1', true)).toBe(false);
  });

  it('never skips courses with a recorded error', () => {
    const failed = {
      version: 1 as const,
      courses: {
        art_900: { ...state.courses.art_900, error: 'boom' },
      },
    };
    expect(shouldSkipEnrichment(failed, 'art_900', 'hash-1')).toBe(false);
  });
});

describe('attachWatchSceneAudio', () => {
  it('adds audio media to the requested scenes without mutating the input', () => {
    const lesson = makeLesson([
      { id: 'watch-scene-1', title: '欢迎', narration: '欢迎。', visual: { caption: '欢迎' } },
      { id: 'watch-scene-2', title: '认识', narration: '认识。' },
    ]);

    const attached = attachWatchSceneAudio(lesson, [
      {
        sceneIndex: 0,
        url: '/uploads/tts/42/narration-1.mp3',
        durationSec: 6,
        title: '欢迎旁白',
        licenseRef: 'runtime-tts',
      },
    ]);

    const scenes = watchScenesOf(attached);
    expect(scenes[0].visual.media.audio.url).toBe('/uploads/tts/42/narration-1.mp3');
    expect(scenes[0].visual.caption).toBe('欢迎');
    expect(scenes[1].visual).toBeUndefined();
    expect(watchScenesOf(lesson)[0].visual.media).toBeUndefined();
  });

  it('returns the lesson unchanged when there is nothing to attach', () => {
    const lesson = makeLesson([]);
    expect(attachWatchSceneAudio(lesson, [])).toBe(lesson);
  });
});

describe('estimateNarrationDurationSec', () => {
  it('prefers reported duration and falls back to a char estimate', () => {
    expect(estimateNarrationDurationSec(20, 7200)).toBe(7);
    expect(estimateNarrationDurationSec(20, 0)).toBe(Math.round(20 * 0.18 + 1));
    expect(estimateNarrationDurationSec(1, 0)).toBe(4);
  });
});