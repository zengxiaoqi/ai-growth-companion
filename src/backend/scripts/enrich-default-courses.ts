#!/usr/bin/env node
/**
 * enrich-default-courses.ts — offline enrichment for default courses (Phase 2).
 *
 * Strategy v1 is deterministic: it synthesizes each watch scene's narration into
 * an MP3 via the production VoiceService and writes it back into the course JSON
 * as `visualStory.scenes[].media.audio`. No LLM calls; TTS has a per-run budget.
 *
 * 用法：
 *   npx ts-node -T scripts/enrich-default-courses.ts [--all]
 *        [--course art_105|art_105,art_103] [--age 3-4|5-6] [--domain art]
 *        [--limit 8] [--force] [--dry-run]
 *        [--budget-tts 20000] [--voice zh-CN-XiaoyiNeural]
 *
 * 状态文件：src/content/assets/enrichment-state.json（源 JSON 哈希 → 档位/资产）
 * 幂等：JSON 未变且已是 rich 的课直接跳过；--force 强制重合成。
 * 写回顺序：资产文件 → manifest → 课程 JSON → 状态文件；rich 门禁失败不写 JSON。
 */
import { promises as fs } from 'fs';
import * as fsSync from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

import { VoiceService } from '../src/modules/voice/voice.service';
import { buildStructuredLessonFromCourseJson } from '../src/modules/learning/lesson-source-adapter';
import {
  validateStructuredLesson,
  type LessonMediaPolicy,
} from '../src/modules/learning/lesson-quality-gates';
import {
  applyNarrationAudio,
  estimateNarrationDurationSec,
  planNarrationAudio,
  sha256Of,
  shouldSkipEnrichment,
  type EnrichmentState,
  type SynthesizedNarrationEntry,
} from '../src/modules/learning/lesson-enrichment';
import {
  loadCourseAssetManifest,
  mergeManifestEntries,
  resolveCourseAssetsDir,
  verifyLessonMediaAssets,
  type CourseAssetManifestEntry,
} from '../src/common/course-assets';

type AgeFolder = { folder: string; ageGroup: '3-4' | '5-6' };

const AGE_FOLDERS: AgeFolder[] = [
  { folder: '3-4-years', ageGroup: '3-4' },
  { folder: '5-6-years', ageGroup: '5-6' },
];

interface Args {
  all: boolean;
  courses: string[];
  age?: '3-4' | '5-6';
  domain?: string;
  limit: number;
  force: boolean;
  dryRun: boolean;
  budgetTts: number;
  voice: string;
}

interface CourseFile {
  file: string;
  fullPath: string;
  ageGroup: '3-4' | '5-6';
  data: Record<string, any>;
  id: string;
  title: string;
  domain: string;
  topic: string;
}

function parseArgs(argv: string[]): Args {
  const valueOf = (name: string): string | undefined => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const courses = argv
    .filter((arg, index) => index > 0 && argv[index - 1] === '--course')
    .flatMap((arg) => arg.split(','))
    .map((id) => id.trim())
    .filter(Boolean);
  const limitRaw = Number(valueOf('limit') || 8);
  const budgetRaw = Number(valueOf('budget-tts') || 20000);
  return {
    all: argv.includes('--all'),
    courses,
    age: valueOf('age') === '3-4' ? '3-4' : valueOf('age') === '5-6' ? '5-6' : undefined,
    domain: valueOf('domain'),
    limit: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 8,
    force: argv.includes('--force'),
    dryRun: argv.includes('--dry-run'),
    budgetTts: Number.isFinite(budgetRaw) && budgetRaw > 0 ? budgetRaw : 20000,
    voice: valueOf('voice') || 'zh-CN-XiaoyiNeural',
  };
}

function resolveContentDir(): string {
  const candidates = [
    process.env.CONTENT_DIR,
    path.resolve(__dirname, '../../content'),
    path.resolve(process.cwd(), '../content'),
    path.resolve(process.cwd(), 'src/content'),
  ].filter(Boolean) as string[];
  for (const dir of candidates) {
    if (path.basename(dir!) === 'assets') continue;
    if (fsSync.existsSync(path.join(dir as string, '3-4-years'))) return dir as string;
  }
  throw new Error('src/content directory not found');
}

function readMediaPolicy(data: Record<string, any>): LessonMediaPolicy {
  const value = String(data?.mediaPolicy || 'none');
  return ['audio_required', 'image_required', 'any_media'].includes(value)
    ? (value as LessonMediaPolicy)
    : 'none';
}

function buildMeta(course: CourseFile) {
  return {
    ageGroup: course.ageGroup,
    domain: course.domain,
    topic: course.topic,
    title: course.title,
  };
}

async function loadCourses(contentDir: string): Promise<CourseFile[]> {
  const courses: CourseFile[] = [];
  for (const { folder, ageGroup } of AGE_FOLDERS) {
    const dir = path.join(contentDir, folder);
    let files: string[] = [];
    try {
      files = (await fs.readdir(dir)).filter((file) => file.endsWith('.json')).sort();
    } catch {
      continue;
    }
    for (const file of files) {
      const fullPath = path.join(dir, file);
      try {
        const data = JSON.parse(await fs.readFile(fullPath, 'utf-8'));
        courses.push({
          file: `${folder}/${file}`,
          fullPath,
          ageGroup,
          data,
          id: String(data.id || ''),
          title: String(data.name || file.replace(/\.json$/, '')),
          domain: String(data.domain || 'language'),
          topic: file.replace(/^\d+-/, '').replace(/\.json$/, ''),
        });
      } catch (error: any) {
        console.error(`[skip] invalid JSON ${folder}/${file}: ${error?.message}`);
      }
    }
  }
  return courses;
}

function selectCourses(courses: CourseFile[], args: Args): CourseFile[] {
  let selected = courses;
  if (args.courses.length > 0) {
    const wanted = new Set(args.courses);
    selected = selected.filter((course) => wanted.has(course.id));
  }
  if (args.age) selected = selected.filter((course) => course.ageGroup === args.age);
  if (args.domain) selected = selected.filter((course) => course.domain === args.domain);
  if (args.all || args.courses.length > 0) return selected;
  return selected.slice(0, args.limit);
}

function mediaManifestEntry(
  courseId: string,
  entry: SynthesizedNarrationEntry,
  voice: string,
): CourseAssetManifestEntry {
  return {
    id: entry.assetId,
    type: 'audio',
    path: entry.path,
    sha256: entry.sha256,
    bytes: entry.bytes,
    durationSec: entry.durationSec,
    sourceUrl: '',
    license: 'project-original',
    licenseUrl: '',
    attribution: `灵犀伴学 TTS 合成旁白（Edge TTS ${voice}）。`,
    appliesTo: [courseId],
  };
}

async function readState(statePath: string): Promise<EnrichmentState> {
  try {
    const parsed = JSON.parse(await fs.readFile(statePath, 'utf-8'));
    return { version: 1, courses: parsed?.courses || {} };
  } catch {
    return { version: 1, courses: {} };
  }
}

async function writeJsonFile(filePath: string, value: unknown): Promise<void> {
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf-8');
}

async function enrichCourse(
  course: CourseFile,
  args: Args,
  assetsDir: string,
  state: EnrichmentState,
  statePath: string,
  voice: VoiceService,
  budget: { remainingChars: number },
): Promise<'enriched' | 'skipped' | 'dry-run' | 'failed' | 'budget'> {
  const rawText = await fs.readFile(course.fullPath, 'utf-8');
  const contentHash = sha256Of(rawText);
  const meta = buildMeta(course);
  const built = buildStructuredLessonFromCourseJson(course.data, meta);
  const rich = validateStructuredLesson(built.lesson, 'rich', {
    mediaPolicy: readMediaPolicy(course.data),
    topic: meta.topic,
  });
  const assetIssues = rich.ok ? verifyLessonMediaAssets(built.lesson, assetsDir) : [];

  if (
    shouldSkipEnrichment(state, course.id, contentHash, args.force) &&
    rich.ok &&
    assetIssues.length === 0
  ) {
    console.log(`[skip] ${course.id} 已 enrichment 且校验通过`);
    return 'skipped';
  }
  if (rich.ok && assetIssues.length === 0 && !args.force) {
    state.courses[course.id] = {
      contentHash,
      tier: 'rich',
      enrichedAt: state.courses[course.id]?.enrichedAt || new Date().toISOString(),
      assets: state.courses[course.id]?.assets || [],
      voice: state.courses[course.id]?.voice,
    };
    await writeJsonFile(statePath, state);
    console.log(`[rich] ${course.id} 已满足 rich，无需合成`);
    return 'skipped';
  }

  const plan = planNarrationAudio(built.lesson, course.id);
  if (plan.length === 0) {
    const reason = rich.issues.map((issue) => `${issue.code}: ${issue.message}`).join('; ');
    state.courses[course.id] = {
      contentHash,
      tier: 'l1',
      enrichedAt: new Date().toISOString(),
      assets: state.courses[course.id]?.assets || [],
      error: `无可增强场景（${reason || 'rich 门禁未通过'}）`,
    };
    await writeJsonFile(statePath, state);
    console.error(`[fail] ${course.id} 无可增强场景：${reason}`);
    return 'failed';
  }

  const neededChars = plan.reduce((sum, entry) => sum + entry.chars, 0);
  if (neededChars > budget.remainingChars) {
    console.error(
      `[budget] ${course.id} 需要 ${neededChars} 字，剩余预算 ${budget.remainingChars} 字，停止`,
    );
    return 'budget';
  }

  if (args.dryRun) {
    console.log(`[plan] ${course.id} (${course.file}) → ${plan.length} 段旁白，${neededChars} 字`);
    for (const entry of plan) {
      console.log(`   - scene#${entry.sceneIndex + 1} ${entry.title} (${entry.chars}字) → ${entry.url}`);
    }
    return 'dry-run';
  }

  const synthesized: SynthesizedNarrationEntry[] = [];
  const buffers = new Map<string, Buffer>();
  for (const entry of plan) {
    try {
      const result = await voice.textToSpeechWithTiming(entry.narration, args.voice);
      budget.remainingChars -= entry.chars;
      const durationSec = estimateNarrationDurationSec(entry.chars, result.durationMs);
      synthesized.push({
        ...entry,
        durationSec,
        bytes: result.buffer.length,
        sha256: sha256Of(result.buffer),
      });
      // 资产内容先留在内存，rich 门禁通过前不落盘
      buffers.set(entry.assetId, result.buffer);
      console.log(
        `[tts] ${course.id} scene#${entry.sceneIndex + 1} ${result.buffer.length}B ${durationSec}s`,
      );
    } catch (error: any) {
      state.courses[course.id] = {
        contentHash,
        tier: 'l1',
        enrichedAt: new Date().toISOString(),
        assets: state.courses[course.id]?.assets || [],
        error: `TTS 失败：${error?.message || error}`,
      };
      await writeJsonFile(statePath, state);
      console.error(`[fail] ${course.id} TTS 失败：${error?.message || error}`);
      return 'failed';
    }
  }

  const enrichedJson = applyNarrationAudio(course.data, built.lesson, synthesized);
  const rebuilt = buildStructuredLessonFromCourseJson(enrichedJson, meta);
  const report = validateStructuredLesson(rebuilt.lesson, 'rich', {
    mediaPolicy: readMediaPolicy(enrichedJson),
  });
  if (!report.ok) {
    const reason = report.issues.map((issue) => `${issue.code}: ${issue.message}`).join('; ');
    state.courses[course.id] = {
      contentHash,
      tier: 'l1',
      enrichedAt: new Date().toISOString(),
      assets: state.courses[course.id]?.assets || [],
      error: `rich 门禁失败：${reason}`,
    };
    await writeJsonFile(statePath, state);
    console.error(`[fail] ${course.id} rich 门禁失败：${reason}`);
    return 'failed';
  }

  // 门禁通过才落盘：资产 → manifest → JSON → 状态
  for (const entry of synthesized) {
    const filePath = path.join(assetsDir, entry.path);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const buffer = buffers.get(entry.assetId);
    if (!buffer) throw new Error(`missing synthesized buffer for ${entry.assetId}`);
    await fs.writeFile(filePath, buffer);
  }
  const manifest = loadCourseAssetManifest(assetsDir);
  const merged = mergeManifestEntries(
    manifest,
    synthesized.map((entry) => mediaManifestEntry(course.id, entry, args.voice)),
  );
  merged.updatedAt = new Date().toISOString().slice(0, 10);
  await writeJsonFile(path.join(assetsDir, 'manifest.json'), merged);

  const enrichedText = `${JSON.stringify(enrichedJson, null, 2)}\n`;
  await fs.writeFile(course.fullPath, enrichedText, 'utf-8');

  const diskIssues = verifyLessonMediaAssets(rebuilt.lesson, assetsDir);
  state.courses[course.id] = {
    contentHash: sha256Of(enrichedText),
    tier: diskIssues.length === 0 ? 'rich' : 'l1',
    enrichedAt: new Date().toISOString(),
    assets: synthesized.map((entry) => entry.assetId),
    voice: args.voice,
    ...(diskIssues.length > 0
      ? { error: diskIssues.map((issue) => issue.message).join('; ') }
      : {}),
  };
  await writeJsonFile(statePath, state);
  if (diskIssues.length > 0) {
    console.error(
      `[fail] ${course.id} 落盘校验失败：${diskIssues.map((issue) => issue.message).join('; ')}`,
    );
    return 'failed';
  }
  console.log(`[done] ${course.id} 已写回 ${synthesized.length} 段旁白`);
  return 'enriched';
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const contentDir = resolveContentDir();
  const assetsDir = resolveCourseAssetsDir({ cwd: contentDir });
  if (!assetsDir) throw new Error('src/content/assets not found');
  const statePath = path.join(assetsDir, 'enrichment-state.json');

  const allCourses = await loadCourses(contentDir);
  const selected = selectCourses(allCourses, args);
  if (selected.length === 0) {
    const hint = args.courses.length > 0
      ? `--course 未匹配任何课程（可用 id：${allCourses.map((course) => course.id).join(', ')}）`
      : '没有课程符合筛选条件';
    console.error(`[enrich] ${hint}`);
    process.exitCode = 2;
    return;
  }
  const state = await readState(statePath);
  const voice = new VoiceService();
  const budget = { remainingChars: args.budgetTts };

  console.log(
    `[enrich] ${selected.length}/${allCourses.length} 门课  voice=${args.voice}  budget=${args.budgetTts}字  dryRun=${args.dryRun}  force=${args.force}`,
  );

  const tally = { enriched: 0, skipped: 0, 'dry-run': 0, failed: 0, budget: 0 };
  for (const course of selected) {
    let result: keyof typeof tally;
    try {
      result = await enrichCourse(
        course,
        args,
        assetsDir,
        state,
        statePath,
        voice,
        budget,
      );
    } catch (error: any) {
      console.error(`[fail] ${course.id} 未预期错误：${error?.message || error}`);
      result = 'failed';
    }
    tally[result] += 1;
    if (result === 'budget') break;
  }

  console.log(
    `\n[enrich] 完成：enriched=${tally.enriched} skipped=${tally.skipped} dry-run=${tally['dry-run']} failed=${tally.failed} budgetStop=${tally.budget}`,
  );
  if (tally.failed > 0) process.exitCode = 1;
  else if (tally.budget > 0) process.exitCode = 2;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});