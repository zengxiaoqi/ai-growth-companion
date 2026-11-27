import {
  ART_WHITEBOARD_TEMPLATE_ID,
  ensureArtWhiteboardDemo,
  inferArtWhiteboardKind,
} from '../../src/modules/learning/art-whiteboard-demo';
import { KNOWN_TEMPLATE_IDS } from '../../src/animations/animation-templates';

function artPack(topic = '画一朵花') {
  const scene = {
    title: '观察花朵',
    narration: '先看一看花朵的形状和颜色。',
    visualDescription: 'A bright flower in a garden',
    durationSec: 10,
    animationTemplate: { id: 'art.drawing-steps', params: { steps: ['画圆', '涂色'] } },
    visual: {
      templateId: 'art.drawing-steps',
      templateParams: { steps: ['画圆', '涂色'] },
      background: { type: 'day' },
    },
  };
  return {
    topic,
    title: topic,
    domain: 'art',
    modules: {
      drawing: {
        prompt: `画出${topic}`,
        suggestedColors: ['#FF6B6B', '#4DABF7', '#FFD43B', '#6BCB77'],
      },
    },
    visualStory: { scenes: [scene] },
    videoLesson: { shots: [{ ...scene }], durationSec: 10 },
    watch: {
      scene: {
        version: 1,
        stepType: 'watch',
        mode: 'playback',
        scenes: [{ ...scene, id: 'watch-1' }],
      },
    },
  };
}

describe('art whiteboard demo', () => {
  it('pairs a static explanation with a topic-specific whiteboard demo', () => {
    const result = ensureArtWhiteboardDemo(artPack());

    expect(result.visualStory.scenes).toHaveLength(2);
    expect(result.visualStory.scenes[0].sceneRole).toBe('art-explanation');
    expect(result.visualStory.scenes[0].animationTemplate).toBeUndefined();
    expect(result.visualStory.scenes[0].visual.templateId).toBeUndefined();
    expect(result.visualStory.scenes[1].animationTemplate).toEqual({
      id: ART_WHITEBOARD_TEMPLATE_ID,
      params: expect.objectContaining({
        subject: '画一朵花',
        drawingKind: 'flower',
        steps: ['画一条长长的花茎', '添上两片叶子', '画一圈花瓣', '点出圆圆的花心'],
      }),
    });
    expect(result.visualStory.scenes[1].title).toBe('白板示范：画一朵花');
    expect(result.visualStory.scenes[1].narration).toContain('今天我们来画一朵花。');
    expect(result.visualStory.scenes[1].narration).not.toContain('画画一朵花');
    expect(result.videoLesson.shots).toHaveLength(2);
    expect(result.videoLesson.durationSec).toBe(28);
    expect(result.watch.scene.scenes).toHaveLength(2);
    expect(result.watch.scene.scenes[1].visual.templateId).toBe(ART_WHITEBOARD_TEMPLATE_ID);
  });

  it('fills missing semantic palette slots without dropping authored colors', () => {
    const source = artPack();
    source.modules.drawing.suggestedColors = ['#123456', 'invalid', '#ABCDEF'];
    const result = ensureArtWhiteboardDemo(source);

    expect(result.visualStory.scenes[1].animationTemplate.params.colors).toEqual([
      '#123456',
      '#4DABF7',
      '#ABCDEF',
      '#6BCB77',
    ]);
  });

  it('is idempotent and keeps watch scenes aligned on repeated normalization', () => {
    const once = ensureArtWhiteboardDemo(artPack('画一只小猫'));
    const twice = ensureArtWhiteboardDemo(once);

    expect(twice).toEqual(once);
    expect(twice.visualStory.scenes).toHaveLength(2);
    expect(twice.videoLesson.shots).toHaveLength(2);
    expect(twice.watch.scene.scenes).toHaveLength(2);
    expect(twice.visualStory.scenes[1].animationTemplate.params.drawingKind).toBe('cat');
  });

  it('does not add a drawing demo to music appreciation lessons', () => {
    const pack = artPack('音乐欣赏');
    const result = ensureArtWhiteboardDemo(pack);

    expect(result).toBe(pack);
    expect(result.visualStory.scenes).toHaveLength(1);
  });

  it('does not change non-art lessons', () => {
    const pack = { ...artPack(), domain: 'science' };
    expect(ensureArtWhiteboardDemo(pack)).toBe(pack);
  });

  it('registers the procedural art template', () => {
    expect(KNOWN_TEMPLATE_IDS.has(ART_WHITEBOARD_TEMPLATE_ID)).toBe(true);
  });

  it('infers supported drawing subjects', () => {
    expect(inferArtWhiteboardKind('画彩虹')).toBe('rainbow');
    expect(inferArtWhiteboardKind('画一座房子')).toBe('house');
    expect(inferArtWhiteboardKind('画蝴蝶')).toBe('butterfly');
    expect(inferArtWhiteboardKind('自由创作')).toBe('generic');
  });
});
