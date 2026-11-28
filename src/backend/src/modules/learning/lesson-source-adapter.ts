import {
  buildDeterministicActivity,
  buildFallbackActivity,
} from './deterministic-activity';
import { assembleStructuredLesson } from './lesson-assembler';
import {
  deriveDrawingModuleFromContent,
  deriveExperimentModuleFromContent,
  deriveRoleplayModuleFromContent,
  deriveWritingModuleFromContent,
} from './content-derived-modules';
import {
  buildProcedurePlan,
  MIN_PROCEDURE_STEPS,
  type ProcedurePlan,
} from './procedure-plan';
import { getDomainStepPlan, type OutputModuleType } from './domain-step-plan';

export type AdaptAgeGroup = '3-4' | '5-6';

export interface AdaptLegacyCourseOptions {
  ageGroup: AdaptAgeGroup;
  domain: string;
  topic: string;
  title: string;
}

export interface AdaptedCourseInput {
  coursePack: Record<string, any>;
  practiceData: Record<string, any>;
  meta: {
    topic: string;
    title: string;
    ageGroup: AdaptAgeGroup;
    domain: string;
    summary: string;
    outcomes: string[];
  };
  deterministicPractice: boolean;
}

function toText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function firstSentence(value: unknown, maxLength = 80): string {
  const text = toText(value).replace(/\s+/g, ' ');
  if (!text) return '';
  const cut = text.split(/[。！？!?；;\n]/).map((part) => part.trim()).find(Boolean) || text;
  return cut.length > maxLength ? `${cut.slice(0, maxLength)}…` : cut;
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

function contentBody(item: Record<string, any>): string {
  const direct = [item.text, item.description, item.meaning, item.lyrics, item.content, item.result]
    .map(toText)
    .find(Boolean);
  if (direct) return direct;
  const listed = flattenList(
    item.steps ?? item.activities ?? item.tasks ?? item.hints ?? item.tools ?? item.prompts ?? item.skills,
  );
  return listed.length > 0 ? listed.join('、') : '';
}

function buildReadingModule(
  data: Record<string, any>,
  options: AdaptLegacyCourseOptions,
): Record<string, any> {
  const items = Array.isArray(data.content) ? data.content.filter(Boolean) : [];
  const paragraphs = items
    .map((item: Record<string, any>) => {
      const title = toText(item.title);
      const body = contentBody(item);
      if (!title && !body) return '';
      if (!title) return firstSentence(body, 120);
      return body ? `${title}：${firstSentence(body, 120)}` : title;
    })
    .filter(Boolean);

  const goal = Array.isArray(data.objectives) && data.objectives.length > 0
    ? toText(data.objectives[0])
    : `认识${options.title}`;

  const text = [
    `今天我们一起学习《${options.title}》。`,
    ...paragraphs,
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    goal,
    text,
    questions: [],
  };
}

function buildContentScenes(
  data: Record<string, any>,
  options: AdaptLegacyCourseOptions,
): Record<string, any>[] {
  const items = Array.isArray(data.content) ? data.content.filter(Boolean) : [];
  const scenes: Record<string, any>[] = [];
  for (const item of items) {
    const title = toText(item.title);
    if (!title) continue;
    const body = contentBody(item);
    scenes.push({
      scene: title,
      narration: `我们一起看看《${title}》。${firstSentence(body, 80)}`.trim(),
      onScreenText: title,
      durationSec: 12,
      sceneRole: 'content',
      ...(toText(item.imagePrompt) ? { imagePrompt: toText(item.imagePrompt) } : {}),
    });
    if (scenes.length >= 3) break;
  }

  if (scenes.length === 0) {
    const objectives = (Array.isArray(data.objectives) ? data.objectives : [])
      .map(toText)
      .filter(Boolean);
    scenes.push({
      scene: `认识${options.title}`,
      narration: objectives.length > 0
        ? `今天我们要学习：${objectives.slice(0, 2).join('、')}。`
        : `今天我们一起认识《${options.title}》。`,
      onScreenText: options.title,
      durationSec: 12,
      sceneRole: 'content',
    });
  }

  return scenes;
}

function cloneScene(scene: Record<string, any>): Record<string, any> {
  return {
    ...scene,
    ...(scene?.visual && typeof scene.visual === 'object'
      ? { visual: { ...scene.visual } }
      : {}),
  };
}

/**
 * Attaches explicit procedure steps to one existing scene (welcome/summary
 * scenes stay untouched and the scene count never changes). The step visual
 * only extends the chosen scene; narration/audio stay as authored so
 * pre-generated narration assets keep matching their text.
 */
function applyProcedureSteps(
  scenes: Record<string, any>[],
  plan: ProcedurePlan,
): Record<string, any>[] {
  if (plan.steps.length < MIN_PROCEDURE_STEPS || scenes.length === 0) return scenes;
  const hasFrame = scenes.length >= 3;
  const pool: number[] = [];
  for (let index = hasFrame ? 1 : 0; index < (hasFrame ? scenes.length - 1 : scenes.length); index++) {
    pool.push(index);
  }
  if (pool.length === 0) {
    for (let index = 0; index < scenes.length; index++) pool.push(index);
  }

  let targetIndex = pool[Math.floor(pool.length / 2)];
  if (plan.topicTitle) {
    const matched = pool.find(
      (index) => toText(scenes[index]?.title || scenes[index]?.scene) === plan.topicTitle,
    );
    if (matched !== undefined) targetIndex = matched;
  }

  const target = scenes[targetIndex];
  scenes[targetIndex] = {
    ...target,
    visual: {
      ...(target?.visual && typeof target.visual === 'object' ? target.visual : {}),
      steps: plan.steps,
    },
  };
  return scenes;
}

/**
 * Builds the domain-specific output module (roleplay / drawing / experiment /
 * writing) from the course JSON's own `content` blocks so the 演/画/做/写 step
 * talks about the actual lesson instead of a generic skeleton.
 */
function buildOutputModule(
  data: Record<string, any>,
  options: AdaptLegacyCourseOptions,
): { type: OutputModuleType; module: Record<string, any> } | null {
  const content = Array.isArray(data.content) ? data.content.filter(Boolean) : [];
  const moduleType = getDomainStepPlan(options.domain).step3.moduleType;
  const derive = {
    roleplay: deriveRoleplayModuleFromContent,
    drawing: deriveDrawingModuleFromContent,
    experiment: deriveExperimentModuleFromContent,
    writing: deriveWritingModuleFromContent,
  }[moduleType];
  const module = derive({ title: options.title, content });
  return module ? { type: moduleType, module } : null;
}

function buildVisualStory(
  data: Record<string, any>,
  options: AdaptLegacyCourseOptions,
): Record<string, any> {
  const originals = Array.isArray(data.visualStory?.scenes)
    ? data.visualStory.scenes.filter(Boolean)
    : [];
  const plan = buildProcedurePlan(data);

  if (originals.length >= 3) {
    return {
      style: toText(data.visualStory?.style) || 'colorful-educational',
      scenes: applyProcedureSteps(originals.map(cloneScene), plan),
    };
  }

  const intro = originals[0] || {
    scene: `认识${options.title}`,
    narration: `欢迎来到《${options.title}》。我们一起来看看今天要学什么。`,
    onScreenText: options.title,
    durationSec: 10,
  };
  const summary = originals.length > 1
    ? originals[originals.length - 1]
    : {
        scene: '小结',
        narration: `今天的《${options.title}》就到这里，你最喜欢哪一部分？`,
        onScreenText: '小结',
        durationSec: 10,
      };

  return {
    style: toText(data.visualStory?.style) || 'colorful-educational',
    scenes: applyProcedureSteps(
      [intro, ...buildContentScenes(data, options), summary],
      plan,
    ),
  };
}

/**
 * Converts a legacy `src/content` course JSON into the inputs expected by the
 * shared lesson assembler. Deterministic: no LLM/TTS/network access, so it can
 * run during seeding and in the content doctor.
 */
export interface StructuredLessonBuildResult {
  lesson: Record<string, any>;
  deterministicPractice: boolean;
}

/**
 * Produces the runtime `structured_lesson` for a course JSON: hand-authored
 * `lesson` wins, otherwise deterministic assembly from legacy fields. Shared by
 * the seeder and the content doctor so startup and CI validate the same thing.
 */
export function buildStructuredLessonFromCourseJson(
  data: Record<string, any>,
  options: AdaptLegacyCourseOptions,
): StructuredLessonBuildResult {
  if (data?.lesson && typeof data.lesson === 'object') {
    return {
      lesson: { ...data.lesson, type: 'structured_lesson', version: 1 },
      deterministicPractice: false,
    };
  }

  const adapted = adaptLegacyCourse(data, options);
  return {
    lesson: assembleStructuredLesson(adapted.coursePack, adapted.practiceData, {
      ...adapted.meta,
      domain: adapted.meta.domain as any,
    }) as unknown as Record<string, any>,
    deterministicPractice: adapted.deterministicPractice,
  };
}

export function adaptLegacyCourse(
  data: Record<string, any>,
  options: AdaptLegacyCourseOptions,
): AdaptedCourseInput {
  const objectives = (Array.isArray(data.objectives) ? data.objectives : [])
    .map(toText)
    .filter(Boolean);

  const deterministic = buildDeterministicActivity({
    topic: options.topic,
    title: options.title,
    ageGroup: options.ageGroup,
    domain: options.domain,
    content: Array.isArray(data.content) ? data.content : [],
    objectives,
  });
  const practiceData = deterministic || buildFallbackActivity(
    'quiz',
    options.topic,
    options.ageGroup,
    options.domain,
    options.title,
  );

  const summary = objectives.length > 0
    ? `围绕${objectives.slice(0, 2).join('、')}展开的四步学习`
    : `《${options.title}》的四步学习`;

  const reading = buildReadingModule(data, options);
  const visualStory = buildVisualStory(data, options);
  const outputModule = buildOutputModule(data, options);

  return {
    coursePack: {
      domain: options.domain,
      summary,
      outcomes: objectives,
      modules: {
        reading,
        ...(outputModule
          ? { [outputModule.type]: outputModule.module }
          : {}),
      },
      visualStory,
      ...(data.videoLesson ? { videoLesson: data.videoLesson } : {}),
    },
    practiceData,
    meta: {
      topic: options.topic,
      title: options.title,
      ageGroup: options.ageGroup,
      domain: options.domain,
      summary,
      outcomes: objectives,
    },
    deterministicPractice: Boolean(deterministic),
  };
}