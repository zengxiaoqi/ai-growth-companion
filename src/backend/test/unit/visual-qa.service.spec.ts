import { VisualQaService } from '../../src/modules/learning/visual-qa.service';

describe('VisualQaService', () => {
  it('reviews independent scenes with bounded concurrency and preserves order', async () => {
    const service = new VisualQaService({
      visionModel: 'test-vision',
    } as any);
    let active = 0;
    let maxActive = 0;
    jest.spyOn(service as any, 'reviewScene').mockImplementation(async (scene: any) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return {
        sceneId: scene.sceneId,
        score: 90,
        summary: 'ok',
        issues: [],
      };
    });
    const previous = process.env.VIDEO_QA_CONCURRENCY;
    process.env.VIDEO_QA_CONCURRENCY = '2';

    try {
      const verdict = await service.reviewVideo({
        topic: '测试',
        scenes: Array.from({ length: 5 }, (_, index) => ({
          sceneId: `scene-${index + 1}`,
          narration: '测试旁白',
          frames: [`frame-${index}-1.png`, `frame-${index}-2.png`],
        })),
      });

      expect(maxActive).toBe(2);
      expect(verdict.perScene.map((scene) => scene.sceneId)).toEqual([
        'scene-1',
        'scene-2',
        'scene-3',
        'scene-4',
        'scene-5',
      ]);
      expect(verdict.framesReviewed).toBe(10);
      expect(verdict.passed).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.VIDEO_QA_CONCURRENCY;
      else process.env.VIDEO_QA_CONCURRENCY = previous;
    }
  });
});
