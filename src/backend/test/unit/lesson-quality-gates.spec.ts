import * as fs from 'fs';
import * as path from 'path';
import { buildStructuredLessonFromCourseJson } from '../../src/modules/learning/lesson-source-adapter';
import { validateStructuredLesson } from '../../src/modules/learning/lesson-quality-gates';

const contentDir = path.resolve(__dirname, '../../../content');

function musicLesson(): Record<string, any> {
  const data = JSON.parse(
    fs.readFileSync(path.join(contentDir, '5-6-years/16-music.json'), 'utf-8'),
  );
  return buildStructuredLessonFromCourseJson(data, {
    ageGroup: '5-6',
    domain: 'art',
    topic: 'music',
    title: '音乐欣赏',
  }).lesson;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

describe('lesson quality gates', () => {
  it('passes a deterministically assembled default course at the structural tier', () => {
    const report = validateStructuredLesson(musicLesson(), 'structural');

    expect(report.ok).toBe(true);
    expect(report.stats.watchSceneCount).toBeGreaterThanOrEqual(3);
    expect(report.stats.practiceItemCount).toBeGreaterThanOrEqual(3);
  });

  it('rejects a lesson that is missing a step', () => {
    const lesson = clone(musicLesson());
    lesson.steps = lesson.steps.filter((step: any) => step.id !== 'read');

    const report = validateStructuredLesson(lesson, 'structural');
    expect(report.ok).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['STEP_MISSING', 'STEPS_INCOMPLETE']),
    );
  });

  it('rejects a practice step built from generic questions only', () => {
    const lesson = clone(musicLesson());
    const practice = lesson.steps.find((step: any) => step.id === 'practice');
    practice.module.game.activityData = {
      type: 'quiz',
      questions: [
        { question: '关于音乐欣赏，你学到了什么？', options: ['a', 'b'], correctIndex: 0 },
        { question: '你觉得音乐欣赏最有趣的地方是？', options: ['a', 'b'], correctIndex: 0 },
        { question: '今天学习音乐欣赏后，你记住了什么？', options: ['a', 'b'], correctIndex: 0 },
      ],
    };

    const report = validateStructuredLesson(lesson, 'structural');
    expect(report.issues.map((issue) => issue.code)).toContain('PRACTICE_GENERIC');
  });

  it('rejects a watch step dominated by generic intro/outro narration', () => {
    const lesson = clone(musicLesson());
    const watch = lesson.steps.find((step: any) => step.id === 'watch');
    watch.module.scene.scenes = watch.module.scene.scenes.map((scene: any) => ({
      ...scene,
      narration: '小朋友好！今天我们一起来学习音乐欣赏。准备好了吗？让我们开始吧！',
    }));

    const report = validateStructuredLesson(lesson, 'structural');
    expect(report.issues.map((issue) => issue.code)).toContain('WATCH_GENERIC');
  });

  it('requires licensed, playable media when the course declares audio_required', () => {
    const withoutMediaLesson = clone(musicLesson());
    const strippedWatch = withoutMediaLesson.steps.find((step: any) => step.id === 'watch');
    for (const scene of strippedWatch.module.scene.scenes) {
      if (scene.visual) delete scene.visual.media;
    }
    const withoutMedia = validateStructuredLesson(withoutMediaLesson, 'rich', {
      mediaPolicy: 'audio_required',
    });
    expect(withoutMedia.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['MEDIA_MISSING', 'MEDIA_POLICY_AUDIO']),
    );

    const authored = validateStructuredLesson(musicLesson(), 'rich', {
      mediaPolicy: 'audio_required',
    });
    expect(authored.ok).toBe(true);

    const lesson = clone(musicLesson());
    const watch = lesson.steps.find((step: any) => step.id === 'watch');
    watch.module.scene.scenes[0].visual = {
      ...(watch.module.scene.scenes[0].visual || {}),
      media: {
        audio: { url: '/course-assets/music/elise.mp3', durationSec: 30, licenseRef: 'asset:elise' },
      },
    };

    expect(validateStructuredLesson(lesson, 'rich', { mediaPolicy: 'audio_required' }).ok).toBe(true);

    delete watch.module.scene.scenes[0].visual.media.audio.licenseRef;
    expect(validateStructuredLesson(lesson, 'rich', { mediaPolicy: 'audio_required' }).issues.map(
      (issue) => issue.code,
    )).toContain('MEDIA_LICENSE');
  });

  it('flags absolute external URLs that are not allowlisted', () => {
    const lesson = clone(musicLesson());
    const watch = lesson.steps.find((step: any) => step.id === 'watch');
    watch.module.scene.scenes[0].media = {
      image: { url: 'https://example.com/beethoven.jpg', licenseRef: 'asset:x' },
    };

    const report = validateStructuredLesson(lesson, 'structural');
    expect(report.issues.map((issue) => issue.code)).toContain('EXTERNAL_URL');
  });
});
describe('lesson quality gates procedure coverage', () => {
  function lessonFrom(
    relativePath: string,
    options: { ageGroup: '3-4' | '5-6'; topic: string; title: string },
  ): Record<string, any> {
    const data = JSON.parse(fs.readFileSync(path.join(contentDir, relativePath), 'utf-8'));
    return buildStructuredLessonFromCourseJson(data, { domain: 'art', ...options }).lesson;
  }

  it('reports procedure steps for art_103 without warnings', () => {
    const report = validateStructuredLesson(
      lessonFrom('5-6-years/17-craft.json', {
        ageGroup: '5-6',
        topic: 'craft',
        title: '手工制作',
      }),
      'structural',
      { procedure: 'required' },
    );

    expect(report.ok).toBe(true);
    expect(report.stats.procedureStepCount).toBe(4);
    expect(report.warnings).toEqual([]);
  });

  it('warns instead of failing when a hands-on course has no usable steps', () => {
    const report = validateStructuredLesson(
      lessonFrom('3-4-years/13-fingerprint.json', {
        ageGroup: '3-4',
        topic: 'fingerprint',
        title: '手指画',
      }),
      'structural',
      { procedure: 'required' },
    );

    expect(report.warnings.map((warning) => warning.code)).toContain(
      'PROCEDURE_STEPS_MISSING',
    );
    expect(report.issues.map((issue) => issue.code)).not.toContain(
      'PROCEDURE_STEPS_MISSING',
    );
  });
});

describe('lesson quality gates topic slug copy', () => {
  function lessonFrom(
    relativePath: string,
    options: { ageGroup: '3-4' | '5-6'; domain: string; topic: string; title: string },
  ): Record<string, any> {
    const data = JSON.parse(fs.readFileSync(path.join(contentDir, relativePath), 'utf-8'));
    return buildStructuredLessonFromCourseJson(data, options).lesson;
  }

  it('does not flag assembled default courses that keep the slug as an identifier', () => {
    const lesson = lessonFrom('5-6-years/20-character.json', {
      ageGroup: '5-6',
      domain: 'social',
      topic: 'character',
      title: '诚实勇敢',
    });

    const report = validateStructuredLesson(lesson, 'structural', { topic: 'character' });
    expect(report.warnings.map((warning) => warning.code)).not.toContain('TOPIC_SLUG_IN_COPY');
  });

  it('does not treat ASCII template ids or asset paths as learner copy', () => {
    const lesson = lessonFrom('5-6-years/15-drawing.json', {
      ageGroup: '5-6',
      domain: 'art',
      topic: 'drawing',
      title: '绘画创作',
    });

    const report = validateStructuredLesson(lesson, 'structural', { topic: 'drawing' });
    expect(report.warnings.map((warning) => warning.code)).not.toContain('TOPIC_SLUG_IN_COPY');
  });

  it('warns when a learner-facing sentence still embeds the topic slug', () => {
    const lesson = lessonFrom('5-6-years/20-character.json', {
      ageGroup: '5-6',
      domain: 'social',
      topic: 'character',
      title: '诚实勇敢',
    });
    const write = lesson.steps.find((step: any) => step.id === 'write');
    write.module.roleplay.scenario = '一起来演一演关于character的小故事';

    const report = validateStructuredLesson(lesson, 'structural', { topic: 'character' });
    expect(report.warnings.map((warning) => warning.code)).toContain('TOPIC_SLUG_IN_COPY');
    expect(report.ok).toBe(true);
  });
});
