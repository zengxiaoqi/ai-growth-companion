import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import useSWR from 'swr';
import { motion, AnimatePresence } from 'motion/react';
import { useNavigate } from 'react-router-dom';
import {
  Settings,
  Flag,
  Play,
  BookOpen,
  ClipboardList,
  Star,
  AlertCircle,
  Sparkles,
  ChevronDown,
  MessageCircle,
  Calculator,
  Microscope,
  Palette,
  Users,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Wand2,
  Trophy,
  ClipboardCheck,
  ChevronUp,
  ArrowsRightLeft,
  Lock,
  X,
  type LucideIcon,
} from '@/icons';
import { cn } from '../lib/utils';
import { useAuth } from '../contexts/AuthContext';
import api from '../services/api';
import type {
  Content,
  Recommendation,
  Assignment,
  AchievementDisplay,
  GrowthReport,
} from '@/types';
import EmergencyCallDialog from './EmergencyCallDialog';
import ChildThemeQuickSwitch from './ChildThemeQuickSwitch';
import {
  BigSubjectGrid,
  ChildHomeHero,
  DiscoveryCards,
  type PrimaryTask,
  type SubjectKey,
} from './ChildHomeExperience';
import { normalizeActivityData, normalizeActivityType } from './ai-chat/activity-normalizer';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { useChildDensity } from '@/hooks/useChildDensity';

interface StudentDashboardProps {
  onBack: () => void;
  onOpenContent: (contentId: number) => void;
  onOpenAchievements: () => void;
  onOpenSettings: () => void;
  onOpenCompanion: () => void;
  onOpenAssignment?: (assignment: Assignment) => void;
}

type DomainKey = Content['domain'];

interface DomainMeta {
  icon: LucideIcon;
  color: string;
  iconColor: string;
  label: string;
  radarColor: string;
}

const DOMAIN_META: Record<DomainKey, DomainMeta> = {
  language: {
    icon: MessageCircle,
    color: 'bg-secondary-container',
    iconColor: 'text-on-secondary-container',
    label: '语言',
    radarColor: 'var(--color-domain-language)',
  },
  math: {
    icon: Calculator,
    color: 'bg-tertiary-container',
    iconColor: 'text-on-tertiary-container',
    label: '数学',
    radarColor: 'var(--color-domain-math)',
  },
  science: {
    icon: Microscope,
    color: 'bg-primary-container',
    iconColor: 'text-on-primary-container',
    label: '科学',
    radarColor: 'var(--color-domain-science)',
  },
  art: {
    icon: Palette,
    color: 'bg-surface-container-highest',
    iconColor: 'text-on-surface',
    label: '艺术',
    radarColor: 'var(--color-domain-art)',
  },
  social: {
    icon: Users,
    color: 'bg-danger-container',
    iconColor: 'text-on-danger-container',
    label: '社会',
    radarColor: 'var(--color-domain-social)',
  },
};

const DOMAIN_ORDER: DomainKey[] = ['language', 'math', 'science', 'art', 'social'];
const BASE_SKILLS = ['看', '听', '说'];
const ACTIVITY_LABELS: Record<string, string> = {
  quiz: '测评',
  true_false: '判断',
  fill_blank: '填空',
  matching: '配对',
  connection: '连线',
  sequencing: '排序',
  puzzle: '拼图',
  drag_sort: '分类',
  memory_flip: '翻牌',
  pattern_next: '规律',
  trace_path: '描红',
  color_fill: '涂色',
  tap_target: '听指令',
};

const ACHIEVEMENT_ICONS: Record<string, string> = {
  first_lesson: '\u{1F4DA}',
  daily_goal: '\u{1F3AF}',
  week_streak: '\u{1F525}',
  language_master: '\u{1F4D6}',
  math_wizard: '\u{1F522}',
  science_explorer: '\u{1F52C}',
  first_homework: '\u{1F4DD}',
  homework_streak_3: '\u{270F}\u{FE0F}',
  homework_streak_7: '\u{1F3C6}',
  perfect_homework: '\u{1F4AF}',
  homework_master_10: '\u{1F451}',
  first_activity: '\u{1F3AE}',
  activity_streak_5: '\u{2B50}',
  activity_master_20: '\u{1F31F}',
  perfect_activity: '\u{1F3AF}',
  art_talent: '\u{1F3A8}',
  social_star: '\u{1F91D}',
  daily_learner: '\u{1F4C5}',
  explorer_5: '\u{1F5FA}\u{FE0F}',
};

interface CurriculumItem {
  domain: DomainKey;
  category: string;
  color: string;
  iconColor: string;
  icon: LucideIcon;
  topics: string[];
  skills: string[];
}

const toCurriculumItem = (content: Content): CurriculumItem => {
  const meta = DOMAIN_META[content.domain];
  return {
    domain: content.domain,
    category: meta.label,
    color: meta.color,
    iconColor: meta.iconColor,
    icon: meta.icon,
    topics: content.topic ? [content.topic] : [],
    skills: BASE_SKILLS,
  };
};

export default function StudentDashboard({
  onBack: _onBack,
  onOpenContent,
  onOpenAchievements,
  onOpenSettings,
  onOpenCompanion,
  onOpenAssignment,
}: StudentDashboardProps) {
  const { user, switchToParentMode } = useAuth();
  const navigate = useNavigate();
  const reducedMotion = useReducedMotion();
  const [ageGroup, setAgeGroup] = useState<'3-4' | '5-6'>('3-4');
  const ageRange: '3-4' | '5-6' = user?.age && user.age >= 5 ? '5-6' : '3-4';

  // Switch to parent mode state
  const [showSwitchDialog, setShowSwitchDialog] = useState(false);
  const [parentPassword, setParentPassword] = useState('');
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);

  const { data: contentsData, isLoading } = useSWR(
    ['contents', ageRange],
    ([, ar]) => api.getContents({ ageRange: ar }),
    { fallbackData: [] as Content[] },
  );
  const contents = contentsData || [];

  const { data: recommendationsData, isLoading: isLoadingRecs } = useSWR(
    user?.id ? ['recommendations', user.id, ageRange] : null,
    ([, userId, ar]) => api.getRecommendations({ userId, ageRange: ar }),
    { fallbackData: [] as Recommendation[] },
  );
  const recommendations = recommendationsData || [];

  const [pendingAssignments, setPendingAssignments] = useState<Assignment[]>([]);
  const [showEmergencyDialog, setShowEmergencyDialog] = useState(false);
  const [showAllTasks, setShowAllTasks] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [activeRecIndex, setActiveRecIndex] = useState(0);
  const recommendationsRef = useRef<HTMLElement>(null);
  const curriculumRef = useRef<HTMLElement>(null);

  const [achievements, setAchievements] = useState<AchievementDisplay[]>([]);
  const [showAllAchievements, setShowAllAchievements] = useState(false);
  const [achievementRefresh, setAchievementRefresh] = useState(0);
  const [radarData, setRadarData] = useState<Record<string, number>>({});
  const [selectedDomain, setSelectedDomain] = useState<string | null>(null);
  const [learningError, setLearningError] = useState<string | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    // Resolve the child ID: child users load their own, parent users need to pick a child
    const targetChildId = user.type === 'child' ? user.id : undefined;
    if (targetChildId == null) return;
    api
      .getChildAssignments(targetChildId)
      .then((assignments) => {
        console.log(
          '[StudentDashboard] Loaded assignments:',
          assignments.length,
          'pending:',
          assignments.filter((a) => a.status === 'pending').length,
          'userId:',
          user.id,
          'userType:',
          user.type,
        );
        setPendingAssignments(assignments.filter((a) => a.status === 'pending'));
      })
      .catch((err) => {
        console.error('[StudentDashboard] Failed to load assignments:', err);
      });
  }, [user?.id, user?.type]);

  const refreshAchievements = useCallback(() => {
    if (!user?.id) return;
    api
      .getAchievementDisplays(user.id)
      .then((data) => {
        setAchievements(data);
      })
      .catch(() => {});
  }, [user?.id]);

  useEffect(() => {
    refreshAchievements();
  }, [refreshAchievements, achievementRefresh]);

  useEffect(() => {
    const handler = () => setAchievementRefresh((n) => n + 1);
    window.addEventListener('achievements-updated', handler);
    return () => window.removeEventListener('achievements-updated', handler);
  }, []);

  useEffect(() => {
    if (!user?.id) return;
    api
      .getReport({ userId: user.id, period: 'weekly' })
      .then((report: GrowthReport) => {
        if (report.skillProgress) setRadarData(report.skillProgress);
      })
      .catch(() => {});
  }, [user?.id]);

  const safeContents = useMemo(() => (Array.isArray(contents) ? contents : []), [contents]);

  const curriculumData = useMemo(
    () => ({
      '3-4': safeContents.filter((c) => c.ageRange === '3-4').map(toCurriculumItem),
      '5-6': safeContents.filter((c) => c.ageRange === '5-6').map(toCurriculumItem),
    }),
    [safeContents],
  );

  const contentById = useMemo(() => {
    const map = new Map<number, Content>();
    safeContents.forEach((item) => map.set(item.id, item));
    return map;
  }, [safeContents]);

  const isStructuredLessonAssignment = useCallback(
    (assignment: Assignment) => {
      if (!assignment.contentId) return false;
      const linkedContent = contentById.get(assignment.contentId);
      return !linkedContent || linkedContent.contentType === 'structured_lesson';
    },
    [contentById],
  );

  const lessonTodoEntries = useMemo(() => {
    const seen = new Set<number>();
    const list: Array<{ contentId: number; title: string; topic?: string }> = [];

    for (const assignment of pendingAssignments) {
      if (!isStructuredLessonAssignment(assignment) || !assignment.contentId) continue;
      if (seen.has(assignment.contentId)) continue;

      const linkedContent = contentById.get(assignment.contentId);
      const topic =
        (typeof assignment.activityData?.topic === 'string' &&
          assignment.activityData.topic.trim()) ||
        (typeof linkedContent?.topic === 'string' && linkedContent.topic.trim()) ||
        undefined;
      const title = linkedContent?.title || (topic ? `${topic} 六步课程` : '六步学习课程');

      seen.add(assignment.contentId);
      list.push({
        contentId: assignment.contentId,
        title,
        topic,
      });
    }

    return list;
  }, [contentById, isStructuredLessonAssignment, pendingAssignments]);

  const standaloneAssignments = useMemo(
    () => pendingAssignments.filter((assignment) => !isStructuredLessonAssignment(assignment)),
    [isStructuredLessonAssignment, pendingAssignments],
  );

  // Debug: log rendering state
  useEffect(() => {
    console.log(
      '[StudentDashboard] pendingAssignments:',
      pendingAssignments.length,
      'lessonTodoEntries:',
      lessonTodoEntries.length,
      'standaloneAssignments:',
      standaloneAssignments.length,
      'standaloneIds:',
      standaloneAssignments.map((a) => a.id),
    );
  }, [
    pendingAssignments.length,
    lessonTodoEntries.length,
    standaloneAssignments.length,
    standaloneAssignments,
  ]);

  const domainContentId = useMemo(() => {
    const next: Partial<Record<DomainKey, number>> = {};
    for (const content of safeContents) {
      if (!(content.domain in next)) {
        next[content.domain] = content.id;
      }
    }
    return next;
  }, [safeContents]);

  const dailyMission = useMemo(() => {
    if (lessonTodoEntries.length > 0) {
      const firstLesson = contentById.get(lessonTodoEntries[0].contentId);
      return {
        title: firstLesson?.title || lessonTodoEntries[0].title,
        progress: 48,
        thumbnail: firstLesson?.thumbnail || firstLesson?.mediaUrls?.[0],
      };
    }

    if (safeContents.length > 0) {
      return {
        title: safeContents[0].title,
        progress: pendingAssignments.length > 0 ? 48 : 60,
        thumbnail: safeContents[0].thumbnail || safeContents[0].mediaUrls?.[0],
      };
    }

    return {
      title: '今日探索任务',
      progress: 60,
      thumbnail: undefined,
    };
  }, [contentById, lessonTodoEntries, pendingAssignments.length, safeContents]);

  const handlePlayContent = useCallback(
    async (contentId: number) => {
      if (!user?.id) {
        setLearningError('请先登录');
        return;
      }
      try {
        setLearningError(null);
        await api.startLearning({ childId: user.id, contentId });
        onOpenContent(contentId);
      } catch (err) {
        console.error('Failed to start learning:', err);
        onOpenContent(contentId);
      }
    },
    [user?.id, onOpenContent],
  );

  const scrollRecommendations = useCallback(
    (left: number) => {
      const container = scrollContainerRef.current;
      if (!container) return;
      container.scrollBy({ left, behavior: 'smooth' });
      // Update active index based on scroll direction
      const cardWidth = 272; // w-64 (256px) + gap-4 (16px)
      const newIndex = Math.round((container.scrollLeft + left) / cardWidth);
      setActiveRecIndex(Math.max(0, Math.min(newIndex, recommendations.length - 1)));
    },
    [recommendations.length],
  );

  const handleRecScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const cardWidth = 272; // w-64 (256px) + gap-4 (16px)
    const index = Math.round(container.scrollLeft / cardWidth);
    setActiveRecIndex(Math.max(0, Math.min(index, recommendations.length - 1)));
  }, [recommendations.length]);

  const scrollToRec = useCallback((index: number) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const cardWidth = 272; // w-64 (256px) + gap-4 (16px)
    container.scrollTo({ left: index * cardWidth, behavior: 'smooth' });
    setActiveRecIndex(index);
  }, []);

  const scrollToSection = useCallback((target: 'recommendations' | 'curriculum') => {
    if (target === 'recommendations') {
      recommendationsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    curriculumRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  /**
   * 首屏唯一主任务：真实作业 → 结构化课程 → 推荐 → 首个内容 → 内置兜底。
   * 任何一层为空都不会出现「暂无 / 暂时不可用」，最后一层永远有可行动作。
   */
  const primaryTask = useMemo<PrimaryTask>(() => {
    const lesson = lessonTodoEntries[0];
    if (lesson) {
      return {
        kicker: '今天先玩这个',
        title: lesson.title,
        meta: lesson.topic ? `${lesson.topic} · 六步小课程` : '看 · 听 · 读 · 写 · 练 · 评',
        buttonLabel: '开始学习',
        onStart: () => handlePlayContent(lesson.contentId),
      };
    }

    const assignment = standaloneAssignments[0];
    if (assignment) {
      const normalizedType = normalizeActivityType(
        assignment.activityType,
        assignment.activityData,
      );
      const normalizedData = normalizeActivityData(
        normalizedType,
        assignment.activityData ?? { type: normalizedType, title: '练习' },
      );
      const linkedContent = assignment.contentId
        ? contentById.get(assignment.contentId)
        : undefined;
      const title =
        (typeof normalizedData.title === 'string' && normalizedData.title.trim()) ||
        (typeof normalizedData.topic === 'string' && normalizedData.topic.trim()) ||
        linkedContent?.title ||
        `${ACTIVITY_LABELS[normalizedType] || '小游戏'} 练习`;
      return {
        kicker: '今天先玩这个',
        title,
        meta: `${ACTIVITY_LABELS[normalizedType] || '小游戏'} · 难度 ${assignment.difficulty}`,
        buttonLabel: '开始玩',
        onStart: () =>
          onOpenAssignment?.({
            ...assignment,
            activityType: normalizedType,
            activityData: normalizedData,
          }),
      };
    }

    const recommendation = recommendations[0];
    if (recommendation) {
      return {
        kicker: '小犀为你挑的',
        title: recommendation.content.title,
        meta: (recommendation.reason || '一起看看这个新内容').slice(0, 40),
        buttonLabel: '开始学习',
        onStart: () => handlePlayContent(recommendation.contentId),
      };
    }

    const firstContent = safeContents[0];
    if (firstContent) {
      return {
        kicker: '今天先玩这个',
        title: firstContent.title,
        meta: firstContent.topic || '跟着小犀一起探索',
        buttonLabel: '开始学习',
        onStart: () => handlePlayContent(firstContent.id),
      };
    }

    return {
      kicker: '今天先玩这个',
      title: '认识数字 1–5',
      meta: '一起数苹果，跟着小犀玩一关 🍎',
      buttonLabel: '和小犀一起玩',
      onStart: onOpenCompanion,
    };
  }, [
    lessonTodoEntries,
    standaloneAssignments,
    recommendations,
    safeContents,
    contentById,
    handlePlayContent,
    onOpenAssignment,
    onOpenCompanion,
  ]);

  /** 今日任务合并为一条列表，首屏只露 3 项，其余折叠 */
  const todayTasks = useMemo(() => {
    const items: Array<{
      id: string;
      title: string;
      subtitle: string;
      tone: string;
      onOpen: () => void;
    }> = [];

    standaloneAssignments.forEach((assignment) => {
      const normalizedType = normalizeActivityType(
        assignment.activityType,
        assignment.activityData,
      );
      const normalizedData = normalizeActivityData(
        normalizedType,
        assignment.activityData ?? { type: normalizedType, title: '练习' },
      );
      const linkedContent = assignment.contentId
        ? contentById.get(assignment.contentId)
        : undefined;
      const title =
        (typeof normalizedData.title === 'string' && normalizedData.title.trim()) ||
        (typeof normalizedData.topic === 'string' && normalizedData.topic.trim()) ||
        linkedContent?.title ||
        `${ACTIVITY_LABELS[normalizedType] || '练习'} 练习`;
      const topic =
        (typeof normalizedData.topic === 'string' && normalizedData.topic.trim()) ||
        linkedContent?.topic ||
        '';
      items.push({
        id: `assignment-${assignment.id}`,
        title,
        subtitle: `${topic ? `${topic} · ` : ''}${ACTIVITY_LABELS[normalizedType] || '练习'} · 难度 ${assignment.difficulty} · ${assignment.domain || linkedContent?.domain || '综合'}`,
        tone: 'bg-tertiary-container text-on-tertiary-container',
        onOpen: () =>
          onOpenAssignment?.({
            ...assignment,
            activityType: normalizedType,
            activityData: normalizedData,
          }),
      });
    });

    lessonTodoEntries.forEach((entry) => {
      items.push({
        id: `lesson-${entry.contentId}`,
        title: entry.title,
        subtitle: `看 · 听 · 读 · 写 · 练 · 评${entry.topic ? ` · ${entry.topic}` : ''}`,
        tone: 'bg-primary-container text-on-primary-container',
        onOpen: () => handlePlayContent(entry.contentId),
      });
    });

    return items;
  }, [
    standaloneAssignments,
    lessonTodoEntries,
    contentById,
    onOpenAssignment,
    handlePlayContent,
  ]);

  const earnedStars = Math.min(3, Math.max(1, Math.ceil(achievements.length / 3)));

  const handlePickSubject = useCallback(
    (domain: Exclude<SubjectKey, 'music'>) => {
      const contentId = domainContentId[domain];
      if (contentId) {
        handlePlayContent(contentId);
        return;
      }
      scrollToSection('curriculum');
    },
    [domainContentId, handlePlayContent, scrollToSection],
  );

  const handleSwitchToParent = useCallback(async () => {
    if (!parentPassword) {
      setSwitchError('请输入家长登录密码');
      return;
    }
    setSwitching(true);
    setSwitchError(null);
    try {
      await switchToParentMode(parentPassword);
      setShowSwitchDialog(false);
      setParentPassword('');
      navigate('/parent', { replace: true });
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : '密码错误，请重试');
    } finally {
      setSwitching(false);
    }
  }, [parentPassword, switchToParentMode, navigate]);

  const userName = user?.name || '小朋友';
  const density = useChildDensity();

  const secondaryActions = useMemo(
    () => [
      { label: '听小犀讲故事', emoji: '🎧', onSelect: onOpenCompanion },
      { label: '看看我的成就', emoji: '🏅', onSelect: onOpenAchievements },
    ],
    [onOpenCompanion, onOpenAchievements],
  );

  return (
    <div className="app-shell min-h-app">

      <header className="px-3 pt-safe md:px-6">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between px-4 py-3 md:px-6">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 overflow-hidden rounded-2xl border border-primary-container/60 bg-surface-container-lowest">
              <img
                className="h-full w-full object-cover"
                src={
                  user?.avatar ||
                  '/mascot.png'
                }
                referrerPolicy="no-referrer"
              />
            </div>
            <h1 className="text-lg font-medium md:text-xl">灵犀伴学</h1>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                setShowSwitchDialog(true);
                setParentPassword('');
                setSwitchError(null);
              }}
              aria-label="切换到家长端"
              className="touch-target flex items-center gap-1.5 rounded-full bg-secondary-container/40 px-3 py-1.5 text-sm font-bold text-on-secondary-container transition-colors hover:bg-secondary-container/60"
            >
              <ArrowsRightLeft className="h-4 w-4" />
              家长端
            </button>
            <ChildThemeQuickSwitch />
            <button
              onClick={onOpenSettings}
              aria-label="打开设置"
              className="touch-target rounded-xl p-2 transition-colors hover:bg-surface-container"
            >
              <Settings className="h-5 w-5 text-on-secondary-container" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-4 pb-28 pt-6 md:px-6 md:pt-8">
        <ChildHomeHero
          userName={userName}
          task={primaryTask}
          stars={earnedStars}
          onOpenCompanion={onOpenCompanion}
          density={density}
          secondaryActions={secondaryActions}
        />

        <DiscoveryCards onOpenCompanion={onOpenCompanion} density={density} />
        <button
          onClick={() => navigate('/student/brain-training')}
          className="panel-card-strong mb-8 flex min-h-28 w-full items-center gap-5 bg-tertiary-container p-6 text-left text-on-tertiary-container transition-tactile active:scale-[0.98]"
        >
          <span aria-hidden="true" className="text-5xl">🧩</span>
          <span className="flex-1">
            <span className="block text-2xl font-black">脑力训练</span>
            <span className="mt-1 block font-bold">动动脑，摘星星 · 5–6 岁</span>
          </span>
          <ChevronRight aria-hidden="true" className="h-7 w-7" />
        </button>

        <BigSubjectGrid
          onPick={handlePickSubject}
          onMusic={() => navigate('/student/music')}
          density={density}
        />

        {todayTasks.length > 0 ? (
          <section className="content-visibility-auto mb-8">
            <div className="mb-4 flex items-center justify-between gap-2 px-1">
              <h3 className="section-title flex items-center gap-2">
                <ClipboardCheck className="h-5 w-5 text-primary" />
                今天要做的事
              </h3>
              {todayTasks.length > density.todayTasks ? (
                <button
                  onClick={() => setShowAllTasks((prev) => !prev)}
                  className="flex items-center gap-1 rounded-full bg-surface-container-high px-3 py-1.5 text-xs font-bold text-on-surface-variant"
                >
                  {showAllTasks ? (
                    <>
                      收起 <ChevronUp className="h-4 w-4" />
                    </>
                  ) : (
                    <>
                      查看全部 ({todayTasks.length}) <ChevronDown className="h-4 w-4" />
                    </>
                  )}
                </button>
              ) : null}
            </div>
            <div className="space-y-3">
              {(showAllTasks ? todayTasks : todayTasks.slice(0, density.todayTasks)).map((task) => (
                <button
                  key={task.id}
                  onClick={task.onOpen}
                  className="panel-card flex w-full items-center gap-4 p-4 text-left transition-transform hover:-translate-y-0.5"
                >
                  <div
                    className={cn(
                      'flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl',
                      task.tone,
                    )}
                  >
                    <ClipboardList className="h-6 w-6" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h4 className="truncate text-sm font-bold text-on-surface">{task.title}</h4>
                    <p className="truncate text-xs text-on-surface-variant">{task.subtitle}</p>
                  </div>
                  <Play className="h-5 w-5 flex-shrink-0 text-primary" />
                </button>
              ))}
            </div>
          </section>
        ) : null}

        <section className="content-visibility-auto mb-10">
          <h3 className="section-title mb-5 flex items-center gap-2 px-1">
            <Flag className="h-5 w-5 text-primary" />
            今日挑战
          </h3>
          <div className="panel-card-strong overflow-hidden">
            <div className="relative h-48">
              <img
                className="h-full w-full object-cover"
                src={
                  dailyMission.thumbnail ||
                  '/mission-fallback.png'
                }
                referrerPolicy="no-referrer"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/60 to-transparent" />
              <div className="absolute bottom-4 left-5 right-5">
                <h4 className="text-lg font-medium text-white md:text-xl">{dailyMission.title}</h4>
                <p className="text-xs font-semibold text-white/80">完成后可获得额外成长积分</p>
              </div>
            </div>

            <div className="space-y-4 p-5 md:p-6">
              <div className="flex items-center justify-between text-sm font-bold text-on-surface-variant">
                <span>任务进度</span>
                <span className="text-base text-primary">{dailyMission.progress}%</span>
              </div>
              <div className="h-3 overflow-hidden rounded-full bg-surface-container p-0.5">
                <div
                  className="h-full rounded-full bg-primary transition-tactile"
                  style={{ width: `${dailyMission.progress}%` }}
                />
              </div>
              <button
                onClick={() => {
                  if (safeContents[0]?.id) {
                    handlePlayContent(safeContents[0].id);
                  }
                }}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-primary py-3.5 text-base font-medium text-on-primary shadow-tactile transition-tactile active:translate-y-0.5 active:shadow-tactile-active"
              >
                <Play className="h-5 w-5 fill-current" />
                继续探索
              </button>
            </div>
          </div>
        </section>

        {/* 原五宫格降级为一行轻量快捷入口：主视觉让给大图标学科区 */}
        <div className="mb-10 flex flex-wrap gap-2 px-1">
          <button
            onClick={() => scrollToSection('curriculum')}
            className="flex min-h-[44px] items-center rounded-full bg-surface-container-high px-4 py-2 text-xs font-bold text-on-surface-variant"
          >
            课程地图
          </button>
          <button
            onClick={() => scrollToSection('recommendations')}
            className="flex min-h-[44px] items-center rounded-full bg-surface-container-high px-4 py-2 text-xs font-bold text-on-surface-variant"
          >
            推荐内容
          </button>
          <button
            onClick={onOpenAchievements}
            className="flex min-h-[44px] items-center rounded-full bg-surface-container-high px-4 py-2 text-xs font-bold text-on-surface-variant"
          >
            我的成就
          </button>
        </div>

        <section className="content-visibility-auto mb-10">
          <h3 className="section-title mb-4 flex items-center gap-2 px-1">
            <Trophy className="h-5 w-5 text-primary" />
            我的成就
          </h3>
          {achievements.length === 0 ? (
            <div className="panel-card p-8 text-center">
              <p className="text-sm text-on-surface-variant">完成一次学习内容即可解锁首个成就</p>
            </div>
          ) : (
            <div className="space-y-3">
              <AnimatePresence mode="popLayout">
                {(showAllAchievements ? achievements : achievements.slice(0, 3)).map((ach, idx) => (
                  <motion.div
                    key={ach.id}
                    layout
                    {...(reducedMotion
                      ? {}
                      : {
                          initial: { opacity: 0, y: 10, scale: 0.96 },
                          exit: { opacity: 0, y: -10, scale: 0.96 },
                        })}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={
                      reducedMotion ? { duration: 0 } : { delay: idx * 0.04, duration: 0.28 }
                    }
                    className="panel-card flex items-center gap-4 p-4"
                  >
                    <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl bg-primary-container text-2xl">
                      {ACHIEVEMENT_ICONS[ach.achievementType] || ach.icon || '\u{1F3C6}'}
                    </div>
                    <div className="min-w-0 flex-1">
                      <h4 className="truncate text-sm font-bold text-on-surface">
                        {ach.achievementName}
                      </h4>
                      <p className="mt-0.5 text-xs text-on-surface-variant">
                        {new Date(ach.earnedAt).toLocaleDateString('zh-CN', {
                          month: 'short',
                          day: 'numeric',
                        })}
                      </p>
                    </div>
                    <Star className="h-5 w-5 flex-shrink-0 fill-primary text-primary" />
                  </motion.div>
                ))}
              </AnimatePresence>
              {achievements.length > 3 ? (
                <button
                  onClick={() => setShowAllAchievements((prev) => !prev)}
                  className="flex w-full items-center justify-center gap-1 rounded-xl py-3 text-sm font-bold text-primary transition-colors hover:bg-primary-container/20"
                >
                  {showAllAchievements ? (
                    <>
                      收起 <ChevronUp className="h-4 w-4" />
                    </>
                  ) : (
                    <>
                      查看全部 ({achievements.length}) <ChevronDown className="h-4 w-4" />
                    </>
                  )}
                </button>
              ) : null}
            </div>
          )}
        </section>

        <section className="content-visibility-auto mb-10">
          <h3 className="section-title mb-4 flex items-center gap-2 px-1">
            能力概览
          </h3>
          <div className="panel-card p-5 md:p-6">
            <svg viewBox="0 0 300 280" className="mx-auto w-full max-w-[320px]">
              {(() => {
                const cx = 150;
                const cy = 130;
                const maxR = 100;
                const levels = [0.2, 0.4, 0.6, 0.8, 1];
                const angles = DOMAIN_ORDER.map(
                  (_, i) => (Math.PI * 2 * i) / DOMAIN_ORDER.length - Math.PI / 2,
                );

                const getPoint = (idx: number, ratio: number) => ({
                  x: cx + maxR * ratio * Math.cos(angles[idx]),
                  y: cy + maxR * ratio * Math.sin(angles[idx]),
                });

                const ringPoints = (ratio: number) =>
                  DOMAIN_ORDER.map((_, i) => {
                    const p = getPoint(i, ratio);
                    return `${p.x},${p.y}`;
                  }).join(' ');

                const values = DOMAIN_ORDER.map((key) => Math.min((radarData[key] || 0) / 100, 1));
                const dataPoints = DOMAIN_ORDER.map((_, i) => getPoint(i, values[i]));

                return (
                  <>
                    {levels.map((level, index) => (
                      <polygon
                        key={index}
                        points={ringPoints(level)}
                        fill="none"
                        stroke="rgba(0,0,0,0.08)"
                        strokeWidth="1"
                      />
                    ))}

                    {DOMAIN_ORDER.map((_, i) => {
                      const p = getPoint(i, 1);
                      return (
                        <line
                          key={i}
                          x1={cx}
                          y1={cy}
                          x2={p.x}
                          y2={p.y}
                          stroke="rgba(0,0,0,0.06)"
                          strokeWidth="1"
                        />
                      );
                    })}

                    <polygon
                      points={dataPoints.map((p) => `${p.x},${p.y}`).join(' ')}
                      fill="var(--color-chart-fill)"
                      stroke="var(--color-chart-line)"
                      strokeWidth="2"
                    />

                    {DOMAIN_ORDER.map((key, i) => {
                      const point = dataPoints[i];
                      const labelPoint = getPoint(i, 1.25);
                      const isSelected = selectedDomain === key;

                      return (
                        <g key={key}>
                          <circle
                            cx={point.x}
                            cy={point.y}
                            r="4"
                            fill={DOMAIN_META[key].radarColor}
                            stroke="white"
                            strokeWidth="2"
                          />
                          <text
                            x={labelPoint.x}
                            y={labelPoint.y}
                            textAnchor="middle"
                            dominantBaseline="middle"
                            className="cursor-pointer text-[11px] font-bold"
                            fill={
                              isSelected
                                ? DOMAIN_META[key].radarColor
                                : 'var(--color-on-surface-variant)'
                            }
                            onClick={() => setSelectedDomain((prev) => (prev === key ? null : key))}
                          >
                            {DOMAIN_META[key].label}
                          </text>
                        </g>
                      );
                    })}
                  </>
                );
              })()}
            </svg>

            <div className="mt-4 flex flex-wrap justify-center gap-2.5">
              {DOMAIN_ORDER.map((key) => (
                <button
                  key={key}
                  onClick={() => setSelectedDomain((prev) => (prev === key ? null : key))}
                  className={cn(
                    'rounded-full px-3 py-1.5 text-xs font-bold transition-colors',
                    selectedDomain === key
                      ? 'text-white shadow-sm'
                      : 'bg-surface-container text-on-surface-variant hover:bg-surface-container-high',
                  )}
                  style={
                    selectedDomain === key
                      ? { backgroundColor: DOMAIN_META[key].radarColor }
                      : undefined
                  }
                >
                  {DOMAIN_META[key].label} {radarData[key] ? Math.round(radarData[key]) : 0}
                </button>
              ))}
            </div>
          </div>
        </section>

        <section ref={recommendationsRef} className="content-visibility-auto mb-10">
          <h3 className="section-title mb-4 flex items-center gap-2 px-1">
            <Wand2 className="h-5 w-5 text-primary" />
            为你推荐
          </h3>

          {learningError ? (
            <div className="mb-4 flex items-center gap-2 rounded-xl bg-error-container/30 p-3 text-sm font-medium text-error">
              <AlertCircle className="h-4 w-4 flex-shrink-0" />
              {learningError}
            </div>
          ) : null}

          {isLoadingRecs ? (
            <div className="panel-card flex items-center justify-center py-8">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
            </div>
          ) : recommendations.length === 0 ? (
            <div className="panel-card p-8 text-center">
              <BookOpen className="mx-auto mb-2 h-10 w-10 text-outline-variant" />
              <p className="text-sm font-bold text-on-surface-variant">暂无推荐内容</p>
              <p className="mt-1 text-xs text-on-surface-variant">完成更多学习后这里会自动更新</p>
            </div>
          ) : (
            <div className="group relative">
              <button
                onClick={() => scrollRecommendations(-260)}
                className="panel-card absolute left-0 top-1/2 z-10 hidden h-10 w-10 -translate-x-2 -translate-y-1/2 items-center justify-center rounded-full p-0 md:flex"
                aria-label="向左滚动推荐"
              >
                <ChevronLeft className="h-5 w-5 text-on-surface" />
              </button>

              <AnimatePresence>
                <div
                  ref={scrollContainerRef}
                  onScroll={handleRecScroll}
                  className="flex snap-x snap-mandatory gap-4 overflow-x-auto px-1 pb-2"
                  style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
                >
                  {recommendations.map((rec, idx) => {
                    const meta = DOMAIN_META[rec.content.domain];
                    return (
                      <motion.div
                        key={rec.contentId}
                        {...(reducedMotion
                          ? {}
                          : { initial: { opacity: 0, y: 16 }, exit: { opacity: 0, scale: 0.95 } })}
                        animate={{ opacity: 1, y: 0 }}
                        transition={
                          reducedMotion ? { duration: 0 } : { delay: idx * 0.05, duration: 0.25 }
                        }
                        className="w-64 flex-shrink-0 snap-start"
                      >
                        <div className="panel-card flex h-full flex-col p-5">
                          <div className="mb-3 flex items-start gap-3">
                            <div
                              className={cn(
                                'flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl',
                                meta.color,
                              )}
                            >
                              <meta.icon className={cn('h-5 w-5', meta.iconColor)} />
                            </div>
                            <h4 className="line-clamp-2 text-sm font-bold leading-tight text-on-surface">
                              {rec.content.title}
                            </h4>
                          </div>

                          <p className="mb-4 line-clamp-2 flex-1 text-xs leading-relaxed text-on-surface-variant">
                            {rec.reason}
                          </p>

                          <button
                            onClick={() => handlePlayContent(rec.contentId)}
                            className="flex w-full items-center justify-center gap-2 rounded-full bg-primary py-2.5 text-sm font-bold text-on-primary transition-colors hover:brightness-95"
                          >
                            <Play className="h-4 w-4 fill-current" />
                            开始学习
                          </button>
                        </div>
                      </motion.div>
                    );
                  })}
                </div>
              </AnimatePresence>

              <button
                onClick={() => scrollRecommendations(260)}
                className="panel-card absolute right-0 top-1/2 z-10 hidden h-10 w-10 translate-x-2 -translate-y-1/2 items-center justify-center rounded-full p-0 md:flex"
                aria-label="向右滚动推荐"
              >
                <ChevronRight className="h-5 w-5 text-on-surface" />
              </button>

              {/* Pagination dots */}
              <div className="mt-3 flex items-center justify-center gap-1.5">
                {recommendations.map((_, idx) => (
                  <button
                    key={idx}
                    onClick={() => scrollToRec(idx)}
                    className={cn(
                      'h-2 w-2 rounded-full transition-tactile',
                      idx === activeRecIndex
                        ? 'bg-primary scale-110'
                        : 'bg-surface-variant/30 hover:bg-surface-variant/50',
                    )}
                    aria-label={`转到第 ${idx + 1} 个推荐`}
                  />
                ))}
              </div>
            </div>
          )}
        </section>

        <section ref={curriculumRef} className="content-visibility-auto mb-12">
          <div className="mb-5 flex items-center justify-between gap-3 px-1">
            <h3 className="section-title flex items-center gap-2">
              课程地图
            </h3>
            <button
              onClick={() => setAgeGroup((prev) => (prev === '3-4' ? '5-6' : '3-4'))}
              className="flex items-center gap-1 rounded-full bg-surface-container-high px-4 py-2 text-sm font-bold text-on-surface-variant"
            >
              {ageGroup} 岁内容 <ChevronDown className="h-4 w-4" />
            </button>
          </div>

          {isLoading ? (
            <div className="space-y-4 py-2">
              <div className="h-16 w-52 animate-shimmer rounded-2xl" />
              <div className="h-40 animate-shimmer rounded-[2rem]" />
              <div className="h-40 animate-shimmer rounded-[2rem]" />
            </div>
          ) : (
            <div className="space-y-4">
              {curriculumData[ageGroup].map((item, idx) => (
                <div key={`${item.domain}-${idx}`} className="panel-card p-5 md:p-6">
                  <div className="mb-4 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3.5">
                      <div
                        className={cn(
                          'flex h-12 w-12 items-center justify-center rounded-2xl',
                          item.color,
                        )}
                      >
                        <item.icon className={cn('h-6 w-6', item.iconColor)} />
                      </div>
                      <div>
                        <h4 className="text-lg font-medium text-on-surface">{item.category}</h4>
                        {density.showMeta ? (
                          <div className="mt-1 flex gap-1.5">
                            {item.skills.map((skill) => (
                              <span
                                key={skill}
                                className="rounded-md bg-surface-container px-2 py-0.5 text-xs font-medium text-on-surface-variant"
                              >
                                {skill}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <button
                      onClick={() => {
                        const contentId = domainContentId[item.domain];
                        if (contentId) {
                          handlePlayContent(contentId);
                        }
                      }}
                      className="flex h-10 w-10 items-center justify-center rounded-full bg-surface-container text-primary tactile-press"
                      aria-label={`开始${item.category}学习`}
                    >
                      <Play className="h-4 w-4 fill-current" />
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {item.topics.length > 0 ? (
                      item.topics.slice(0, density.level === 0 ? 2 : undefined).map((topic) => (
                        <span
                          key={topic}
                          className="rounded-xl border border-outline-variant/20 bg-surface px-3 py-1.5 text-sm font-semibold text-on-surface-variant"
                        >
                          {topic}
                        </span>
                      ))
                    ) : (
                      <span className="text-sm text-on-surface-variant">
                        该领域内容正在持续更新
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>

      <nav className="fixed bottom-safe left-0 right-0 z-50 px-3 md:px-6">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-around rounded-2xl border border-outline-variant/15 bg-surface-container-low px-4 py-2.5">
          <button
            onClick={() => scrollToSection('curriculum')}
            className="touch-target flex flex-col items-center justify-center p-2 text-primary/70 transition-colors hover:text-primary"
          >
            <BookOpen className="h-6 w-6" />
            <span className="mt-1 text-xs font-bold">课程</span>
          </button>
          <button
            onClick={onOpenCompanion}
            className="touch-target flex flex-col items-center justify-center rounded-full bg-tertiary-container p-3 text-on-tertiary-container shadow-inner"
          >
            <Sparkles className="h-7 w-7" />
            <span className="mt-0.5 text-xs font-medium">AI伙伴</span>
          </button>
          <button
            onClick={onOpenSettings}
            className="touch-target flex flex-col items-center justify-center p-2 text-primary/70 transition-colors hover:text-primary"
          >
            <Settings className="h-6 w-6" />
            <span className="mt-1 text-xs font-bold">设置</span>
          </button>
        </div>
      </nav>

      <button
        aria-label="紧急呼叫"
        onClick={() => setShowEmergencyDialog(true)}
        className="fixed bottom-20 right-5 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-error text-white shadow-2xl transition-transform hover:scale-105 active:scale-95 md:right-7"
      >
        <AlertCircle className="h-8 w-8 fill-current" />
      </button>

      <EmergencyCallDialog
        isOpen={showEmergencyDialog}
        onClose={() => setShowEmergencyDialog(false)}
        childId={user?.id ?? 0}
      />

      {/* Switch to parent mode dialog */}
      <AnimatePresence>
        {showSwitchDialog ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4"
            onClick={() => !switching && setShowSwitchDialog(false)}
          >
            <motion.div
              initial={{ scale: 0.9, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.9, y: 20 }}
              className="w-full max-w-sm rounded-3xl bg-surface p-6 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Lock className="h-6 w-6 text-primary" />
                  <h2 className="text-lg font-medium text-on-surface">切换到家长端</h2>
                </div>
                <button
                  onClick={() => !switching && setShowSwitchDialog(false)}
                  className="touch-target rounded-full p-1.5 transition-colors hover:bg-surface-container"
                  aria-label="关闭"
                >
                  <X className="h-5 w-5 text-on-surface-variant" />
                </button>
              </div>

              <p className="mb-4 text-sm text-on-surface-variant">
                请输入家长登录密码以验证身份。
              </p>

              <div className="mb-3">
                <label className="mb-2 block text-sm font-bold text-on-surface">
                  家长登录密码
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-on-surface-variant" />
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={parentPassword}
                    autoFocus
                    disabled={switching}
                    placeholder="请输入密码"
                    className="touch-target h-12 w-full rounded-xl border border-outline-variant/35 bg-surface pl-10 pr-4 text-base font-semibold text-on-surface focus:border-primary focus:outline-none disabled:opacity-50"
                    onChange={(e) => {
                      setParentPassword(e.target.value);
                      setSwitchError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSwitchToParent();
                    }}
                  />
                </div>
              </div>

              {switchError && (
                <div className="mb-3 flex items-start gap-2 rounded-xl bg-error-container/20 px-3 py-2 text-sm font-semibold text-error">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{switchError}</span>
                </div>
              )}

              <div className="flex gap-2">
                <button
                  onClick={() => !switching && setShowSwitchDialog(false)}
                  disabled={switching}
                  className="touch-target flex-1 rounded-2xl bg-surface-container-high px-4 py-3 text-sm font-bold text-on-surface transition-colors hover:bg-surface-container-highest disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  onClick={handleSwitchToParent}
                  disabled={switching || !parentPassword}
                  className="touch-target flex-1 rounded-2xl bg-secondary px-4 py-3 text-sm font-bold text-on-secondary transition-colors hover:bg-secondary/90 disabled:opacity-50"
                >
                  {switching ? (
                    <span className="flex items-center justify-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      验证中...
                    </span>
                  ) : (
                    '验证并切换'
                  )}
                </button>
              </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
