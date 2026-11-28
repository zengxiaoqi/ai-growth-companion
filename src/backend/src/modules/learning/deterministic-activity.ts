import {
  isActivityType,
  type ActivityType,
} from '../../agent-framework/core/types/tool-metadata';
import { getCoursePackCurriculumSeed } from './course-curriculum-fallback';
import { resolveTopicLabel } from './topic-label';

type AgeGroup = '3-4' | '5-6';

const DOMAIN_LABELS: Record<string, string> = {
  language: '语言',
  math: '数学',
  science: '科学',
  art: '艺术',
  social: '社会情感',
};

const GENERIC_GOAL_DISTRACTORS = ['考试全部满分', '记住整本字典', '学会开汽车'];
const AUTHOR_DISTRACTORS = ['李白', '达·芬奇', '莫扎特', '鲁迅', '牛顿'];
const LYRIC_DISTRACTORS = ['小燕子穿花衣', '两只老虎跑得快', '让我们荡起双桨'];
const FALLBACK_DESCRIPTION_DISTRACTORS = [
  '一个和本课无关的太空故事',
  '昨天发生的一件小事',
  '一段关于运动的介绍',
];
const GENERIC_STEP_DISTRACTORS = ['先看动画片', '先吃午饭', '先去操场跑步'];

const GENERIC_QUESTION_PATTERNS = [
  /^关于.+[，,]?\s*你学到了什么？?$/,
  /^你觉得.+最有趣的地方是？?$/,
  /^今天学习.+后[，,]?\s*你记住了什么？?$/,
  /^关于.+[，,]?\s*下面哪句话是对的？?$/,
];

export function isGenericQuizQuestion(question: string): boolean {
  const text = toText(question);
  if (!text) return true;
  return GENERIC_QUESTION_PATTERNS.some((pattern) => pattern.test(text));
}

interface DeterministicActivityInput {
  topic: string;
  title?: string;
  ageGroup: AgeGroup;
  domain?: string;
  content?: any[];
  objectives?: string[];
}

interface QuizQuestion {
  question: string;
  options: string[];
  correctIndex: number;
  explanation?: string;
}

function toText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function firstSentence(value: unknown, maxLength = 40): string {
  const text = toText(value).replace(/\s+/g, ' ');
  if (!text) return '';
  const cut = text.split(/[。！？!?；;\n]/).map((part) => part.trim()).find(Boolean) || text;
  return cut.length > maxLength ? `${cut.slice(0, maxLength)}…` : cut;
}

function uniqueOptions(options: string[], correctIndex: number): { options: string[]; correctIndex: number } {
  const seen = new Set<string>();
  const result: string[] = [];
  let nextCorrect = -1;
  options.forEach((option, index) => {
    const value = toText(option);
    if (!value || seen.has(value)) return;
    seen.add(value);
    if (index === correctIndex) nextCorrect = result.length;
    result.push(value);
  });
  return { options: result, correctIndex: nextCorrect };
}

function flattenList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === 'string') return entry.trim();
      if (entry && typeof entry === 'object') {
        const record = entry as Record<string, unknown>;
        const label =
          record.label ?? record.item ?? record.name ?? record.title ?? record.text ?? record.step;
        return typeof label === 'string' ? label.trim() : '';
      }
      return '';
    })
    .filter(Boolean);
}

function collectEmbeddedQuestions(content: any[], limit = 4): QuizQuestion[] {
  const collected: QuizQuestion[] = [];
  for (const item of content) {
    const questions = Array.isArray(item?.questions) ? item.questions : [];
    for (const raw of questions) {
      if (!raw || typeof raw !== 'object') continue;
      const question = toText((raw as any).q ?? (raw as any).question);
      const options = Array.isArray((raw as any).options)
        ? (raw as any).options.map((option: unknown) => String(option ?? '').trim())
        : [];
      if (!question || options.length < 2) continue;

      const rawAnswer = (raw as any).answer;
      let correctIndex = -1;
      if (typeof rawAnswer === 'number') {
        correctIndex = rawAnswer;
      } else if (typeof rawAnswer === 'string') {
        correctIndex = options.findIndex((option: string) => option === rawAnswer.trim());
      } else if (typeof (raw as any).correctIndex === 'number') {
        correctIndex = (raw as any).correctIndex;
      }
      if (correctIndex < 0 || correctIndex >= options.length) continue;

      const normalized = uniqueOptions(options, correctIndex);
      if (normalized.options.length < 2 || normalized.correctIndex < 0) continue;

      collected.push({
        question,
        options: normalized.options,
        correctIndex: normalized.correctIndex,
        explanation: toText((raw as any).explanation) || undefined,
      });
      if (collected.length >= limit) return collected;
    }
  }
  return collected;
}

function buildMetaQuestions(
  input: DeterministicActivityInput,
  existing: QuizQuestion[],
): QuizQuestion[] {
  const questions: QuizQuestion[] = [];
  const displayTitle = toText(input.title) || resolveTopicLabel(input.topic);
  const domainLabel = DOMAIN_LABELS[input.domain || ''] || DOMAIN_LABELS.language;

  const domainOptions = [domainLabel, ...Object.values(DOMAIN_LABELS).filter((label) => label !== domainLabel)].slice(0, 4);
  questions.push({
    question: `《${displayTitle}》属于下面哪个学习领域？`,
    options: domainOptions,
    correctIndex: domainOptions.indexOf(domainLabel),
    explanation: `《${displayTitle}》是一节${domainLabel}课。`,
  });

  const goals = (input.objectives || []).map(toText).filter(Boolean);
  if (goals.length > 0) {
    const options = [goals[0], ...GENERIC_GOAL_DISTRACTORS.filter((item) => item !== goals[0])].slice(0, 4);
    questions.push({
      question: `今天学习《${displayTitle}》，下面哪一项是本次的学习目标？`,
      options,
      correctIndex: 0,
      explanation: `本课的学习目标包括：${goals.slice(0, 2).join('、')}。`,
    });
  }

  return questions.filter((candidate) =>
    existing.every((item) => item.question !== candidate.question),
  );
}

function buildContentQuestions(content: any[]): QuizQuestion[] {
  const questions: QuizQuestion[] = [];
  const items = content.filter((item) => item && typeof item === 'object').slice(0, 4);
  const otherDescriptions = items
    .map((item) => firstSentence(item.text ?? item.description ?? item.meaning ?? item.lyrics))
    .filter(Boolean);

  for (const item of items) {
    const title = toText(item.title);
    if (!title) continue;

    const author = toText(item.composer ?? item.poet ?? item.author);
    if (author) {
      const options = [author, ...AUTHOR_DISTRACTORS.filter((name) => name !== author)].slice(0, 4);
      questions.push({
        question: `《${title}》是谁创作的？`,
        options,
        correctIndex: 0,
        explanation: `《${title}》的作者是${author}。`,
      });
    }

    const lyrics = toText(item.lyrics);
    if (lyrics) {
      const firstLine = firstSentence(lyrics, 30);
      const options = [firstLine, ...LYRIC_DISTRACTORS.filter((line) => line !== firstLine)].slice(0, 4);
      questions.push({
        question: `《${title}》的第一句歌词是什么？`,
        options,
        correctIndex: 0,
        explanation: `《${title}》的第一句是：${firstLine}。`,
      });
    }

    const steps = flattenList(
      item.steps ?? item.activities ?? item.tasks ?? item.hints ?? item.tools ?? item.prompts ?? item.skills,
    );
    if (steps.length > 0) {
      const correct = firstSentence(steps[0], 30);
      const options = [correct, ...steps.slice(1, 3).map((step) => firstSentence(step, 30)), ...GENERIC_STEP_DISTRACTORS]
        .filter((option) => option !== correct)
        .slice(0, 3);
      questions.push({
        question: `做《${title}》时，下面哪一项是我们要做的事？`,
        options: [correct, ...options],
        correctIndex: 0,
        explanation: `学习《${title}》时可以做：${steps.slice(0, 2).join('、')}。`,
      });
    }

    const numerals = Array.isArray(item.numbers)
      ? item.numbers
          .map((entry: unknown) => String(entry ?? '').trim())
          .map((entry: string) => entry.match(/^(\d+)\s*(.*)$/))
          .filter((match: RegExpMatchArray | null): match is RegExpMatchArray => Boolean(match))
      : [];
    if (numerals.length >= 3) {
      for (const match of numerals.slice(0, 2)) {
        const [, number, written] = match;
        const others = numerals
          .filter((entry: RegExpMatchArray) => entry[1] !== number)
          .map((entry: RegExpMatchArray) => entry[2])
          .filter(Boolean)
          .slice(0, 3);
        if (!written || others.length < 2) continue;
        questions.push({
          question: `数字 ${number} 写作哪一个？`,
          options: [written, ...others],
          correctIndex: 0,
          explanation: `数字 ${number} 写作“${written}”。`,
        });
      }
    }

    const patterns = Array.isArray(item.patterns) ? item.patterns.filter(Boolean) : [];
    if (patterns.length > 0) {
      const answers: string[] = Array.from(
        new Set(
          patterns
            .map((entry: any) => toText(entry?.answer))
            .filter((value): value is string => Boolean(value)),
        ),
      );
      for (const entry of patterns.slice(0, 3)) {
        const pattern = toText(entry?.pattern);
        const answer = toText(entry?.answer);
        if (!pattern || !answer) continue;
        const options = [
          answer,
          ...answers.filter((candidate) => candidate !== answer),
          '🐰',
          '🟩',
        ].slice(0, 4);
        if (options.length < 2) continue;
        questions.push({
          question: `规律「${pattern}」中，问号处应该填什么？`,
          options,
          correctIndex: 0,
          explanation: `这组图形按固定顺序重复，所以问号处是“${answer}”。`,
        });
      }
    }

    const description = firstSentence(item.text ?? item.description ?? item.meaning ?? item.content ?? item.result);
    if (description) {
      const distractors = otherDescriptions
        .filter((line) => line && line !== description)
        .slice(0, 3);
      while (distractors.length < 3) {
        const filler = FALLBACK_DESCRIPTION_DISTRACTORS[distractors.length];
        if (!filler || distractors.includes(filler)) break;
        distractors.push(filler);
      }
      const options = [description, ...distractors];
      questions.push({
        question: `《${title}》主要讲的是什么？`,
        options,
        correctIndex: 0,
        explanation: `《${title}》讲的是：${description}`,
      });
    }
  }

  return questions
    .map((question) => {
      const normalized = uniqueOptions(question.options, question.correctIndex);
      return { ...question, options: normalized.options, correctIndex: normalized.correctIndex };
    })
    .filter((question) => question.options.length >= 2 && question.correctIndex >= 0)
    .filter((question) => !isGenericQuizQuestion(question.question));
}

function supplementFromCurriculum(
  questions: QuizQuestion[],
  input: DeterministicActivityInput,
): QuizQuestion[] {
  if (questions.length >= 3) return questions;
  const seed = getCoursePackCurriculumSeed({
    topic: input.topic,
    ageGroup: input.ageGroup,
    domain: input.domain as any,
  });
  if (!seed) return questions;

  const supplemented = [...questions];
  for (const item of seed.quizItems) {
    const correctIndex = item.options.indexOf(item.answer);
    if (correctIndex < 0) continue;
    const normalized = uniqueOptions(item.options, correctIndex);
    if (normalized.options.length < 2 || normalized.correctIndex < 0) continue;
    if (supplemented.some((question) => question.question === item.question)) continue;
    supplemented.push({
      question: item.question,
      options: normalized.options,
      correctIndex: normalized.correctIndex,
      explanation: seed.outcomes[0],
    });
    if (supplemented.length >= 3) break;
  }
  return supplemented;
}

/**
 * Builds a practice activity purely from course JSON so default courses can be
 * seeded without LLM/TTS/network access. Returns null when fewer than three
 * non-generic questions can be derived — callers must treat that as a content
 * defect instead of publishing an empty game step.
 */
export function buildDeterministicActivity(
  input: DeterministicActivityInput,
): Record<string, any> | null {
  const content = Array.isArray(input.content) ? input.content.filter(Boolean) : [];
  const objectives = Array.isArray(input.objectives) ? input.objectives : [];

  const embedded = collectEmbeddedQuestions(content, 4);
  let questions = [...embedded, ...buildMetaQuestions(input, embedded)];
  questions = [...questions, ...buildContentQuestions(content)];
  questions = supplementFromCurriculum(questions, input);

  const deduped: QuizQuestion[] = [];
  const seen = new Set<string>();
  for (const question of questions) {
    if (seen.has(question.question)) continue;
    seen.add(question.question);
    deduped.push(question);
    if (deduped.length >= 5) break;
  }

  if (deduped.length < 3) return null;

  return {
    type: 'quiz',
    title: `${toText(input.title) || resolveTopicLabel(input.topic)} 小挑战`,
    topic: input.topic,
    ageGroup: input.ageGroup,
    questions: deduped,
  };
}

export function buildFallbackActivity(
  type: string,
  topic: string,
  ageGroup: string,
  domain?: string,
  label?: string,
): Record<string, any> {
  const displayLabel = resolveTopicLabel(topic, label);
  const curriculumSeed =
    ageGroup === '3-4' || ageGroup === '5-6'
      ? getCoursePackCurriculumSeed({ topic, ageGroup, domain: domain as any })
      : null;

  // 题型池会选到没有静态兜底的类型（tap_target 等）；降级到有种子的连线或测评，
  // 保证兜底 payload 与 type 字段始终匹配（assembleLesson 跟随 data.type）。
  if (!['quiz', 'matching', 'connection', 'fill_blank'].includes(type)) {
    type = curriculumSeed?.matchingPairs?.length ? 'connection' : 'quiz';
  }

  if (type === 'quiz') {
    const quizItems = curriculumSeed?.quizItems?.length
      ? curriculumSeed.quizItems.slice(0, 3)
      : [];

    return {
      type: 'quiz',
      title: `${displayLabel} 测评`,
      topic,
      ageGroup,
      questions:
        quizItems.length > 0
          ? quizItems.map((item, index) => ({
              question: item.question,
              options: item.options,
              correctIndex: Math.max(
                0,
                item.options.findIndex((option) => option === item.answer),
              ),
              explanation: curriculumSeed?.outcomes?.[index] || `${displayLabel}包含很多有趣的内容`,
            }))
          : [
              {
                question: `关于${displayLabel}，你学到了什么？`,
                options: ['新知识', '新技能', '新发现', '全部都是'],
                correctIndex: 3,
                explanation: `${displayLabel}包含很多有趣的内容`,
              },
              {
                question: `你觉得${displayLabel}最有趣的地方是？`,
                options: ['观察', '动手', '思考', '分享'],
                correctIndex: 0,
                explanation: '每个人都可以有自己的发现',
              },
              {
                question: `今天学习${displayLabel}后，你记住了什么？`,
                options: ['一个关键词', '一个故事', '一个游戏', '以上都有'],
                correctIndex: 3,
                explanation: '学习可以有很多收获',
              },
            ],
    };
  }

  if (type === 'matching') {
    const pairs = curriculumSeed?.matchingPairs?.length
      ? curriculumSeed.matchingPairs.slice(0, 4).map((pair, index) => ({
          id: `p${index + 1}`,
          left: pair.left,
          right: pair.right,
        }))
      : [];

    return {
      type: 'matching',
      title: `${displayLabel} 配对游戏`,
      topic,
      ageGroup,
      leftTitle: '概念',
      rightTitle: '对应',
      pairs:
        pairs.length > 0
          ? pairs
          : [
              { id: 'p1', left: '概念1', right: '对应内容1' },
              { id: 'p2', left: '概念2', right: '对应内容2' },
              { id: 'p3', left: '概念3', right: '对应内容3' },
            ],
    };
  }

  if (type === 'connection') {
    const pairs = curriculumSeed?.matchingPairs?.length
      ? curriculumSeed.matchingPairs.slice(0, 4)
      : [];
    const leftItems = pairs.map((pair, index) => ({
      id: `l${index + 1}`,
      label: pair.left,
    }));
    const rightItems = pairs.map((pair, index) => ({
      id: `r${index + 1}`,
      label: pair.right,
    }));
    const connections = pairs.map((pair, index) => ({
      left: `l${index + 1}`,
      right: `r${index + 1}`,
    }));

    if (pairs.length > 0) {
      return {
        type: 'connection',
        title: `${displayLabel} 连线练习`,
        topic,
        ageGroup,
        leftTitle: '概念',
        rightTitle: '对应',
        leftItems,
        rightItems,
        connections,
      };
    }
  }

  if (type === 'fill_blank') {
    const quizItems = curriculumSeed?.quizItems?.length
      ? curriculumSeed.quizItems.slice(0, 3)
      : [];
    const sentences = quizItems
      .map((item, index) => {
        const answer = item.answer;
        if (!answer || !item.question.includes(answer)) return null;
        return {
          id: `s${index + 1}`,
          text: item.question.replace(answer, '___'),
          answer,
          options: item.options,
          hint: curriculumSeed?.outcomes?.[index] || `${displayLabel}小提示`,
        };
      })
      .filter(Boolean);

    if (sentences.length > 0) {
      return {
        type: 'fill_blank',
        title: `${displayLabel} 填空练习`,
        topic,
        ageGroup,
        sentences,
      };
    }
  }

  return buildFallbackActivity('quiz', topic, ageGroup, domain, label);
}

export function resolveDeterministicGameType(domain?: string): ActivityType {
  const map: Record<string, string> = {
    language: 'fill_blank',
    math: 'quiz',
    science: 'connection',
  };
  const candidate = map[domain || ''] || 'matching';
  return (isActivityType(candidate) ? candidate : 'quiz') as ActivityType;
}