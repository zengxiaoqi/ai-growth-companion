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
describe('lesson source adapter procedure steps', () => {
  it('attaches the four folding steps to the theme scene without changing scene count', () => {
    const data = readCourse('5-6-years/17-craft.json');
    const adapted = adaptLegacyCourse(data, {
      ageGroup: '5-6',
      domain: 'art',
      topic: 'craft',
      title: '手工制作',
    });

    const scenes = adapted.coursePack.visualStory.scenes;
    expect(scenes.length).toBe(data.visualStory.scenes.length);
    const themed = scenes.find((scene: any) =>
      Array.isArray(scene?.visual?.steps) && scene.visual.steps.length > 0,
    );
    expect(themed).toBeTruthy();
    expect(themed.visual.steps.map((step: any) => step.label)).toEqual([
      '准备正方形纸',
      '对折成三角形',
      '两边向中线折',
      '翻过来折翅膀',
    ]);
    // Narration/audio stay as authored so pre-generated clips keep matching.
    expect(themed.narration).toBe('我们一起看看《折纸飞机》。飞得很远的纸飞机');
    expect(themed.media?.audio?.url).toContain('/course-assets/art_103/');
  });

  it('derives steps from activities for the music course', () => {
    const adapted = adaptLegacyCourse(readCourse('5-6-years/16-music.json'), MUSIC_OPTIONS);
    const scenes = adapted.coursePack.visualStory.scenes;
    const withSteps = scenes.filter(
      (scene: any) => Array.isArray(scene?.visual?.steps) && scene.visual.steps.length >= 3,
    );

    expect(withSteps).toHaveLength(1);
    expect(withSteps[0].visual.steps.map((step: any) => step.label)).toEqual([
      '听音乐',
      '跟着节奏轻轻拍手',
      '想象音乐里的画面',
    ]);
  });

  it('leaves courses without procedure data untouched', () => {
    const adapted = adaptLegacyCourse(readCourse('3-4-years/01-colors.json'), {
      ageGroup: '3-4',
      domain: 'language',
      topic: 'colors',
      title: '颜色宝宝',
    });

    const scenes = adapted.coursePack.visualStory.scenes;
    expect(scenes.some((scene: any) => Array.isArray(scene?.visual?.steps))).toBe(false);
  });
});

function lessonCopy(lesson: Record<string, any>): string[] {
  const out: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk(lesson.steps);
  return out;
}

function buildLesson(relativePath: string) {
  const data = readCourse(relativePath);
  const topic = path
    .basename(relativePath)
    .replace(/^\d+-/, '')
    .replace(/\.json$/, '');
  const built = buildStructuredLessonFromCourseJson(data, {
    ageGroup: data.ageRange,
    domain: data.domain,
    topic,
    title: data.name,
  });
  return { data, topic, lesson: built.lesson };
}

describe('lesson source adapter domain output modules', () => {
  it('derives the 演 step from the social story question instead of the topic slug', () => {
    const { lesson, topic } = buildLesson('5-6-years/20-character.json');
    const roleplay = lesson.steps.find((step: any) => step.id === 'write').module.roleplay;

    expect(lesson.topic).toBe(topic);
    expect(roleplay.title).toBe('诚实勇敢 情景表演');
    expect(roleplay.turns[0].text).toBe('华盛顿为什么被爸爸表扬？');
    expect(roleplay.turns[0].options).toEqual(['承认错误', '砍树', '跑得快']);
    expect(roleplay.turns.length).toBeGreaterThanOrEqual(3);

    const copy = lessonCopy(lesson);
    expect(copy.some((text) => /[\u4e00-\u9fa5]/.test(text) && /\bcharacter\b/i.test(text))).toBe(
      false,
    );
  });

  it('derives scene lines from social.skill scenarios', () => {
    const { lesson } = buildLesson('5-6-years/16-social.json');
    const roleplay = lesson.steps.find((step: any) => step.id === 'write').module.roleplay;

    expect(roleplay.scenario).toBe('《社交技能》小剧场：见到新朋友');
    expect(roleplay.turns[0].text).toBe('如果遇到“见到新朋友”，你会怎么说？');
    expect(roleplay.turns[0].childLine).toBe('你好，我叫XXX，很高兴认识你！');
  });

  it('derives the 画 step from art content hints and examples', () => {
    const craft = buildLesson('5-6-years/14-craft.json');
    const craftDrawing = craft.lesson.steps.find((step: any) => step.id === 'write').module.drawing;
    expect(craftDrawing.prompt).toBe('画一画：折纸飞机、剪星星、做灯笼');
    expect(
      lessonCopy(craft.lesson).some((text) => /[\u4e00-\u9fa5]/.test(text) && /\bcraft\b/i.test(text)),
    ).toBe(false);

    const drawing = buildLesson('5-6-years/15-drawing.json');
    const homeDrawing = drawing.lesson.steps.find((step: any) => step.id === 'write').module.drawing;
    expect(homeDrawing.prompt).toBe('画一画你的家');
    expect(homeDrawing.checklist).toEqual(['要有房子、窗户、门', '还可以画家人']);
  });

  it('derives the 做 step from experiment materials, steps and result', () => {
    const { lesson } = buildLesson('5-6-years/14-experiment.json');
    const experiment = lesson.steps.find((step: any) => step.id === 'write').module.experiment;

    expect(experiment.title).toBe('小实验');
    expect(experiment.materials).toEqual(['水盆', '木块', '铁钉', '塑料玩具']);
    expect(experiment.steps[0].instruction).toBe('把物品放入水中');
    expect(experiment.conclusion).toBe('木块和塑料会浮，铁钉会沉');
  });

  it('derives the 写 step tracing glyphs from language and math content', () => {
    const language = buildLesson('5-6-years/01-chinese-char.json');
    const writing = language.lesson.steps.find((step: any) => step.id === 'write').module.writing;
    expect(writing.tracingItems).toEqual(['日', '月', '水', '火']);

    const math = buildLesson('5-6-years/02-addition.json');
    const mathWriting = math.lesson.steps.find((step: any) => step.id === 'write').module.writing;
    expect(mathWriting.tracingItems).toEqual(['1', '2', '3']);
  });

  it('keeps falling back to the Chinese title when content cannot derive a module', () => {
    const adapted = adaptLegacyCourse(
      { name: '颜色宝宝', domain: 'art', content: [] },
      { ageGroup: '3-4', domain: 'art', topic: 'colors', title: '颜色宝宝' },
    );
    const drawing = adapted.coursePack.modules.drawing;

    expect(drawing).toBeUndefined();
    const built = buildStructuredLessonFromCourseJson(
      { name: '颜色宝宝', domain: 'art', content: [] },
      { ageGroup: '3-4', domain: 'art', topic: 'colors', title: '颜色宝宝' },
    );
    const scene = built.lesson.steps.find((step: any) => step.id === 'write').module;
    expect(JSON.stringify(scene)).toContain('颜色宝宝');
    expect(JSON.stringify(scene)).not.toContain('colors');
  });
});
