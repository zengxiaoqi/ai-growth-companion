// User Types
export interface User {
  id: number;
  phone: string;
  name: string;
  type: 'parent' | 'child';
  avatar?: string;
  age?: number;
  gender?: string;
  parentId?: number;
  settings?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface LoginRequest {
  phone: string;
  password: string;
}

export interface RegisterRequest {
  phone: string;
  password: string;
  name: string;
  type: 'parent' | 'child';
  age?: number;
}

export interface AuthResponse {
  user: User;
  token: string;
}

export interface UpdateUserRequest {
  nickname?: string;
  name?: string;
  avatar?: string;
  age?: number;
  settings?: Record<string, unknown>;
}

// Content Types
export interface Content {
  id: number;
  uuid: string;
  title: string;
  subtitle?: string;
  ageRange: '3-4' | '5-6';
  domain: 'language' | 'math' | 'science' | 'art' | 'social';
  topic?: string;
  difficulty: number;
  durationMinutes: number;
  contentType?: string;
  content?: string;
  mediaUrls?: string[];
  status?: string;
  thumbnail?: string;
  createdAt?: string;
}

export interface ContentListParams {
  ageRange?: '3-4' | '5-6';
  domain?: string;
  page?: number;
  limit?: number;
}

// Learning Types
export interface StartLearningRequest {
  childId: number;
  contentId: number;
}

export interface CompleteLearningRequest {
  recordId: number;
  score: number;
  feedback?: string;
  durationSeconds?: number;
}

export interface LearningRecord {
  id: number;
  userId: number;
  contentId: number;
  startTime: string;
  endTime?: string;
  startedAt?: string;
  completedAt?: string;
  score?: number;
  durationSeconds?: number;
  status: 'in_progress' | 'completed';
}

// Ability Types
export interface Ability {
  id: number;
  userId: number;
  domain: string;
  level: number;
  progress: number;
  updatedAt: string;
}

export interface AbilityReport {
  userId: number;
  abilities: Ability[];
  overallLevel: number;
}

// Achievement Types
export interface Achievement {
  id: number;
  name: string;
  description: string;
  icon: string;
  unlockedAt?: string;
  progress: number;
  totalRequired: number;
}

// AI Chat Types
export interface ChatMessage {
  message: string;
  childId?: number;
  parentId?: number;
  sessionId?: string;
  /** 'casual' = 碎碎念闲聊模式（短句口语回复，不走工具流程） */
  mode?: 'default' | 'casual';
}

export interface ChatResponse {
  reply: string;
  sessionId?: string;
  suggestions?: string[];
  /** playMusic 工具返回的歌曲卡片数据（url 为短期 token，不随历史恢复） */
  musicData?: { tracks: MusicTrack[] };
}

// Parent Control Types
export interface ParentControl {
  id: number;
  parentId: number;
  childId?: number;
  dailyLimitMinutes: number;
  allowedDomains: string[];
  blockedTopics: string[];
  studySchedule?: Record<string, unknown>;
  notifications?: boolean;
  dailyLimit?: number;
  allowedContent?: string[];
  contentFilterEnabled?: boolean;
  eyeProtectionEnabled?: boolean;
  restReminderMinutes?: number;
}

export interface UpdateParentControlRequest {
  dailyLimitMinutes?: number;
  allowedDomains?: string[];
  blockedTopics?: string[];
  studySchedule?: Record<string, unknown>;
  notifications?: boolean;
  dailyLimit?: number;
  allowedContent?: string[];
  contentFilterEnabled?: boolean;
  eyeProtectionEnabled?: boolean;
  restReminderMinutes?: number;
}

// Recommendation Types
export interface Recommendation {
  contentId: number;
  content: Content;
  reason: string;
  priority: number;
}

export interface RecommendationParams {
  userId: number;
  ageRange?: '3-4' | '5-6';
}

// Report Types
export interface DailyStats {
  date: string;
  totalTime: number;
  completedLessons: number;
  averageScore: number;
}

export interface GrowthReport {
  userId: number;
  period: 'daily' | 'weekly' | 'monthly';
  startDate: string;
  endDate: string;
  totalLearningTime: number;
  totalLessonsCompleted: number;
  averageScore: number;
  dailyStats: DailyStats[];
  skillProgress: Record<string, number>;
  achievements: Achievement[];
  insights?: string[];
  streak?: number;
}

export interface ReportParams {
  userId: number;
  period: 'daily' | 'weekly' | 'monthly';
}

// Notification Types
export interface Notification {
  id: number;
  userId: number;
  title: string;
  message: string;
  type: 'system' | 'achievement' | 'learning' | 'reminder';
  read: boolean;
  relatedId?: number;
  createdAt: string;
}

// Activity Types
export type ActivityType =
  | 'quiz'
  | 'true_false'
  | 'fill_blank'
  | 'matching'
  | 'connection'
  | 'sequencing'
  | 'puzzle'
  | 'drag_sort'
  | 'memory_flip'
  | 'pattern_next'
  | 'trace_path'
  | 'color_fill'
  | 'tap_target';

export interface ActivityData {
  type: ActivityType;
  title: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

/** Parameter-only contract for the drag_sort engine. The LLM never emits code. */
export interface DragSortBucket {
  id: string;
  label: string;
  icon?: string;
}

export interface DragSortItem {
  id: string;
  label: string;
  icon?: string;
  bucketId: string;
}

export interface DragSortActivityData extends ActivityData {
  type: 'drag_sort';
  prompt?: string;
  buckets: DragSortBucket[];
  items: DragSortItem[];
  passingScore?: number;
  timeLimitSec?: number;
}

/** Parameter-only contract for the memory_flip engine. The LLM never emits code. */
export interface MemoryFlipPair {
  id: string;
  label: string;
  icon?: string;
}

export interface MemoryFlipGridSize {
  rows: number;
  cols: number;
}

export interface MemoryFlipActivityData extends ActivityData {
  type: 'memory_flip';
  prompt?: string;
  pairs: MemoryFlipPair[];
  gridSize: MemoryFlipGridSize;
  passingScore?: number;
  timeLimitSec?: number;
}

/** Parameter-only contract for the pattern_next engine. The LLM never emits code. */
export interface PatternNextItem {
  id: string;
  label: string;
  icon?: string;
}

export interface PatternNextOption {
  id: string;
  label: string;
  icon?: string;
}

export interface PatternNextActivityData extends ActivityData {
  type: 'pattern_next';
  prompt?: string;
  sequence: PatternNextItem[];
  options: PatternNextOption[];
  answerIndex: number;
  passingScore?: number;
  timeLimitSec?: number;
}

/** Parameter-only contract for the trace_path engine. The LLM never emits code or coordinates. */
export interface TracePathTarget {
  id: string;
  kind: 'glyph';
  /** 1-2 characters: common CJK ideographs, digits or ASCII letters. */
  text: string;
  label: string;
}

export interface TracePathActivityData extends ActivityData {
  type: 'trace_path';
  prompt?: string;
  targets: TracePathTarget[];
  minCoverage: number;
  passingScore?: number;
  timeLimitSec?: number;
}

/** Parameter-only contract for the color_fill engine. The LLM never emits code or coordinates. */
export type ColorFillShape =
  | 'circle'
  | 'star'
  | 'heart'
  | 'triangle'
  | 'square'
  | 'flower'
  | 'sun'
  | 'moon'
  | 'cloud'
  | 'fish';

export type ColorFillColor =
  | 'red'
  | 'blue'
  | 'yellow'
  | 'green'
  | 'orange'
  | 'purple'
  | 'pink'
  | 'brown'
  | 'black'
  | 'white';

export interface ColorFillRegion {
  id: string;
  shape: ColorFillShape;
  colorKey: ColorFillColor;
}

export interface ColorFillActivityData extends ActivityData {
  type: 'color_fill';
  prompt?: string;
  regions: ColorFillRegion[];
  palette: ColorFillColor[];
  passingScore?: number;
  timeLimitSec?: number;
}

/** Parameter-only contract for the tap_target engine. The LLM never emits code or timing data. */
export interface TapTargetItem {
  id: string;
  label: string;
  icon?: string;
  /** Server-generated situation picture, preferred over the emoji. */
  imageUrl?: string;
}

export interface TapTargetRound {
  id: string;
  prompt: string;
  targets: TapTargetItem[];
  correctIds: string[];
}

export interface TapTargetActivityData extends ActivityData {
  type: 'tap_target';
  rounds: TapTargetRound[];
  passingScore?: number;
  timeLimitSec?: number;
}

export interface ActivityResult {
  score: number;
  totalQuestions: number;
  correctAnswers: number;
  timeSpent?: number;
  interactionData: {
    reviewData?: Array<{
      question: string;
      userAnswer?: string;
      correctAnswer?: string;
      isCorrect: boolean;
      explanation?: string;
    }>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  };
}

// Emergency Call Types
export interface EmergencyCall {
  id: number;
  childId: number;
  parentId: number;
  parentPhone: string;
  status: 'pending' | 'sms_sent' | 'call_initiated' | 'completed' | 'failed';
  smsResult?: string;
  callResult?: string;
  errorMessage?: string;
  createdAt: string;
}

// Assignment Types
export interface Assignment {
  id: number;
  uuid: string;
  parentId: number;
  childId: number;
  contentId?: number;
  activityType: ActivityType;
  activityData?: ActivityData;
  domain?: string;
  difficulty: number;
  dueDate?: string;
  status: 'pending' | 'in_progress' | 'completed';
  completedAt?: string;
  score?: number;
  resultData?: unknown;
  createdAt: string;
}

export interface DraftLessonSummary {
  id: number;
  title: string;
  subtitle?: string | null;
  domain?: string;
  status: 'draft' | string;
  contentType?: string;
  childId: number;
  createdAt: string;
  updatedAt: string;
}

// Learning Tracker types
export interface TodayStatsWithSources {
  totalMinutes: number;
  completedCount: number;
  recordsCount: number;
  sources: {
    content: number;
    assignment: number;
    activity: number;
    unknown: number;
  };
}

export interface AchievementDisplay {
  id: number;
  uuid: string;
  userId: number;
  achievementType: string;
  achievementName: string;
  description?: string;
  icon?: string;
  earnedAt: string;
}

export interface ActivityFeedback {
  score: number;
  total: number;
  correct: number;
  domain: string;
  message: string;
}

// Lesson Scene Types
export type LessonSceneStepType = 'watch' | 'write' | 'practice';
export type LessonSceneMode = 'playback' | 'guided_trace' | 'activity_shell';
export type SceneTimelineActionType =
  | 'enter'
  | 'move'
  | 'highlight'
  | 'state_change'
  | 'particle'
  | 'caption'
  | 'pause';

export interface SceneBackground {
  type: 'day' | 'night' | 'indoor' | 'seasonal' | 'abstract';
  themeColor?: string;
  accentColor?: string;
  season?: 'spring' | 'summer' | 'autumn' | 'winter';
}

export interface SceneCharacter {
  id: string;
  label: string;
  pose?: string;
  mood?: string;
  color?: string;
}

export interface SceneItem {
  id: string;
  label: string;
  kind?: string;
  state?: string;
  color?: string;
}

export interface SceneVisual {
  background?: SceneBackground;
  characters?: SceneCharacter[];
  items?: SceneItem[];
  effects?: string[];
  caption?: string;
  templateId?: string;
  templateParams?: Record<string, unknown>;
}

export interface SceneTimelineAction {
  type: SceneTimelineActionType;
  target?: string;
  value?: string;
  durationSec?: number;
  atSec?: number;
}

export interface TraceGlyphTarget {
  id: string;
  label: string;
  kind: 'glyph';
  text: string;
  fontSize?: number;
}

export interface TracePolylineTarget {
  id: string;
  label: string;
  kind: 'polyline';
  points: Array<{ x: number; y: number }>;
}

export type TracePathSpec = TraceGlyphTarget | TracePolylineTarget;

export interface TracePathInteraction {
  type: 'trace_path';
  prompt?: string;
  targets: TracePathSpec[];
  minCoverage?: number;
}

export interface LaunchActivityInteraction {
  type: 'launch_activity';
  prompt?: string;
  activityType: ActivityType;
  activityData: ActivityData;
}

export type SceneInteraction = TracePathInteraction | LaunchActivityInteraction;

export interface LessonScene {
  id: string;
  title: string;
  narration: string;
  onScreenText?: string;
  durationSec: number;
  visual?: SceneVisual;
  timeline?: SceneTimelineAction[];
  interaction?: SceneInteraction;
  fallbackActivity?: {
    activityType: ActivityType;
    activityData: ActivityData;
  };
}

export interface LessonSceneCompletionPolicy {
  type: 'all_scenes' | 'any_interaction';
  passingScore?: number;
  minCoverage?: number;
}

export interface LessonSceneDocument {
  version: 1;
  stepType: LessonSceneStepType;
  mode: LessonSceneMode;
  scenes: LessonScene[];
  completionPolicy?: LessonSceneCompletionPolicy;
}

// Learning archive types
export interface LearningPoint {
  id: number;
  childId: number;
  sessionId?: string;
  domain?: string;
  pointKey: string;
  pointLabel: string;
  source: 'chat_summary' | 'activity';
  lastLearnedAt: string;
  cooldownUntil: string;
  evidence?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface WrongQuestion {
  id: number;
  childId: number;
  sessionId?: string;
  domain?: string;
  activityType?: string;
  questionHash: string;
  questionText: string;
  userAnswer?: string;
  correctAnswer?: string;
  explanation?: string;
  status: 'new' | 'reviewed' | 'mastered' | string;
  occurredAt: string;
  lastReviewedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StudyPlanRecord {
  id: number;
  childId: number;
  parentId?: number;
  sourceType: 'ai_generated' | 'parent_assignment' | string;
  sourceId?: number;
  title: string;
  planContent?: Record<string, unknown>;
  status: string;
  sessionId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GenerateCoursePackRequest {
  topic: string;
  childId?: number;
  ageGroup?: '3-4' | '5-6';
  domain?: 'language' | 'math' | 'science' | 'art' | 'social';
  durationMinutes?: number;
  difficulty?: number;
  includeGame?: boolean;
  includeAudio?: boolean;
  includeVideo?: boolean;
  parentPrompt?: string;
  sessionId?: string;
}

export interface CoursePackRecord extends StudyPlanRecord {
  sourceType: 'ai_course_pack' | string;
}

export type CoursePackExportFormat =
  | 'capcut_json'
  | 'narration_txt'
  | 'narration_mp3'
  | 'teaching_video_mp4'
  | 'storyboard_csv'
  | 'subtitle_srt'
  | 'subtitle_srt_bilingual'
  | 'bundle_zip';

export interface SaveCoursePackVersionRequest {
  title?: string;
  planContent?: Record<string, unknown>;
  note?: string;
  sessionId?: string;
}

export interface EnrichCoursePackBilingualRequest {
  saveAsVersion?: boolean;
  overwrite?: boolean;
  sessionId?: string;
}

export interface GenerateWeeklyCoursePackRequest {
  topic: string;
  childId: number;
  ageGroup?: '3-4' | '5-6';
  durationMinutes?: number;
  difficulty?: number;
  includeGame?: boolean;
  includeAudio?: boolean;
  includeVideo?: boolean;
  parentPrompt?: string;
  sessionId?: string;
  startDate?: string;
  days?: number;
}

export interface ConversationSession {
  id: number;
  uuid: string;
  childId: number;
  status: string;
  metadata?: Record<string, unknown>;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationMessageHistory {
  id: number;
  conversationId: number;
  role: 'system' | 'user' | 'assistant' | 'tool' | string;
  content: string;
  toolCalls?: unknown[];
  toolResult?: unknown;
  toolCallId?: string;
  toolName?: string;
  createdAt: string;
}

// Structured Lesson Types
export interface DrawingModuleData {
  title?: string;
  prompt: string;
  reference?: string;
  suggestedColors?: string[];
  minStrokes?: number;
  checklist?: string[];
}

export interface RoleplayTurn {
  speaker: string;
  text: string;
  childLine?: string;
  keywords?: string[];
  options?: string[];
}

export interface RoleplayModuleData {
  title?: string;
  scenario?: string;
  roles?: { id: string; name: string }[];
  turns: RoleplayTurn[];
  minTurns?: number;
}

export interface ExperimentStepData {
  instruction: string;
  action?: string;
  targets?: string[];
  /** Same-origin picture URLs, index-aligned with targets. */
  targetImageUrls?: Array<string | null>;
  reveal?: string;
  observe?: { question: string; options: string[]; correctIndex: number };
}

export interface ExperimentModuleData {
  title?: string;
  question?: string;
  materials?: string[];
  /** Same-origin picture URLs, index-aligned with materials. */
  materialImageUrls?: Array<string | null>;
  steps: ExperimentStepData[];
  conclusion?: string;
}

export interface StructuredLessonStep {
  id: string;
  label: string;
  icon: string;
  order: number;
  module: {
    type:
      | 'video'
      | 'reading'
      | 'writing'
      | 'game'
      | 'drawing'
      | 'roleplay'
      | 'experiment'
      | 'speaking';
    scene?: LessonSceneDocument;
    drawing?: DrawingModuleData;
    roleplay?: RoleplayModuleData;
    experiment?: ExperimentModuleData;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  };
  assignmentId?: number;
}

export interface StructuredLessonContent {
  type: 'structured_lesson';
  version: 1;
  topic: string;
  ageGroup: '3-4' | '5-6';
  summary: string;
  outcomes: string[];
  steps: StructuredLessonStep[];
  parentGuide: {
    beforeClass: string[];
    duringClass: string[];
    afterClass: string[];
  };
  generatedAt: string;
}

export interface ReadAloudChar {
  char: string;
  status: 'read' | 'missed';
}

export interface ReadAloudEvaluation {
  accuracy: number;
  stars: 0 | 1 | 2 | 3;
  chars: ReadAloudChar[];
  missedWords: string[];
  recognizedText: string;
  feedback: string;
  fluencyNote?: string;
  feedbackAudio?: string;
}

export interface GenerateLessonParams {
  topic: string;
  childId: number;
  ageGroup?: '3-4' | '5-6';
  domain?: 'language' | 'math' | 'science' | 'art' | 'social';
  difficulty?: number;
  durationMinutes?: number;
  parentPrompt?: string;
}

export interface LessonProgress {
  contentId: number;
  childId: number;
  completedSteps: string[];
  overallScore: number;
  stepResults: Record<string, { status: string; score: number | null }>;
}

export interface StepResult {
  score?: number;
  durationSeconds?: number;
  interactionData?: Record<string, any>;
}

// ─── Quick Video Generation ─────────────────────────────────

export interface QuickVideoGenerateRequest {
  topic: string;
  ageGroup: '3-4' | '5-6';
  childId?: number;
  durationSec?: number;
  style?: 'story' | 'science' | 'song';
  force?: boolean;
  renderEngine?: 'auto' | 'hyperframes' | 'remotion';
}

export interface QuickVideoGenerateResponse {
  taskId: number;
  contentId: number;
  status: 'pending' | 'processing' | 'completed' | 'failed';
}

// ─── Music (多音源儿歌搜索) ─────────────────────────────────

export interface MusicTrack {
  title: string;
  artist: string;
  /** token 能力 URL，相对 API 根（/music/audio/<token>） */
  url: string;
  duration_s?: number;
}

export interface MusicSearchResult {
  enabled: boolean;
  tracks: MusicTrack[];
}

// ─── Learning history (家长端学习记录 + 过程数据) ─────────────

/**
 * 一条学习记录的过程数据。参数化题型的 interactionData 由游戏组件
 * 经 buildGameResult 上传（activityType + 引擎常量 + 各题型专属字段），
 * 后端原样存入 learning_records.interactionData (simple-json)。
 */
export interface LearningInteractionData {
  activityType?: string;
  engine?: string;
  passingScore?: number;
  timeLimitSec?: number;
  // drag_sort
  totalErrors?: number;
  placements?: Array<{ itemId: string; bucketId: string; correctOnFirstTry: boolean }>;
  // memory_flip
  moves?: number;
  mismatches?: number;
  pairs?: Array<{ pairId: string; label: string; matched: boolean }>;
  // pattern_next
  attempts?: number;
  firstTryCorrect?: boolean;
  // trace_path
  minCoverage?: number;
  perTarget?: Array<{ id: string; coverage: number; attempts: number; firstTry: boolean }>;
  // color_fill
  regionResults?: Array<{ id: string; colorKey: string; firstTry: boolean }>;
  // tap_target
  roundResults?: Array<{ roundId: string; firstTry: boolean; taps: number }>;
  [key: string]: unknown;
}

/** GET /learning/history/:userId 返回的记录（learning.service.findByUser）。 */
export interface LearningHistoryRecord {
  id: number;
  startedAt: string;
  completedAt?: string | null;
  durationSeconds?: number | null;
  score?: number | null;
  status: string;
  contentId?: number | null;
  content?: { id: number; title?: string } | null;
  interactionData?: LearningInteractionData | null;
}
