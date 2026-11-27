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