import { ACTIVITY_TYPE_SET } from '../../agent-framework/core/types/tool-metadata';
import { isGenericQuizQuestion } from './deterministic-activity';
import { isAsciiSlug } from './topic-label';

export type LessonQualityTier = 'structural' | 'rich' | 'generated';

export type LessonMediaPolicy = 'audio_required' | 'image_required' | 'any_media' | 'none';

export interface LessonQualityIssue {
  code: string;
  message: string;
  stepId?: string;
}

export interface LessonQualityStats {
  stepCount: number;
  watchSceneCount: number;
  practiceItemCount: number;
  mediaCount: number;
  genericQuestionCount: number;
  procedureStepCount: number;
}

export interface LessonQualityReport {
  tier: LessonQualityTier;
  ok: boolean;
  issues: LessonQualityIssue[];
  warnings: LessonQualityIssue[];
  stats: LessonQualityStats;
}

export interface ValidateLessonOptions {
  mediaPolicy?: LessonMediaPolicy;
  allowedExternalUrls?: string[];
  /** Marks hands-on courses whose watch step should carry procedure cards. */
  procedure?: 'required' | 'none';
  /** Source topic; flags copy that still interpolates a raw filename slug. */
  topic?: string;
}

const REQUIRED_STEP_IDS = ['watch', 'read', 'write', 'practice'] as const;

const GENERIC_NARRATION_PATTERNS = [
  /^小朋友好[！!,，]?\s*今天我们(一起)?(来)?(学习|认识|探索|欣赏)/,
  /今天我们(已经)?学了?.*(下次|再见)/,
  /下次我们再一起学习/,
  /准备好了吗？?让我们开始吧/,
];

const DEFAULT_EXTERNAL_URL_ALLOWLIST: string[] = [];

function isGenericNarration(narration: string): boolean {
  const text = narration.trim();
  if (!text) return false;
  return GENERIC_NARRATION_PATTERNS.some((pattern) => pattern.test(text));
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const entry of value) collectStrings(entry, out);
  } else if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) collectStrings(entry, out);
  }
  return out;
}

function countPracticeItems(data: Record<string, any> | null | undefined): number {
  if (!data || typeof data !== 'object') return 0;
  if (Array.isArray(data.questions)) return data.questions.length;
  if (Array.isArray(data.sentences)) return data.sentences.length;
  if (Array.isArray(data.pairs)) return data.pairs.length;
  if (Array.isArray(data.leftItems) && Array.isArray(data.rightItems)) {
    return Math.min(data.leftItems.length, data.rightItems.length);
  }
  if (Array.isArray(data.items)) return data.items.length;
  if (Array.isArray(data.rounds)) return data.rounds.length;
  if (Array.isArray(data.tasks)) return data.tasks.length;
  return 0;
}

function countGenericQuizQuestions(data: Record<string, any> | null | undefined): number {
  if (!data || !Array.isArray(data.questions)) return 0;
  return data.questions.filter((question: any) => {
    const text = typeof question?.question === 'string' ? question.question : question?.q;
    return isGenericQuizQuestion(String(text || ''));
  }).length;
}

function readMedia(scene: Record<string, any>): Array<Record<string, any>> {
  const media = scene?.media || scene?.visual?.media;
  if (!media || typeof media !== 'object') return [];
  return [media.audio, media.image].filter(
    (entry): entry is Record<string, any> => Boolean(entry && typeof entry === 'object'),
  );
}

export function validateStructuredLesson(
  lesson: Record<string, any> | null | undefined,
  tier: LessonQualityTier = 'structural',
  options: ValidateLessonOptions = {},
): LessonQualityReport {
  const issues: LessonQualityIssue[] = [];
  const warnings: LessonQualityIssue[] = [];
  const add = (code: string, message: string, stepId?: string) => {
    if (issues.some((issue) => issue.code === code && issue.stepId === stepId)) return;
    issues.push({ code, message, stepId });
  };

  const stats: LessonQualityStats = {
    stepCount: 0,
    watchSceneCount: 0,
    practiceItemCount: 0,
    mediaCount: 0,
    genericQuestionCount: 0,
    procedureStepCount: 0,
  };

  if (!lesson || typeof lesson !== 'object') {
    add('LESSON_MISSING', '课程内容为空或不是对象');
    return { tier, ok: false, issues, warnings, stats };
  }
  if (lesson.type !== 'structured_lesson') {
    add('LESSON_TYPE', `课程类型应为 structured_lesson，实际为 ${String(lesson.type)}`);
  }

  const steps = Array.isArray(lesson.steps) ? lesson.steps : [];
  stats.stepCount = steps.length;
  if (steps.length < REQUIRED_STEP_IDS.length) {
    add('STEPS_INCOMPLETE', `四步课程不完整：实际 ${steps.length} 步`);
  }

  const stepById = new Map<string, Record<string, any>>();
  for (const step of steps) {
    const id = String(step?.id || '');
    if (id) stepById.set(id, step);
  }
  for (const requiredId of REQUIRED_STEP_IDS) {
    if (!stepById.has(requiredId)) {
      add('STEP_MISSING', `缺少步骤 ${requiredId}`, requiredId);
    }
  }

  for (const step of steps) {
    const id = String(step?.id || '');
    const module = step?.module;
    if (!module || typeof module !== 'object' || Array.isArray(module)) {
      add('MODULE_MISSING', `步骤 ${id || '(unknown)'} 的 module 为空`, id);
      continue;
    }
    if (!module.type) {
      add('MODULE_TYPE_MISSING', `步骤 ${id || '(unknown)'} 的 module.type 为空`, id);
    }
  }

  const watch = stepById.get('watch');
  const watchScenes = Array.isArray(watch?.module?.scene?.scenes)
    ? watch.module.scene.scenes
    : [];
  stats.watchSceneCount = watchScenes.length;
  if (watchScenes.length < 3) {
    add('WATCH_SCENES', `看步骤场景不足 3 幕：实际 ${watchScenes.length} 幕`, 'watch');
  }
  for (const [index, scene] of watchScenes.entries()) {
    const narration = String(scene?.narration || '').trim();
    const onScreen = String(scene?.onScreenText || '').trim();
    if (!narration && !onScreen) {
      add('WATCH_SCENE_EMPTY', `看步骤第 ${index + 1} 幕没有旁白和屏显文字`, 'watch');
    }
  }
  const nonGenericScenes = watchScenes.filter(
    (scene: any) => !isGenericNarration(String(scene?.narration || '')),
  );
  if (watchScenes.length > 0 && nonGenericScenes.length === 0) {
    add('WATCH_GENERIC', '看步骤全部是通用片头/片尾旁白，缺少本课内容', 'watch');
  }

  const procedureStepCount = watchScenes.reduce((max: number, scene: any) => {
    const steps = Array.isArray(scene?.visual?.steps) ? scene.visual.steps : [];
    const valid = steps.filter((step: any) => String(step?.label || '').trim()).length;
    return Math.max(max, valid);
  }, 0);
  stats.procedureStepCount = procedureStepCount;
  if (options.procedure === 'required' && procedureStepCount < 3) {
    // Not an issue on purpose: legacy courses without step data must keep
    // seeding as structured lessons; doctor surfaces the gap for content work.
    warnings.push({
      code: 'PROCEDURE_STEPS_MISSING',
      message: `操作类课程缺少步骤卡：看步骤最多只有 ${procedureStepCount} 步（需要 ≥3）`,
      stepId: 'watch',
    });
  }

  if (isAsciiSlug(options.topic)) {
    const slug = String(options.topic).trim();
    const slugPattern = new RegExp(
      `(^|[^a-z0-9])${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`,
      'i',
    );
    // Only Chinese sentences count: identifiers, URLs and template ids are
    // ASCII-only, so a slug inside CJK copy is the leak we care about.
    const leaked = collectStrings(steps).find((value) => {
      if (!/[\u4e00-\u9fa5]/.test(value)) return false;
      return value.trim().toLowerCase() !== slug.toLowerCase() && slugPattern.test(value);
    });
    if (leaked) {
      warnings.push({
        code: 'TOPIC_SLUG_IN_COPY',
        message: `课程文案仍出现主题 slug "${slug}"：${leaked.trim().slice(0, 60)}`,
      });
    }
  }

  const read = stepById.get('read');
  const readingText = String(read?.module?.reading?.text || '').trim();
  if (readingText.length < 10) {
    add('READ_TEXT_MISSING', '读步骤缺少正文内容', 'read');
  }

  const practice = stepById.get('practice');
  const game = practice?.module?.game || {};
  const activityData = game.activityData || {};
  const activityType = String(activityData.type || game.activityType || '');
  stats.practiceItemCount = countPracticeItems(activityData);
  stats.genericQuestionCount = countGenericQuizQuestions(activityData);

  if (!activityType || !ACTIVITY_TYPE_SET.has(activityType)) {
    add(
      'PRACTICE_TYPE',
      `练步骤题型未注册：${activityType || '(empty)'}`,
      'practice',
    );
  }
  if (stats.practiceItemCount < 3) {
    add(
      'PRACTICE_ITEMS',
      `练步骤题目不足 3 道：实际 ${stats.practiceItemCount} 道`,
      'practice',
    );
  }
  if (
    activityType === 'quiz' &&
    stats.practiceItemCount > 0 &&
    stats.genericQuestionCount === stats.practiceItemCount
  ) {
    add('PRACTICE_GENERIC', '练步骤全部是通用题，未从课程内容派生', 'practice');
  }

  let mediaCount = 0;
  for (const scene of watchScenes) {
    mediaCount += readMedia(scene).length;
  }
  stats.mediaCount = mediaCount;

  const allowlist = [
    ...DEFAULT_EXTERNAL_URL_ALLOWLIST,
    ...(options.allowedExternalUrls || []),
  ];
  const urls = collectStrings(lesson).filter((value) => /^https?:\/\//i.test(value));
  for (const url of new Set(urls)) {
    if (!allowlist.some((prefix) => url.startsWith(prefix))) {
      add('EXTERNAL_URL', `课程引用了未授权的外部链接：${url}`);
    }
  }

  if (tier === 'rich' || tier === 'generated') {
    if (mediaCount < 1) {
      add('MEDIA_MISSING', '富内容课程至少需要一个音频或图片资产');
    }
    for (const scene of watchScenes) {
      for (const media of readMedia(scene)) {
        if (!String(media.licenseRef || '').trim()) {
          add('MEDIA_LICENSE', '媒体资产缺少 licenseRef');
        }
        if (!String(media.url || '').trim()) {
          add('MEDIA_URL', '媒体资产缺少可播放 URL');
        }
      }
    }

    const policy = options.mediaPolicy || 'none';
    const hasAudio = watchScenes.some((scene: any) =>
      Boolean((scene?.media || scene?.visual?.media)?.audio?.url),
    );
    const hasImage = watchScenes.some((scene: any) =>
      Boolean((scene?.media || scene?.visual?.media)?.image?.url),
    );
    if (policy === 'audio_required' && !hasAudio) {
      add('MEDIA_POLICY_AUDIO', '课程声明 audio_required，但缺少可播放音频');
    }
    if (policy === 'image_required' && !hasImage) {
      add('MEDIA_POLICY_IMAGE', '课程声明 image_required，但缺少图片');
    }
    if (policy === 'any_media' && !hasAudio && !hasImage) {
      add('MEDIA_POLICY_ANY', '课程声明 any_media，但缺少任何媒体');
    }
  }

  if (tier === 'generated') {
    const guide = lesson.parentGuide || {};
    const guideEntries = [
      ...(Array.isArray(guide.beforeClass) ? guide.beforeClass : []),
      ...(Array.isArray(guide.duringClass) ? guide.duringClass : []),
      ...(Array.isArray(guide.afterClass) ? guide.afterClass : []),
    ].filter((entry) => String(entry || '').trim());
    if (guideEntries.length === 0) {
      add('PARENT_GUIDE_MISSING', 'AI 生成课缺少家长指导内容');
    }
    if (!String(lesson.summary || '').trim()) {
      add('SUMMARY_MISSING', 'AI 生成课缺少课程简介');
    }
  }

  return { tier, ok: issues.length === 0, issues, warnings, stats };
}