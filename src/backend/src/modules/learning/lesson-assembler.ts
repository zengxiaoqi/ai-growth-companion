import {
  isActivityType,
  type ActivityType,
} from '../../agent-framework/core/types/tool-metadata';
import {
  deriveDrawingSceneDocument,
  deriveExperimentSceneDocument,
  derivePracticeSceneDocument,
  deriveRoleplaySceneDocument,
  deriveWatchSceneDocument,
  deriveWriteSceneDocument,
  sanitizeDrawingModule,
  sanitizeExperimentModule,
  sanitizeRoleplayModule,
  sanitizeSceneDocument,
  type LessonSceneDocument,
} from './lesson-scene';
import { getDomainStepPlan, type LessonDomain, type OutputModuleType } from './domain-step-plan';
import { resolveDeterministicGameType } from './deterministic-activity';
import { resolveTopicLabel } from './topic-label';

export type LessonAssembleAgeGroup = '3-4' | '5-6';

export interface LessonStep {
  id: string;
  label: string;
  icon: string;
  order: number;
  module: {
    type: string;
    [key: string]: any;
  };
  assignmentId?: number;
}

export interface LessonQualityInfo {
  score: number;
  passed: boolean;
  warning: boolean;
  issues: string[];
  suggestions: string[];
  breakdown?: Record<string, number>;
  /** Structured quality-gate verdict (see lesson-quality-gates). */
  gate?: { tier: 'generated'; ok: boolean; issues: string[] };
}

export interface StructuredLessonContent {
  type: 'structured_lesson';
  version: 1;
  topic: string;
  ageGroup: LessonAssembleAgeGroup;
  domain?: LessonDomain;
  summary: string;
  outcomes: string[];
  sourceCoursePackId: number | null;
  steps: LessonStep[];
  parentGuide: {
    beforeClass: string[];
    duringClass: string[];
    afterClass: string[];
  };
  generatedAt: string;
  quality?: LessonQualityInfo;
  /** Set when generation cannot vouch for the draft without a parent review. */
  confirmation?: LessonConfirmationInfo;
}

export interface LessonConfirmationInfo {
  required: boolean;
  reasons: string[];
  confirmedAt?: string;
  confirmedWithWarnings?: boolean;
}

export interface AssembleLessonMeta {
  topic: string;
  /** Human-readable course title; keeps template copy free of topic slugs. */
  title?: string;
  ageGroup: LessonAssembleAgeGroup;
  domain?: LessonDomain;
  summary: string;
  outcomes: string[];
}

export function assembleStructuredLesson(
  coursePack: Record<string, any>,
  practiceData: Record<string, any> | null,
  meta: AssembleLessonMeta,
): StructuredLessonContent {
  const modules = coursePack.modules || {};
  const parentGuide = coursePack.parentGuide || {};
  const domain = ((coursePack.domain as LessonDomain) ||
    meta.domain ||
    'language') as LessonDomain;
  const plan = getDomainStepPlan(domain);
  const topicLabel = resolveTopicLabel(meta.topic, meta.title);
  const watchScene = resolveWatchScene(coursePack, topicLabel, domain);
  // 外层 activityType 必须跟随实际题型数据，否则渲染端按外层类型取题会拿到空题
  const dataType = practiceData?.type;
  const practiceType = isActivityType(dataType)
    ? dataType
    : resolveDeterministicGameType(domain);
  const practiceScene = resolvePracticeScene(coursePack, practiceData, practiceType, topicLabel);
  const speakingModule = resolveSpeakingModule(coursePack);

  const steps: LessonStep[] = [
    {
      id: 'watch',
      label: '看',
      icon: 'eye',
      order: 1,
      module: {
        type: 'video',
        scene: watchScene,
        visualStory: coursePack.visualStory || {},
        videoLesson: coursePack.videoLesson || {},
      },
    },
    {
      id: 'read',
      label: plan.step2.label,
      icon: plan.step2.icon,
      order: 2,
      module: {
        type: 'reading',
        reading: modules.reading || {},
      },
    },
    buildOutputStep(coursePack, plan.step3, topicLabel),
    ...(speakingModule
      ? [
          {
            id: 'speak',
            label: '说',
            icon: 'mic',
            order: 4,
            module: speakingModule,
          },
        ]
      : []),
    {
      id: 'practice',
      label: '练',
      icon: 'gamepad',
      order: speakingModule ? 5 : 4,
      module: {
        type: 'game',
        scene: practiceScene,
        game: {
          activityType: practiceType,
          activityData: practiceData || {},
        },
      },
    },
  ];

  return {
    type: 'structured_lesson',
    version: 1,
    topic: meta.topic,
    ageGroup: meta.ageGroup,
    domain,
    summary: meta.summary || `围绕${topicLabel}的四步综合课程`,
    outcomes: meta.outcomes || [],
    sourceCoursePackId: null,
    steps,
    parentGuide: {
      beforeClass: parentGuide.beforeClass || [],
      duringClass: parentGuide.duringClass || [],
      afterClass: parentGuide.afterClass || [],
    },
    generatedAt: new Date().toISOString(),
  };
}

function buildOutputStep(
  coursePack: Record<string, any>,
  plan: { label: string; icon: string; moduleType: OutputModuleType },
  topic: string,
): LessonStep {
  const modules = coursePack.modules || {};
  const base = { id: 'write', label: plan.label, icon: plan.icon, order: 3 };

  if (plan.moduleType === 'drawing') {
    const drawing = sanitizeDrawingModule(modules.drawing || coursePack.drawing, topic);
    return {
      ...base,
      module: {
        type: 'drawing',
        scene: resolveDrawingScene(coursePack, drawing, topic),
        drawing,
      },
    };
  }

  if (plan.moduleType === 'roleplay') {
    const roleplay = sanitizeRoleplayModule(modules.roleplay || coursePack.roleplay, topic);
    return {
      ...base,
      module: {
        type: 'roleplay',
        scene: resolveRoleplayScene(coursePack, roleplay, topic),
        roleplay,
      },
    };
  }

  if (plan.moduleType === 'experiment') {
    const experiment = sanitizeExperimentModule(
      modules.experiment || coursePack.experiment,
      topic,
    );
    return {
      ...base,
      module: {
        type: 'experiment',
        scene: resolveExperimentScene(coursePack, experiment, topic),
        experiment,
      },
    };
  }

  return {
    ...base,
    module: {
      type: 'writing',
      scene: resolveWriteScene(coursePack, topic),
      writing: modules.writing || {},
    },
  };
}

/**
 * Speaking/listening payloads used to be discarded here. Keep them as a
 * dedicated step whenever the course pack actually carries content; packs
 * without either module keep the four-step shape.
 */
function resolveSpeakingModule(
  coursePack: Record<string, any>,
): { type: 'speaking'; speaking: Record<string, any>; listening: Record<string, any> } | null {
  const speaking = coursePack?.modules?.speaking;
  const listening = coursePack?.modules?.listening;
  const hasSpeaking = hasModuleData(speaking);
  const hasListening = hasModuleData(listening);
  if (!hasSpeaking && !hasListening) return null;
  return {
    type: 'speaking',
    speaking: hasSpeaking ? speaking : {},
    listening: hasListening ? listening : {},
  };
}

function hasModuleData(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value as Record<string, unknown>).some((entry) => {
    if (Array.isArray(entry)) return entry.length > 0;
    if (typeof entry === 'string') return entry.trim().length > 0;
    return entry != null;
  });
}

function resolveWatchScene(
  coursePack: Record<string, any>,
  topic: string,
  domain?: string,
): LessonSceneDocument {
  return (
    sanitizeSceneDocument(coursePack?.watch?.scene, 'watch', 'playback') ||
    deriveWatchSceneDocument(
      {
        visualStory: coursePack.visualStory || {},
        videoLesson: coursePack.videoLesson || {},
      },
      topic,
      domain || coursePack.domain,
    )
  );
}

function resolveWriteScene(coursePack: Record<string, any>, topic: string): LessonSceneDocument {
  return (
    sanitizeSceneDocument(
      coursePack?.write?.scene || coursePack?.modules?.writing?.scene,
      'write',
      'guided_trace',
    ) || deriveWriteSceneDocument(coursePack?.modules?.writing || {}, topic)
  );
}

function resolveDrawingScene(
  coursePack: Record<string, any>,
  drawing: ReturnType<typeof sanitizeDrawingModule>,
  topic: string,
): LessonSceneDocument {
  return (
    sanitizeSceneDocument(
      coursePack?.draw?.scene || coursePack?.modules?.drawing?.scene,
      'draw',
      'free_draw',
    ) || deriveDrawingSceneDocument(drawing, topic)
  );
}

function resolveRoleplayScene(
  coursePack: Record<string, any>,
  roleplay: ReturnType<typeof sanitizeRoleplayModule>,
  topic: string,
): LessonSceneDocument {
  return (
    sanitizeSceneDocument(
      coursePack?.roleplay?.scene || coursePack?.modules?.roleplay?.scene,
      'roleplay',
      'dialogue',
    ) || deriveRoleplaySceneDocument(roleplay, topic)
  );
}

function resolveExperimentScene(
  coursePack: Record<string, any>,
  experiment: ReturnType<typeof sanitizeExperimentModule>,
  topic: string,
): LessonSceneDocument {
  return (
    sanitizeSceneDocument(
      coursePack?.experiment?.scene || coursePack?.modules?.experiment?.scene,
      'experiment',
      'simulation',
    ) || deriveExperimentSceneDocument(experiment, topic)
  );
}

function resolvePracticeScene(
  coursePack: Record<string, any>,
  practiceData: Record<string, any> | null,
  activityType: ActivityType,
  topic: string,
): LessonSceneDocument {
  return (
    sanitizeSceneDocument(coursePack?.practice?.scene, 'practice', 'activity_shell') ||
    derivePracticeSceneDocument(
      activityType,
      (practiceData || {
        type: activityType,
        title: `${topic} 互动练习`,
      }) as any,
      topic,
    )
  );
}