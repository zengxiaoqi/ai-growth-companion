import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { spawn, ChildProcess, type SpawnOptions } from 'child_process';
import { createHash } from 'crypto';
import { promises as fs, existsSync, readdirSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GenerateVideoDataTool, TeachingVideoData } from '../ai/agent/tools/generate-video-data';
import { normalizeVoiceRole, resolveVoiceForRole } from './video/voice-roles';
import { VisualAssetService, sceneEnvironmentInput, type SceneEnvironmentInput } from './visual-asset.service';
import { LessonAssetBudget } from './asset-gen.service';
import { VoiceService } from '../voice/voice.service';
import { buildWatchTemplateHint, deriveWatchSceneDocument } from './lesson-scene';
import { buildSubtitleCues, type SubtitlePageCue, type WordBoundary } from './subtitle-timing';
import {
  parseWhiteboardConfig,
  readRasterDimensions,
  resolveWhiteboardTiming,
  resolveWhiteboardSourcePath,
  WHITEBOARD_TEMPLATE_ID,
  type ResolvedWhiteboardConfig,
} from './whiteboard';
import { ART_WHITEBOARD_TEMPLATE_ID, buildArtWhiteboardParams } from './art-whiteboard-demo';
import { MATH_WHITEBOARD_TEMPLATE_ID, SCIENCE_WHITEBOARD_TEMPLATE_ID } from './teaching-whiteboard';
import { ART_EXPLANATION_TEMPLATE_ID } from './lesson-scene';
import { buildAudioCueSheet, type AudioCueSheet } from './video/audio-cue-sheet';
import {
  finalizeSceneTimeline,
  planSceneTimeline,
  type TimelineBeat,
} from './video/scene-timeline';
import { spliceNarrationSilence } from './video/narration-splice';
import { toText } from './video/text';
import type { VideoGenerationTask } from '../../database/entities/video-generation-task.entity';
import type { DynamicRemotionManifest } from './video-generation-agent.service';
import { checkStaticFiles, checkGeneratedFiles, autoFixErrors } from './remotion-ts-validator';
import { buildSceneTimeline, type SceneTimelineEntry } from './visual-qa.service';
import { resolveRemotionProjectDir } from './remotion-paths';
import { arbitrateNativeTemplate, collectSceneCast } from './video/native-template-arbiter';
import { findAnimalMentions } from './animal-subjects.config';
import { inferScenePlaceName } from './video/scene-place';
import { throwIfVideoAborted } from './video-reliability';
import type { BlenderScenePlan } from './video/blender-eligibility';
import { BLENDER_FRAME_PATTERN } from './video/blender-job';

export type ResolvedComposition = {
  compositionId: string;
  inputProps: Record<string, any>;
};

/**
 * TopicVideo 渲染模式：默认镜头制连续（continuous），
 * env VIDEO_RENDER_MODE=slides 时回退旧页模型。Blender 混合成片同样尊重
 * 该开关（其序列帧场景在 continuous 下去标题胶囊、改浮动字幕）。
 */
export function resolveVideoRenderMode(
  env: NodeJS.ProcessEnv = process.env,
): 'slides' | 'continuous' {
  return env.VIDEO_RENDER_MODE === 'slides' ? 'slides' : 'continuous';
}

type ResolveCompositionInput = string | Record<string, any>;
type OriginalTeachingSlide = TeachingVideoData['slides'][number];
type TeachingSlide = OriginalTeachingSlide & {
  backgroundAssetSrc?: string;
  overlayAssetSrc?: string[];
  /** 连续模式独立主体层素材（标签→staticPath）；占位图不入此表。 */
  characterAssets?: Record<string, string>;
  /** 主体运动方式显式提示；缺省由渲染层按标签+语境通用解析。 */
  subjectMotion?: string;
  environment?: SceneEnvironmentInput;
  subjectStyleId?: string;
  durationFrames?: number;
  durationSec?: number;
  narrationSrc?: string;
  /** 本幕旁白音色角色（后端 TTS 用，渲染层不消费）。 */
  voiceRole?: string;
  subtitlePages?: SubtitlePageCue[];
  whiteboardAsset?: string;
  whiteboard?: ResolvedWhiteboardConfig;
  transitionIn?: 'fade' | 'slide-left' | 'slide-right' | 'zoom';
  /** 本幕最终由哪个渲染器出图；混合成片用于审计与证据 */
  renderSource?: 'blender-3d' | 'remotion';
};
type TeachingSlideItem = NonNullable<OriginalTeachingSlide['items']>[number];

type RemotionCliInvocation = {
  command: string;
  args: string[];
  options: SpawnOptions;
};

type LessonModules = {
  listening?: Record<string, any>;
  reading?: Record<string, any>;
  writing?: Record<string, any>;
  drawing?: Record<string, any>;
  roleplay?: Record<string, any>;
  experiment?: Record<string, any>;
  game?: Record<string, any>;
  quiz?: Record<string, any>;
};

type LessonVideoPayload = {
  topic: string;
  title: string;
  summary: string;
  assetPolicy?: 'local' | 'full';
  ageGroup?: string;
  domain?: string;
  watchScene?: Record<string, any> | null;
  visualStory?: Record<string, any>;
  videoLesson?: Record<string, any>;
  modules?: LessonModules;
};

type SlideTheme = {
  emoji?: string;
  layout?: TeachingSlide['layout'];
  bgColor?: string;
  accentColor?: string;
  subtitle?: string;
  items?: TeachingSlideItem[];
};

const _BG_PALETTE = [
  '#FFF5F5',
  '#FFFBEB',
  '#EBF5FF',
  '#E8F8FF',
  '#F8F0FF',
  '#F0FFF4',
  '#FFF0F6',
  '#FFF8F0',
  '#F0F0FF',
  '#FFF0E8',
] as const;

const _ACCENT_PALETTE = [
  '#FF6B6B',
  '#FFD93D',
  '#4D96FF',
  '#00B4D8',
  '#9B59B6',
  '#6BCB77',
  '#FF6B9D',
  '#E67E22',
  '#667EEA',
  '#FF9A76',
] as const;

const EMOJI_PALETTE = ['✨', '📘', '🌟', '🎈', '🧠', '🎨', '🔍', '🎵'] as const;
const _ANIMAL_ITEM_EMOJI = ['🍎', '🍌', '🌿', '🌳', '🐾', '🥕', '🥕', '🐟'] as const;
const SEASON_EMOJI = ['🌸', '☀️', '🍂', '❄️'] as const;
const SEASON_BG = ['#F0FFF4', '#FFF8E1', '#FFF3E0', '#E8F4FF'] as const;
const SEASON_ACCENT = ['#6BCB77', '#F59E0B', '#E67E22', '#4D96FF'] as const;

const DOMAIN_THEMES: Record<
  string,
  {
    introBg: string;
    outroBg: string;
    bgPalette: string[];
    accentPalette: string[];
  }
> = {
  language: {
    introBg: '#667EEA',
    outroBg: '#764BA2',
    bgPalette: ['#FFF5F5', '#FFFBEB', '#F8F0FF', '#FFF0F6', '#FFF8F0'],
    accentPalette: ['#FF6B6B', '#E67E22', '#9B59B6', '#FF6B9D', '#FF9A76'],
  },
  math: {
    introBg: '#4D96FF',
    outroBg: '#6BCB77',
    bgPalette: ['#EBF5FF', '#E8F8FF', '#F0FFF4', '#F8F0FF', '#F0F0FF'],
    accentPalette: ['#4D96FF', '#00B4D8', '#6BCB77', '#9B59B6', '#667EEA'],
  },
  science: {
    introBg: '#00B4D8',
    outroBg: '#6BCB77',
    bgPalette: ['#E8F8FF', '#F0FFF4', '#FFF8E1', '#FFF3E0', '#E8F4FF'],
    accentPalette: ['#00B4D8', '#6BCB77', '#F59E0B', '#E67E22', '#4D96FF'],
  },
  art: {
    introBg: '#FF6B6B',
    outroBg: '#FFD93D',
    bgPalette: ['#FFF0F6', '#FFF5F5', '#FFFBEB', '#F8F0FF', '#FFF0E8'],
    accentPalette: ['#FF6B9D', '#FF6B6B', '#FFD93D', '#9B59B6', '#FF9A76'],
  },
  social: {
    introBg: '#FFD93D',
    outroBg: '#6BCB77',
    bgPalette: ['#FFFBEB', '#F0FFF4', '#FFF8F0', '#FFF5F5', '#F8F0FF'],
    accentPalette: ['#FFD93D', '#6BCB77', '#E67E22', '#FF6B6B', '#9B59B6'],
  },
};

const ACTIVITY_TYPE_LABELS: Record<string, string> = {
  quiz: '知识问答',
  true_false: '判断对错',
  fill_blank: '填空练习',
  matching: '配对练习',
  connection: '连一连',
  sequencing: '排顺序',
  puzzle: '拼图游戏',
  drag_sort: '拖拽分类',
  memory_flip: '翻翻记忆',
  pattern_next: '找规律',
  trace_path: '描线路径',
  color_fill: '涂色游戏',
  tap_target: '点一点',
};

@Injectable()
export class RemotionRenderService implements OnModuleInit {
  private readonly logger = new Logger(RemotionRenderService.name);
  private readonly remotionDir = resolveRemotionProjectDir();

  /** agent-remotion 引擎预置任务目录 / renderStills 工具共用的项目根 */
  get remotionProjectDir(): string {
    return this.remotionDir;
  }

  /**
   * Hard timeout for Remotion render processes (15 minutes).
   * When Chrome/Chromium hangs, the render process can block indefinitely.
   * This ensures the process is force-killed after the timeout.
   */
  private readonly RENDER_HARD_TIMEOUT_MS = this.toInt(
    process.env.REMOTION_RENDER_TIMEOUT_MS,
    15 * 60 * 1000, // 15 minutes
    60_000,
    60 * 60 * 1000,
  );

  constructor(
    private readonly generateVideoDataTool: GenerateVideoDataTool,
    private readonly voiceService: VoiceService,
    private readonly visualAssets: VisualAssetService = new VisualAssetService(),
  ) {}

  async onModuleInit(): Promise<void> {
    // 启动自检：Remotion 工程目录必须是真实目录（Windows 上 git symlink 会被检出成文本文件）
    if (!existsSync(path.join(this.remotionDir, 'package.json'))) {
      this.logger.error(
        `[onModuleInit] Remotion project not found at ${this.remotionDir} (missing package.json). ` +
          'If this path is a git symlink checked out as a text file on Windows, enable core.symlinks or point to src/video-remotion.',
      );
    }
    // P1-3: Clean orphan narration MP3 files left from prior sessions.
    // On startup no renders are in progress, so all narration-*.mp3 files
    // in public/ (excluding bg-music.mp3) are stale leftovers.
    await this.cleanupStaleNarrationFiles();
    await this.cleanupStaleWhiteboardAssets();

    const result = await checkStaticFiles(this.remotionDir);
    if (result.passed) {
      this.logger.log('[onModuleInit] static Remotion TS check passed');
      return;
    }

    this.logger.warn(
      `[onModuleInit] static TS check found ${result.errors.length} errors, attempting auto-fix`,
    );

    const { fixed } = await autoFixErrors(result.errors, this.remotionDir);
    this.logger.log(`[onModuleInit] auto-fixed ${fixed} static TS errors`);

    {
      const recheck = await checkStaticFiles(this.remotionDir);
      if (!recheck.passed) {
        this.logger.warn(
          `[onModuleInit] ${recheck.errors.length} static TS errors remain after auto-fix — rendering may fail`,
        );
      }
    }
  }

  /**
   * P1-3: Remove stale narration-*.mp3 files from public/ that were
   * left behind by failed/crashed renders. bg-music.mp3 is preserved.
   * Files in .generated/remotion-tasks/ are **not** touched — each
   * render job cleans its own task directory via safeRemove() in finally.
   */
  private async cleanupStaleNarrationFiles(): Promise<void> {
    const publicDir = path.join(this.remotionDir, 'public');
    try {
      const entries = await fs.readdir(publicDir);
      const staleFiles = entries.filter(
        (name) => name !== 'bg-music.mp3' && name.startsWith('narration-') && name.endsWith('.mp3'),
      );

      if (staleFiles.length === 0) return;

      this.logger.log(
        `[cleanupStaleNarrationFiles] removing ${staleFiles.length} stale narration file(s): ${staleFiles.join(', ')}`,
      );

      for (const file of staleFiles) {
        try {
          await fs.unlink(path.join(publicDir, file));
        } catch {
          // best effort
        }
      }
    } catch {
      // directory may not exist yet — fine
    }
  }

  /** Remove runtime whiteboard copies left by a crashed render; authored assets stay untouched. */
  private async cleanupStaleWhiteboardAssets(): Promise<void> {
    const targetDir = path.join(this.remotionDir, 'public', 'whiteboard');
    try {
      const entries = await fs.readdir(targetDir, { withFileTypes: true });
      const staleFiles = entries
        .filter(
          (entry) =>
            entry.isFile() &&
            /^whiteboard-[a-f0-9]{16}-\d+-[a-f0-9]+\.(?:png|jpe?g)$/i.test(entry.name),
        )
        .map((entry) => entry.name);
      if (staleFiles.length === 0) return;

      this.logger.log(
        `[cleanupStaleWhiteboardAssets] removing ${staleFiles.length} stale whiteboard asset(s)`,
      );
      for (const file of staleFiles) {
        try {
          await fs.unlink(path.join(targetDir, file));
        } catch {
          // best effort
        }
      }
    } catch {
      // directory may not exist yet — fine
    }
  }

  /**
   * Spawn a child process with a hard timeout that escalates from SIGTERM to SIGKILL.
   *
   * Strategy:
   * 1. Start a timeout timer for RENDER_HARD_TIMEOUT_MS
   * 2. On timeout: send SIGTERM for graceful shutdown
   * 3. After 2 seconds: send SIGKILL to force-terminate
   * 4. Log every step for observability
   */
  private spawnWithHardTimeout(
    label: string,
    proc: ChildProcess,
    resolve: () => void,
    reject: (err: Error) => void,
    lastErrorRef: { value: string },
    stderrBuffer?: { value: string },
  ): void {
    let timedOut = false;
    let sigkillTimer: NodeJS.Timeout | null = null;
    let settled = false;

    const hardTimer = setTimeout(() => {
      timedOut = true;
      this.logger.error(
        `[${label}] ⏰ RENDER TIMEOUT after ${this.RENDER_HARD_TIMEOUT_MS}ms — sending SIGTERM to pid=${proc.pid}`,
      );

      // Step 1: SIGTERM for graceful shutdown
      if (proc.pid && !proc.killed) {
        proc.kill('SIGTERM');
      }

      // Step 2: After 2 seconds, force SIGKILL if still alive
      sigkillTimer = setTimeout(() => {
        if (proc.pid && !proc.killed) {
          this.logger.error(
            `[${label}] 🔫 SIGTERM ineffective, sending SIGKILL to pid=${proc.pid}`,
          );
          proc.kill('SIGKILL');
        }
      }, 2000);
    }, this.RENDER_HARD_TIMEOUT_MS);

    const finish = (code: number | null, signal: NodeJS.Signals | null, viaExit = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      if (sigkillTimer) clearTimeout(sigkillTimer);

      if (timedOut) {
        const reason = signal
          ? `killed by signal ${signal} after ${this.RENDER_HARD_TIMEOUT_MS}ms timeout`
          : `exited with code ${code} after ${this.RENDER_HARD_TIMEOUT_MS}ms timeout`;
        this.logger.error(`[${label}] Render process terminated by timeout: ${reason}`);
        reject(
          new Error(
            `视频渲染超时（${Math.round(this.RENDER_HARD_TIMEOUT_MS / 60000)} 分钟）。渲染进程已强制终止，请检查 Chrome/Chromium 是否正常运行，或稍后重试。`,
          ),
        );
        return;
      }

      if (viaExit) {
        // 走到这里说明主进程已经退出、但 stdout/stderr 管道仍被孙进程（Chrome）
        // 占着，'close' 永远不会来。以前就这样白等满 15 分钟才报超时，
        // 任务一直挂在 processing——用户看到的是"出片卡住"。
        this.logger.warn(
          `[${label}] render process exited but stdio stayed open (orphan child?), settling on exit event`,
        );
      }

      if (code === 0) {
        resolve();
      } else {
        const stderrSnippet = stderrBuffer ? `\nstderr: ${stderrBuffer.value.slice(0, 2000)}` : '';
        reject(
          new Error(
            `remotion render exited with code ${code}: ${lastErrorRef.value}${stderrSnippet}`,
          ),
        );
      }
    };

    proc.on('close', (code, signal) => finish(code, signal));

    /**
     * Windows 兜底：Remotion 会再拉起 Chrome，孙进程继承了 stdio 管道。
     * 主进程退出后管道不关，'close' 不触发，整个任务就挂死在 processing。
     * 'exit' 一定会来，给它 300ms 读完尾部输出后按退出码收尾。
     */
    proc.on('exit', (code, signal) => {
      setTimeout(() => finish(code, signal, true), 300);
    });
  }

  /**
   * Resolve the Chrome/Chromium browser executable path for Remotion rendering.
   *
   * Discovery order:
   * 1. CHROME_PATH environment variable (per-environment override)
   * 2. Puppeteer cached chrome-headless-shell
   * 3. Playwright cached chromium
   * 4. System-installed chromium-browser / google-chrome
   *
   * Returns null if no browser found (Remotion will attempt its own download as fallback).
   */
  private resolveChromePath(): string | null {
    // 1. Explicit environment variable — highest priority
    if (process.env.CHROME_PATH) {
      const p = process.env.CHROME_PATH;
      if (existsSync(p)) {
        this.logger.log(`[resolveChromePath] Using CHROME_PATH: ${p}`);
        return p;
      }
      this.logger.warn(`[resolveChromePath] CHROME_PATH set but file not found: ${p}`);
    }

    const home = os.homedir();
    const isWin = process.platform === 'win32';
    const isMac = process.platform === 'darwin';

    // 2. Puppeteer cache — chrome-headless-shell (lightweight, preferred)
    const puppeteerBase = isWin
      ? path.join(
          process.env.LOCALAPPDATA ?? path.join(home, '.cache'),
          'puppeteer',
          'chrome-headless-shell',
        )
      : path.join(home, '.cache', 'puppeteer', 'chrome-headless-shell');
    const puppeteerDirs = existsSync(puppeteerBase)
      ? readdirSync(puppeteerBase).sort().reverse()
      : [];
    for (const ver of puppeteerDirs) {
      const platformDir = isWin
        ? 'chrome-headless-shell-win64'
        : isMac
          ? 'chrome-headless-shell-mac-'
          : 'chrome-headless-shell-linux64';
      // Match any platform subdirectory that starts with the expected prefix
      const verDir = path.join(puppeteerBase, ver);
      const entries = existsSync(verDir) ? readdirSync(verDir) : [];
      const match = entries.find(
        (e) => e.startsWith(platformDir) || e.includes('chrome-headless-shell'),
      );
      if (match) {
        const exe = isWin ? 'chrome-headless-shell.exe' : 'chrome-headless-shell';
        const candidate = path.join(verDir, match, exe);
        if (existsSync(candidate)) {
          this.logger.log(
            `[resolveChromePath] Found puppeteer chrome-headless-shell: ${candidate}`,
          );
          return candidate;
        }
      }
    }

    // 3. Playwright cache — full Chromium
    const playwrightBase = isWin
      ? path.join(process.env.LOCALAPPDATA ?? path.join(home, '.cache'), 'ms-playwright')
      : isMac
        ? path.join(home, 'Library', 'Caches', 'ms-playwright')
        : path.join(home, '.cache', 'ms-playwright');
    const playwrightDirs = existsSync(playwrightBase)
      ? readdirSync(playwrightBase).sort().reverse()
      : [];
    for (const dir of playwrightDirs) {
      const dirPath = path.join(playwrightBase, dir);
      const entries = existsSync(dirPath) ? readdirSync(dirPath) : [];
      const chromeSubdir = entries.find((e) => e.startsWith('chrome-'));
      if (chromeSubdir) {
        const exe = isWin ? 'chrome.exe' : 'chrome';
        const candidate = path.join(dirPath, chromeSubdir, exe);
        if (existsSync(candidate)) {
          this.logger.log(`[resolveChromePath] Found playwright chromium: ${candidate}`);
          return candidate;
        }
      }
    }

    // 4. System-installed browsers
    // NOTE: Windows system paths are intentionally omitted — hardcoded paths like
    // "C:\Program Files\..." contain spaces that can be split by downstream CLI
    // parsers. On Windows, set CHROME_PATH env var or rely on puppeteer/playwright
    // cache discovery above.
    const systemPaths = isWin
      ? []
      : isMac
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : [
            '/usr/bin/chromium-browser',
            '/usr/bin/chromium',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/google-chrome',
            '/snap/bin/chromium',
          ];
    for (const candidate of systemPaths) {
      if (existsSync(candidate)) {
        this.logger.log(`[resolveChromePath] Found system browser: ${candidate}`);
        return candidate;
      }
    }

    this.logger.warn(
      '[resolveChromePath] No Chrome/Chromium found. ' +
        'Set CHROME_PATH env var or install Chrome/Chromium. ' +
        'Remotion will attempt its own download (may be slow or fail).',
    );
    return null;
  }

  async resolveComposition(
    input: ResolveCompositionInput,
    ageGroup?: string,
  ): Promise<ResolvedComposition> {
    const payload = this.normalizePayload(input, ageGroup);

    if (this.hasLessonVideoSource(payload)) {
      const videoData = this.buildVideoDataFromLesson(payload);
      this.logger.log(
        `[resolveComposition] using lesson video source: topic="${payload.topic}", slides=${videoData.slides?.length || 0}, ageGroup=${payload.ageGroup || 'unknown'}`,
      );
      const enrichedData = await this.generateNarrationAudioFiles(videoData);
      await this.resolveSlideSubjects(enrichedData, payload, { synthesizeEnvironment: true });
      this.logger.log(
        `[resolveComposition] narration audio generated for ${enrichedData.slides?.filter((s: any) => s.narrationSrc).length || 0}/${enrichedData.slides?.length || 0} slides`,
      );
      enrichedData.renderMode = resolveVideoRenderMode();
      return {
        compositionId: 'TopicVideo',
        inputProps: enrichedData,
      };
    }

    if (this.isNumbersTopic(payload.topic)) {
      this.logger.log(
        `[resolveComposition] detected numbers topic, using NumbersVideo composition`,
      );
      return { compositionId: 'NumbersVideo', inputProps: {} };
    }

    this.logger.log(
      `[resolveComposition] no lesson source, generating video data via AI for topic="${payload.topic}"`,
    );
    const videoData = await this.generateVideoDataTool.execute({
      topic: payload.topic,
      ageGroup: payload.ageGroup === '3-4' ? '3-4' : '5-6',
    });

    await this.resolveSlideSubjects(videoData, payload, { synthesizeEnvironment: true });
    videoData.renderMode = resolveVideoRenderMode();
    return { compositionId: 'TopicVideo', inputProps: videoData };
  }

  /**
   * Blender 混合成片的输入装配。
   *
   * 与常规 `buildVideoDataFromLesson` 不同：这里直接以 `__storyboard.scenes` 为唯一
   * 场景来源，保证资格判定里的 sceneIndex 与最终 slides 一一对应；不再经过
   * `deriveWatchSceneDocument` 的重排/补页，否则 Blender 帧会被贴到别的幕上。
   * 旁白仍由统一 TTS 生成，帧数由真实音频长度决定，Blender 不参与音频。
   */
  async resolveBlenderLesson(
    input: ResolveCompositionInput,
    storyboard: { scenes?: unknown[] },
    plan: BlenderScenePlan,
  ): Promise<ResolvedComposition> {
    const payload = this.normalizePayload(input);
    const domain = this.inferDomain(payload.topic, payload);
    const theme = DOMAIN_THEMES[domain] || DOMAIN_THEMES.language;
    const scenes = (Array.isArray(storyboard?.scenes) ? storyboard.scenes : [])
      .filter((scene): scene is Record<string, any> => !!scene && typeof scene === 'object')
      .slice(0, 16);
    if (scenes.length === 0) {
      throw new Error('blender lesson requires at least one storyboard scene');
    }
    for (const decision of plan.blenderScenes) {
      if (decision.sceneIndex < 0 || decision.sceneIndex >= scenes.length) {
        throw new Error(
          `blender scene ${decision.sceneId} is outside the first 16 storyboard scenes`,
        );
      }
    }

    const slides = scenes.map((scene, index) => {
      const slide = this.buildSlideFromScene(scene, index, domain);
      const source = plan.blenderScenes.some((decision) => decision.sceneIndex === index)
        ? 'blender-3d'
        : 'remotion';
      return { ...slide, renderSource: source } as TeachingSlide;
    });
    const videoData: TeachingVideoData = {
      title: this.toText(
        payload.videoLesson?.title,
        this.toText(payload.title, `认识${payload.topic}`),
      ),
      subtitle: this.toText(
        payload.summary,
        payload.ageGroup ? `${payload.ageGroup}岁启蒙课程` : `${slides.length}个知识点动画课`,
      ),
      introBg: theme.introBg,
      outroBg: theme.outroBg,
      slides,
    };
    const enriched = await this.generateNarrationAudioFiles(videoData);
    await this.resolveSlideSubjects(enriched, payload);
    this.logger.log(
      `[resolveBlenderLesson] topic="${payload.topic}", scenes=${scenes.length}, blenderScenes=${plan.blenderScenes.length}`,
    );
    enriched.renderMode = resolveVideoRenderMode();
    return { compositionId: 'TopicVideo', inputProps: enriched };
  }

  /**
   * 把 worker 产物根里的序列帧 stage 到 Remotion public/ 下。Remotion 的
   * staticFile 只服务 public/，且无头浏览器不能访问任意绝对路径；复制后
   * 由调用方在合成结束的 finally 里删除，避免 PNG 长期占用项目盘。
   */
  async stageBlenderFrames(
    jobId: string,
    sourceDir: string,
    frameCount: number,
  ): Promise<string> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(jobId)) {
      throw new Error(`invalid blender jobId for staging: ${jobId}`);
    }
    const count = Math.round(Number(frameCount));
    if (!Number.isInteger(count) || count < 1 || count > 240) {
      throw new Error(`invalid blender frameCount for staging: ${frameCount}`);
    }
    const sourceRoot = path.resolve(sourceDir);
    const publicDir = path.join(this.remotionDir, 'public');
    const targetDir = path.join(publicDir, 'blender', jobId);
    await fs.rm(targetDir, { recursive: true, force: true });
    await fs.mkdir(targetDir, { recursive: true });

    const files = Array.from({ length: count }, (_, index) =>
      BLENDER_FRAME_PATTERN.replace('%04d', String(index + 1).padStart(4, '0')),
    );
    for (let cursor = 0; cursor < files.length; cursor += 6) {
      await Promise.all(
        files.slice(cursor, cursor + 6).map(async (file) => {
          const source = path.join(sourceRoot, file);
          const stat = await fs.stat(source).catch(() => null);
          if (!stat?.isFile()) throw new Error(`blender frame missing before staging: ${file}`);
          await fs.copyFile(source, path.join(targetDir, file));
        }),
      );
    }
    return `blender/${jobId}`;
  }

  async cleanupStagedBlenderFrames(publicDir: string): Promise<void> {
    if (!/^blender\/[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(String(publicDir))) return;
    const target = path.join(this.remotionDir, 'public', publicDir);
    const root = path.join(this.remotionDir, 'public', 'blender');
    const relative = path.relative(root, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return;
    await fs.rm(target, { recursive: true, force: true });
  }

  private normalizePayload(input: ResolveCompositionInput, ageGroup?: string): LessonVideoPayload {
    if (typeof input === 'string') {
      return {
        topic: this.toText(input, '课程'),
        title: '',
        summary: '',
        ageGroup,
        watchScene: null,
        visualStory: {},
        videoLesson: {},
        modules: {},
      };
    }

    return {
      assetPolicy: input?.assetPolicy === 'local' ? 'local' : 'full',
      topic: this.toText(input?.topic, '课程'),
      title: this.toText(input?.title),
      summary: this.toText(input?.summary),
      ageGroup: this.toText(input?.ageGroup || ageGroup) || undefined,
      domain: this.toText(input?.domain) || undefined,
      watchScene:
        input?.watchScene && typeof input.watchScene === 'object' ? input.watchScene : null,
      visualStory:
        input?.visualStory && typeof input.visualStory === 'object' ? input.visualStory : {},
      videoLesson:
        input?.videoLesson && typeof input.videoLesson === 'object' ? input.videoLesson : {},
      modules:
        input?.modules && typeof input.modules === 'object'
          ? {
              listening: this.asRecord(input.modules.listening),
              reading: this.asRecord(input.modules.reading),
              writing: this.asRecord(input.modules.writing),
              drawing: this.asRecord(input.modules.drawing),
              roleplay: this.asRecord(input.modules.roleplay),
              experiment: this.asRecord(input.modules.experiment),
              game: this.asRecord(input.modules.game),
              quiz: this.asRecord(input.modules.quiz),
            }
          : {},
    };
  }

  private hasLessonVideoSource(payload: LessonVideoPayload): boolean {
    return (
      (Array.isArray(payload.watchScene?.scenes) && payload.watchScene.scenes.length > 0) ||
      (Array.isArray(payload.visualStory?.scenes) && payload.visualStory.scenes.length > 0) ||
      (Array.isArray(payload.videoLesson?.shots) && payload.videoLesson.shots.length > 0) ||
      this.hasSupplementSlides(payload.modules)
    );
  }

  private hasSupplementSlides(modules?: LessonModules): boolean {
    if (!modules) return false;
    return [
      modules.listening,
      modules.reading,
      modules.writing,
      modules.drawing,
      modules.roleplay,
      modules.experiment,
      modules.game,
      modules.quiz,
    ].some((entry) => entry && Object.keys(entry).length > 0);
  }

  private buildVideoDataFromLesson(payload: LessonVideoPayload): TeachingVideoData {
    const domain = this.inferDomain(payload.topic, payload);
    const theme = DOMAIN_THEMES[domain] || DOMAIN_THEMES.language;

    const watchSlides = this.buildWatchSlides(payload, domain);
    const mergedSlides = this.mergeListeningIntoWatchSlides(
      watchSlides,
      payload.modules?.listening,
    );
    const supportSlides = this.buildSupplementSlides(payload.modules || {}, mergedSlides.length);

    // Dynamic allocation: watch content 60%, supplement 40%
    const MAX_SLIDES = 16;
    const watchBudget = Math.max(3, Math.floor(MAX_SLIDES * 0.6));
    const supportBudget = MAX_SLIDES - watchBudget;

    const selectedSupport = supportSlides.slice(0, supportBudget);
    // Return unused support quota to watch slides
    const unused = supportBudget - selectedSupport.length;
    const selectedWatch = mergedSlides.slice(0, watchBudget + unused);

    const slides = [...selectedWatch, ...selectedSupport];

    return {
      title: this.toText(
        payload.videoLesson?.title,
        this.toText(payload.title, `认识${payload.topic}`),
      ),
      subtitle: this.toText(
        payload.summary,
        payload.ageGroup ? `${payload.ageGroup}岁启蒙课程` : `${slides.length || 1}个知识点动画课`,
      ),
      introBg: theme.introBg,
      outroBg: theme.outroBg,
      slides: slides.length > 0 ? slides : [this.buildFallbackSlide(payload.topic, domain)],
    };
  }

  private buildWatchSlides(payload: LessonVideoPayload, domain: string): TeachingSlide[] {
    const sceneDoc =
      Array.isArray(payload.watchScene?.scenes) && payload.watchScene.scenes.length > 0
        ? payload.watchScene
        : deriveWatchSceneDocument(
            {
              visualStory: payload.visualStory || {},
              videoLesson: payload.videoLesson || {},
            },
            payload.topic,
            domain,
          );

    const scenes = (Array.isArray(sceneDoc?.scenes) ? sceneDoc.scenes : []).slice(0, 16);
    // 旧 pack 兜底曾给整课写同一套模板参数；此时按每页内容重新派生
    const firstVisual = scenes[0]?.visual;
    const uniform =
      scenes.length > 1 &&
      !!firstVisual?.templateId &&
      firstVisual.templateId !== WHITEBOARD_TEMPLATE_ID &&
      firstVisual.templateId !== MATH_WHITEBOARD_TEMPLATE_ID &&
      firstVisual.templateId !== SCIENCE_WHITEBOARD_TEMPLATE_ID &&
      scenes.every(
        (s) =>
          s?.visual?.templateId === firstVisual.templateId &&
          JSON.stringify(s?.visual?.templateParams || {}) ===
            JSON.stringify(firstVisual.templateParams || {}),
      );
    const effective = uniform
      ? scenes.map((s) => ({
          ...s,
          visual: buildWatchTemplateHint(
            [
              this.toText(s?.title || s?.scene || s?.shot),
              this.toText(s?.imagePrompt || s?.visualPrompt),
              this.toText(s?.narration),
              this.toText(s?.onScreenText || s?.caption),
            ].join(' '),
            s,
            domain,
          ),
        }))
      : scenes;

    return effective.map((scene: Record<string, any>, index: number) =>
      this.buildSlideFromScene(scene, index, domain),
    );
  }

  private mergeListeningIntoWatchSlides(
    watchSlides: TeachingSlide[],
    listening: Record<string, any> | undefined,
  ): TeachingSlide[] {
    if (!listening || Object.keys(listening).length === 0) return watchSlides;
    if (watchSlides.length === 0) return watchSlides;

    const script = Array.isArray(listening.audioScript) ? listening.audioScript : [];
    if (script.length === 0) return watchSlides;

    return watchSlides.map((slide, index) => {
      const segment = script[index % script.length];
      const segmentNarration = this.toText(segment?.narration);
      if (!segmentNarration) return slide;

      // Join at sentence boundary instead of raw space concatenation
      const mergedNarration = slide.narration
        ? `${slide.narration.replace(/[。！？，]$/, '')}。${segmentNarration}`
        : segmentNarration;

      return {
        ...slide,
        narration: this.truncateAtSentenceEnd(mergedNarration, 300),
      };
    });
  }

  private buildSupplementSlides(modules: LessonModules, startIndex: number): TeachingSlide[] {
    const slides: TeachingSlide[] = [];

    // Listening content is merged into watch slides, skip separate listening slide
    const readingSlide = this.buildReadingSlide(modules.reading, startIndex + slides.length);
    if (readingSlide) slides.push(readingSlide);

    const writingSlide = this.buildWritingSlide(modules.writing, startIndex + slides.length);
    if (writingSlide) slides.push(writingSlide);

    const drawingSlide = this.buildDrawingSlide(modules.drawing, startIndex + slides.length);
    if (drawingSlide) slides.push(drawingSlide);

    const roleplaySlide = this.buildRoleplaySlide(modules.roleplay, startIndex + slides.length);
    if (roleplaySlide) slides.push(roleplaySlide);

    const experimentSlide = this.buildExperimentSlide(
      modules.experiment,
      startIndex + slides.length,
    );
    if (experimentSlide) slides.push(experimentSlide);

    const practiceSlide = this.buildPracticeSlide(modules.game, startIndex + slides.length);
    if (practiceSlide) slides.push(practiceSlide);

    const assessSlide = this.buildAssessSlide(modules.quiz, startIndex + slides.length);
    if (assessSlide) slides.push(assessSlide);

    return slides;
  }

  private buildListeningSlide(
    listening: Record<string, any> | undefined,
    _index: number,
  ): TeachingSlide | null {
    if (!listening || Object.keys(listening).length === 0) return null;
    const script = Array.isArray(listening.audioScript) ? listening.audioScript : [];
    const questions = Array.isArray(listening.questions) ? listening.questions : [];
    const items = this.createItems(
      [
        ...script.map((entry: any) => this.toText(entry?.segment || entry?.narration)),
        ...questions.map((entry: any) => this.toText(entry)),
      ]
        .filter(Boolean)
        .slice(0, 8),
      ['🎧', '🎵', '🗣️', '👂'],
    );

    return {
      title: this.toText(listening.goal, '听一听').slice(0, 24),
      emoji: '🎧',
      subtitle: this.toText(script[0]?.narration, '听老师讲一讲').slice(0, 60) || undefined,
      bgColor: '#FFF8F0',
      accentColor: '#E67E22',
      layout: items.length >= 3 ? 'grid' : items.length > 0 ? 'list' : 'hero',
      items: items.length > 0 ? items : undefined,
      narration: this.truncateAtSentenceEnd(
        this.toText(script[0]?.narration, '先竖起小耳朵，跟着老师认真听一听。'),
        300,
      ),
    };
  }

  private buildReadingSlide(
    reading: Record<string, any> | undefined,
    _index: number,
  ): TeachingSlide | null {
    if (!reading || Object.keys(reading).length === 0) return null;
    const keywords = Array.isArray(reading.keywords) ? reading.keywords : [];
    const questions = Array.isArray(reading.questions) ? reading.questions : [];
    const items = this.createItems(
      [
        ...keywords.map((entry: any) => this.toText(entry)),
        ...questions.map((entry: any) => this.toText(entry)),
      ]
        .filter(Boolean)
        .slice(0, 8),
      ['📚', '🔤', '📝', '💡'],
    );

    // Build narration from actual content, not a generic template
    const keywordsIntro =
      keywords.length > 0
        ? `重点词语有：${keywords
            .slice(0, 8)
            .map((k: any) => this.toText(k))
            .join('、')}。`
        : '';
    const narration = this.toText(
      reading.text,
      keywordsIntro || '我们一起读一读，把重点内容记下来。',
    );

    return {
      title: this.toText(reading.goal, '读一读').slice(0, 24),
      emoji: '📚',
      subtitle: this.toText(reading.text, '一起读一读重点内容').slice(0, 60) || undefined,
      bgColor: '#F8F0FF',
      accentColor: '#9B59B6',
      layout: items.length >= 3 ? 'grid' : items.length > 0 ? 'list' : 'hero',
      items: items.length > 0 ? items : undefined,
      narration: this.truncateAtSentenceEnd(narration, 300),
    };
  }

  private buildWritingSlide(
    writing: Record<string, any> | undefined,
    _index: number,
  ): TeachingSlide | null {
    if (!writing || Object.keys(writing).length === 0) return null;
    const tracingItems = Array.isArray(writing.tracingItems) ? writing.tracingItems : [];
    const practiceTasks = Array.isArray(writing.practiceTasks) ? writing.practiceTasks : [];
    const firstTarget = this.toText(tracingItems[0]);
    const items = this.createItems(
      [
        ...tracingItems.map((entry: any) => this.toText(entry)),
        ...practiceTasks.map((entry: any) => this.toText(entry)),
      ]
        .filter(Boolean)
        .slice(0, 8),
      ['✍️', '📝', '📏', '⭐'],
    );

    return {
      title: this.toText(writing.goal, firstTarget ? `写一写 ${firstTarget}` : '写一写').slice(
        0,
        24,
      ),
      emoji: '✍️',
      subtitle: firstTarget ? `描红练习：${firstTarget}`.slice(0, 60) : '跟着提示动笔练习',
      bgColor: '#EBF5FF',
      accentColor: '#4D96FF',
      layout: items.length >= 3 ? 'grid' : items.length > 0 ? 'list' : 'hero',
      items: items.length > 0 ? items : undefined,
      narration: this.truncateAtSentenceEnd(
        this.toText(
          practiceTasks[0],
          firstTarget ? `我们来描一描${firstTarget}。` : '拿起笔，跟着老师一起写一写。',
        ),
        300,
      ),
    };
  }

  private buildDrawingSlide(
    drawing: Record<string, any> | undefined,
    _index: number,
  ): TeachingSlide | null {
    if (!drawing || Object.keys(drawing).length === 0) return null;
    const checklist = Array.isArray(drawing.checklist) ? drawing.checklist : [];
    const items = this.createItems(
      [this.toText(drawing.reference), ...checklist.map((entry: any) => this.toText(entry))]
        .filter(Boolean)
        .slice(0, 8),
      ['🎨', '🖌️', '🌈', '⭐'],
    );

    return {
      title: this.toText(drawing.title, '画一画').slice(0, 24),
      emoji: '🎨',
      subtitle: this.toText(drawing.prompt, '画出你自己的想法').slice(0, 60),
      bgColor: '#FFF0F6',
      accentColor: '#FF6B9D',
      layout: items.length >= 3 ? 'grid' : items.length > 0 ? 'list' : 'hero',
      items: items.length > 0 ? items : undefined,
      narration: this.truncateAtSentenceEnd(
        this.toText(drawing.prompt, '拿起画笔，画出你自己的想法吧。'),
        300,
      ),
    };
  }

  private buildRoleplaySlide(
    roleplay: Record<string, any> | undefined,
    _index: number,
  ): TeachingSlide | null {
    if (!roleplay || Object.keys(roleplay).length === 0) return null;
    const turns = Array.isArray(roleplay.turns) ? roleplay.turns : [];
    const items = this.createItems(
      turns
        .slice(0, 6)
        .map((turn: any) => this.toText(turn?.text))
        .filter(Boolean),
      ['🎭', '💬', '🗣️', '⭐'],
    );

    return {
      title: this.toText(roleplay.title, '演一演').slice(0, 24),
      emoji: '🎭',
      subtitle: this.toText(roleplay.scenario, '和小伙伴一起演一演').slice(0, 60),
      bgColor: '#FFFBEB',
      accentColor: '#E67E22',
      layout: items.length >= 3 ? 'grid' : items.length > 0 ? 'list' : 'hero',
      items: items.length > 0 ? items : undefined,
      narration: this.truncateAtSentenceEnd(
        this.toText(
          roleplay.scenario,
          turns[0]?.text ? this.toText(turns[0].text) : '和小伙伴一起演一演小故事。',
        ),
        300,
      ),
    };
  }

  private buildExperimentSlide(
    experiment: Record<string, any> | undefined,
    _index: number,
  ): TeachingSlide | null {
    if (!experiment || Object.keys(experiment).length === 0) return null;
    const steps = Array.isArray(experiment.steps) ? experiment.steps : [];
    const materials = Array.isArray(experiment.materials) ? experiment.materials : [];
    const items = this.createItems(
      [
        ...materials.map((entry: any) => this.toText(entry)),
        ...steps.slice(0, 4).map((entry: any) => this.toText(entry?.instruction)),
      ]
        .filter(Boolean)
        .slice(0, 8),
      ['🔬', '🧪', '🔍', '💡'],
    );

    return {
      title: this.toText(experiment.title, '小实验').slice(0, 24),
      emoji: '🔬',
      subtitle: this.toText(experiment.question, '动手试一试，看看会发生什么').slice(0, 60),
      bgColor: '#E8F8FF',
      accentColor: '#00B4D8',
      layout: items.length >= 3 ? 'grid' : items.length > 0 ? 'list' : 'hero',
      items: items.length > 0 ? items : undefined,
      narration: this.truncateAtSentenceEnd(
        this.toText(
          experiment.question,
          steps[0]?.instruction
            ? this.toText(steps[0].instruction)
            : '我们一起做个小实验，看看会发生什么。',
        ),
        300,
      ),
    };
  }

  private buildPracticeSlide(
    game: Record<string, any> | undefined,
    _index: number,
  ): TeachingSlide | null {
    if (!game || Object.keys(game).length === 0) return null;
    const activityData = this.asRecord(game.activityData);
    const activityLabel = ACTIVITY_TYPE_LABELS[this.toText(game.activityType)] || '互动练习';
    const questionCount = Array.isArray(activityData.questions) ? activityData.questions.length : 0;
    const pairCount = Array.isArray(activityData.pairs) ? activityData.pairs.length : 0;
    const items = this.createItems(
      [
        activityLabel,
        questionCount > 0 ? `${questionCount}道题` : '',
        pairCount > 0 ? `${pairCount}组配对` : '',
        this.toText(activityData.title),
      ]
        .filter(Boolean)
        .slice(0, 8),
      ['🎮', '🧩', '🎯', '🏅'],
    );

    return {
      title: this.toText(activityData.title, '练一练').slice(0, 24),
      emoji: '🎮',
      subtitle: activityLabel,
      bgColor: '#FFF0F6',
      accentColor: '#FF6B9D',
      layout: items.length >= 3 ? 'grid' : items.length > 0 ? 'list' : 'hero',
      items: items.length > 0 ? items : undefined,
      narration: this.truncateAtSentenceEnd(
        `现在开始互动练习，一起挑战${this.toText(activityData.title, '小游戏')}。`,
        300,
      ),
    };
  }

  private buildAssessSlide(
    quiz: Record<string, any> | undefined,
    _index: number,
  ): TeachingSlide | null {
    if (!quiz || Object.keys(quiz).length === 0) return null;
    const questions = Array.isArray(quiz.questions) ? quiz.questions : [];
    const items = this.createItems(
      questions
        .map((entry: any) => this.toText(entry?.question))
        .filter(Boolean)
        .slice(0, 8),
      ['✅', '🧠', '📌', '🏁'],
    );

    return {
      title: this.toText(quiz.title, '评一评').slice(0, 24),
      emoji: '✅',
      subtitle: questions.length > 0 ? `共${questions.length}道题` : '小测验时间',
      bgColor: '#F0FFF4',
      accentColor: '#6BCB77',
      layout: items.length >= 3 ? 'grid' : items.length > 0 ? 'list' : 'hero',
      items: items.length > 0 ? items : undefined,
      narration: this.truncateAtSentenceEnd(
        questions.length > 0
          ? `最后我们来做${questions.length}道题，看看今天学会了什么。`
          : '最后来做一个小测验。',
        300,
      ),
    };
  }

  private extractSceneAnimationTemplate(
    scene: Record<string, any>,
  ): { id: string; params: Record<string, any> } | undefined {
    const authored = scene?.animationTemplate;
    const id = this.toText(
      scene?.visual?.templateId,
      this.toText(
        scene?.templateId,
        typeof authored === 'string' ? authored : this.toText(authored?.id),
      ),
    );
    if (!id) return undefined;
    const params = [
      scene?.visual?.templateParams,
      authored?.params,
      scene?.animationParams,
      scene?.templateParams,
    ].find((value) => value && typeof value === 'object' && !Array.isArray(value));
    return { id, params: this.asRecord(params) };
  }

  /**
   * TopicVideo 路径的原生模板仲裁（与动态引擎共用 native-template-arbiter）：
   * story-scene 参数为空时用本幕的角色/物品补齐，补不了就不用这个模板（回到标准页），
   * 而不是画"小男孩 + 树 + 房子"；action.* 缺旁白角色时补主角条。
   */
  private arbitrateTopicTemplate(
    template: { id: string; params: Record<string, any> } | undefined,
    scene: Record<string, any>,
  ): { id: string; params: Record<string, any> } | undefined {
    if (!template) return undefined;
    const labelsOf = (value: unknown) =>
      Array.isArray(value)
        ? value.map((entry: any) => this.toText(entry?.label ?? entry?.name ?? entry)).filter(Boolean)
        : [];
    // 主角只取本幕旁白里点名的动物：visual.characters 常混着"妈妈/老师"这类泛称，
    // 分镜作者已经在 params 里选定的角色不该被它们追加
    const narration = this.toText(scene?.narration);
    const cast = collectSceneCast([
      findAnimalMentions(`${narration} ${this.toText(scene?.onScreenText)}`),
    ]);
    // 知识模板的内容核对必须拿到旁白全文和引用片段，否则"模板画的和旁白讲的
    // 不是一回事"只会在动态引擎被抓到，TopicVideo 照样画错。TopicVideo 这条链路
    // 不构建场景契约（v1），声明的语义固定为空集（方案 §八）。
    const templateReason =
      this.toText(
        scene?.animationTemplate?.templateReason ||
          scene?.templateReason ||
          scene?.visual?.templateReason,
      ) || undefined;
    const result = arbitrateNativeTemplate({
      template: template.id,
      templateParams: template.params,
      cast,
      propLabels: [...labelsOf(scene?.visual?.items), ...labelsOf(scene?.props)],
      title: this.toText(scene?.title || scene?.scene),
      sceneNarration: narration,
      ...(templateReason ? { templateReason } : {}),
      declaredSemantics: {},
    });
    if (result.decision === 'yield') {
      this.logger.log(
        `[arbitrateTopicTemplate] "${this.toText(scene?.title || scene?.scene)}" drops ${template.id}: ${result.reason}`,
      );
      return undefined;
    }
    return { id: result.template, params: result.templateParams || {} };
  }

  private resolveSceneAnimationTemplate(
    scene: Record<string, any>,
    domain: string,
  ): { id: string; params: Record<string, any> } | undefined {
    const template = this.extractSceneAnimationTemplate(scene);
    if (!template) return undefined;
    const normalized =
      template.id === 'dynamic.story-scene'
        ? { ...template, id: 'language.story-scene' }
        : template;
    if (
      domain !== 'art' ||
      !['language.story-scene', 'art.drawing-steps'].includes(normalized.id)
    ) {
      return normalized;
    }

    const headline = [
      this.toText(scene?.title || scene?.scene || scene?.shot),
      this.toText(scene?.onScreenText || scene?.caption),
    ].join(' ');
    const source = [headline, this.toText(scene?.narration)].join(' ');
    const resolveFocus = (text: string) =>
      /花心|圆心/.test(text)
        ? 'center'
        : /花瓣/.test(text)
          ? 'petals'
          : /花茎|花杆|画茎/.test(text)
            ? 'stem'
            : /叶子|叶片|画叶/.test(text)
              ? 'leaves'
              : undefined;
    const narration = this.toText(scene?.narration);
    const focus =
      resolveFocus(headline) ||
      (/(画|涂|描|点|添)/.test(headline) && !/(涂颜色|上色|颜色)/.test(headline)
        ? resolveFocus(narration)
        : undefined);
    if (!focus || !/花|花朵/.test(source) || !/(画|涂|描|点|添)/.test(headline)) {
      return normalized;
    }

    const drawingParams = buildArtWhiteboardParams(source);
    const subjectByKind: Record<string, string> = {
      flower: '一朵花',
      rainbow: '一道彩虹',
      house: '一座房子',
      tree: '一棵大树',
      fish: '一条小鱼',
      cat: '一只小猫',
      sun: '一个太阳',
      butterfly: '一只蝴蝶',
      generic: '一个小作品',
    };
    return {
      id: ART_WHITEBOARD_TEMPLATE_ID,
      params: {
        ...drawingParams,
        subject: subjectByKind[drawingParams.drawingKind] || drawingParams.subject,
        focus,
        showGrowth: focus === 'leaves' && /长大|新叶|生长|长高/.test(narration),
        showSeed: focus === 'center' && /种子/.test(narration),
      },
    };
  }

  private buildSlideFromScene(
    scene: Record<string, any>,
    index: number,
    domain: string,
  ): TeachingSlide {
    const domainTheme = DOMAIN_THEMES[domain] || DOMAIN_THEMES.language;
    const theme = this.resolveSceneTheme(scene, index);
    const headline = this.toText(
      scene?.onScreenText,
      this.toText(scene?.title, `知识点${index + 1}`),
    );
    const subtitle =
      theme.subtitle ||
      (this.toText(scene?.title, '') === headline
        ? this.toText(scene?.visual?.caption)
        : this.toText(scene?.title, this.toText(scene?.visual?.caption)));

    const template = this.resolveSceneAnimationTemplate(scene, domain);
    const animationTemplate = this.arbitrateTopicTemplate(template, scene);

    // Build visual scene descriptor from scene data
    const bgType = this.toText(scene?.visual?.background?.type);
    const validBgTypes = ['day', 'night', 'indoor', 'spring', 'summer', 'autumn', 'winter'];
    const labels = (entries: unknown) => Array.isArray(entries)
      ? entries.map((entry) => this.toText(entry)).filter(Boolean) : [];
    const sceneCharacters = labels(scene?.visual?.characters).slice(0, 8);
    const sceneVisualItems = labels(scene?.visual?.items).slice(0, 12);
    const named = [...sceneVisualItems, ...sceneCharacters];
    // 故事模板让位时也要保留仅在模板参数、道具或旁白中声明的主体。
    if (!animationTemplate && template?.id === 'language.story-scene') {
      named.push(...labels(template.params.items), ...labels(scene.props || scene.visual?.props));
      if (!sceneCharacters.length) named.push(...labels(template.params.characters));
      for (const actor of findAnimalMentions(`${this.toText(scene.narration)} ${headline}`)) {
        if (!named.includes(actor.id)) named.push(actor.label);
      }
    }
    const subjects = named.map((label) => ({ label }));
    const mergedItems = animationTemplate
      ? this.mergeItems(theme.items || [], subjects)
      : this.mergeItems(subjects, theme.items || []);
    const visual = {
      bgType: validBgTypes.includes(bgType) ? bgType : undefined,
      caption: this.toText(scene?.onScreenText || scene?.visual?.caption) || undefined,
      characters: sceneCharacters.length > 0 ? sceneCharacters : undefined,
      items: sceneVisualItems.length > 0 ? sceneVisualItems : undefined,
      mood: this.inferMood(this.toText(scene?.narration)),
    };

    // Determine slide transition style based on position
    const transitionIn = index === 0 ? 'fade' : index % 3 === 0 ? 'slide-left' : 'fade';

    return {
      title: headline.slice(0, 24),
      environment: sceneEnvironmentInput(scene),
      subjectStyleId: this.toText(scene.styleId || scene.visual?.styleId) || undefined,
      emoji: theme.emoji || EMOJI_PALETTE[index % EMOJI_PALETTE.length],
      subtitle: subtitle.slice(0, 60) || undefined,
      bgColor:
        theme.bgColor ||
        this.toText(
          scene?.visual?.background?.themeColor,
          domainTheme.bgPalette[index % domainTheme.bgPalette.length],
        ),
      accentColor:
        theme.accentColor ||
        this.toText(
          scene?.visual?.background?.accentColor,
          domainTheme.accentPalette[index % domainTheme.accentPalette.length],
        ),
      layout:
        theme.layout ||
        (mergedItems.length >= 3 ? 'grid' : mergedItems.length >= 1 ? 'list' : 'hero'),
      items: mergedItems.length > 0 ? mergedItems : undefined,
      narration: this.truncateAtSentenceEnd(
        this.toText(scene?.narration, '请和老师一起学习。'),
        300,
      ),
      durationSec: Math.max(3, Math.min(120, Number(scene?.durationSec) || 12)),
      ...(animationTemplate ? { animationTemplate } : {}),
      ...(normalizeVoiceRole(scene?.voiceRole)
        ? { voiceRole: normalizeVoiceRole(scene?.voiceRole) }
        : {}),
      visual,
      transitionIn,
    };
  }

  private resolveSceneTheme(scene: Record<string, any>, index: number): SlideTheme {
    const template = this.extractSceneAnimationTemplate(scene);
    const templateId = template?.id;
    const templateParams = template?.params || {};

    if (templateId === 'science.seasons-cycle') {
      const focusSeason = this.toSeasonIndex(templateParams.focusSeason);
      const seasonNames = Array.isArray(templateParams.seasonNames)
        ? templateParams.seasonNames
        : ['春', '夏', '秋', '冬'];
      return {
        emoji: SEASON_EMOJI[focusSeason],
        layout: 'grid',
        bgColor: SEASON_BG[focusSeason],
        accentColor: SEASON_ACCENT[focusSeason],
        subtitle: '四季轮转',
        items: seasonNames.slice(0, 4).map((name: any, itemIndex: number) => ({
          emoji: SEASON_EMOJI[itemIndex % SEASON_EMOJI.length],
          label: this.toText(name).slice(0, 8),
        })),
      };
    }

    if (templateId === 'science.day-night-cycle') {
      return {
        emoji: '🌞',
        layout: 'list',
        bgColor: '#E8F4FF',
        accentColor: '#4D96FF',
        subtitle: '白天和黑夜',
        items: this.createItems(['太阳升起', '月亮出现', '昼夜变化'], ['☀️', '🌙', '⭐']),
      };
    }

    if (templateId === 'science.water-cycle') {
      return {
        emoji: '💧',
        layout: 'list',
        bgColor: '#E8F8FF',
        accentColor: '#00B4D8',
        subtitle: '水循环过程',
        items: this.createItems(['蒸发', '成云', '下雨'], ['💨', '☁️', '🌧️']),
      };
    }

    if (templateId === 'science.plant-growth') {
      return {
        emoji: '🌱',
        layout: 'list',
        bgColor: '#F0FFF4',
        accentColor: '#6BCB77',
        subtitle: '植物慢慢长大',
        items: this.createItems(['种子', '发芽', '开花'], ['🌰', '🌱', '🌸']),
      };
    }

    if (templateId === 'language.character-stroke') {
      const character = this.toText(templateParams.character);
      return {
        emoji: '✍️',
        layout: 'hero',
        bgColor: '#FFF8F0',
        accentColor: '#E67E22',
        subtitle: character ? `认识“${character}”` : '跟着老师学笔顺',
        items: character
          ? this.createItems([character, '笔顺'], ['🀄', '✏️'])
          : this.createItems(['笔顺'], ['✏️']),
      };
    }

    if (templateId === 'language.word-reveal') {
      const words = Array.isArray(templateParams.words) ? templateParams.words : [];
      return {
        emoji: '🔤',
        layout: 'list',
        bgColor: '#F8F0FF',
        accentColor: '#9B59B6',
        subtitle: '词语逐个出现',
        items: this.createItems(
          words
            .map((entry: any) => this.toText(entry))
            .filter(Boolean)
            .slice(0, 8),
          ['🔤', '🪄', '📖', '✨'],
        ),
      };
    }

    if (templateId === 'language.story-scene') {
      return {
        emoji: '📖',
        layout: 'hero',
        bgColor: '#FFF5F5',
        accentColor: '#FF6B6B',
        subtitle: this.toText(scene?.visual?.caption, '故事时间'),
      };
    }

    // Math templates
    if (templateId === 'math.counting-objects') {
      const count = Number(templateParams.targetCount) || 5;
      return {
        emoji: '🔢',
        layout: 'grid',
        bgColor: '#EBF5FF',
        accentColor: '#4D96FF',
        subtitle: `数一数，一共${count}个`,
        items: this.createItems(
          Array.from({ length: Math.min(count, 5) }, (_, i) => String(i + 1)),
          ['⭐', '🍎', '🎈', '🌟', '💎'],
        ),
      };
    }

    if (templateId === 'math.shape-builder') {
      const shapes = Array.isArray(templateParams.shapes)
        ? templateParams.shapes
        : ['circle', 'square', 'triangle'];
      const shapeEmoji: Record<string, string> = {
        circle: '⭕',
        square: '⬛',
        triangle: '🔺',
        rectangle: '▬',
        star: '⭐',
      };
      return {
        emoji: '📐',
        layout: 'grid',
        bgColor: '#F0F0FF',
        accentColor: '#667EEA',
        subtitle: '认识图形',
        items: shapes.slice(0, 4).map((s: string) => ({
          emoji: shapeEmoji[s] || '🔷',
          label: this.toText(s).slice(0, 8),
        })),
      };
    }

    if (templateId === 'math.number-line') {
      const start = Number(templateParams.startNum) || 1;
      const end = Number(templateParams.endNum) || 10;
      return {
        emoji: '📏',
        layout: 'list',
        bgColor: '#E8F8FF',
        accentColor: '#00B4D8',
        subtitle: `${start} 到 ${end} 的数轴`,
        items: this.createItems([`${start}`, '...', `${end}`], ['1️⃣', '➡️', '🔟']),
      };
    }

    if (templateId === 'math.abacus') {
      return {
        emoji: '🧮',
        layout: 'hero',
        bgColor: '#FFFBEB',
        accentColor: '#F59E0B',
        subtitle: '算盘计数',
        items: this.createItems(['拨珠子', '数一数'], ['🟤', '🔢']),
      };
    }

    // Art templates
    if (templateId === ART_EXPLANATION_TEMPLATE_ID) {
      const steps = Array.isArray(templateParams.steps)
        ? templateParams.steps
            .map((step: unknown) => this.toText(step))
            .filter(Boolean)
            .slice(0, 4)
        : [];
      return {
        emoji: '🎨',
        layout: 'list',
        bgColor: this.toText(scene?.visual?.background?.themeColor, '#FFF8F0'),
        accentColor: this.toText(scene?.visual?.background?.accentColor, '#E67E22'),
        subtitle: '先看一看，再动手画',
        items: this.createItems(
          steps.length > 0 ? steps : ['观察形状', '准备画纸', '选择颜色', '开始创作'],
          ['👀', '📄', '🖍️', '✨'],
        ),
      };
    }

    if (templateId === 'art.color-mixing') {
      return {
        emoji: '🎨',
        layout: 'grid',
        bgColor: '#FFF0F6',
        accentColor: '#FF6B9D',
        subtitle: '颜色混合实验',
        items: this.createItems(['红色', '蓝色', '黄色', '混合'], ['🔴', '🔵', '🟡', '🎨']),
      };
    }

    if (templateId === 'art.drawing-steps') {
      return {
        emoji: '🖌️',
        layout: 'list',
        bgColor: '#FFF8F0',
        accentColor: '#E67E22',
        subtitle: '跟着画一画',
        items: this.createItems(['第一步', '第二步', '完成'], ['✏️', '🖊️', '🌟']),
      };
    }

    if (
      templateId === MATH_WHITEBOARD_TEMPLATE_ID ||
      templateId === SCIENCE_WHITEBOARD_TEMPLATE_ID
    ) {
      const steps = Array.isArray(templateParams.steps)
        ? templateParams.steps
            .map((step: unknown) => this.toText(step))
            .filter(Boolean)
            .slice(0, 4)
        : [];
      return {
        emoji: templateId === MATH_WHITEBOARD_TEMPLATE_ID ? '🔢' : '🔬',
        layout: 'list',
        bgColor: this.toText(templateParams.paper, '#F7F1E3'),
        accentColor: templateId === MATH_WHITEBOARD_TEMPLATE_ID ? '#4D96FF' : '#6BCB77',
        subtitle: templateId === MATH_WHITEBOARD_TEMPLATE_ID ? '白板讲数学' : '白板做实验',
        items: this.createItems(steps.length > 0 ? steps : ['观察', '试一试', '说一说', '找发现'], [
          '👀',
          '✏️',
          '💬',
          '🌟',
        ]),
      };
    }

    if (templateId === ART_WHITEBOARD_TEMPLATE_ID) {
      const steps = Array.isArray(templateParams.steps)
        ? templateParams.steps
            .map((step: unknown) => this.toText(step))
            .filter(Boolean)
            .slice(0, 4)
        : [];
      return {
        emoji: '🖍️',
        layout: 'list',
        bgColor: this.toText(templateParams.paper, '#F7F1E3'),
        accentColor: '#E67E22',
        subtitle: '白板示范',
        items: this.createItems(steps.length > 0 ? steps : ['画轮廓', '添细节', '涂颜色', '完成'], [
          '✏️',
          '🖊️',
          '🖍️',
          '🌟',
        ]),
      };
    }

    // Social templates
    if (templateId === 'social.emotion-faces') {
      const emotions = Array.isArray(templateParams.emotions)
        ? templateParams.emotions
        : ['happy', 'sad', 'angry', 'surprised'];
      const emotionEmoji: Record<string, string> = {
        happy: '😊',
        sad: '😢',
        angry: '😠',
        surprised: '😲',
        scared: '😨',
        shy: '😳',
        proud: '😎',
        calm: '😌',
      };
      return {
        emoji: '😊',
        layout: 'grid',
        bgColor: '#FFFBEB',
        accentColor: '#FFD93D',
        subtitle: '认识表情',
        items: emotions.slice(0, 4).map((e: string) => ({
          emoji: emotionEmoji[e] || '😀',
          label: this.toText(e).slice(0, 8),
        })),
      };
    }

    if (templateId === 'social.daily-routine') {
      const activities = Array.isArray(templateParams.activities) ? templateParams.activities : [];
      return {
        emoji: '⏰',
        layout: activities.length >= 3 ? 'grid' : 'list',
        bgColor: '#F0FFF4',
        accentColor: '#6BCB77',
        subtitle: '日常好习惯',
        items:
          activities.length > 0
            ? activities.slice(0, 4).map((a: string, i: number) => ({
                emoji: ['🌅', '🍽️', '📚', '🌙'][i % 4],
                label: this.toText(a).slice(0, 8),
              }))
            : this.createItems(['起床', '学习', '玩耍', '睡觉'], ['🌅', '📚', '🎮', '🌙']),
      };
    }

    const backgroundType = this.toText(scene?.visual?.background?.type);
    if (backgroundType === 'night') {
      return { emoji: '🌙', bgColor: '#E8F0FF', accentColor: '#667EEA' };
    }
    if (backgroundType === 'seasonal') {
      return { emoji: '🍃', bgColor: '#F0FFF4', accentColor: '#6BCB77' };
    }
    if (backgroundType === 'indoor') {
      return { emoji: '🏫', bgColor: '#FFF8F0', accentColor: '#E67E22' };
    }
    if (backgroundType === 'abstract') {
      return { emoji: '✨', bgColor: '#F8F0FF', accentColor: '#9B59B6' };
    }

    return {
      emoji: EMOJI_PALETTE[index % EMOJI_PALETTE.length],
    };
  }

  /** 仲裁和整课裁剪后才解析通用页，避免为原生模板和被裁掉的幕消耗预算。 */
  /**
   * 素材解析。连续镜头幕（无模板 / story-scene / action.show 且有底图）
   * 额外解析独立主体层：主体不烤在底图里，渲染层按通用运动原语真动
   * （飞行/游动/爬行/跳跃/形态变化/喷发，见 video-remotion subject-motion）。
   * 主体候选 = visual.characters（滤掉老师/小朋友等通用人物）→ 无 emoji
   * 的 items 标签，最多 2 个（形态变化需要两阶段）；占位图
   * （provider=svgFallback）绝不进主体层——宁可无主体退回底图+镜头，
   * 不拿错图/占位冒充。非连续幕保持原行为不变。
   */
  /** 连续幕缺地点声明时的通用场景名（见 resolveSlideSubjects 注释）。 */
  private continuousBackgroundName(slide: TeachingSlide, topic: string): string {
    const text = [
      topic, slide.title, slide.subtitle || '', slide.narration,
      ...(slide.visual?.characters || []),
      ...(slide.items || []).map((item) => item.label),
    ].join(' ');
    const place = inferScenePlaceName(text);
    if (place) return place;
    if (/(鲨鱼|鲸|海豚|章鱼|水母|海星|贝壳|螃蟹|海龟|珊瑚|鱼|虾|蛙|蝌蚪)/.test(text)) return '海底';
    if (/(鸟|蝴蝶|蜜蜂|蜻蜓|飞机|风筝|云朵|彩虹)/.test(text)) return '天空';
    if (/(火山|熔岩)/.test(text)) return '火山';
    if (/(猫|狗|兔|熊|狮|虎|象|猴|狐|狼|鹿|羊|牛|马|猪|鸡|鸭|鹅|蜗牛|蚂蚁|花|树|草)/.test(text)) return '草原';
    return `${topic || slide.title}场景`;
  }

  private async resolveSlideSubjects(
    data: TeachingVideoData,
    payload: LessonVideoPayload,
    opts: { synthesizeEnvironment?: boolean } = {},
  ) {
    const budget = new LessonAssetBudget();
    const genericPeople = /^(老师|小朋友|孩子|小朋友们|妈妈|爸爸|爷爷|奶奶|narrator|teacher|child|children)$/i;
    await Promise.all(data.slides.map(async (slide: TeachingSlide) => {
      if (slide.renderSource === 'blender-3d') return;
      const options = {
        budget, styleId: slide.subjectStyleId, allowExternalAssets: payload.assetPolicy !== 'local',
        // 连续场景要生成底图+抠图主体，不拿矢量图标冒充（图标圆圈投诉根源）
        preferGenerated: true,
      };
      // 装配层塞进来的占位角色（素材缺失 kid）绝不进画面：连续层会把它当主体贴。
      if (slide.characterAssets) {
        for (const [name, src] of Object.entries(slide.characterAssets)) {
          if (genericPeople.test(name) || /^(kid|child|children)$/i.test(name)
            || String(src).includes('%E7%B4%A0%E6%9D%90%E7%BC%BA%E5%A4%B1')
            || String(src).includes('素材缺失')) {
            delete slide.characterAssets[name];
          }
        }
        if (Object.keys(slide.characterAssets).length === 0) slide.characterAssets = undefined;
      }
      for (const item of slide.items || []) {
        if (item.assetSrc && (String(item.assetSrc).includes('%E7%B4%A0%E6%9D%90%E7%BC%BA%E5%A4%B1')
          || String(item.assetSrc).includes('素材缺失'))) {
          item.assetSrc = undefined;
        }
      }
      const templateId = slide.animationTemplate?.id;
      const continuousEligible = !templateId
        || templateId === 'language.story-scene'
        || templateId === 'action.show';
      // 连续模式以底图为门槛：分镜没声明地点、幕文本也读不出地点时
      // （如鲨鱼幕只讲软骨），旧逻辑不发背景请求→无底图→整幕回退
      // 图标幻灯片，主体真动永远不生效。给合格幕补一个通用场景声明：
      // 先按主题+幕文本读地点，再按主体栖息地，最后用主题场景兜底；
      // 同课同名走生成缓存/预算去重，不逐幕烧预算。abstract 显式无地点不补。
      if (
        continuousEligible
        && (slide.environment || opts.synthesizeEnvironment)
        && !slide.environment?.background
        && slide.environment?.backgroundType !== 'abstract'
        && resolveVideoRenderMode() === 'continuous'
      ) {
        slide.environment = {
          ...(slide.environment || { overlays: [] }),
          background: this.continuousBackgroundName(slide, payload.topic),
        };
      }
      if (slide.environment) {
        const environment = await this.visualAssets.resolveSceneEnvironment(slide.environment, payload.topic, undefined, options);
        // 占位底图不进连续层：宁可回退旧场景，也不全屏放「素材缺失」。
        if (environment.background && environment.background.provider !== 'svgFallback') {
          slide.backgroundAssetSrc = environment.background.staticPath;
        } else if (environment.background) {
          this.logger.warn(
            `[resolveSlideSubjects] background placeholder rejected for "${slide.title}", continuous layer falls back`,
          );
        }
        slide.overlayAssetSrc = environment.overlays.map((asset) => asset.staticPath);
      }
      if (continuousEligible && slide.backgroundAssetSrc) {
        const candidates: string[] = [];
        const pushCandidate = (label?: string) => {
          const name = this.toText(label).trim();
          if (!name || genericPeople.test(name) || candidates.includes(name)) return;
          candidates.push(name);
        };
        for (const name of slide.visual?.characters || []) pushCandidate(name);
        // 旁白点名的动物是主体事实（如鲨鱼幕 items 只有带 emoji 的
        // 「鲨鱼妈妈/鱼」时，旧候选为空，主体层恒空）。
        for (const actor of findAnimalMentions(
          `${payload.topic} ${slide.title} ${slide.narration}`,
        )) pushCandidate(actor.label);
        for (const item of slide.items || []) {
          if (!item.emoji && !item.assetSrc) pushCandidate(item.label);
        }
        for (const item of slide.items || []) {
          if (item.emoji && !item.assetSrc) pushCandidate(item.label);
        }
        const subjects = candidates.slice(0, 2);
        if (subjects.length > 0) {
          const resolved = await Promise.all(subjects.map(async (label) => {
            const asset = await this.visualAssets.resolveSlideSubject(label, payload.topic, options);
            return { label, asset };
          }));
          const characterAssets: Record<string, string> = { ...(slide.characterAssets || {}) };
          for (const { label, asset } of resolved) {
            if (asset.provider === 'svgFallback') {
              this.logger.warn(
                `[resolveSlideSubjects] subject "${label}" unresolved (placeholder rejected), continuous layer falls back to background+camera`,
              );
              continue;
            }
            characterAssets[label] = asset.staticPath;
          }
          if (Object.keys(characterAssets).length > 0) {
            slide.characterAssets = characterAssets;
          }
          return;
        }
      }
      if (slide.animationTemplate || !slide.items) return;
      await Promise.all(slide.items.map(async (item) => {
        if (item.emoji || item.assetSrc) return;
        const asset = await this.visualAssets.resolveSlideSubject(item.label, payload.topic, options);
        item.assetSrc = asset.staticPath;
      }));
    }));
  }

  private buildFallbackSlide(topic: string, domain?: string): TeachingSlide {
    const theme = DOMAIN_THEMES[domain || 'language'] || DOMAIN_THEMES.language;
    const domainEmoji: Record<string, string> = {
      language: '📖',
      math: '🔢',
      science: '🔬',
      art: '🎨',
      social: '🤝',
    };
    const domainLabel: Record<string, string> = {
      language: '语言启蒙',
      math: '数学启蒙',
      science: '科学探索',
      art: '艺术创造',
      social: '社交成长',
    };
    return {
      title: `认识${topic}`.slice(0, 24),
      emoji: domainEmoji[domain || 'language'] || '✨',
      subtitle: domainLabel[domain || 'language'] || '启蒙动画课',
      bgColor: theme.bgPalette[0],
      accentColor: theme.accentPalette[0],
      layout: 'hero',
      items: this.createItems(['一起观察', '一起学习'], ['👀', '📘']),
      narration: this.truncateAtSentenceEnd(`请跟着老师一起认识${topic}。`, 300),
      transitionIn: 'fade',
    };
  }

  /** Infer mood from narration text for visual scene descriptor */
  private inferMood(text: string): 'playful' | 'calm' | 'exciting' | 'mysterious' | 'warm' {
    if (/(开心|快乐|好玩|游戏|玩|笑|哈哈|太棒|加油|欢迎)/.test(text)) return 'playful';
    if (/(安静|轻轻|慢慢|温柔|仔细|认真|观察)/.test(text)) return 'calm';
    if (/(发现|探索|惊喜|哇|厉害|挑战|比赛|冒险)/.test(text)) return 'exciting';
    if (/(神奇|奇妙|秘密|魔法|变化|不可思议)/.test(text)) return 'mysterious';
    if (/(温暖|拥抱|爱|妈妈|爸爸|朋友|分享|帮助|谢谢|再见)/.test(text)) return 'warm';
    return 'playful';
  }

  private mergeItems(
    primary: TeachingSlideItem[],
    secondary: TeachingSlideItem[],
  ): TeachingSlideItem[] {
    const seen = new Set<string>();
    return [...primary, ...secondary]
      .filter((item) => {
        const key = this.toText(item?.label);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 8);
  }

  private createItems(labels: string[], emojiSource: readonly string[]): TeachingSlideItem[] {
    return labels
      .map((label, index) => ({
        emoji: emojiSource[index % emojiSource.length],
        label: this.toText(label).slice(0, 20),
      }))
      .filter((item) => item.label);
  }

  private toSeasonIndex(value: unknown): number {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric >= 0 && numeric <= 3) {
      return Math.trunc(numeric);
    }
    return 0;
  }

  private asRecord(value: unknown): Record<string, any> {
    return value && typeof value === 'object' ? (value as Record<string, any>) : {};
  }

  private toText(value: unknown, fallback = ''): string {
    return toText(value, fallback);
  }

  private toInt(value: unknown, fallback: number, min: number, max: number) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(parsed)));
  }

  /** Truncate at the last complete sentence within the limit */
  private truncateAtSentenceEnd(text: string, maxLen: number): string {
    if (text.length <= maxLen) return text;
    const sub = text.slice(0, maxLen);
    const lastPunc = Math.max(
      sub.lastIndexOf('。'),
      sub.lastIndexOf('！'),
      sub.lastIndexOf('？'),
      sub.lastIndexOf('，'),
    );
    return lastPunc > maxLen * 0.5 ? sub.slice(0, lastPunc + 1) : sub;
  }

  private async generateNarrationAudioFiles(data: TeachingVideoData): Promise<TeachingVideoData> {
    const publicDir = path.join(this.remotionDir, 'public');
    await fs.mkdir(publicDir, { recursive: true });

    // Sequential TTS calls with one retry — parallel calls exhaust the TLS
    // connection pool on slower networks, causing all slides to fail at once.
    const slideResults: TeachingSlide[] = [];
    for (const slide of data.slides) {
      if (!slide.narration || slide.narration.trim().length === 0) {
        slideResults.push(slide);
        continue;
      }

      let buffer: Buffer | null = null;
      let wordBoundaries: WordBoundary[] = [];
      const isWhiteboard =
        slide.animationTemplate?.id === WHITEBOARD_TEMPLATE_ID ||
        slide.animationTemplate?.id === ART_WHITEBOARD_TEMPLATE_ID ||
        slide.animationTemplate?.id === MATH_WHITEBOARD_TEMPLATE_ID ||
        slide.animationTemplate?.id === SCIENCE_WHITEBOARD_TEMPLATE_ID;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          // 所有场景都取词边界：字幕/动作节拍按真实发音对齐，而不是只有白板场景有
          const speech = await this.voiceService.textToSpeechWithTiming(
            slide.narration,
            resolveVoiceForRole(slide.voiceRole),
          );
          buffer = speech.buffer;
          wordBoundaries = speech.wordBoundaries || [];
          // Zero-byte responses are a persistent failure (TTS engine down or
          // misconfigured). Retrying won't help — fail fast and fall through
          // to the silent-placeholder path.
          if (Buffer.isBuffer(buffer) && buffer.length === 0) {
            this.logger.warn(
              `TTS returned 0 bytes for slide "${slide.title}" — skipping retry (persistent failure)`,
            );
            buffer = null;
            break;
          }
          break; // success
        } catch (err: any) {
          if (attempt === 0) {
            this.logger.warn(
              `TTS attempt 1 failed for slide "${slide.title}", retrying in 1 s: ${err?.message || 'unknown'}`,
            );
            await new Promise((r) => setTimeout(r, 1000));
          } else {
            this.logger.warn(
              `TTS generation failed for slide "${slide.title}" after 2 attempts: ${err?.message || 'unknown'}`,
            );
          }
        }
      }

      if (!buffer || (Buffer.isBuffer(buffer) && buffer.length === 0)) {
        // 静默出无声片是质量事故：默认直接失败交给重试；仅在显式允许时才估算时长出片。
        if (String(process.env.VIDEO_TTS_ALLOW_SILENT || '').toLowerCase() !== 'on') {
          throw new Error(
            `TTS failed for slide "${slide.title}" after retries; refusing to render a silent slide (set VIDEO_TTS_ALLOW_SILENT=on to allow)`,
          );
        }
        // Fallback: estimate duration from text length (≈4 chars/s for Chinese TTS)
        const chars = slide.narration.replace(/\s+/g, '').length;
        const estimatedSeconds = Math.max(3, chars / 4);
        const durationFrames = isWhiteboard
          ? Math.max(
              90,
              Math.ceil((slide as any).durationSec * 30) || Math.ceil(estimatedSeconds * 30) + 30,
            )
          : Math.ceil(estimatedSeconds * 30) + 30;
        slideResults.push({ ...slide, durationFrames });
        continue;
      }

      const hash = createHash('sha1').update(slide.narration).digest('hex').slice(0, 12);
      const filename = `narration-${hash}.mp3`;
      await fs.writeFile(path.join(publicDir, filename), buffer);

      // 优先用 ffprobe 读真实时长（VBR 下按首帧估算会有偏差），拿不到再回退帧头估算
      const probedSec = await this.probeAudioDurationSec(path.join(publicDir, filename));
      const durationFrames = probedSec
        ? Math.max(6 * 30, Math.ceil(probedSec * 30) + Math.ceil(0.3 * 30) + Math.ceil(0.5 * 30))
        : this.parseMp3DurationFrames(buffer);
      const subtitlePages =
        wordBoundaries.length > 0
          ? buildSubtitleCues(slide.narration, wordBoundaries, {
              fps: 30,
              sceneFrames: durationFrames,
            })?.pages
          : undefined;
      slideResults.push({
        ...slide,
        narrationSrc: filename,
        durationFrames,
        ...(subtitlePages ? { subtitlePages } : {}),
      });
    }

    return { ...data, slides: await this.prepareWhiteboardSlides(slideResults) };
  }

  private async prepareWhiteboardSlides(slides: TeachingSlide[]): Promise<TeachingSlide[]> {
    const prepared: TeachingSlide[] = [];
    for (const slide of slides) {
      if (slide.animationTemplate?.id !== WHITEBOARD_TEMPLATE_ID) {
        prepared.push(slide);
        continue;
      }
      try {
        const parsed = parseWhiteboardConfig(slide.animationTemplate.params);
        if (parsed.error || !parsed.config) throw new Error(parsed.error);
        const asset = await this.prepareWhiteboardAsset(
          parsed.config.sourceImage,
          parsed.config.canvas,
        );
        const durationFrames = Math.max(
          90,
          Math.round((slide.durationFrames || slide.durationSec * 30 || 180) as number),
        );
        const whiteboard = resolveWhiteboardTiming(parsed.config, {
          subtitlePages: slide.subtitlePages,
          durationFrames,
          fps: 30,
        });
        prepared.push({
          ...slide,
          bgColor: parsed.config.paper || '#F6F1E3',
          durationFrames,
          whiteboardAsset: asset,
          whiteboard: { ...whiteboard, sourceImage: asset },
        });
      } catch (error: any) {
        this.logger.warn(
          `[whiteboard] invalid scene "${slide.title}", falling back to the standard slide: ${error?.message || 'unknown error'}`,
        );
        const { animationTemplate: _animationTemplate, ...fallback } = slide;
        prepared.push(fallback);
      }
    }
    return prepared;
  }

  private async prepareWhiteboardAsset(
    sourceImage: string,
    canvas: { width: number; height: number },
  ): Promise<string> {
    const publicDir = path.join(this.remotionDir, 'public');
    const backendPublicDir = path.resolve(__dirname, '../../../public');
    const sourcePath = resolveWhiteboardSourcePath(sourceImage, this.remotionDir, backendPublicDir);
    if (!/\.(png|jpe?g)$/i.test(sourcePath)) throw new Error('sourceImage 只支持 PNG/JPEG');
    const stat = await fs.stat(sourcePath);
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) {
      throw new Error('sourceImage 不存在或超过 16MB');
    }
    const buffer = await fs.readFile(sourcePath);
    const dimensions = readRasterDimensions(buffer);
    if (!dimensions) throw new Error('无法读取 sourceImage 尺寸');
    if (dimensions.width !== canvas.width || dimensions.height !== canvas.height) {
      throw new Error(
        `sourceImage 尺寸 ${dimensions.width}×${dimensions.height} 与 canvas ${canvas.width}×${canvas.height} 不一致`,
      );
    }
    const digest = createHash('sha1').update(buffer).digest('hex').slice(0, 16);
    const filename = `whiteboard-${digest}-${process.pid}-${Math.random().toString(16).slice(2, 8)}${path.extname(sourcePath).toLowerCase()}`;
    const targetDir = path.join(publicDir, 'whiteboard');
    await fs.mkdir(targetDir, { recursive: true });
    await fs.writeFile(path.join(targetDir, filename), buffer);
    return `whiteboard/${filename}`;
  }

  /**
   * Parse MP3 frame headers to compute an accurate duration in Remotion frames.
   * Scans the first sync word in the first 64 KB to detect bitrate/samplerate,
   * then calculates total frames from file size. Falls back to a byte-rate
   * heuristic if the file is malformed. Adds 0.3 s lead-in + 0.5 s tail buffer.
   */
  /** 用 ffprobe 读取音频真实时长（秒）；ffprobe 缺失或失败返回 null，由调用方回退估算。 */
  private probeAudioDurationSec(filePath: string): Promise<number | null> {
    return new Promise((resolve) => {
      try {
        const proc = spawn(
          'ffprobe',
          ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', filePath],
          { windowsHide: true },
        );
        let out = '';
        const timer = setTimeout(() => {
          proc.kill();
          resolve(null);
        }, 10_000);
        proc.stdout?.on('data', (d: Buffer) => (out += d.toString()));
        proc.on('error', () => {
          clearTimeout(timer);
          resolve(null);
        });
        proc.on('close', () => {
          clearTimeout(timer);
          const sec = parseFloat(out.trim());
          resolve(Number.isFinite(sec) && sec > 0 ? sec : null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  private parseMp3DurationFrames(mp3Buffer: Buffer): number {
    const FPS = 30;
    const LEAD_IN_FRAMES = Math.ceil(0.3 * FPS); // 9 frames — slide entrance anim
    const TAIL_FRAMES = Math.ceil(0.5 * FPS); // 15 frames — pause after speech
    const MIN_FRAMES = 6 * FPS; // 6 s minimum slide duration

    try {
      // Scan up to 64 KB for the first valid MPEG sync word (0xFF 0xE0 mask)
      const scanLimit = Math.min(mp3Buffer.length - 4, 65536);
      for (let i = 0; i < scanLimit; i++) {
        if (mp3Buffer[i] !== 0xff || (mp3Buffer[i + 1] & 0xe0) !== 0xe0) continue;

        const h =
          (mp3Buffer[i] << 24) |
          (mp3Buffer[i + 1] << 16) |
          (mp3Buffer[i + 2] << 8) |
          mp3Buffer[i + 3];

        const mpegVersion = (h >> 19) & 0x3; // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
        const layerBits = (h >> 17) & 0x3; // 3=Layer1, 2=Layer2, 1=Layer3
        const bitrateIdx = (h >> 12) & 0xf;
        const srateIdx = (h >> 10) & 0x3;
        const padding = (h >> 9) & 0x1;

        if (
          mpegVersion === 1 ||
          layerBits === 0 ||
          bitrateIdx === 0 ||
          bitrateIdx === 15 ||
          srateIdx === 3
        ) {
          continue; // reserved/free/bad values — keep scanning
        }

        // MPEG1 Layer3 bitrate table (kbps)
        const BITRATES_V1_L3 = [
          0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
        ];
        // MPEG2/2.5 Layer3 bitrate table (kbps)
        const BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];

        // MPEG1 sample rates (Hz)
        const SRATES_V1 = [44100, 48000, 32000, 0];
        // MPEG2 sample rates (Hz)
        const SRATES_V2 = [22050, 24000, 16000, 0];
        // MPEG2.5 sample rates (Hz)
        const SRATES_V25 = [11025, 12000, 8000, 0];

        const isV1 = mpegVersion === 3;
        const isL3 = layerBits === 1;

        const bitrate = (isV1 ? BITRATES_V1_L3 : BITRATES_V2_L3)[bitrateIdx] * 1000;
        const srate = (isV1 ? SRATES_V1 : mpegVersion === 2 ? SRATES_V2 : SRATES_V25)[srateIdx];

        if (!bitrate || !srate || !isL3) continue;

        // Samples per frame: MPEG1 L3 = 1152, MPEG2/2.5 L3 = 576
        const samplesPerFrame = isV1 ? 1152 : 576;
        // Frame size in bytes (without padding byte)
        const frameBytes = Math.floor((samplesPerFrame * bitrate) / 8 / srate) + padding;

        if (frameBytes < 24 || frameBytes > 1442) continue; // sanity check

        // Estimate total MP3 frame count from file size and first-frame size
        const dataBytes = mp3Buffer.length - i;
        const frameCount = Math.max(1, Math.floor(dataBytes / frameBytes));
        const seconds = (frameCount * samplesPerFrame) / srate;

        const rawFrames = Math.ceil(seconds * FPS);
        return Math.max(MIN_FRAMES, rawFrames + LEAD_IN_FRAMES + TAIL_FRAMES);
      }
    } catch {
      // fall through to heuristic
    }

    // Fallback: assume 40 kbps mono MP3 (typical TTS output)
    const seconds = mp3Buffer.length / 5000;
    return Math.max(MIN_FRAMES, Math.ceil(seconds * FPS) + LEAD_IN_FRAMES + TAIL_FRAMES);
  }

  async cleanupNarrationFiles(inputProps: Record<string, any>): Promise<void> {
    const slides = inputProps?.slides;
    if (!Array.isArray(slides)) return;

    const publicDir = path.join(this.remotionDir, 'public');
    for (const slide of slides) {
      for (const relative of [slide.narrationSrc, slide.whiteboardAsset]) {
        if (!relative || path.isAbsolute(relative)) continue;
        try {
          const target = path.resolve(publicDir, relative);
          if (!target.startsWith(`${publicDir}${path.sep}`)) continue;
          await fs.unlink(target);
        } catch {
          // best effort cleanup
        }
      }
    }
  }

  async renderGeneratedComposition(
    task: VideoGenerationTask,
    manifest: DynamicRemotionManifest,
    outputPath: string,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<{ timeline: SceneTimelineEntry[]; cueSheet: AudioCueSheet }> {
    const taskName = `task-${task.id}-${Date.now()}`;
    const taskDir = path.join(this.remotionDir, '.generated', 'remotion-tasks', taskName);
    const publicTaskDir = path.join(
      this.remotionDir,
      'public',
      '.generated',
      'remotion-tasks',
      taskName,
    );
    const publicTaskRel = `.generated/remotion-tasks/${taskName}`;
    const preserveFailedDir = process.env.REMOTION_PRESERVE_FAILED_TASK_DIR === 'true';

    try {
      throwIfVideoAborted(signal);
      await fs.mkdir(taskDir, { recursive: true });
      await fs.mkdir(publicTaskDir, { recursive: true });

      const { props, cueSheet } = await this.prepareGeneratedPropsWithAudio(
        task.id,
        manifest,
        publicTaskDir,
        publicTaskRel,
        signal,
      );

      for (const file of manifest.files) {
        const target = this.resolveGeneratedFilePath(taskDir, file.path);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, file.content, 'utf-8');
      }

      const propsPath = path.join(taskDir, 'props.json');
      await fs.writeFile(propsPath, JSON.stringify(props), 'utf-8');
      const entryPath = path.join(taskDir, 'index.ts');

      this.logger.log(
        `[renderGeneratedComposition] taskId=${task.id} dynamicRemotion=true compositionId=${manifest.compositionId}, files=${manifest.files.length}, scenes=${Array.isArray(props.scenes) ? props.scenes.length : 0}, outputPath=${outputPath}`,
      );

      const tsResult = await checkGeneratedFiles(taskDir, this.remotionDir, signal);
      throwIfVideoAborted(signal);
      if (!tsResult.passed) {
        this.logger.warn(
          `[renderGeneratedComposition] taskId=${task.id} TS check found ${tsResult.errors.length} errors, auto-fixing`,
        );
        const { fixed } = await autoFixErrors(tsResult.errors, taskDir);
        throwIfVideoAborted(signal);
        this.logger.log(
          `[renderGeneratedComposition] taskId=${task.id} auto-fixed ${fixed} TS errors`,
        );
        {
          const recheck = await checkGeneratedFiles(taskDir, this.remotionDir, signal);
          throwIfVideoAborted(signal);
          if (!recheck.passed) {
            throw new Error(
              `dynamic Remotion TS check failed (taskId=${task.id}, taskDir=${taskDir}; set REMOTION_PRESERVE_FAILED_TASK_DIR=true to retain sources) with ${recheck.errors.length} errors:\n${recheck.errors.map((e) => `${e.file}(${e.line},${e.col}): ${e.code}: ${e.message}`).join('\n')}\n${recheck.rawOutput}`,
            );
          }
        }
      }

      await this.runGeneratedRemotionRender(
        entryPath,
        manifest.compositionId,
        outputPath,
        propsPath,
        onProgress,
        signal,
      );
      return {
        timeline: buildSceneTimeline(Array.isArray(props.scenes) ? props.scenes : []),
        cueSheet,
      };
    } catch (err) {
      if (preserveFailedDir) {
        this.logger.warn(
          `[renderGeneratedComposition] REMOTION_PRESERVE_FAILED_TASK_DIR=true — keeping task dir for debugging: ${taskDir}`,
        );
      }
      throw err;
    } finally {
      if (!preserveFailedDir) {
        await this.safeRemove(taskDir);
        await this.safeRemove(publicTaskDir);
      }
    }
  }

  /**
   * agent-remotion 引擎的全量渲染入口：任务目录已由创作服务预置并校验
   * （contract/index/Root/props/GeneratedLesson + TTS），这里只跑与
   * renderGeneratedComposition 相同的 tsc 兜底 + 渲染原语，不再重建 props。
   */
  async renderPreparedComposition(
    taskDir: string,
    compositionId: string,
    outputPath: string,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const preserveFailedDir = process.env.REMOTION_PRESERVE_FAILED_TASK_DIR === 'true';
    const publicTaskDir = path.join(
      this.remotionDir,
      'public',
      '.generated',
      'remotion-tasks',
      path.basename(taskDir),
    );
    const propsPath = path.join(taskDir, 'props.json');
    const entryPath = path.join(taskDir, 'index.ts');
    let renderSucceeded = false;

    try {
      throwIfVideoAborted(signal);
      const tsResult = await checkGeneratedFiles(taskDir, this.remotionDir, signal);
      throwIfVideoAborted(signal);
      if (!tsResult.passed) {
        const { fixed, unfixed } = await autoFixErrors(tsResult.errors, taskDir);
        throwIfVideoAborted(signal);
        this.logger.log(
          `[renderPreparedComposition] auto-fixed ${fixed} TS errors, ${unfixed.length} unfixed`,
        );
        {
          const recheck = await checkGeneratedFiles(taskDir, this.remotionDir, signal);
          throwIfVideoAborted(signal);
          if (!recheck.passed) {
            throw new Error(
              `authored Remotion TS check failed with ${recheck.errors.length} unfixable errors:\n${recheck.errors.map((e) => `${e.file}(${e.line},${e.col}): ${e.code}: ${e.message}`).join('\n')}`,
            );
          }
        }
      }

      await this.runGeneratedRemotionRender(
        entryPath,
        compositionId,
        outputPath,
        propsPath,
        onProgress,
        signal,
      );
      renderSucceeded = true;
    } catch (err) {
      if (preserveFailedDir) {
        this.logger.warn(
          `[renderPreparedComposition] REMOTION_PRESERVE_FAILED_TASK_DIR=true — keeping task dir for debugging: ${taskDir}`,
        );
      }
      throw err;
    } finally {
      if (!preserveFailedDir) {
        // 创作 checkpoint 由 AgentRemotionService 按 TTL 回收；这里不能在全量
        // 渲染成功时立即删除，因为终检 QA 仍可能失败并需要续渲同一候选。
        const keepCheckpoint = await fs
          .access(path.join(taskDir, 'author-meta.json'))
          .then(() => true)
          .catch(() => false);
        if (keepCheckpoint) {
          const message = renderSucceeded
            ? `[renderPreparedComposition] keeping authored checkpoint for QA and retry: ${taskDir}`
            : `[renderPreparedComposition] render failed — keeping authored checkpoint for retry: ${taskDir}`;
          if (renderSucceeded) {
            this.logger.log(message);
          } else {
            this.logger.warn(message);
          }
        } else {
          await this.safeRemove(taskDir);
          await this.safeRemove(publicTaskDir);
        }
      }
    }
  }

  private async mapWithConcurrency<T, R>(
    items: T[],
    concurrency: number,
    mapper: (item: T, index: number) => Promise<R>,
  ): Promise<R[]> {
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const workers = Array.from(
      { length: Math.min(Math.max(1, concurrency), items.length) },
      async () => {
        while (true) {
          const index = nextIndex;
          nextIndex += 1;
          if (index >= items.length) return;
          results[index] = await mapper(items[index], index);
        }
      },
    );
    await Promise.all(workers);
    return results;
  }

  private async prepareGeneratedPropsWithAudio(
    taskId: number,
    manifest: DynamicRemotionManifest,
    publicTaskDir: string,
    publicTaskRel: string,
    signal?: AbortSignal,
  ): Promise<{ props: Record<string, any>; cueSheet: AudioCueSheet }> {
    const props = JSON.parse(JSON.stringify(manifest.props || {}));
    const scenes = Array.isArray(props.scenes) ? props.scenes : [];
    const speechFrames: number[] = new Array(scenes.length).fill(0);

    let audioCount = 0;
    let cueCount = 0;
    let shiftSum = 0;
    let shiftMax = 0;
    let anchorCovered = 0;
    let anchorTotal = 0;
    const ttsConcurrency = this.toInt(process.env.VIDEO_TTS_CONCURRENCY, 3, 1, 8);
    const audioByScene = await this.mapWithConcurrency(
      scenes,
      ttsConcurrency,
      (scene: any, index) => {
        const narration = this.toText(scene?.narration);
        return narration
          ? this.tryGenerateNarrationAudio(
              narration,
              `${scene?.title || `scene-${index + 1}`}`,
              signal,
              resolveVoiceForRole(scene?.voiceRole),
            )
          : Promise.resolve(null);
      },
    );
    for (let index = 0; index < scenes.length; index += 1) {
      const scene = scenes[index];
      const narration = this.toText(scene?.narration);
      const audio = audioByScene[index];
      if (!audio) {
        this.logger.warn(
          `[renderGeneratedComposition] taskId=${taskId} scene="${scene?.title || index + 1}" generatedVisual=${scene?.generatedVisual || ''} assetProvider=${scene?.visualAssets?.assetProvider || 'svgFallback'} characterProvider=${scene?.visualAssets?.characterProvider || ''} backgroundProvider=${scene?.visualAssets?.backgroundProvider || ''} hasCharacterAsset=${Boolean(scene?.visualAssets?.characterAssetSrc)} license=${scene?.visualAssets?.license || ''} assetQuality=${scene?.visualAssets?.qualityScore || 0} audioBytes=0`,
        );
        continue;
      }

      const hash = createHash('sha1').update(`${index}:${narration}`).digest('hex').slice(0, 12);
      const filename = `narration-${index + 1}-${hash}.mp3`;

      // 场景时间轴：字幕页、停留、锚点、拍定时、镜头 cue 全部从这一份规划派生
      // （见 video/scene-timeline.ts）。对齐失败（覆盖率 <60%）时 cues 为空，
      // 模板自动回退到按字数估算。
      const estimatedDurationFrames = Number(scene.durationFrames) || 0;
      const draft = planSceneTimeline({
        narration,
        boundaries: audio.wordBoundaries,
        audioDurationFrames: audio.durationFrames,
        estimatedDurationFrames,
        holdEnabled: this.subtitleHoldEnabled(),
        fps: 30,
      });
      const cues = draft.cues;

      // 字幕停留：每屏要停够"孩子能读完"的时间，差的时长靠页与页之间插静音补。
      // 拼接失败时整条退回原始时间轴——绝不能下发一份假设音频已经变长的字幕。
      let narrationBuffer = audio.buffer;
      let audioFrames = audio.durationFrames;
      let holdApplied = false;
      let spliced = false;
      if (draft.hold) {
        if (draft.hold.cuts.length > 0) {
          try {
            narrationBuffer = await spliceNarrationSilence(audio.buffer, draft.hold.cuts, {
              fps: 30,
              workDir: publicTaskDir,
              signal,
            });
            holdApplied = true;
            spliced = true;
          } catch (error: any) {
            this.logger.warn(
              `[renderGeneratedComposition] taskId=${taskId} subtitleHold scene="${scene?.title || index + 1}" splice failed — 保留原始时间轴: ${error?.message || error}`,
            );
          }
        } else {
          holdApplied = true;
        }
      }

      await fs.writeFile(path.join(publicTaskDir, filename), narrationBuffer);
      if (spliced) {
        // 拼过静音的时长必须量真实文件：MP3 头估算对"多了一段静音"的音频不再可靠。
        const probedSec = await this.probeAudioDurationSec(path.join(publicTaskDir, filename));
        audioFrames = probedSec
          ? Math.max(6 * 30, Math.ceil(probedSec * 30) + Math.ceil(0.3 * 30) + Math.ceil(0.5 * 30))
          : this.parseMp3DurationFrames(narrationBuffer);
      }
      speechFrames[index] = audioFrames;
      scene.audioSrc = `${publicTaskRel}/${filename}`;

      const graphNodes = Array.isArray((scene as any)?.sceneGraph?.nodes)
        ? ((scene as any).sceneGraph.nodes as Array<{
            id: string;
            label?: string;
            subject?: string;
          }>)
        : [];
      const sourceBeats = Array.isArray((scene as any)?.choreography?.beats)
        ? ((scene as any).choreography.beats as TimelineBeat[])
        : [];
      const timeline = finalizeSceneTimeline(draft, {
        audioDurationFrames: audioFrames,
        holdApplied,
        graphNodes,
        graphRelation: String((scene as any)?.sceneGraph?.relation || ''),
        beats: sourceBeats,
        ageAmplitude: (scene as any)?.choreography?.profile?.amplitude,
      });
      scene.durationFrames = timeline.durationFrames;
      if (timeline.cameraCues.length > 0) {
        scene.cameraCues = timeline.cameraCues;
      }

      if (cues) {
        const subtitlePages = timeline.subtitlePages;
        scene.subtitlePages = subtitlePages;
        cueCount += 1;
        shiftSum += cues.shiftFrames.avg;
        shiftMax = Math.max(shiftMax, cues.shiftFrames.max);

        if (timeline.hold) {
          const holdPlan = timeline.hold;
          const inserted = holdPlan.cuts.reduce((sum, cut) => sum + cut.gapFrames, 0);
          this.logger.log(
            `[renderGeneratedComposition] taskId=${taskId} subtitleHold scene="${scene?.title || index + 1}" cuts=${holdPlan.cuts.length} inserted=${inserted}f (${(inserted / 30).toFixed(2)}s) tail=${holdPlan.tailFrames}f duration=${scene.durationFrames}` +
              (holdPlan.unsafeBoundaries.length > 0
                ? ` unsafeBoundaries=${holdPlan.unsafeBoundaries.join('/')}（页边界落在词内且挪不动，未插静音）`
                : ''),
          );
        }

        // 语义动作锚点：让"水汽上升""云越积越厚"只在旁白讲到它的那一段发生。
        // 命中不了（旁白没念到该节点）就整条不下发，模板回退 storyProgress。
        if (timeline.actionAnchors && timeline.anchorStats) {
          const anchors = timeline.actionAnchors;
          const anchorStats = timeline.anchorStats;
          scene.actionAnchors = anchors;
          anchorCovered += anchorStats.anchored;
          anchorTotal += anchorStats.total;
          this.logger.log(
            `[renderGeneratedComposition] taskId=${taskId} actionAnchors scene="${scene?.title || index + 1}" anchored=${anchorStats.anchored}/${anchorStats.total} missed=${anchorStats.missed.join('/') || '-'} window=${Object.values(
              anchors,
            )
              .map((a) => `${a.matched}:${a.start}-${a.end}`)
              .join(',')}`,
          );
          // 光点挂词要求"图上节点顺序 = 旁白顺序"，不一致时整条路径会静默回退时钟。
          // 降级本身不影响出片，但要能在日志里看见。
          if (timeline.flowDrift.length > 0) {
            this.logger.warn(
              `[renderGeneratedComposition] taskId=${taskId} flowAnchors scene="${scene?.title || index + 1}" graph order != narration order (${timeline.flowDrift.join(' / ')}) — flow falls back to clock`,
            );
          }
        } else if (timeline.anchorStats && timeline.anchorStats.total > 0) {
          this.logger.warn(
            `[renderGeneratedComposition] taskId=${taskId} actionAnchors scene="${scene?.title || index + 1}" no anchor matched (${timeline.anchorStats.missed.join('/')}) — storyProgress fallback`,
          );
        }

        // 拍的定时：有词边界就按"这句话真正说了多久"排；对不上就整体保留原分配。
        if (sourceBeats.length > 0) {
          if (timeline.beatRetimed) {
            const shift = sourceBeats.reduce(
              (max, beat, i) =>
                Math.max(max, Math.abs(Number(beat.startFrame) - timeline.beats[i].startFrame)),
              0,
            );
            (scene as any).choreography.beats = timeline.beats;
            this.logger.log(
              `[renderGeneratedComposition] taskId=${taskId} beatTiming scene="${scene?.title || index + 1}" beats=${timeline.beats.length} maxShift=${shift}f (${(shift / 30).toFixed(2)}s)`,
            );
          } else {
            this.logger.warn(
              `[renderGeneratedComposition] taskId=${taskId} beatTiming scene="${scene?.title || index + 1}" beats=${sourceBeats.length} 对不上词边界 — 保留字数比例分配`,
            );
          }
        }

        this.logger.log(
          `[renderGeneratedComposition] taskId=${taskId} subtitleCues scene="${scene?.title || index + 1}" pages=${cues.pages.length} coverage=${(cues.coverage * 100).toFixed(0)}% avgShift=${cues.shiftFrames.avg}s maxShift=${cues.shiftFrames.max}s duration=${scene.durationFrames}`,
        );
      } else {
        this.logger.warn(
          `[renderGeneratedComposition] taskId=${taskId} subtitleCues scene="${scene?.title || index + 1}" missing — falling back to estimated beat (boundaries=${audio.wordBoundaries.length})`,
        );
      }

      audioCount += 1;
      this.logger.log(
        `[renderGeneratedComposition] taskId=${taskId} scene="${scene?.title || index + 1}" template=${scene?.template || ''} generatedVisual=${scene?.generatedVisual || ''} assetProvider=${scene?.visualAssets?.assetProvider || 'svgFallback'} characterProvider=${scene?.visualAssets?.characterProvider || ''} backgroundProvider=${scene?.visualAssets?.backgroundProvider || ''} hasCharacterAsset=${Boolean(scene?.visualAssets?.characterAssetSrc)} license=${scene?.visualAssets?.license || ''} assetQuality=${scene?.visualAssets?.qualityScore || 0} audioBytes=${audio.buffer.length}`,
      );
    }

    props.scenes = scenes;
    props.durationFrames = Math.max(
      Number(props.durationFrames) || 0,
      scenes.reduce(
        (sum: number, scene: any) => sum + Math.max(90, Number(scene?.durationFrames) || 180),
        0,
      ),
    );

    this.logger.log(
      `[renderGeneratedComposition] narration audio generated for ${audioCount}/${scenes.length} dynamic scenes`,
    );
    this.logger.log(
      `[renderGeneratedComposition] subtitle cues aligned for ${cueCount}/${audioCount} narration scenes` +
        (cueCount > 0
          ? ` (avg correction vs estimate ${(shiftSum / cueCount).toFixed(2)}s, max ${shiftMax.toFixed(2)}s)`
          : ''),
    );
    if (anchorTotal > 0) {
      this.logger.log(
        `[renderGeneratedComposition] action anchors for ${anchorCovered}/${anchorTotal} graph nodes` +
          ` (${((anchorCovered / anchorTotal) * 100).toFixed(0)}%, rest fall back to storyProgress)`,
      );
    }
    // cue 表由"渲染用的这份 props"派生：拍与锚点刚刚按词边界重定时过，
    // 任何提前算好的时间轴都会和成片错位。
    const cueSheet = buildAudioCueSheet(props, { fps: 30, speechFrames });
    return { props, cueSheet };
  }

  /**
   * 字幕停留开关。默认开：每屏停够"孩子能读完"的时间是内容质量本身的要求，
   * 不只是为了让门禁通过；关掉（SUBTITLE_HOLD=off）则回到"念到哪儿字幕跟到哪儿、
   * 不够读也照切"的旧行为。
   */
  private subtitleHoldEnabled(): boolean {
    return String(process.env.SUBTITLE_HOLD ?? 'on').trim().toLowerCase() !== 'off';
  }

  /** TTS + 时长 + 词边界。dynamic-remotion 与 agent-remotion 共用同一条配音路径。 */
  async tryGenerateNarrationAudio(
    narration: string,
    label: string,
    signal?: AbortSignal,
    voice?: string,
  ): Promise<{ buffer: Buffer; durationFrames: number; wordBoundaries: WordBoundary[] } | null> {
    const minBytes = this.toInt(process.env.REMOTION_TTS_MIN_BYTES, 1024, 1, 1024 * 1024);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      throwIfVideoAborted(signal);
      try {
        const speech = signal
          ? await this.voiceService.textToSpeechWithTiming(narration, voice, undefined, signal)
          : await this.voiceService.textToSpeechWithTiming(narration, voice);
        throwIfVideoAborted(signal);
        const buffer = speech.buffer;
        if (!Buffer.isBuffer(buffer) || buffer.length < minBytes) {
          const size = buffer?.length || 0;
          // Zero-byte responses are a persistent failure (TTS engine down or
          // misconfigured). Retrying won't help — fail fast and fall through
          // to the silent-placeholder path.
          if (size === 0) {
            this.logger.warn(
              `TTS returned 0 bytes for dynamic scene "${label}" — skipping retry (persistent failure)`,
            );
            return null;
          }
          throw new Error(`empty or too small TTS buffer (${size} bytes)`);
        }
        return {
          buffer,
          durationFrames: this.parseMp3DurationFrames(buffer),
          wordBoundaries: speech.wordBoundaries,
        };
      } catch (error: any) {
        throwIfVideoAborted(signal);
        if (attempt === 0) {
          this.logger.warn(
            `TTS attempt 1 failed for dynamic scene "${label}", retrying in 1 s: ${error?.message || 'unknown'}`,
          );
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(done, 1000);
            const onAbort = () => {
              clearTimeout(timer);
              signal?.removeEventListener('abort', onAbort);
              try { throwIfVideoAborted(signal); } catch (abortError) { reject(abortError); }
            };
            function done() {
              signal?.removeEventListener('abort', onAbort);
              resolve();
            }
            signal?.addEventListener('abort', onAbort, { once: true });
            if (signal?.aborted) onAbort();
          });
        } else {
          this.logger.warn(
            `TTS generation failed for dynamic scene "${label}" after 2 attempts: ${error?.message || 'unknown'}`,
          );
        }
      }
    }
    return null;
  }

  private resolveGeneratedFilePath(root: string, relativePath: string): string {
    const normalized = path.normalize(relativePath);
    if (
      path.isAbsolute(normalized) ||
      normalized.startsWith('..') ||
      normalized.includes(`..${path.sep}`)
    ) {
      throw new Error(`invalid generated file path: ${relativePath}`);
    }
    const resolved = path.resolve(root, normalized);
    if (!resolved.startsWith(path.resolve(root))) {
      throw new Error(`generated file escaped task directory: ${relativePath}`);
    }
    return resolved;
  }

  private resolveRemotionCliPath(): string {
    const cliPath = path.join(
      this.remotionDir,
      'node_modules',
      '@remotion',
      'cli',
      'remotion-cli.js',
    );
    if (!existsSync(cliPath)) {
      throw new Error(`remotion cli not found at ${cliPath}`);
    }
    return cliPath;
  }

  private buildRemotionCliInvocation(renderArgs: string[]): RemotionCliInvocation {
    return {
      command: process.execPath,
      args: [this.resolveRemotionCliPath(), ...renderArgs],
      options: {
        cwd: this.remotionDir,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    };
  }

  private spawnRemotionCli(renderArgs: string[]): ChildProcess {
    const invocation = this.buildRemotionCliInvocation(renderArgs);
    return spawn(invocation.command, invocation.args, invocation.options);
  }

  private runGeneratedRemotionRender(
    entryPath: string,
    compositionId: string,
    outputPath: string,
    propsPath: string,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('dynamic remotion render cancelled after deadline'));
        return;
      }
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const cpuCount = Math.max(1, (require('os').cpus() || []).length);
      const concurrency = Math.min(cpuCount - 1 || 1, 8);
      const chromePath = this.resolveChromePath();
      const args = [
        'render',
        entryPath,
        compositionId,
        outputPath,
        '--codec=h264',
        `--concurrency=${concurrency}`,
        `--props=${propsPath}`,
        ...(chromePath ? [`--browser-executable=${chromePath}`] : []),
      ];

      this.logger.log(
        `[runGeneratedRemotionRender] Spawning dynamic Remotion render: compositionId=${compositionId}, concurrency=${concurrency}, cwd=${this.remotionDir}, entry=${entryPath}, browser=${chromePath || 'auto'}, timeout=${this.RENDER_HARD_TIMEOUT_MS}ms`,
      );

      const proc = this.spawnRemotionCli(args);
      const cleanup = () => signal?.removeEventListener('abort', onAbort);
      const resolveOnce = () => {
        cleanup();
        resolve();
      };
      const rejectOnce = (error: unknown) => {
        cleanup();
        reject(error);
      };
      const onAbort = () => {
        this.logger.warn(
          `[runGeneratedRemotionRender] Cancelling dynamic Remotion render: ${compositionId} -> ${outputPath}`,
        );
        proc.kill('SIGTERM');
        setTimeout(() => proc.kill('SIGKILL'), 2000);
        rejectOnce(new Error('dynamic remotion render cancelled after deadline'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const lastErrorRef = { value: '' };
      const stderrBuffer = { value: '' };

      // Wire up hard timeout (SIGTERM → 2s → SIGKILL)
      this.spawnWithHardTimeout(
        'runGeneratedRemotionRender',
        proc,
        () => {
          this.logger.log(
            `[runGeneratedRemotionRender] Dynamic Remotion render completed: ${compositionId} -> ${outputPath}`,
          );
          resolveOnce();
        },
        rejectOnce,
        lastErrorRef,
        stderrBuffer,
      );

      proc.stdout?.on('data', (data: Buffer) => {
        const text = data.toString();
        const percent = this.parseProgress(text);
        if (percent !== null && onProgress) onProgress(percent);
      });
      proc.stderr?.on('data', (data: Buffer) => {
        const text = data.toString();
        stderrBuffer.value += text;
        const percent = this.parseProgress(text);
        if (percent !== null && onProgress) onProgress(percent);
        const lines = text.trim().split('\n');
        const lastLine = lines[lines.length - 1]?.trim();
        if (lastLine && !lastLine.startsWith('[') && lastLine.length < 300) {
          lastErrorRef.value = lastLine;
        }
      });
      proc.on('error', (err) => {
        rejectOnce(
          new Error(
            `dynamic remotion spawn failed: ${err.message}\nstderr: ${stderrBuffer.value.slice(0, 2000)}`,
          ),
        );
      });
    });
  }

  private async safeRemove(target: string): Promise<void> {
    try {
      await fs.rm(target, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  }

  async renderComposition(
    compositionId: string,
    inputProps: Record<string, any>,
    outputPath: string,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const propsPath = await this.writePropsFile(inputProps);

    try {
      await this.runRemotionRender(compositionId, outputPath, propsPath, onProgress, signal);
    } finally {
      await this.cleanupFile(propsPath);
    }
  }

  /** Infer content domain from topic text and payload hints */
  private inferDomain(topic: string, payload: LessonVideoPayload): string {
    // Check if payload has an explicit domain field
    const explicitDomain = this.toText((payload as any)?.domain);
    if (explicitDomain && DOMAIN_THEMES[explicitDomain]) return explicitDomain;

    // Check visualStory scenes for animation template hints
    const scenes = Array.isArray(payload.visualStory?.scenes) ? payload.visualStory.scenes : [];
    for (const scene of scenes) {
      const templateId = this.toText(scene?.visual?.templateId);
      if (templateId) {
        const domain = templateId.split('.')[0];
        if (DOMAIN_THEMES[domain]) return domain;
      }
    }

    // Keyword-based inference from topic
    const t = topic.trim();
    if (
      /(汉字|识字|拼音|词语|词汇|朗读|阅读|认字|生字|写字|笔画|偏旁|部首|古诗|诗歌|儿歌|故事|绘本|童话)/.test(
        t,
      )
    )
      return 'language';
    if (/(数字|数数|加法|减法|形状|图形|算盘|排序|规律|数学|计数|比大小)/.test(t)) return 'math';
    if (/(四季|季节|水循环|白天|黑夜|植物|种子|动物|昆虫|天气|身体|食物|声音|光|磁铁|科学)/.test(t))
      return 'science';
    if (/(颜色|色彩|画画|绘画|简笔画|手工|折纸|音乐|唱歌|乐器|美术)/.test(t)) return 'art';
    if (/(情绪|表情|作息|习惯|朋友|分享|合作|礼貌|家庭|节日|安全|社交)/.test(t)) return 'social';

    return 'language';
  }

  private isNumbersTopic(topic: string): boolean {
    const normalized = topic.trim().toLowerCase();
    return (
      normalized === '认识数字' ||
      normalized === '数字' ||
      normalized === 'numbers' ||
      normalized === '1-10' ||
      /^认识数字\s*[1１]?[-—]?\s*10$/.test(normalized)
    );
  }

  private async writePropsFile(props: Record<string, any>): Promise<string> {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'remotion-props-'));
    const propsPath = path.join(tmpDir, 'input-props.json');
    await fs.writeFile(propsPath, JSON.stringify(props), 'utf-8');
    return propsPath;
  }

  private runRemotionRender(
    compositionId: string,
    outputPath: string,
    propsPath: string,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const cpuCount = Math.max(1, (require('os').cpus() || []).length);
      const concurrency = Math.min(cpuCount - 1 || 1, 8); // N-1 cores, cap 8（1080p 全量渲染是出片耗时大头）
      const chromePath = this.resolveChromePath();
      const args = [
        'render',
        compositionId,
        outputPath,
        '--codec=h264',
        `--concurrency=${concurrency}`,
        `--props=${propsPath}`,
        ...(chromePath ? [`--browser-executable=${chromePath}`] : []),
      ];

      this.logger.log(
        `[runRemotionRender] Spawning remotion render: compositionId=${compositionId}, concurrency=${concurrency}, cwd=${this.remotionDir}, outputPath=${outputPath}, browser=${chromePath || 'auto'}, timeout=${this.RENDER_HARD_TIMEOUT_MS}ms`,
      );

      const proc = this.spawnRemotionCli(args);
      const cleanup = () => signal?.removeEventListener('abort', onAbort);
      const resolveOnce = () => {
        cleanup();
        resolve();
      };
      const rejectOnce = (error: unknown) => {
        cleanup();
        reject(error);
      };
      const onAbort = () => {
        this.logger.warn(
          `[runRemotionRender] Cancelling Remotion render: ${compositionId} -> ${outputPath}`,
        );
        proc.kill('SIGTERM');
        setTimeout(() => proc.kill('SIGKILL'), 2000);
        rejectOnce(new Error('remotion render cancelled after deadline'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const lastErrorRef = { value: '' };
      const stderrBuffer = { value: '' };
      let lastProgressLog = 0;

      // Wire up hard timeout (SIGTERM → 2s → SIGKILL)
      this.spawnWithHardTimeout(
        'runRemotionRender',
        proc,
        () => {
          this.logger.log(
            `[runRemotionRender] Remotion render completed: ${compositionId} → ${outputPath}`,
          );
          resolveOnce();
        },
        rejectOnce,
        lastErrorRef,
        stderrBuffer,
      );

      proc.stdout?.on('data', (data: Buffer) => {
        const text = data.toString();
        const percent = this.parseProgress(text);
        if (percent !== null && onProgress) {
          onProgress(percent);
          if (percent - lastProgressLog >= 20) {
            this.logger.debug(`[runRemotionRender] ${compositionId} progress: ${percent}%`);
            lastProgressLog = percent;
          }
        }
      });

      proc.stderr?.on('data', (data: Buffer) => {
        const text = data.toString();
        stderrBuffer.value += text;
        const percent = this.parseProgress(text);
        if (percent !== null && onProgress) {
          onProgress(percent);
        }
        const lines = text.trim().split('\n');
        const lastLine = lines[lines.length - 1]?.trim();
        if (lastLine && !lastLine.startsWith('[') && lastLine.length < 200) {
          lastErrorRef.value = lastLine;
        }
      });

      proc.on('error', (err) => {
        this.logger.error(
          `[runRemotionRender] spawn error: ${err.message}. Check if remotion is installed at ${this.remotionDir}`,
        );
        rejectOnce(
          new Error(
            `remotion spawn failed: ${err.message}\nstderr: ${stderrBuffer.value.slice(0, 2000)}`,
          ),
        );
      });
    });
  }

  private parseProgress(text: string): number | null {
    const match = text.match(/(\d{1,3})\s*%/);
    if (!match) return null;
    const value = parseInt(match[1], 10);
    return value >= 0 && value <= 100 ? value : null;
  }

  private async cleanupFile(filePath: string): Promise<void> {
    try {
      await fs.unlink(filePath);
      const dir = path.dirname(filePath);
      await fs.rmdir(dir);
    } catch {
      // best effort cleanup
    }
  }
}
