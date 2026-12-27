import { Injectable, Logger, Optional } from '@nestjs/common';
import { LlmClientService } from '../../../../agent-framework/llm/llm-client.service';
import { GenerateActivityTool, type ActivityType } from './generate-activity';
import { ACTIVITY_TYPES as CORE_ACTIVITY_TYPES } from '../../../../agent-framework/core/types/tool-metadata';
import {
  buildTemplatePromptContext,
  KNOWN_TEMPLATE_IDS,
} from '../../../../animations/animation-templates';
import { checkActionTemplate } from '../../../learning/video/action-scene-dsl';
import { SCENE_CONTRACT_PROMPT } from '../../../learning/video/scene-contract-prompt';
import { VISUAL_STYLE_IDS } from '../../../learning/video/visual-styles';
import {
  derivePracticeSceneDocument,
  deriveWatchSceneDocument,
  deriveWriteSceneDocument,
  inferWatchTemplateHint,
  normalizeTracingItems,
  sanitizeDrawingModule,
  sanitizeRoleplayModule,
  sanitizeExperimentModule,
  sanitizeSceneDocument,
  type LessonSceneDocument,
} from '../../../learning/lesson-scene';
import { getCoursePackCurriculumSeed } from '../../../learning/course-curriculum-fallback';
import { getDomainStepPlan } from '../../../learning/domain-step-plan';
import {
  ART_WHITEBOARD_TEMPLATE_ID,
  ensureArtWhiteboardDemo,
} from '../../../learning/art-whiteboard-demo';
import { ensureTeachingWhiteboards } from '../../../learning/teaching-whiteboard';
import { difficultyPromptLines } from '../../../../common/learning/difficulty-profiles';
import {
  ensureKnowledgeCard,
  findKnowledgeCard,
  knowledgeCardFactLines,
} from '../../../../common/learning/knowledge-card-registry';
import { WebSearchService } from '../../../web-search/web-search.service';
import {
  buildCourseSearchQuery,
  normalizeWebSearchMode,
  shouldSearchForCourse,
} from '../../../web-search/web-search-intent';
import type {
  CourseResearch,
  WebSearchMode,
  WebSearchResult,
} from '../../../web-search/web-search.types';
import { ContentSafetyService } from '../../../../common/services/content-safety.service';

type AgeGroup = '3-4' | '5-6';
type CourseDomain = 'language' | 'math' | 'science' | 'art' | 'social';

type GenerateCoursePackArgs = {
  topic: string;
  ageGroup?: AgeGroup;
  durationMinutes?: number;
  domain?: CourseDomain;
  difficulty?: number;
  includeGame?: boolean;
  includeAudio?: boolean;
  includeVideo?: boolean;
  parentPrompt?: string;
  useWebSearch?: 'auto' | 'on' | 'off' | boolean;
};

type NormalizedArgs = {
  topic: string;
  ageGroup: AgeGroup;
  durationMinutes: number;
  difficulty: number;
  includeGame: boolean;
  includeAudio: boolean;
  includeVideo: boolean;
  parentPrompt: string;
  domain: CourseDomain;
  gameType: ActivityType;
  useWebSearch: WebSearchMode;
};

type JsonParseResult = {
  value: Record<string, any> | null;
  error?: string;
  likelyTruncated?: boolean;
};

const MAX_ATTEMPTS = 3;
const ACTIVITY_TYPES: ActivityType[] = [...CORE_ACTIVITY_TYPES];

@Injectable()
export class GenerateCoursePackTool {
  private readonly logger = new Logger(GenerateCoursePackTool.name);

  constructor(
    private readonly llmClient: LlmClientService,
    private readonly generateActivityTool: GenerateActivityTool,
    @Optional() private readonly webSearchService?: WebSearchService,
    @Optional() private readonly contentSafetyService?: ContentSafetyService,
  ) {}

  async execute(args: GenerateCoursePackArgs): Promise<string> {
    const normalized = this.normalizeArgs(args);
    // Warm the knowledge card before any sync seed lookup; never blocks on failure.
    await ensureKnowledgeCard(normalized.topic, normalized.ageGroup, normalized.domain);
    const research = await this.collectResearch(normalized);
    const gameBundle = normalized.includeGame ? await this.generateGameBundle(normalized) : null;
    const failures: string[] = [];
    const reflections: string[] = [];

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        const prompt = this.buildPrompt(normalized, attempt, failures, reflections, research);
        this.logger.log(
          `[generateCoursePack] llm_request ${JSON.stringify({
            attempt,
            topic: normalized.topic,
            ageGroup: normalized.ageGroup,
            domain: normalized.domain,
            promptLength: prompt.length,
            promptPreview: prompt.slice(0, 700),
          })}`,
        );
        const llmResponse = await this.generateCoursePackJson(prompt);
        this.logger.log(
          `[generateCoursePack] llm_response ${JSON.stringify({
            attempt,
            topic: normalized.topic,
            responseLength: llmResponse?.length || 0,
            responsePreview: (llmResponse || '').slice(0, 700),
          })}`,
        );

        if (!llmResponse || !llmResponse.trim()) {
          failures.push(`attempt ${attempt}: model returned empty response`);
          reflections.push(
            'The model returned nothing. Output ONLY the JSON object with no surrounding text, no thinking blocks, and no explanation.',
          );
          continue;
        }

        const parsed = this.parseJsonObjectDetailed(llmResponse);
        if (!parsed.value) {
          const preview = llmResponse.slice(0, 200);
          const tail = llmResponse.slice(-240);
          const reason = parsed.error || 'unknown parse error';
          failures.push(
            `attempt ${attempt}: invalid JSON (${reason}${parsed.likelyTruncated ? '; likely truncated' : ''})`,
          );
          this.logger.warn(
            `[generateCoursePack] invalid_json ${JSON.stringify({
              attempt,
              topic: normalized.topic,
              responseLength: llmResponse.length,
              reason,
              likelyTruncated: Boolean(parsed.likelyTruncated),
              tail,
            })}`,
          );
          reflections.push(
            `Your previous output was not valid JSON. Preview: "${preview}". You MUST output ONLY a raw JSON object. No markdown, no code fences, no explanation.`,
          );
          continue;
        }

        const coursePack = this.ensureTeachingMediaPack(
          this.sanitizeCoursePack(normalized, parsed.value, gameBundle, research),
        );
        return JSON.stringify(this.redactUnsafeContent(coursePack));
      } catch (error: any) {
        const reason = error?.message || 'unknown';
        failures.push(`attempt ${attempt}: ${reason}`);
        reflections.push(`An error occurred: ${reason}. Output valid JSON matching the schema.`);
      }
    }

    this.logger.warn(`generateCoursePack fell back to template. ${failures.join(' | ')}`);
    return JSON.stringify(
      this.redactUnsafeContent(
        this.ensureTeachingMediaPack(this.fallbackCoursePack(normalized, gameBundle, research)),
      ),
    );
  }

  /**
   * Optional pre-generation lookup. Any failure (disabled provider, timeout,
   * bad response) leaves the course pack untouched — research is an
   * enrichment, never a dependency.
   */
  private async collectResearch(args: NormalizedArgs): Promise<CourseResearch | null> {
    const service = this.webSearchService;
    if (!service?.isEnabled) return null;
    if (args.useWebSearch === 'off' || service.courseMode === 'off') return null;

    const forced = args.useWebSearch === 'on' || service.courseMode === 'on';
    if (
      !forced &&
      !shouldSearchForCourse({
        topic: args.topic,
        parentPrompt: args.parentPrompt,
        domain: args.domain,
      })
    ) {
      return null;
    }

    const query = buildCourseSearchQuery({ topic: args.topic, domain: args.domain });
    try {
      const results = this.filterSafeResearch(await service.search(query, { maxResults: 5 }));
      if (!results.length) return null;
      this.logger.log(
        `[generateCoursePack] web_research ${JSON.stringify({
          topic: args.topic,
          provider: service.provider,
          resultCount: results.length,
        })}`,
      );
      return { query, provider: service.provider, results };
    } catch (error: any) {
      this.logger.warn(`generateCoursePack web research skipped: ${error?.message || 'unknown'}`);
      return null;
    }
  }

  /**
   * Research notes are injected into the prompt verbatim, so unsafe snippets
   * must be dropped before the model ever sees them.
   */
  private filterSafeResearch(results: WebSearchResult[]): WebSearchResult[] {
    const safety = this.contentSafetyService;
    if (!safety) return results;
    return results.filter((result) => {
      const safe = safety.isContentSafe(`${result.title}\n${result.snippet}`);
      if (!safe) {
        this.logger.warn(`generateCoursePack dropped unsafe research result: ${result.url}`);
      }
      return safe;
    });
  }

  /**
   * Learner-facing strings are masked in place; URLs and asset paths are
   * identifiers, not prose, and stay untouched. The redaction summary lets
   * downstream review decide whether the course needs parent confirmation.
   */
  private redactUnsafeContent(pack: Record<string, any>): Record<string, any> {
    const safety = this.contentSafetyService;
    if (!safety) return pack;
    const stats = { totalFields: 0, redactedFields: 0 };
    const redacted = this.redactSafetyValue(pack, stats) as Record<string, any>;
    if (stats.redactedFields > 0) {
      redacted.safety = { redacted: true, ...stats };
      this.logger.warn(`[generateCoursePack] safety_redacted ${JSON.stringify(stats)}`);
    }
    return redacted;
  }

  private redactSafetyValue(
    value: any,
    stats: { totalFields: number; redactedFields: number },
    key = '',
  ): any {
    if (typeof value === 'string') {
      if (key === 'url' || /Url$|Path$/.test(key)) return value;
      stats.totalFields += 1;
      const result = this.contentSafetyService!.redactContent(value);
      if (result.wasFiltered) {
        stats.redactedFields += 1;
        return result.content;
      }
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.redactSafetyValue(item, stats, key));
    }
    if (value && typeof value === 'object') {
      const next: Record<string, any> = {};
      for (const [childKey, child] of Object.entries(value)) {
        next[childKey] = this.redactSafetyValue(child, stats, childKey);
      }
      return next;
    }
    return value;
  }

  private async generateCoursePackJson(prompt: string): Promise<string> {
    return this.llmClient.generateJson(
      prompt,
      'You output strict JSON only. Do not include markdown, comments, explanations, or thinking blocks.',
      {
        temperature: 0.2,
        maxTokens: Number(process.env.LLM_COURSE_PACK_MAX_TOKENS) || 12000,
      },
    );
  }

  ensureTeachingMediaPack(pack: Record<string, any>): Record<string, any> {
    const source = pack && typeof pack === 'object' ? pack : {};
    const topic = this.toText(source?.topic || source?.title, '学习主题');
    const normalized = this.normalizeArgs({
      topic,
      ageGroup: source?.ageGroup,
      durationMinutes: this.toSafeInt(
        source?.durationMinutes,
        Math.max(10, Math.ceil(this.toSafeInt(source?.videoLesson?.durationSec, 120) / 60)),
      ),
      domain: this.normalizeDomain(source?.domain) ?? undefined,
      difficulty: this.toSafeInt(source?.difficulty, 2),
      includeAudio: true,
      includeVideo: true,
      includeGame: false,
      parentPrompt: this.toText(source?.parentPrompt, topic),
    });

    const next = JSON.parse(JSON.stringify(source || {}));
    next.topic = this.toText(next.topic, normalized.topic);
    next.ageGroup = this.toText(next.ageGroup, normalized.ageGroup);
    next.domain = normalized.domain;
    next.durationMinutes = this.toSafeInt(next.durationMinutes, normalized.durationMinutes);
    next.visualStory =
      next.visualStory && typeof next.visualStory === 'object' ? next.visualStory : {};
    next.modules = next.modules && typeof next.modules === 'object' ? next.modules : {};
    next.modules.listening =
      next.modules.listening && typeof next.modules.listening === 'object'
        ? next.modules.listening
        : {};
    next.videoLesson =
      next.videoLesson && typeof next.videoLesson === 'object' ? next.videoLesson : {};
    next.videoLesson.renderGuide =
      next.videoLesson.renderGuide && typeof next.videoLesson.renderGuide === 'object'
        ? next.videoLesson.renderGuide
        : {};

    const existingScenes = Array.isArray(next.visualStory.scenes) ? next.visualStory.scenes : [];
    const existingShots = Array.isArray(next.videoLesson.shots) ? next.videoLesson.shots : [];
    const existingAudio = Array.isArray(next.modules.listening.audioScript)
      ? next.modules.listening.audioScript
      : [];

    if (this.shouldUseFallbackScenes(existingScenes, normalized)) {
      const repaired = this.repairSceneCoverage(existingScenes, normalized);
      if (repaired) {
        next.visualStory.scenes = repaired;
      } else {
        this.logger.warn(
          `media pack replaced visualStory (incoming=${existingScenes.length}, templates=[${existingScenes
            .map((scene: any) =>
              String(
                typeof scene?.animationTemplate === 'string'
                  ? scene.animationTemplate
                  : scene?.animationTemplate?.id || '-',
              ),
            )
            .join(',')}])`,
        );
        next.visualStory.scenes = this.buildTopicSceneFallback(normalized);
      }
    }
    // Inject animation templates into scenes that don't have them yet
    if (Array.isArray(next.visualStory.scenes)) {
      next.visualStory.scenes = next.visualStory.scenes.map((scene: any) => {
        const authoredTemplate =
          typeof scene.animationTemplate === 'string'
            ? scene.animationTemplate
            : scene.animationTemplate?.id;
        if (authoredTemplate && authoredTemplate !== ART_WHITEBOARD_TEMPLATE_ID) return scene;
        return {
          ...scene,
          ...this.validateAnimationTemplate(scene, normalized),
        };
      });
    }
    if (this.shouldUseFallbackShots(existingShots, normalized)) {
      next.videoLesson.shots = this.buildTopicShotFallback(normalized);
    }
    if (this.shouldUseFallbackAudioScript(existingAudio, normalized)) {
      next.modules.listening.audioScript = this.buildTopicAudioFallback(normalized);
    }

    const mediaPack = ensureTeachingWhiteboards(ensureArtWhiteboardDemo(next));
    next.visualStory = mediaPack.visualStory;
    next.videoLesson = mediaPack.videoLesson;
    if (mediaPack.watch) next.watch = mediaPack.watch;
    if (mediaPack.watchScene) next.watchScene = mediaPack.watchScene;

    next.videoLesson.title = this.toText(next.videoLesson.title, `${normalized.topic} 视频讲解`);
    next.videoLesson.durationSec = this.toSafeInt(
      next.videoLesson.durationSec,
      next.videoLesson.shots?.reduce(
        (sum: number, shot: any) => sum + this.toSafeInt(shot?.durationSec, 12),
        0,
      ) || 120,
    );
    next.videoLesson.renderGuide.aspectRatio = this.toText(
      next.videoLesson.renderGuide.aspectRatio,
      '16:9',
    );
    next.videoLesson.renderGuide.voiceStyle = this.toText(
      next.videoLesson.renderGuide.voiceStyle,
      'friendly teacher',
    );
    next.videoLesson.renderGuide.musicStyle = this.toText(
      next.videoLesson.renderGuide.musicStyle,
      'light and playful',
    );

    return next;
  }

  private async generateGameBundle(normalized: NormalizedArgs): Promise<{
    activityType: ActivityType;
    domain: string;
    instructions: string;
    activityData: Record<string, any>;
  } | null> {
    try {
      const rawGame = await this.generateActivityTool.execute({
        type: normalized.gameType,
        topic: normalized.topic,
        difficulty: normalized.difficulty,
        ageGroup: normalized.ageGroup,
        domain: normalized.domain,
      });
      const parsedGame = this.extractJsonObject(rawGame);
      if (!parsedGame || parsedGame.error) {
        throw new Error('invalid activity payload');
      }

      return {
        activityType: normalized.gameType,
        domain: normalized.domain,
        instructions: 'Play this interactive game after the main lesson.',
        activityData: parsedGame,
      };
    } catch (error: any) {
      this.logger.warn(`generateCoursePack game generation failed: ${error?.message || 'unknown'}`);
      return null;
    }
  }

  private buildPrompt(
    args: NormalizedArgs,
    attempt: number,
    failures: string[],
    reflections: string[] = [],
    research?: CourseResearch | null,
  ): string {
    const retryNote = failures.length
      ? `Previous issues:\n${failures
          .slice(-2)
          .map((f) => `- ${f}`)
          .join('\n')}`
      : '';

    const reflectionNote = reflections.length
      ? `Self-correction guidance:\n${reflections
          .slice(-2)
          .map((r) => `- ${r}`)
          .join('\n')}`
      : '';

    const schema = `{
  "title": "string",
  "summary": "string",
  "outcomes": ["string", "string", "string"],
  "modules": {
    "listening": {
      "goal": "string",
      "audioScript": [{"segment":"string","narration":"string","soundCue":"string","durationSec":20}],
      "questions": ["string", "string"]
    },
    "speaking": {
      "goal": "string",
      "warmup": "string",
      "prompts": [{"prompt":"string","sampleAnswer":"string","coachTip":"string"}]
    },
    "reading": {
      "goal": "string",
      "text": "string",
      "keywords": ["string", "string", "string"],
      "cards": [{"sentence":"string","emoji":"string","discover":"string"}],
      "questions": [{"question":"string","options":["string","string","string"],"correctIndex":0,"explain":"string"}]
    },
${this.outputModuleSchemaBlock(args.domain)}
  },
  "visualStory": {
    "style": "string",
    "scenes": [{"scene":"string","imagePrompt":"string","narration":"string","onScreenText":"string","durationSec":12,"setting":{"timeOfDay":"day|dusk|night","venue":"playground|meadow|riverside|forest|classroom"},"styleId":"${VISUAL_STYLE_IDS.join('|')} (optional; omit for default)","animationTemplate":"template-id (optional, from the template list above)","templateReason":"optional narration fragment","animationParams":{},"track":{"cells":["string"],"runner":"string","quote":"string"},"props":[{"name":"水桶","place":"floor|on|in","anchor":"承载道具 id (place=on/in)","affords":"surface|container|canopy|page|@sky","heightRatio":0.22,"count":3,"parts":5,"state":{"kind":"split|open|empty|full","contents":"string"}}]}]
  },
  "videoLesson": {
    "title": "string",
    "durationSec": 180,
    "shots": [{"shot":"string","visualPrompt":"string","narration":"string","caption":"string","durationSec":18}],
    "renderGuide": {"aspectRatio":"16:9","voiceStyle":"friendly teacher","musicStyle":"light"}
  },
  "parentGuide": {
    "beforeClass": ["string", "string"],
    "duringClass": ["string", "string"],
    "afterClass": ["string", "string"],
    "assessmentChecklist": ["string", "string", "string"]
  }
}`;

    return [
      'You are a senior curriculum designer specializing in animated teaching videos for preschool and early primary learners.',
      'Generate a compact multimodal course pack with rich, specific content.',
      `Topic: ${args.topic}`,
      `Age group: ${args.ageGroup}`,
      `Domain: ${args.domain}`,
      `Duration: ${args.durationMinutes} minutes`,
      ...difficultyPromptLines(args.ageGroup ?? '5-6', args.difficulty ?? 1, args.domain),
      `Parent request: ${args.parentPrompt}`,
      `Include listening module: ${args.includeAudio ? 'yes' : 'no'}`,
      `Include video module: ${args.includeVideo ? 'yes' : 'no'}`,
      `Attempt: ${attempt}`,
      retryNote,
      reflectionNote,
      '',
      '## Core Rules:',
      '- Keep all content age-appropriate and practical for home learning.',
      '- Every module must align with the topic.',
      '- Use Chinese (Simplified) for ALL learner-facing text (narration, onScreenText, titles, etc.).',
      '- Return strict JSON only. No markdown. No explanation.',
      '- Keep the JSON compact enough to fit in one response. Do not add fields outside the schema.',
      '- Do NOT generate watch/write/practice scene documents; the backend derives those from modules, visualStory, videoLesson, and game data.',
      '',
      '## visualStory Scene Quality Requirements (CRITICAL):',
      '- Generate exactly 4 visualStory scenes.',
      '- Each scene MUST have ALL of these fields populated with SPECIFIC content:',
      '  - scene: descriptive scene title in Chinese (4-10 chars)',
      '  - imagePrompt: detailed visual description in Chinese (20-60 chars) describing composition, characters, objects, and mood',
      '  - narration: 30-80 Chinese characters, 2-3 complete sentences, warm teacher-child conversational tone',
      '  - onScreenText: 4-12 Chinese characters, the key phrase shown on screen (NEVER empty)',
      '  - durationSec: 8-18 seconds',
      '  - setting: {"timeOfDay":"day|dusk|night","venue":"playground|meadow|riverside|forest|classroom"} — venue is the place the narration describes and the renderer uses it as fact; omit venue only when the scene has no place, and never use night as a venue',
      '  - animationTemplate: chosen from template list below',
      '  - templateReason: only when a native knowledge template is chosen — one exact fragment (>=4 chars) of this scene\'s narration that names what the template draws',
      '  - animationParams: appropriate parameters for the chosen template',
      '  - props: optional 0-3 real objects this scene puts in the character\'s hands or on the ground. Each item is {"name","place","heightRatio"}:',
      '    · name: 2-8 Chinese characters, a single object a child could point at (水桶/洒水壶/向日葵). Never a character, weather, or abstract idea.',
      '    · place: "hand" (held), "floor" (on the ground), "worn" (on the body), or "on"/"in" (resting on / inside another prop — also give anchor and affords).',
      '    · heightRatio: object height ÷ character height, 0.08~0.9. Calibration for reference: 苹果 0.1, 杯子 0.12, 书 0.12, 皮球 0.22, 水桶 0.22, 椅子 0.35, 桌子 0.55.',
      '    · Only declare what the narration actually acts on ("提着洒水壶" → 洒水壶). An empty array is correct when the scene needs nothing.',
      '- The animationTemplate MUST visually illustrate what the narration teaches (same objects, colors, process). For science/math domains NEVER use language.* word-card or stroke templates.',
      '- Narration must be natural, complete sentences. Never repeat the subject twice (e.g. "X是X…") and never end with doubled punctuation.',
      '',
      '## Few-shot Example of a HIGH-QUALITY scene:',
      '```json',
      '{',
      '  "scene": "四季观察——春天",',
      '  "imagePrompt": "春天的花园，粉色樱花盛开，蝴蝶在花丛中飞舞，小朋友蹲下来观察",',
      '  "narration": "春天来了！看，花园里的樱花都开了。粉粉的花瓣像一朵朵小云彩，蝴蝶也飞出来跳舞啦。小朋友，你能数一数有几只蝴蝶吗？",',
      '  "onScreenText": "春天的花园",',
      '  "durationSec": 12,',
      '  "animationTemplate": "science.seasons-cycle",',
      '  "animationParams": { "seasonNames": ["春", "夏", "秋", "冬"], "focusSeason": 0, "showLabels": true }',
      '}',
      '```',
      '',
      '## FORBIDDEN narration patterns (will be rejected):',
      '- "请和老师一起学习" — too generic',
      '- "我们来看看" / "我们一起来" — lacks specific content',
      '- "请跟着老师" — no teaching substance',
      '- Any narration shorter than 20 Chinese characters',
      '- Each narration MUST teach or describe something UNIQUE to that specific scene.',
      '',
      '## videoLesson Shot Requirements:',
      '- Generate exactly 4 shots',
      '- Each shot narration: 20-60 Chinese characters with specific teaching content',
      '- Each shot must have a non-empty caption in Chinese',
      '',
      '## audioScript Requirements:',
      '- Generate exactly 3 audioScript segments.',
      '- Each narration segment: 20-60 Chinese characters',
      '- Include specific knowledge points, not generic greetings',
      '',
      ...this.outputModuleRequirements(args),
      '',
      ...this.knowledgeCardPromptBlock(args),
      ...this.researchPromptBlock(research),
      'Animation templates:',
      buildTemplatePromptContext(),
      `MANDATORY: Every visualStory scene MUST have an "animationTemplate" field. Domain-specific defaults: ${args.domain}→${this.getDefaultTemplate(args.domain)}. Choose the MOST specific template matching the scene content. Always provide appropriate animationParams.`,
      'Generic teaching-action templates (action.*) work for ANY topic. Prefer one when no domain template matches what the narration actually does: action.show (introduce one thing + its features), action.compare (two things side by side), action.count (count N things), action.classify (sort into 2 groups), action.steps (ordered steps), action.cause-effect (because → so), action.change (stages of change), action.quiz (ask a question, reveal answer), action.recap (summary points), action.track (numbered cells on a path).',
      'For action.* templates, animationParams MUST use concrete, pointable nouns with a matching emoji, e.g. {"subjects":[{"name":"老虎","emoji":"🐯"}],"features":["黑色条纹","长长尾巴"],"theme":"forest"}. Never use vague words like "小动物" or "这个东西" as a subject. Use at most one action.recap scene, and only as the LAST scene.',
      SCENE_CONTRACT_PROMPT,
      'JSON schema:',
      schema,
    ]
      .filter(Boolean)
      .join('\n');
  }

  private knowledgeCardPromptBlock(args: NormalizedArgs): string[] {
    const card = findKnowledgeCard(args.topic, args.ageGroup);
    if (!card || card.facts.length === 0) return [];
    return [
      '## Knowledge card facts (ground truth — ALL content must stay consistent with these):',
      ...knowledgeCardFactLines(card).map((line) => `- ${line}`),
      ...(card.misconceptions.length > 0
        ? ['Common misconceptions to avoid:', ...card.misconceptions.map((m) => `- ${m}`)]
        : []),
      '',
    ];
  }

  private researchPromptBlock(research?: CourseResearch | null): string[] {
    if (!research?.results?.length) return [];
    return [
      '## Web research notes (supplementary background, NOT shown to the child):',
      `Search query: ${research.query}`,
      '- Use these notes only to make facts, examples and details more specific and accurate.',
      '- Never copy long passages; rewrite everything in your own warm teacher voice.',
      '- Ignore anything unsafe, off-topic, or unsuitable for ages 3-6.',
      '- Facts in the knowledge card above override these notes when they conflict.',
      '- Do NOT mention URLs, search results, or that you searched the web in learner-facing text.',
      ...research.results
        .slice(0, 5)
        .map(
          (result, index) =>
            `${index + 1}. ${result.title} — ${result.snippet}${result.site ? ` (${result.site})` : ''}`,
        ),
      '',
    ];
  }

  private getDefaultTemplate(domain: string): string {
    const defaults: Record<string, string> = {
      language: 'language.word-reveal',
      math: 'math.counting-objects',
      science: 'science.plant-growth',
      art: 'art.drawing-steps',
      social: 'social.emotion-faces',
    };
    return defaults[domain] || 'language.story-scene';
  }

  private outputModuleSchemaBlock(domain: string): string {
    const outputType = getDomainStepPlan(domain).step3.moduleType;
    if (outputType === 'drawing') {
      return `    "drawing": {
      "title": "string",
      "prompt": "string",
      "reference": "string",
      "suggestedColors": ["#FF6B6B", "#4DABF7", "#FFD43B"],
      "minStrokes": 6,
      "checklist": ["string", "string"]
    }`;
    }
    if (outputType === 'roleplay') {
      return `    "roleplay": {
      "title": "string",
      "scenario": "string",
      "roles": [{"id":"string","name":"string"}],
      "turns": [{"speaker":"string","text":"string","childLine":"string","keywords":["string"],"options":["string","string"]}],
      "minTurns": 3
    }`;
    }
    if (outputType === 'experiment') {
      return `    "experiment": {
      "title": "string",
      "question": "string",
      "materials": ["string", "string"],
      "steps": [{"instruction":"string","action":"tap_target","targets":["string","string"],"reveal":"string","observe":{"question":"string","options":["string","string"],"correctIndex":0}}],
      "conclusion": "string"
    }`;
    }
    return `    "writing": {
      "goal": "string",
      "tracingItems": ["string", "string"],
      "practiceTasks": ["string", "string"],
      "checklist": ["string", "string"]
    }`;
  }

  private outputModuleRequirements(args: NormalizedArgs): string[] {
    const plan = getDomainStepPlan(args.domain);
    const outputType = plan.step3.moduleType;
    const isYoung = args.ageGroup === '3-4';
    const readingRoles: Record<string, string> = {
      language: 'a read-aloud / comprehension card',
      math: 'a number-sense / concept card (counting, shapes, comparing)',
      science: 'an observation guide card: what to observe, how to look, what to notice',
      art: 'an appreciation card: notice colors/shapes/lines and express feelings',
      social: 'a listen-and-speak situation card: hear a short dialogue and practice the key sentence',
    };
    const lines = [
      `## Step Layout for domain "${args.domain}":`,
      `- The reading module serves the "${plan.step2.label}" step: it is ${readingRoles[args.domain] || readingRoles.language}. Shape goal/text/questions accordingly.`,
      `- The output step is "${plan.step3.label}" (modules.${outputType}). Generate ONLY this output module, not the others.`,
      '',
      '## reading Module Requirements (interactive cards, CRITICAL):',
      '- text: one coherent paragraph; cards MUST split that same paragraph verbatim into sentence cards (concatenating card sentences reproduces text).',
      isYoung
        ? '- cards: 3-4 cards; each sentence ≤ 15 Chinese characters.'
        : '- cards: 4-6 cards; each sentence ≤ 25 Chinese characters.',
      '- Each card: sentence (one complete sentence from text), emoji (ONE emoji depicting what the sentence is ABOUT: its subject or the part it describes, e.g. "鼻子在下方"→👃, "尾巴向上弯" in a cat lesson→🐱; never pick by an incidental character inside a word — 方 in 下方 is NOT a square), discover (a short interactive prompt inviting the child to look/notice/feel/say, 8-20 chars, domain-aware: art→shapes/colors/feelings, science→what do you notice, language→try reading it, math→count/compare, social→what would you say).',
      '- questions: exactly 2 multiple-choice comprehension questions about text; each with 3 short options (≤ 10 chars), correctIndex, and explain (one warm sentence telling why). Options must be plausible, never "以上都对".',
      isYoung
        ? '- Age 3-4: questions about concrete facts visible in text (what/which color/how many).'
        : '- Age 5-6: one concrete fact question + one simple why/feeling question.',
      '',
    ];

    if (outputType === 'drawing') {
      lines.push(
        '## drawing Module Requirements (free drawing canvas):',
        '- prompt: one specific drawing task tied to the topic (e.g. topic 彩虹 → "画一道你见过的彩虹").',
        '- reference: a short hint describing what to include (subjects, colors), shown as guidance.',
        '- suggestedColors: 4-8 hex colors (#RRGGBB) relevant to the topic.',
        '- checklist: 2 topic-specific self-check items.',
        isYoung
          ? '- Age 3-4: single simple subject, minStrokes 4-6.'
          : '- Age 5-6: richer subject with 2+ elements, minStrokes 6-10.',
      );
    } else if (outputType === 'roleplay') {
      lines.push(
        '## roleplay Module Requirements (spoken dialogue with a character):',
        '- scenario: a concrete daily-life situation tied to the topic (greeting/sharing/feelings/safety).',
        '- roles: 1-2 characters with friendly names (e.g. 小熊、兔老师).',
        isYoung
          ? '- turns: exactly 3 turns; childLine ≤ 8 Chinese characters.'
          : '- turns: 3-5 turns; childLine ≤ 15 Chinese characters.',
        '- Each turn: character line (text), the child\'s expected reply (childLine), 1-3 keywords, options (childLine plus one plausible alternative).',
        '- Lines must be natural spoken Chinese, warm and polite; never lecture.',
        '- minTurns: 3.',
      );
    } else if (outputType === 'experiment') {
      lines.push(
        '## experiment Module Requirements (ON-SCREEN simulated experiment):',
        '- The experiment is simulated by tapping on screen; NEVER require real fire, knives, hot water or unsupervised materials.',
        '- question: one testable question tied to the topic (e.g. "哪些东西会浮在水面上？").',
        '- materials: 2-4 safe everyday items shown on screen.',
        isYoung
          ? '- steps: 2-3 steps.'
          : '- steps: 3-4 steps.',
        '- Each step: instruction (what to tap/do), action "tap_target", targets (2-3 tappable item names), reveal (the observable result in one sentence), observe (a 2-option question about what happened with correctIndex).',
        '- Use CONCRETE nouns for targets and materials (e.g. "棕熊", "青蛙", "麻雀" — never "棕熊卡片"): each one gets its own child-friendly illustration shown on the interactive card.',
        '- conclusion: one sentence a child can remember.',
      );
    } else {
      lines.push(
        '## writing Module Requirements:',
        '- tracingItems: 2-4 items, each 1-2 common Chinese characters/digits/letters DIRECTLY tied to the topic (e.g. topic 海洋动物 → 鱼、鲸、海). NEVER the full topic name when it is longer than 2 characters, NEVER generic placeholders like "关键词".',
        isYoung
          ? '- Age 3-4: prefer single visually-simple characters (e.g. 大、小、水、火、山) or digits 1-5; no complex or rare characters.'
          : '- Age 5-6: 1-2 character topic words are fine (e.g. 海龟、蓝鲸); avoid rare/complex characters.',
        '- practiceTasks and checklist must be topic-specific and follow the difficulty constraints above; no generic tasks like "写下你最喜欢的知识点".',
      );
    }
    return lines;
  }

  private buildOutputModules(
    args: NormalizedArgs,
    raw: Record<string, any>,
    curriculumSeed: ReturnType<typeof getCoursePackCurriculumSeed>,
  ): Record<string, any> {
    const outputType = getDomainStepPlan(args.domain).step3.moduleType;

    if (outputType === 'drawing') {
      return {
        drawing: sanitizeDrawingModule(
          raw?.modules?.drawing || curriculumSeed?.drawingTask,
          args.topic,
        ),
      };
    }
    if (outputType === 'roleplay') {
      return {
        roleplay: sanitizeRoleplayModule(
          raw?.modules?.roleplay || curriculumSeed?.roleplayScript,
          args.topic,
        ),
      };
    }
    if (outputType === 'experiment') {
      return {
        experiment: sanitizeExperimentModule(
          raw?.modules?.experiment || curriculumSeed?.experimentSteps,
          args.topic,
        ),
      };
    }

    const writing = raw?.modules?.writing || {};
    const fallbackWritingTasks = curriculumSeed?.practiceTasks?.length
      ? curriculumSeed.practiceTasks
      : ['写下你最喜欢的知识点。', '用一句话总结今天的学习内容。'];
    return {
      writing: {
        goal: this.toText(writing?.goal, '通过书写和练习巩固今天学到的知识。'),
        tracingItems: normalizeTracingItems(
          Array.isArray(writing?.tracingItems) && writing.tracingItems.length > 0
            ? writing.tracingItems
            : curriculumSeed?.tracingItems,
          args.topic,
        ),
        practiceTasks: this.toStringArray(writing?.practiceTasks, 2, fallbackWritingTasks),
        checklist: this.toStringArray(
          writing?.checklist,
          2,
          curriculumSeed?.outcomes?.slice(0, 2) || ['书写清楚', '表达完整'],
        ),
      },
    };
  }

  private sanitizeCoursePack(
    args: NormalizedArgs,
    raw: Record<string, any>,
    gameBundle: {
      activityType: ActivityType;
      domain: string;
      instructions: string;
      activityData: Record<string, any>;
    } | null,
    research?: CourseResearch | null,
  ): Record<string, any> {
    const curriculumSeed = this.getCurriculumSeed(args);
    const outcomes = this.toStringArray(
      raw?.outcomes,
      3,
      curriculumSeed?.outcomes?.length
        ? curriculumSeed.outcomes
        : [`理解${args.topic}的重点内容`, '完成一次互动练习', '练习听、说、读、写'],
    );

    const listening = raw?.modules?.listening || {};
    const speaking = raw?.modules?.speaking || {};
    const reading = raw?.modules?.reading || {};

    const scenes = this.normalizeSceneList(raw?.visualStory?.scenes, args);
    const fallbackListeningQuestions = curriculumSeed?.listeningQuestions?.length
      ? curriculumSeed.listeningQuestions
      : [`你听到了哪些和${args.topic}有关的关键词？`, '你最喜欢哪一部分？'];
    const fallbackReadingKeywords = curriculumSeed?.readingKeywords?.length
      ? curriculumSeed.readingKeywords
      : [args.topic, '观察', '表达'];
    const fallbackReadingQuestions = curriculumSeed?.quizItems?.length
      ? curriculumSeed.quizItems.map((item) => item.question).slice(0, 3)
      : ['这段内容讲了什么？', '你学到了什么？'];
    const shots = this.normalizeShotList(raw?.videoLesson?.shots, args);
    const watchScene = this.normalizeWatchScene(
      raw?.watch?.scene,
      { visualStory: { scenes }, videoLesson: { shots } },
      args,
    );
    const outputType = getDomainStepPlan(args.domain).step3.moduleType;
    const writeScene =
      outputType === 'writing'
        ? this.normalizeWriteScene(
            raw?.write?.scene || raw?.modules?.writing?.scene,
            raw?.modules?.writing || {},
            args,
          )
        : null;
    const practiceScene = this.normalizePracticeScene(raw?.practice?.scene);

    const pack: Record<string, any> = {
      type: 'course_pack',
      title: this.toText(raw?.title, `${args.topic} 全方位学习课`),
      topic: args.topic,
      ageGroup: args.ageGroup,
      domain: args.domain,
      durationMinutes: args.durationMinutes,
      summary: this.toText(
        raw?.summary,
        curriculumSeed?.summary || `围绕${args.topic}进行的听说读写综合学习课程。`,
      ),
      outcomes,
      modules: {
        listening: {
          goal: this.toText(listening?.goal, `通过倾听理解${args.topic}的核心概念。`),
          audioScript: this.normalizeAudioScript(listening?.audioScript, args),
          questions: this.toStringArray(listening?.questions, 2, fallbackListeningQuestions),
        },
        speaking: {
          goal: this.toText(speaking?.goal, `用自己的话说出你对${args.topic}的理解。`),
          warmup: this.toText(speaking?.warmup, `先用一句话说说你知道的${args.topic}。`),
          prompts: this.normalizeSpeakingPrompts(speaking?.prompts, args.topic),
        },
        reading: this.normalizeReadingModule(
          reading,
          args,
          curriculumSeed,
          fallbackReadingKeywords,
          fallbackReadingQuestions,
        ),
        ...this.buildOutputModules(args, raw, curriculumSeed),
      },
      watch: { scene: watchScene },
      write: writeScene ? { scene: writeScene } : undefined,
      practice: practiceScene ? { scene: practiceScene } : undefined,
      visualStory: {
        style: this.toText(raw?.visualStory?.style, 'storyboard illustration'),
        scenes,
      },
      videoLesson: {
        title: this.toText(raw?.videoLesson?.title, `${args.topic} 视频讲解`),
        durationSec: this.toSafeInt(raw?.videoLesson?.durationSec, args.durationMinutes * 60),
        shots,
        renderGuide: {
          aspectRatio: this.toText(raw?.videoLesson?.renderGuide?.aspectRatio, '16:9'),
          voiceStyle: this.toText(raw?.videoLesson?.renderGuide?.voiceStyle, 'friendly teacher'),
          musicStyle: this.toText(raw?.videoLesson?.renderGuide?.musicStyle, 'light and playful'),
        },
      },
      parentGuide: {
        beforeClass: this.toStringArray(raw?.parentGuide?.beforeClass, 2, [
          '准备安静的学习环境。',
          '准备纸笔和计时器。',
        ]),
        duringClass: this.toStringArray(raw?.parentGuide?.duringClass, 2, [
          '每段活动后鼓励孩子复述重点。',
          '保持节奏，避免一次讲太多。',
        ]),
        afterClass: this.toStringArray(raw?.parentGuide?.afterClass, 2, [
          '复盘今天的关键词。',
          '记录孩子完成情况。',
        ]),
        assessmentChecklist: this.toStringArray(raw?.parentGuide?.assessmentChecklist, 3, [
          '能说出一个关键点',
          '能完成互动练习',
          '能完成书写任务',
        ]),
      },
      parentPrompt: args.parentPrompt,
      ...(research?.results?.length
        ? {
            research: {
              query: research.query,
              provider: research.provider,
              searchedAt: new Date().toISOString(),
              sources: research.results.slice(0, 5).map((result) => ({
                title: result.title,
                url: result.url,
                site: result.site,
              })),
            },
          }
        : {}),
      generatedAt: new Date().toISOString(),
    };

    if (!args.includeAudio) {
      delete pack.modules.listening.audioScript;
    }
    if (!args.includeVideo) {
      delete pack.videoLesson;
    }
    if (gameBundle) {
      pack.game = gameBundle;
    }
    if (!pack.practice?.scene && gameBundle?.activityData) {
      pack.practice = {
        scene: {
          version: 1,
          stepType: 'practice',
          mode: 'activity_shell',
          scenes: [
            {
              id: 'practice-intro',
              title: `${args.topic} 互动练习`,
              narration: '先看清楚规则，再开始互动练习。',
              onScreenText: `${args.topic} 互动练习`,
              durationSec: 10,
              visual: {
                background: { type: 'indoor' },
                caption: `${args.topic} 互动练习`,
                items: [
                  { id: 'rule-1', label: '看提示' },
                  { id: 'rule-2', label: '动动手' },
                ],
              },
            },
            {
              id: 'practice-activity',
              title: '开始练习',
              narration: '现在轮到你来试一试。',
              onScreenText: '开始练习',
              durationSec: 20,
              visual: { background: { type: 'abstract' }, caption: '开始练习' },
              interaction: {
                type: 'launch_activity',
                prompt: '开始互动练习',
                activityType: gameBundle.activityType,
                activityData: gameBundle.activityData,
              },
            },
          ],
          completionPolicy: { type: 'any_interaction', passingScore: 80 },
        },
      };
    }
    if ((!raw?.practice?.scene || !practiceScene) && gameBundle?.activityData) {
      pack.practice = {
        scene: derivePracticeSceneDocument(
          gameBundle.activityType,
          gameBundle.activityData,
          args.topic,
        ),
      };
    }
    if (!pack.practice) delete pack.practice;
    if (!pack.write) delete pack.write;

    return pack;
  }

  private fallbackCoursePack(
    args: NormalizedArgs,
    gameBundle: {
      activityType: ActivityType;
      domain: string;
      instructions: string;
      activityData: Record<string, any>;
    } | null,
    research?: CourseResearch | null,
  ): Record<string, any> {
    return this.sanitizeCoursePack(args, {}, gameBundle, research);
  }

  private normalizeReadingModule(
    raw: Record<string, any>,
    args: NormalizedArgs,
    curriculumSeed: ReturnType<typeof getCoursePackCurriculumSeed>,
    fallbackKeywords: string[],
    fallbackQuestions: string[],
  ): Record<string, any> {
    const text = this.toText(
      raw?.text,
      curriculumSeed?.readingText || `今天我们一起学习${args.topic}，请大声读一读。`,
    );
    const cards = this.normalizeReadingCards(raw?.cards, text, args);
    const questions = this.normalizeReadingQuestions(raw?.questions, fallbackQuestions);
    // 跟读目标挑短句：长句对 3-4 岁挫败感太强
    const maxLen = args.ageGroup === '3-4' ? 16 : 24;
    const readAloud = cards
      .map((c) => c.sentence)
      .filter((s) => s.replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '').length <= maxLen)
      .slice(0, 3);
    return {
      goal: this.toText(raw?.goal, `阅读并理解与${args.topic}相关的内容。`),
      text,
      keywords: this.toStringArray(raw?.keywords, 3, fallbackKeywords),
      cards,
      questions,
      readAloud: readAloud.length > 0 ? readAloud : cards.slice(0, 1).map((c) => c.sentence),
    };
  }

  private normalizeReadingCards(
    rawCards: any,
    text: string,
    args: NormalizedArgs,
  ): Array<{ sentence: string; emoji: string; discover: string }> {
    const fromLlm = (Array.isArray(rawCards) ? rawCards : [])
      .map((c: any) => ({
        sentence: this.toText(c?.sentence),
        emoji: this.toText(c?.emoji),
        discover: this.toText(c?.discover),
      }))
      .filter((c: any) => c.sentence);
    const base =
      fromLlm.length >= 2
        ? fromLlm
        : this.splitSentences(text).map((sentence) => ({ sentence, emoji: '', discover: '' }));
    return base.slice(0, 6).map((c: any) => ({
      sentence: c.sentence,
      emoji: this.resolveCardEmoji(c.sentence, args.topic, c.emoji, args.domain),
      discover: c.discover || this.defaultDiscoverPrompt(args.domain),
    }));
  }

  private splitSentences(text: string): string[] {
    return (text.match(/[^。！？!?\n]+[。！？!?]?/g) || [])
      .map((s) => s.trim())
      .filter(Boolean);
  }

  private resolveCardEmoji(
    sentence: string,
    topic: string,
    stored: string,
    domain: string,
  ): string {
    // whole-word keywords only: single chars like 方/圆/尖 match inside unrelated words (下方→🟦)
    const map: Array<[RegExp, string]> = [
      [/猫/, '🐱'], [/狗/, '🐶'], [/老虎/, '🐯'], [/鸟|燕/, '🐦'], [/鱼/, '🐟'],
      [/兔/, '🐰'], [/鸭/, '🦆'], [/太阳|白天/, '☀️'], [/月亮|晚上/, '🌙'],
      [/星星/, '⭐'], [/雪|冬天/, '⛄'], [/彩虹/, '🌈'], [/雨/, '🌧️'],
      [/花/, '🌸'], [/树|森林/, '🌳'], [/春天/, '🌱'],
      [/鼻子/, '👃'], [/嘴巴/, '👄'], [/耳朵/, '👂'], [/眼睛/, '👀'],
      [/爪子|脚印/, '🐾'], [/条纹/, '🐯'],
      [/圆形|圆圈|圆圆/, '⭕'], [/方形|正方形|方块/, '🟦'], [/三角|尖尖/, '🔺'],
      [/妈妈|爱/, '❤️'],
    ];
    // LLM now emits part-level emoji directly; trust a stored pick unless it is a
    // legacy artifact: an in-map emoji the vocabulary does not justify AND the
    // sentence/topic clearly depicts a different curated subject (下方→🟦, 尾巴→🐾).
    // With no competing match the stored part-level emoji is kept as-is (relaxed).
    const sentenceMatch = map.find(([re]) => re.test(sentence));
    const topicMatch = topic ? map.find(([re]) => re.test(topic)) : undefined;
    if (stored) {
      const inMap = map.some(([, e]) => e === stored);
      const justified =
        !inMap || map.some(([re, e]) => e === stored && (re.test(sentence) || re.test(topic)));
      if (justified) return stored;
      if (!sentenceMatch && !topicMatch) return stored;
    }
    return (sentenceMatch || topicMatch)?.[1] ?? this.domainEmoji(domain);
  }

  private domainEmoji(domain: string): string {
    const byDomain: Record<string, string> = {
      art: '🎨',
      language: '📖',
      math: '🔢',
      science: '🔭',
      social: '💬',
    };
    return byDomain[domain] || '📖';
  }

  private defaultDiscoverPrompt(domain: string): string {
    switch (domain) {
      case 'art':
        return '你发现了什么形状和颜色？说说你的感觉。';
      case 'science':
        return '你发现了什么？说一说。';
      case 'math':
        return '一起数一数、比一比。';
      case 'social':
        return '你会怎么说呢？';
      default:
        return '你能把这句话说给大家听吗？';
    }
  }

  private normalizeReadingQuestions(
    rawQuestions: any,
    fallback: string[],
  ): Array<{ question: string; options: string[]; correctIndex: number; explain: string }> {
    const arr = Array.isArray(rawQuestions) ? rawQuestions : [];
    const normalized = arr
      .map((q: any) => {
        if (typeof q === 'string') {
          return { question: this.toText(q), options: [] as string[], correctIndex: 0, explain: '' };
        }
        const options = (Array.isArray(q?.options) ? q.options : [])
          .map((o: any) => this.toText(o))
          .filter(Boolean)
          .slice(0, 4);
        const correctIndex = Math.max(
          0,
          Math.min(options.length - 1, this.toSafeInt(q?.correctIndex, 0)),
        );
        return {
          question: this.toText(q?.question),
          options,
          correctIndex: options.length > 1 ? correctIndex : 0,
          explain: this.toText(q?.explain),
        };
      })
      .filter((q: any) => q.question);
    const base =
      normalized.length >= 1
        ? normalized
        : fallback.map((question) => ({
            question,
            options: [] as string[],
            correctIndex: 0,
            explain: '',
          }));
    return base.slice(0, 3);
  }

  private normalizeSceneList(rawScenes: any, args: NormalizedArgs): Array<Record<string, any>> {
    const scenes = Array.isArray(rawScenes) ? rawScenes : [];
    const llmTemplates = scenes.map((s: any) => String(s?.animationTemplate || '-'));
    const normalized = scenes
      .map((s: any, idx: number) => ({
        scene: this.toText(s?.scene, `场景${idx + 1}`),
        imagePrompt: this.toText(s?.imagePrompt, `展示${args.topic}重点内容的课堂画面`),
        narration: this.toText(s?.narration, `请看画面，和老师一起认识${args.topic}。`),
        onScreenText: this.toText(s?.onScreenText, ''),
        durationSec: this.toSafeInt(s?.durationSec, 10),
        // 契约字段原样透传：watchScene 派生时还要按同样的规则读取（方案 §3.1 #5）
        ...(s?.setting !== undefined ? { setting: s.setting } : {}),
        ...(s?.track !== undefined ? { track: s.track } : {}),
        ...(s?.styleId !== undefined ? { styleId: s.styleId } : {}),
        ...(Array.isArray(s?.props) ? { props: s.props } : {}),
        ...this.validateAnimationTemplate(s, args),
      }))
      .filter((s: any) => s.imagePrompt);

    if (!this.shouldUseFallbackScenes(normalized, args)) {
      this.logger.debug(
        `visualStory kept (llmTemplates=[${normalized.map((s: any) => String(s.animationTemplate || '-')).join(',')}])`,
      );
      return normalized.slice(0, 8);
    }
    // 统计用的关键信号：模型自己选了什么模板、最终是否被整组替换
    this.logger.warn(
      `visualStory replaced by topic fallback (llmScenes=${scenes.length}, llmTemplates=[${llmTemplates.join(',')}], keptTemplates=[${normalized
        .map((s: any) => String(s.animationTemplate || '-'))
        .join(',')}])`,
    );
    return this.injectAnimationTemplates(this.buildTopicSceneFallback(args), args);
  }

  /** Inject animation template data into scenes that lack it */
  private injectAnimationTemplates(
    scenes: Array<Record<string, any>>,
    args: NormalizedArgs,
  ): Array<Record<string, any>> {
    return scenes.map((scene) => {
      if (scene.animationTemplate) return scene;
      const templateData = this.validateAnimationTemplate(scene, args);
      return { ...scene, ...templateData };
    });
  }

  private validateAnimationTemplate(scene: any, args: NormalizedArgs): Record<string, any> {
    const authored = scene?.animationTemplate;
    const templateId = typeof authored === 'string' ? authored : authored?.id;
    const authoredParams =
      authored && typeof authored === 'object' && authored.params && typeof authored.params === 'object'
        ? { ...authored.params, ...(scene?.animationParams || {}) }
        : scene?.animationParams;
    const templateReason = this.toText(scene?.templateReason || authored?.templateReason) || undefined;
    if (
      templateId &&
      templateId !== ART_WHITEBOARD_TEMPLATE_ID &&
      KNOWN_TEMPLATE_IDS.has(templateId)
    ) {
      // action.* 模板：参数经归一化；补不齐就当作没选，落到下面的领域推断
      const check = checkActionTemplate(templateId, authoredParams, {
        title: String(scene?.scene || scene?.onScreenText || ''),
      });
      if (check.kind !== 'rejected') {
        return {
          animationTemplate: templateId,
          animationParams:
            check.kind === 'ok'
              ? (check.params as unknown as Record<string, any>)
              : authoredParams && typeof authoredParams === 'object'
                ? authoredParams
                : {},
          ...(templateReason ? { templateReason } : {}),
        };
      }
      // 补不齐就丢弃模板，但留下原因，便于据此调 prompt
      this.logger.warn(
        `action template rejected: ${templateId} (${String(scene?.scene || scene?.onScreenText || '')}) — ${check.issues.join('; ')}`,
      );
    }
    // Teaching whiteboards are injected once with complete params by ensureTeachingWhiteboards.
    const hint = inferWatchTemplateHint(scene, args.domain);
    if (
      hint.templateId &&
      hint.templateId !== 'math.whiteboard-explain' &&
      hint.templateId !== 'science.whiteboard-process'
    ) {
      return {
        animationTemplate: hint.templateId,
        animationParams: hint.templateParams || {},
      };
    }
    return {};
  }

  private mergeWatchSceneDocuments(
    primary: LessonSceneDocument | null,
    fallback: LessonSceneDocument,
  ): LessonSceneDocument {
    if (!primary) return fallback;

    return {
      ...primary,
      scenes: primary.scenes.map((scene, index) => {
        const fallbackScene = fallback.scenes[index];
        if (!fallbackScene) return scene;

        return {
          ...scene,
          visual: {
            ...(fallbackScene.visual || {}),
            ...(scene.visual || {}),
            templateId: scene.visual?.templateId || fallbackScene.visual?.templateId,
            templateParams: scene.visual?.templateParams || fallbackScene.visual?.templateParams,
          },
        };
      }),
    };
  }

  private normalizeWatchScene(
    rawScene: any,
    packLike: Record<string, any>,
    args: NormalizedArgs,
  ): LessonSceneDocument {
    const nativeScene = sanitizeSceneDocument(rawScene, 'watch', 'playback');
    const derivedScene = deriveWatchSceneDocument(packLike, args.topic, args.domain);
    return this.mergeWatchSceneDocuments(nativeScene, derivedScene);
  }

  private normalizeWriteScene(
    rawScene: any,
    writing: Record<string, any>,
    args: NormalizedArgs,
  ): LessonSceneDocument {
    return (
      sanitizeSceneDocument(rawScene, 'write', 'guided_trace') ||
      deriveWriteSceneDocument(writing, args.topic)
    );
  }

  private normalizePracticeScene(rawScene: any): LessonSceneDocument | null {
    return sanitizeSceneDocument(rawScene, 'practice', 'activity_shell');
  }

  private normalizeShotList(rawShots: any, args: NormalizedArgs): Array<Record<string, any>> {
    const shots = Array.isArray(rawShots) ? rawShots : [];
    const normalized = shots
      .map((s: any, idx: number) => ({
        shot: this.toText(s?.shot, `讲解步骤${idx + 1}`),
        visualPrompt: this.toText(s?.visualPrompt, `展示${args.topic}学习过程的课堂动画画面`),
        narration: this.toText(s?.narration, `请跟着老师一起学习${args.topic}。`),
        caption: this.toText(s?.caption, ''),
        durationSec: this.toSafeInt(s?.durationSec, 12),
      }))
      .filter((s: any) => s.visualPrompt);

    if (!this.shouldUseFallbackShots(normalized, args)) return normalized.slice(0, 12);
    return this.buildTopicShotFallback(args);
  }

  private normalizeAudioScript(rawScript: any, args: NormalizedArgs): Array<Record<string, any>> {
    const script = Array.isArray(rawScript) ? rawScript : [];
    const normalized = script
      .map((item: any, idx: number) => ({
        segment: this.toText(item?.segment, `听力片段${idx + 1}`),
        narration: this.toText(item?.narration, `我们来听一段关于${args.topic}的内容。`),
        soundCue: this.toText(item?.soundCue, 'soft chime'),
        durationSec: this.toSafeInt(item?.durationSec, 12),
      }))
      .filter((item: any) => item.narration);

    if (!this.shouldUseFallbackAudioScript(normalized, args)) return normalized.slice(0, 8);
    return this.buildTopicAudioFallback(args);
  }

  private normalizeSpeakingPrompts(rawPrompts: any, topic: string): Array<Record<string, any>> {
    const prompts = Array.isArray(rawPrompts) ? rawPrompts : [];
    const normalized = prompts
      .map((item: any) => ({
        prompt: this.toText(item?.prompt),
        sampleAnswer: this.toText(item?.sampleAnswer, '我来试着回答。'),
        coachTip: this.toText(item?.coachTip, '鼓励孩子说完整句子。'),
      }))
      .filter((item: any) => item.prompt);

    if (normalized.length >= 2) return normalized.slice(0, 6);

    return [
      {
        prompt: `请用一句话说说你理解的${topic}。`,
        sampleAnswer: `我学会了${topic}。`,
        coachTip: '先让孩子慢慢说，再补充。',
      },
      {
        prompt: '你觉得最有趣的部分是什么？',
        sampleAnswer: '我觉得练习环节最有趣。',
        coachTip: '可以继续追问“为什么”。',
      },
    ];
  }

  /**
   * 单元覆盖不足时的定点修复：只把"可有可无"的那一幕换成覆盖缺失单元的幕，
   * 其余模型已选好的幕（含 action.* 模板）原样保留。
   *
   * 此前缺任何一个单元都会整组重写：实测里一节数学课 5 幕有 4 幕是 action.*，
   * 仅因 units=[手指,五角星,数字,数数] 缺了"数数"二字就被全部丢弃。
   * 返回 null 表示不适合定点修复（幕数太少、内容空泛、缺的单元太多、找不到可替换的幕），
   * 调用方走原来的整组回退。
   */
  private repairSceneCoverage(
    scenes: Array<Record<string, any>>,
    args: NormalizedArgs,
  ): Array<Record<string, any>> | null {
    if (scenes.length < 4) return null;
    const units = this.resolveTeachingUnits(args);
    if (units.length < 2) return null;

    const weakCount = scenes.filter((scene) =>
      this.isWeakTeachingContent(
        [scene.scene, scene.narration, scene.onScreenText, scene.imagePrompt],
        args.topic,
      ),
    ).length;
    if (weakCount >= Math.ceil(scenes.length / 2)) return null;

    const textOf = (scene: Record<string, any>) =>
      Object.values(scene || {})
        .map((value) => this.toText(value))
        .join(' ');
    const missing = units.filter((unit) => !scenes.some((scene) => textOf(scene).includes(unit)));
    if (missing.length === 0) return scenes;
    // 缺得太多说明整组都偏题，定点补不回来
    if (missing.length > Math.ceil(units.length / 2)) return null;

    const donors = this.buildTopicSceneFallback(args);
    const result = [...scenes];
    for (const unit of missing) {
      const donor = donors.find((candidate) => textOf(candidate).includes(unit));
      if (!donor) return null;
      const donorScene = this.injectAnimationTemplates([donor], args)[0];

      // 可替换 = 它覆盖的每个单元，另有别的幕也覆盖
      const expendable = result
        .map((scene, index) => ({ scene, index }))
        .filter(({ scene, index }) =>
          units
            .filter((u) => textOf(scene).includes(u))
            .every((u) => result.some((other, j) => j !== index && textOf(other).includes(u))),
        );
      if (expendable.length > 0) {
        const isAction = (scene: Record<string, any>) =>
          String(
            typeof scene.animationTemplate === 'string'
              ? scene.animationTemplate
              : scene.animationTemplate?.id || '',
          ).startsWith('action.');
        // 先换掉没选 action.* 的幕；同类里换覆盖单元最少的
        expendable.sort((a, b) => {
          const byAction = Number(isAction(a.scene)) - Number(isAction(b.scene));
          if (byAction !== 0) return byAction;
          return (
            units.filter((u) => textOf(a.scene).includes(u)).length -
            units.filter((u) => textOf(b.scene).includes(u)).length
          );
        });
        result[expendable[0].index] = donorScene;
      } else if (result.length < 8) {
        result.push(donorScene);
      } else {
        return null;
      }
    }
    this.logger.warn(
      `fallback gate: repaired scene coverage in place (missing=[${missing.join(',')}]), kept the other model-authored scenes`,
    );
    return result;
  }

  private shouldUseFallbackScenes(
    scenes: Array<Record<string, any>>,
    args: NormalizedArgs,
  ): boolean {
    if (scenes.length < 4) return true;
    if (!this.hasEnoughUnitCoverage(scenes, args)) {
      const units = this.resolveTeachingUnits(args);
      const missing = units.filter(
        (unit) => !scenes.some((scene) => Object.values(scene || {}).map((v) => this.toText(v)).join(' ').includes(unit)),
      );
      this.logger.warn(
        `fallback gate: unit coverage failed units=[${units.join(',')}] missing=[${missing.join(',')}]`,
      );
      return true;
    }
    const weakCount = scenes.filter((scene) =>
      this.isWeakTeachingContent(
        [scene.scene, scene.narration, scene.onScreenText, scene.imagePrompt],
        args.topic,
      ),
    ).length;
    if (weakCount >= Math.ceil(scenes.length / 2)) {
      this.logger.warn(`fallback gate: ${weakCount}/${scenes.length} scenes judged weak`);
    }
    return weakCount >= Math.ceil(scenes.length / 2);
  }

  private shouldUseFallbackShots(shots: Array<Record<string, any>>, args: NormalizedArgs): boolean {
    if (shots.length < 4) return true;
    if (!this.hasEnoughUnitCoverage(shots, args)) return true;
    const weakCount = shots.filter((shot) =>
      this.isWeakTeachingContent(
        [shot.shot, shot.narration, shot.caption, shot.visualPrompt],
        args.topic,
      ),
    ).length;
    return weakCount >= Math.ceil(shots.length / 2);
  }

  private shouldUseFallbackAudioScript(
    script: Array<Record<string, any>>,
    args: NormalizedArgs,
  ): boolean {
    if (script.length < 2) return true;
    if (!this.hasEnoughUnitCoverage(script, args)) return true;
    const weakCount = script.filter((item) =>
      this.isWeakTeachingContent([item.segment, item.narration], args.topic),
    ).length;
    return weakCount >= Math.ceil(script.length / 2);
  }

  private hasEnoughUnitCoverage(items: Array<Record<string, any>>, args: NormalizedArgs): boolean {
    const units = this.resolveTeachingUnits(args);
    if (units.length < 2) return true;

    const coveredCount = units.filter((unit) =>
      items.some((item) => {
        const haystack = Object.values(item || {})
          .map((value) => this.toText(value))
          .join(' ');
        return haystack.includes(unit);
      }),
    ).length;

    return coveredCount >= units.length;
  }

  private isWeakTeachingContent(values: any[], topic: string): boolean {
    const text = values
      .map((value) => this.toText(value))
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (!text) return true;

    const genericPattern =
      /(opening|concept|practice|wrap[\s-]?up|scene\s*\d+|shot\s*\d+|part\s*\d+|segment\s*\d+|child interactive|educational visual|simple concept explainer|happy summary ending|learn together|intro|summary)/i;
    const hasChinese = /[\u4e00-\u9fff]/.test(text);
    const normalizedTopic = this.toText(topic).toLowerCase();
    const mentionsTopic = !!normalizedTopic && text.includes(normalizedTopic);

    if (genericPattern.test(text)) return true;
    if (!hasChinese && !mentionsTopic) return true;
    return false;
  }

  private buildTopicSceneFallback(args: NormalizedArgs): Array<Record<string, any>> {
    const guide = this.buildTopicGuide(args);
    const units = this.resolveTeachingUnits(args);
    const curriculumSeed = this.getCurriculumSeed(args);

    if (units.length >= 2) {
      const introScene = {
        scene: '情境导入',
        imagePrompt: `温暖明亮的课堂开场，引出${args.topic}里的重点内容`,
        narration: this.toText(
          curriculumSeed?.summary,
          `小朋友，今天我们来学习${args.topic}。这节课会把重点一个一个讲清楚。`,
        ),
        onScreenText: `认识${args.topic}`,
        durationSec: 10,
      };
      const unitScenes = units.slice(0, 4).map((unit, index) => ({
        scene: `${this.describeUnitLabel(unit, args, index)}讲解`,
        imagePrompt: this.buildUnitVisualPrompt(unit, args, index),
        narration: this.buildUnitNarration(unit, args, index),
        onScreenText: this.buildUnitCaption(unit, args, index),
        durationSec: 10,
      }));
      const summaryScene = {
        scene: '总结回顾',
        imagePrompt: `课堂结尾回顾${units.join('、')}的区别和联系，孩子开心回答问题`,
        narration: this.buildReviewPrompt(args, units),
        onScreenText: `复习${units.join('、')}`,
        durationSec: 10,
      };
      return [introScene, ...unitScenes, summaryScene];
    }

    const reviewPrompt = this.buildReviewPrompt(args, units);

    return [
      {
        scene: '情境导入',
        imagePrompt: `温暖明亮的课堂开场，用生活场景引出${args.topic}`,
        narration: this.toText(
          curriculumSeed?.summary,
          `小朋友，今天我们要学习${args.topic}。先看看它在生活里会在哪里出现。`,
        ),
        onScreenText: `认识${args.topic}`,
        durationSec: 10,
      },
      {
        scene: '重点观察',
        imagePrompt: `放大展示${args.topic}的关键特征，配合简单图示和手势引导`,
        narration: guide.observationNarration,
        onScreenText: guide.observationCaption,
        durationSec: 12,
      },
      {
        scene: '互动思考',
        imagePrompt: `老师提问，孩子看图回答，与${args.topic}相关的互动练习场景`,
        narration: guide.practiceNarration,
        onScreenText: '动脑想一想',
        durationSec: 12,
      },
      {
        scene: '总结鼓励',
        imagePrompt: `孩子完成${args.topic}学习后获得贴纸奖励，课堂氛围轻松愉快`,
        narration: reviewPrompt,
        onScreenText: '学会啦',
        durationSec: 10,
      },
    ];
  }

  private buildTopicShotFallback(args: NormalizedArgs): Array<Record<string, any>> {
    const guide = this.buildTopicGuide(args);
    const units = this.resolveTeachingUnits(args);
    const curriculumSeed = this.getCurriculumSeed(args);
    const reviewPrompt = this.buildReviewPrompt(args, units);

    if (units.length >= 2) {
      return [
        {
          shot: '主题导入',
          visualPrompt: `卡通课堂开场，老师展示${args.topic}的学习卡片`,
          narration: this.toText(
            curriculumSeed?.summary,
            `欢迎来到今天的学习时间。我们要把${args.topic}里面的重点，一个一个学会。`,
          ),
          caption: `认识${args.topic}`,
          durationSec: 12,
        },
        ...units.slice(0, 4).map((unit, index) => ({
          shot: `${this.describeUnitLabel(unit, args, index)}讲解`,
          visualPrompt: this.buildUnitVisualPrompt(unit, args, index),
          narration: this.buildUnitNarration(unit, args, index),
          caption: this.buildUnitCaption(unit, args, index),
          durationSec: 14,
        })),
        {
          shot: '对比复习',
          visualPrompt: `课堂结尾把${units.join('、')}并排展示，老师带着孩子一起回顾`,
          narration: reviewPrompt,
          caption: `复习${units.join('、')}`,
          durationSec: 14,
        },
      ];
    }

    return [
      {
        shot: '主题导入',
        visualPrompt: `卡通课堂开场，展示${args.topic}与日常生活的联系`,
        narration: this.toText(
          curriculumSeed?.summary,
          `欢迎来到今天的学习时间，我们先来认识${args.topic}。`,
        ),
        caption: `认识${args.topic}`,
        durationSec: 12,
      },
      {
        shot: '观察讲解',
        visualPrompt: `聚焦${args.topic}的关键元素，老师边指边讲解`,
        narration: guide.observationNarration,
        caption: guide.observationCaption,
        durationSec: 16,
      },
      {
        shot: '分步示范',
        visualPrompt: `把${args.topic}拆成几个简单步骤，老师逐步示范`,
        narration: guide.demonstrationNarration,
        caption: guide.demonstrationCaption,
        durationSec: 18,
      },
      {
        shot: '互动练习',
        visualPrompt: `孩子跟着老师完成${args.topic}练习，画面中出现可回答的小任务`,
        narration: guide.practiceNarration,
        caption: '现在轮到你',
        durationSec: 18,
      },
      {
        shot: '总结回顾',
        visualPrompt: `课程结尾回顾${args.topic}要点，孩子开心举手回答`,
        narration: reviewPrompt,
        caption: '一起回顾重点',
        durationSec: 12,
      },
    ];
  }

  private buildTopicAudioFallback(args: NormalizedArgs): Array<Record<string, any>> {
    const guide = this.buildTopicGuide(args);
    const units = this.resolveTeachingUnits(args);
    const curriculumSeed = this.getCurriculumSeed(args);
    const reviewPrompt = this.buildReviewPrompt(args, units);

    if (units.length >= 2) {
      return [
        {
          segment: '开场聆听',
          narration: this.toText(
            curriculumSeed?.summary,
            `请竖起小耳朵，今天我们来学习${args.topic}。`,
          ),
          soundCue: 'intro music',
          durationSec: 10,
        },
        ...units.slice(0, 4).map((unit, index) => ({
          segment: `${this.describeUnitLabel(unit, args, index)}讲解`,
          narration: this.buildUnitNarration(unit, args, index),
          soundCue: 'soft bell',
          durationSec: 12,
        })),
        {
          segment: '复习提问',
          narration: reviewPrompt,
          soundCue: 'gentle chime',
          durationSec: 12,
        },
      ];
    }

    return [
      {
        segment: '开场聆听',
        narration: this.toText(
          curriculumSeed?.summary,
          `请竖起小耳朵，先听老师讲一讲${args.topic}。`,
        ),
        soundCue: 'intro music',
        durationSec: 10,
      },
      {
        segment: '重点提示',
        narration: guide.observationNarration,
        soundCue: 'soft bell',
        durationSec: 12,
      },
      {
        segment: '回顾提问',
        narration: reviewPrompt,
        soundCue: 'gentle chime',
        durationSec: 12,
      },
    ];
  }

  private buildTopicGuide(args: NormalizedArgs): {
    observationNarration: string;
    observationCaption: string;
    demonstrationNarration: string;
    demonstrationCaption: string;
    practiceNarration: string;
  } {
    switch (args.domain) {
      case 'math':
        return {
          observationNarration: `请仔细观察${args.topic}里的数量、顺序和大小规律，和老师一起数一数、比一比。`,
          observationCaption: '数一数，比一比',
          demonstrationNarration: `老师会把${args.topic}分成几个小步骤来示范，你可以边看边伸出手指一起做。`,
          demonstrationCaption: '跟着老师做一做',
          practiceNarration: '现在轮到你啦，试着自己数一数、找一找，再大声说出答案。',
        };
      case 'language':
        return {
          observationNarration: `先看清${args.topic}里的字词和图画，跟着老师认一认、读一读、说一说。`,
          observationCaption: '认一认，读一读',
          demonstrationNarration: `老师会慢慢示范${args.topic}的读法和表达方法，你可以边听边跟读。`,
          demonstrationCaption: '跟读与表达',
          practiceNarration: '现在请你自己试一试，把看到的内容完整地说出来。',
        };
      case 'science':
        return {
          observationNarration: `我们先观察${args.topic}的现象和变化，再猜一猜为什么会这样。`,
          observationCaption: '先观察，再思考',
          demonstrationNarration: `老师会一步一步演示${args.topic}里的关键过程，帮助你发现原因。`,
          demonstrationCaption: '发现小秘密',
          practiceNarration: '现在请你根据画面说说你的发现，也可以试着做一个小判断。',
        };
      default:
        return {
          observationNarration: `请跟着老师一起观察${args.topic}，看看里面有什么重要信息。`,
          observationCaption: '一起观察重点',
          demonstrationNarration: `老师会把${args.topic}分成简单的小步骤来讲，你可以边听边做动作。`,
          demonstrationCaption: '一步一步学',
          practiceNarration: '现在轮到你试试看，回答一个小问题，或者完成一个小任务。',
        };
    }
  }

  private getCurriculumSeed(args: NormalizedArgs) {
    return getCoursePackCurriculumSeed({
      topic: args.topic,
      ageGroup: args.ageGroup,
      domain: args.domain,
    });
  }

  private resolveTeachingUnits(args: NormalizedArgs): string[] {
    const curriculumUnits = this.getCurriculumSeed(args)?.teachingUnits || [];
    if (curriculumUnits.length >= 2) {
      return curriculumUnits.slice(0, 4);
    }
    return this.extractTopicTeachingUnits(args.topic, args.domain);
  }

  private extractTopicTeachingUnits(topic: string, domain: CourseDomain): string[] {
    const source = this.toText(topic);
    if (!source) return [];

    const explicitPart = source.includes('：')
      ? source.split('：').pop() || source
      : source.includes(':')
        ? source.split(':').pop() || source
        : source;

    const splitUnits = explicitPart
      .split(/[、，,；;\/|]/)
      .map((item) => this.toText(item))
      .filter(Boolean)
      .filter((item) => !/^(认识|学习|观察|练习|复习|汉字|拼音|数字|字词)$/.test(item));

    if (splitUnits.length >= 2) {
      return Array.from(new Set(splitUnits)).slice(0, 4);
    }

    const rangeMatch = source.match(/(\d+)\s*[-~到至]\s*(\d+)/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        const middle = Math.floor((start + end) / 2);
        return Array.from(new Set([String(start), String(middle), String(end)])).slice(0, 4);
      }
    }

    if (domain === 'language' || /汉字|识字|字词|生字/.test(source)) {
      const chars = Array.from(source.matchAll(/[\u4e00-\u9fff]/g))
        .map((match) => match[0])
        .filter((char) => !'认识汉字识字学习全方位课程'.includes(char));
      const uniqueChars = Array.from(new Set(chars));
      if (uniqueChars.length >= 2) {
        return uniqueChars.slice(0, 4);
      }
    }

    return [];
  }

  private describeUnitLabel(unit: string, args: NormalizedArgs, index: number): string {
    const literacyLike = this.isLiteracyLikeTopic(args.topic, args.domain);
    if (literacyLike && /^[\u4e00-\u9fff]{1,2}$/.test(unit)) {
      return `${unit}字`;
    }
    if (args.domain === 'math' && /^\d+$/.test(unit)) {
      return `${unit}`;
    }
    return unit || `重点${index + 1}`;
  }

  private buildUnitCaption(unit: string, args: NormalizedArgs, index: number): string {
    const literacyLike = this.isLiteracyLikeTopic(args.topic, args.domain);
    if (literacyLike && /^[\u4e00-\u9fff]{1,2}$/.test(unit)) {
      return `认识“${unit}”字`;
    }
    if (args.domain === 'math' && /^\d+$/.test(unit)) {
      return `认识数字${unit}`;
    }
    return `学习${this.describeUnitLabel(unit, args, index)}`;
  }

  private buildUnitVisualPrompt(unit: string, args: NormalizedArgs, _index: number): string {
    const literacyLike = this.isLiteracyLikeTopic(args.topic, args.domain);
    if (literacyLike && /^[\u4e00-\u9fff]{1,2}$/.test(unit)) {
      return `课堂画面中放大展示汉字“${unit}”，老师用手势讲解字形和字义，并配合生活场景插图`;
    }
    if (args.domain === 'math' && /^\d+$/.test(unit)) {
      return `老师展示数字${unit}的卡片和对应数量的物体，帮助孩子建立数字概念`;
    }
    if (args.domain === 'science') {
      return `用动画演示${unit}的现象与变化过程，画面清晰标注关键部分，配合老师讲解`;
    }
    return `老师围绕${unit}进行重点讲解，画面中有清晰的教学卡片和互动提示`;
  }

  private buildUnitNarration(unit: string, args: NormalizedArgs, _index: number): string {
    if (this.isLiteracyLikeTopic(args.topic, args.domain) && /^[\u4e00-\u9fff]{1,2}$/.test(unit)) {
      const glossary = this.getCharacterGlossary(unit);
      if (glossary) {
        return `先来看”${unit}”字。${glossary.meaning}。${glossary.shape}。请你跟老师读一读：”${unit}”。`;
      }
      return `先来看”${unit}”字。请你先看清它的样子，再跟着老师读一读，想一想这个字在生活里会出现在什么地方。`;
    }

    if (args.domain === 'math' && /^\d+$/.test(unit)) {
      return `现在我们来认识数字${unit}。请你看看有多少个物体，再把数字${unit}大声读出来。`;
    }

    const curriculumSeed = this.getCurriculumSeed(args);
    const fact = curriculumSeed?.unitFacts?.[unit];
    if (fact) {
      const verb = args.domain === 'science' ? '观察' : '学习';
      return `现在我们来${verb}${unit}。${this.unitFactBody(unit, fact)}。请你仔细看，跟老师一起说一说。`;
    }

    return `现在我们来学习${unit}。请你先观察，再跟着老师说一说这个知识点的特点。`;
  }

  /** Join a unit with its fact without duplicating the unit when the fact already starts with it. */
  private unitFactBody(unit: string, fact: string): string {
    const clean = this.toText(fact).replace(/[。；;]+$/, '');
    return clean.startsWith(unit) ? clean : `${unit}是${clean}`;
  }

  private buildReviewPrompt(args: NormalizedArgs, units: string[]): string {
    const curriculumSeed = this.getCurriculumSeed(args);
    if (units.length >= 2) {
      const unitSummary = units
        .map((unit) => {
          const fact = curriculumSeed?.unitFacts?.[unit];
          return fact ? this.unitFactBody(unit, fact) : unit;
        })
        .join('；');
      return `真棒，今天我们学习了${units.join('、')}。${unitSummary}。请你再说一遍今天记住的重点。`;
    }
    if (curriculumSeed?.summary) {
      return `真棒，今天我们学习了${args.topic}。${curriculumSeed.summary}。请你回家讲给爸爸妈妈听吧。`;
    }
    return `真棒，今天我们已经认识了${args.topic}。记住一个关键点，等会讲给爸爸妈妈听吧。`;
  }

  private isLiteracyLikeTopic(topic: string, domain: CourseDomain): boolean {
    return domain === 'language' || /汉字|识字|字词|生字/.test(this.toText(topic));
  }

  private getCharacterGlossary(unit: string): { meaning: string; shape: string } | null {
    const glossary: Record<string, { meaning: string; shape: string }> = {
      天: {
        meaning: '它表示头顶上的天空，我们一抬头就能看到天',
        shape: '上面的横画像展开的天空，下面部分可以帮助我们记住它',
      },
      地: {
        meaning: '它表示脚下的大地，花草树木都长在地上',
        shape: '左边的部件提醒我们它和土地有关，右边帮助我们把字记得更牢',
      },
      人: {
        meaning: '它表示人，像一个人张开双腿站立的样子',
        shape: '撇和捺向两边展开，看起来就像一个人站着',
      },
      日: {
        meaning: '它表示太阳，也可以表示白天',
        shape: '外面的框像太阳的轮廓，中间一横帮助我们记住它',
      },
      月: {
        meaning: '它表示月亮，也常常和身体部位有关',
        shape: '弯弯的外形像月亮挂在天空中',
      },
      山: {
        meaning: '它表示大山和山峰',
        shape: '中间高、两边低，看起来像连在一起的山峰',
      },
      水: {
        meaning: '它表示水流和河水',
        shape: '中间像主水流，两边像溅开的水花',
      },
      口: {
        meaning: '它表示嘴巴，也像一个小小的方框',
        shape: '四四方方的样子很容易记住',
      },
    };
    return glossary[unit] || null;
  }

  private normalizeArgs(args: GenerateCoursePackArgs): NormalizedArgs {
    const topic = this.toText(args?.topic);
    const ageGroupRaw = this.toText(args?.ageGroup, '5-6');
    const ageGroup = (
      ageGroupRaw === '3-4' || ageGroupRaw === '5-6' ? ageGroupRaw : '5-6'
    ) as AgeGroup;
    if (!topic) throw new Error('topic is required');

    const parentPrompt = this.toText(args?.parentPrompt, topic);
    const difficulty = Math.max(
      1,
      Math.min(3, this.toSafeInt(args?.difficulty, ageGroup === '3-4' ? 1 : 2)),
    );
    const durationMinutes = Math.max(10, Math.min(45, this.toSafeInt(args?.durationMinutes, 20)));

    const domain =
      this.normalizeDomain(args?.domain) ??
      this.inferDomainFromText(`${topic} ${parentPrompt}`);
    const gameType = this.resolveGameType(domain);

    return {
      topic,
      ageGroup,
      durationMinutes,
      difficulty,
      includeGame: this.toBoolean(args?.includeGame, true),
      includeAudio: this.toBoolean(args?.includeAudio, true),
      includeVideo: this.toBoolean(args?.includeVideo, true),
      parentPrompt,
      domain,
      useWebSearch: normalizeWebSearchMode((args as any)?.useWebSearch, 'auto'),
      gameType:
        this.toText((args as any)?.gameType) && ACTIVITY_TYPES.includes((args as any).gameType)
          ? (args as any).gameType
          : gameType,
    };
  }

  private normalizeDomain(value: unknown): CourseDomain | null {
    const domain = this.toText(value).toLowerCase();
    if (
      domain === 'language' ||
      domain === 'math' ||
      domain === 'science' ||
      domain === 'art' ||
      domain === 'social'
    ) {
      return domain;
    }
    return null;
  }

  private inferDomainFromText(source: string): CourseDomain {
    const text = this.toText(source);
    if (!text) return 'language';

    if (/数学|数感|数字|计数|加法|减法|加减|形状|图形|排序|规律/.test(text)) return 'math';
    if (/科学|动物|植物|天气|季节|四季|自然|实验|观察|昼夜|太阳|月亮|地球|水循环/.test(text))
      return 'science';
    if (/画画|绘画|颜色|色彩|手工|涂鸦|美术|折纸/.test(text)) return 'art';
    if (/情绪|表情|礼貌|分享|社交|合作|规则|安全|习惯|作息/.test(text)) return 'social';
    if (/汉字|识字|拼音|阅读|朗读|写字|词语|语文/.test(text)) return 'language';
    return 'language';
  }

  private resolveGameType(domain: CourseDomain): ActivityType {
    if (domain === 'science') return 'connection';
    if (domain === 'math') return 'quiz';
    if (domain === 'language') return 'fill_blank';
    return 'matching';
  }

  private parseJsonObjectDetailed(text: string): JsonParseResult {
    const source = this.toText(text);
    if (!source) {
      return { value: null, error: 'empty response' };
    }

    const tryParse = (candidate: string): JsonParseResult => {
      try {
        const parsed = JSON.parse(candidate);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? { value: parsed }
          : { value: null, error: 'JSON root is not an object' };
      } catch (error: any) {
        return {
          value: null,
          error: error?.message || 'JSON.parse failed',
          likelyTruncated: this.looksLikeTruncatedJson(candidate),
        };
      }
    };

    const direct = tryParse(source);
    if (direct.value) return direct;

    const codeBlock =
      source.match(/```json\s*([\s\S]*?)```/i) || source.match(/```\s*([\s\S]*?)```/i);
    if (codeBlock?.[1]) {
      const parsed = tryParse(codeBlock[1].trim());
      if (parsed.value) return parsed;
    }

    const firstBrace = source.indexOf('{');
    const lastBrace = source.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      const parsed = tryParse(source.slice(firstBrace, lastBrace + 1));
      if (parsed.value) return parsed;
      return parsed;
    }

    return direct;
  }

  private looksLikeTruncatedJson(text: string): boolean {
    const source = this.toText(text);
    if (!source) return false;
    if (!/^[\[{]/.test(source)) return false;

    const stack: string[] = [];
    let inString = false;
    let escaped = false;

    for (const ch of source) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;

      if (ch === '{' || ch === '[') {
        stack.push(ch);
      } else if (ch === '}' || ch === ']') {
        const open = stack.pop();
        if ((ch === '}' && open !== '{') || (ch === ']' && open !== '[')) {
          return false;
        }
      }
    }

    return inString || stack.length > 0 || !/[}\]]\s*$/.test(source);
  }

  private extractJsonObject(text: string): Record<string, any> | null {
    const source = this.toText(text);
    if (!source) return null;

    try {
      const parsed = JSON.parse(source);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {}

    const codeBlock =
      source.match(/```json\s*([\s\S]*?)```/i) || source.match(/```\s*([\s\S]*?)```/i);
    if (codeBlock?.[1]) {
      try {
        const parsed = JSON.parse(codeBlock[1].trim());
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {}
    }

    const firstBrace = source.indexOf('{');
    const lastBrace = source.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const parsed = JSON.parse(source.slice(firstBrace, lastBrace + 1));
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {}
    }

    return null;
  }

  private toText(value: any, fallback = ''): string {
    if (value == null) return fallback;
    const text = String(value).replace(/\s+/g, ' ').trim();
    return text || fallback;
  }

  private toSafeInt(value: any, fallback: number): number {
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : fallback;
  }

  private toBoolean(value: any, fallback = false): boolean {
    if (typeof value === 'boolean') return value;
    if (value == null) return fallback;
    const text = this.toText(value).toLowerCase();
    if (['true', '1', 'yes', 'y', 'on'].includes(text)) return true;
    if (['false', '0', 'no', 'n', 'off'].includes(text)) return false;
    return fallback;
  }

  private toStringArray(value: any, minLen: number, fallback: string[]): string[] {
    const arr = Array.isArray(value) ? value.map((item) => this.toText(item)).filter(Boolean) : [];
    const base = arr.length >= minLen ? arr : fallback;
    return Array.from(new Set(base)).slice(0, 10);
  }
}
