import { assembleStructuredLesson } from '../../src/modules/learning/lesson-assembler';

const meta = {
  topic: '彩虹',
  ageGroup: '5-6' as const,
  domain: 'science' as const,
  summary: '认识彩虹',
  outcomes: ['知道彩虹的颜色'],
};

describe('lesson assembler', () => {
  it('always produces four steps with stable ids', () => {
    const lesson = assembleStructuredLesson({}, null, meta);

    expect(lesson.type).toBe('structured_lesson');
    expect(lesson.steps.map((step) => step.id)).toEqual(['watch', 'read', 'write', 'practice']);
    for (const step of lesson.steps) {
      expect(step.module).toBeTruthy();
      expect(step.module.type).toBeTruthy();
    }
  });

  it('uses the practice payload type for the game module', () => {
    const practiceData = { type: 'quiz', questions: [{ question: 'a', options: ['a', 'b'], correctIndex: 0 }] };
    const lesson = assembleStructuredLesson({}, practiceData, meta);

    const practice = lesson.steps.find((step) => step.id === 'practice');
    expect(practice?.module.game.activityType).toBe('quiz');
    expect(practice?.module.game.activityData).toBe(practiceData);
  });

  it('falls back to a deterministic game type when practice data is missing', () => {
    const lesson = assembleStructuredLesson({}, null, meta);

    const practice = lesson.steps.find((step) => step.id === 'practice');
    expect(practice?.module.game.activityType).toBe('connection');
    expect(practice?.module.game.activityData).toEqual({});
  });

  it('builds a drawing step for art lessons', () => {
    const lesson = assembleStructuredLesson({}, null, { ...meta, domain: 'art' });

    const output = lesson.steps.find((step) => step.id === 'write');
    expect(output?.module.type).toBe('drawing');
    expect(output?.module.scene.stepType).toBe('draw');
  });

  it('passes through authored scene documents', () => {
    const scene = {
      version: 1,
      stepType: 'watch',
      mode: 'playback',
      scenes: [{ id: 's1', title: 't', narration: 'n', durationSec: 5 }],
    };
    const lesson = assembleStructuredLesson({ watch: { scene } }, null, meta);

    const watch = lesson.steps.find((step) => step.id === 'watch');
    expect(watch?.module.scene.scenes[0]).toMatchObject({ id: 's1', narration: 'n' });
  });
});