import * as fs from 'fs';
import * as path from 'path';
import {
  adaptLegacyCourse,
  buildStructuredLessonFromCourseJson,
} from '../../src/modules/learning/lesson-source-adapter';

const contentDir = path.resolve(__dirname, '../../../content');

function readCourse(relativePath: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(contentDir, relativePath), 'utf-8'));
}

const MUSIC_OPTIONS = {
  ageGroup: '5-6' as const,
  domain: 'art',
  topic: 'music',
  title: '音乐欣赏',
};

describe('lesson source adapter', () => {
  it('builds a readable, scene-rich, practice-rich lesson from the music course', () => {
    const adapted = adaptLegacyCourse(readCourse('5-6-years/16-music.json'), MUSIC_OPTIONS);

    expect(adapted.meta.topic).toBe('music');
    expect(adapted.meta.outcomes.length).toBeGreaterThan(0);
    expect(adapted.coursePack.modules.reading.text.length).toBeGreaterThan(10);
    expect(adapted.coursePack.modules.reading.text).toContain('致爱丽丝');

    const scenes = adapted.coursePack.visualStory.scenes;
    expect(scenes.length).toBeGreaterThanOrEqual(3);
    expect(scenes.some((scene: any) => String(scene.scene).includes('致爱丽丝'))).toBe(true);

    const questions = adapted.practiceData.questions;
    expect(questions.length).toBeGreaterThanOrEqual(3);
    const texts = questions.map((question: any) => question.question);
    expect(texts.some((text: string) => text.includes('创作'))).toBe(true);
    expect(adapted.deterministicPractice).toBe(true);
  });

  it('keeps an existing visual story untouched when it already has three or more scenes', () => {
    const adapted = adaptLegacyCourse(readCourse('3-4-years/01-colors.json'), {
      ageGroup: '3-4',
      domain: 'language',
      topic: 'colors',
      title: '颜色宝宝',
    });

    expect(adapted.coursePack.visualStory.scenes.length).toBe(10);
  });

  it('reuses embedded questions from the course JSON', () => {
    const adapted = adaptLegacyCourse(readCourse('3-4-years/01-colors.json'), {
      ageGroup: '3-4',
      domain: 'language',
      topic: 'colors',
      title: '颜色宝宝',
    });

    const texts = adapted.practiceData.questions.map((question: any) => question.question);
    expect(texts).toContain('小兔子遇到了哪些颜色朋友？');
  });

  it('prefers a hand-authored lesson field over legacy assembly', () => {
    const authored = { type: 'structured_lesson', version: 1, steps: [] };
    const built = buildStructuredLessonFromCourseJson(
      { id: 'x', content: [], lesson: authored },
      MUSIC_OPTIONS,
    );

    expect(built.lesson.steps).toEqual([]);
    expect(built.deterministicPractice).toBe(false);
  });
});