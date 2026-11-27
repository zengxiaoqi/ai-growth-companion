#!/usr/bin/env node
/**
 * content-doctor.ts — validates every default course in src/content against the
 * structural lesson gate. Deterministic: no LLM/TTS/network access.
 *
 * 用法：
 *   npx ts-node -T scripts/content-doctor.ts [--json] [--tier structural|rich]
 *
 * 退出码：存在未通过课程时为 1，便于 CI 卡住。
 */
import * as fs from 'fs';
import * as path from 'path';
import { buildStructuredLessonFromCourseJson } from '../src/modules/learning/lesson-source-adapter';
import {
  validateStructuredLesson,
  type LessonMediaPolicy,
  type LessonQualityTier,
} from '../src/modules/learning/lesson-quality-gates';
import {
  resolveCourseAssetsDir,
  verifyLessonMediaAssets,
} from '../src/common/course-assets';

type AgeFolder = { folder: string; ageGroup: '3-4' | '5-6' };

type Row = {
  file: string;
  id: string;
  title: string;
  domain: string;
  deterministicPractice: boolean;
  ok: boolean;
  stats: ReturnType<typeof validateStructuredLesson>['stats'];
  issues: Array<{ code: string; message: string; stepId?: string }>;
};

const AGE_FOLDERS: AgeFolder[] = [
  { folder: '3-4-years', ageGroup: '3-4' },
  { folder: '5-6-years', ageGroup: '5-6' },
];

function resolveContentDir(): string | null {
  const candidates = [
    process.env.CONTENT_DIR,
    path.resolve(__dirname, '../../content'),
    path.resolve(process.cwd(), '../content'),
    path.resolve(process.cwd(), 'src/content'),
  ].filter(Boolean) as string[];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, '3-4-years'))) return dir;
  }
  return null;
}

function parseArgs(argv: string[]): { json: boolean; tier: LessonQualityTier } {
  const json = argv.includes('--json');
  const tierArg = argv.find((arg) => arg.startsWith('--tier='));
  const tier = (tierArg?.split('=')[1] || 'structural') as LessonQualityTier;
  return { json, tier: tier === 'rich' ? 'rich' : 'structural' };
}

function readMediaPolicy(data: Record<string, any>): LessonMediaPolicy {
  const value = String(data?.mediaPolicy || 'none');
  return ['audio_required', 'image_required', 'any_media'].includes(value)
    ? (value as LessonMediaPolicy)
    : 'none';
}

function loadRows(contentDir: string, tier: LessonQualityTier): Row[] {
  const rows: Row[] = [];
  const assetsDir =
    tier === 'structural' ? null : resolveCourseAssetsDir({ cwd: contentDir });
  for (const { folder, ageGroup } of AGE_FOLDERS) {
    const dir = path.join(contentDir, folder);
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter((file) => file.endsWith('.json')).sort();
    for (const file of files) {
      const fullPath = path.join(dir, file);
      let data: Record<string, any>;
      try {
        data = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
      } catch (error: any) {
        rows.push({
          file: `${folder}/${file}`,
          id: '(invalid json)',
          title: '',
          domain: '',
          deterministicPractice: false,
          ok: false,
          stats: { stepCount: 0, watchSceneCount: 0, practiceItemCount: 0, mediaCount: 0, genericQuestionCount: 0 },
          issues: [{ code: 'JSON_INVALID', message: String(error?.message || error) }],
        });
        continue;
      }

      const title = String(data.name || file.replace(/\.json$/, ''));
      const topic = file.replace(/^\d+-/, '').replace(/\.json$/, '');
      const domain = String(data.domain || 'language');
      try {
        const built = buildStructuredLessonFromCourseJson(data, {
          ageGroup,
          domain,
          topic,
          title,
        });
        const report = validateStructuredLesson(built.lesson, tier, {
          mediaPolicy: readMediaPolicy(data),
        });
        if (assetsDir) {
          const assetIssues = verifyLessonMediaAssets(built.lesson, assetsDir);
          if (assetIssues.length > 0) {
            report.ok = false;
            report.issues.push(...assetIssues);
          }
        }
        rows.push({
          file: `${folder}/${file}`,
          id: String(data.id || ''),
          title,
          domain,
          deterministicPractice: built.deterministicPractice,
          ok: report.ok,
          stats: report.stats,
          issues: report.issues,
        });
      } catch (error: any) {
        rows.push({
          file: `${folder}/${file}`,
          id: String(data.id || ''),
          title,
          domain,
          deterministicPractice: false,
          ok: false,
          stats: { stepCount: 0, watchSceneCount: 0, practiceItemCount: 0, mediaCount: 0, genericQuestionCount: 0 },
          issues: [{ code: 'BUILD_FAILED', message: String(error?.message || error) }],
        });
      }
    }
  }
  return rows;
}

function main() {
  const { json, tier } = parseArgs(process.argv.slice(2));
  const contentDir = resolveContentDir();
  if (!contentDir) {
    console.error('src/content directory not found.');
    process.exit(2);
  }

  const rows = loadRows(contentDir, tier);
  const passed = rows.filter((row) => row.ok).length;
  const failed = rows.length - passed;

  if (json) {
    console.log(JSON.stringify({ tier, total: rows.length, passed, failed, rows }, null, 2));
  } else {
    console.log(`Content doctor (${tier}) — ${contentDir}`);
    for (const row of rows) {
      const stat = `scenes=${row.stats.watchSceneCount} practice=${row.stats.practiceItemCount} media=${row.stats.mediaCount}`;
      const flag = row.ok ? 'PASS' : 'FAIL';
      console.log(`${flag}  ${row.id.padEnd(12)} ${row.file}  ${stat}`);
      for (const issue of row.issues) {
        console.log(`      - [${issue.code}] ${issue.message}${issue.stepId ? ` (${issue.stepId})` : ''}`);
      }
    }
    console.log(`\n${passed}/${rows.length} passed, ${failed} failed.`);
  }

  process.exitCode = failed > 0 ? 1 : 0;
}

main();