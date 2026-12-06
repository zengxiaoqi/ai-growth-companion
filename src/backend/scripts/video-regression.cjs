#!/usr/bin/env node
/**
 * 真实出片回归：按 test/fixtures/video-regression/samples.json 逐个创建视频任务，
 * 轮询到完成后下载 MP4，并用 ffprobe 校验编码、分辨率、帧率、音轨和时长。
 *
 * 运行前提：后端已启动、Remotion 依赖可用；Blender 样片还需要 worker。
 * 用法：
 *   E2E_PASSWORD=password123 node scripts/video-regression.cjs
 *   node scripts/video-regression.cjs --samples math-counting,science-water
 *   node scripts/video-regression.cjs --include-optional   # 追加 Blender 样片
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const DEFAULT_MANIFEST = path.join(__dirname, '../test/fixtures/video-regression/samples.json');
const DEFAULT_REPORT = path.join(__dirname, '../storage/video-regression/report.json');
const POLL_INTERVAL_MS = 5000;

function usage() {
  console.log(`用法: node scripts/video-regression.cjs [选项]

  --base-url <url>       后端地址，默认 http://127.0.0.1:3999
  --phone <phone>        家长账号，默认 13800000001
  --password <password> 家长密码，默认取 E2E_PASSWORD 或 password123
  --child-id <id>        孩子账号，默认 2
  --samples <a,b>        只跑指定样片 id
  --manifest <path>      样片清单，默认 test/fixtures/video-regression/samples.json
  --report <path>        报告输出，默认 storage/video-regression/report.json
  --timeout-ms <ms>      单个任务超时，默认取清单 defaults.timeoutMs
  --include-optional     运行 optional 样片（Blender；需要 worker 与 content 51）
  --no-force             允许复用已有缓存任务（默认每次强制重跑）
  --skip-ffprobe         跳过 ffprobe（只做文件大小与任务状态校验）
  --list                 只打印样片清单
  --help                 显示帮助
`);
}

function parseArgs(argv) {
  const args = {
    baseUrl: process.env.E2E_BASE_URL || 'http://127.0.0.1:3999',
    phone: process.env.E2E_PHONE || '13800000001',
    password: process.env.E2E_PASSWORD || 'password123',
    childId: Number(process.env.E2E_CHILD_ID || 2),
    samples: null,
    manifest: DEFAULT_MANIFEST,
    report: DEFAULT_REPORT,
    timeoutMs: null,
    includeOptional: false,
    force: true,
    skipFfprobe: false,
    list: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${flag} 缺少参数`);
      i += 1;
      return argv[i];
    };
    if (flag === '--base-url') args.baseUrl = value();
    else if (flag === '--phone') args.phone = value();
    else if (flag === '--password') args.password = value();
    else if (flag === '--child-id') args.childId = Number(value());
    else if (flag === '--samples') args.samples = value().split(',').map((s) => s.trim()).filter(Boolean);
    else if (flag === '--manifest') args.manifest = path.resolve(value());
    else if (flag === '--report') args.report = path.resolve(value());
    else if (flag === '--timeout-ms') args.timeoutMs = Number(value());
    else if (flag === '--include-optional') args.includeOptional = true;
    else if (flag === '--no-force') args.force = false;
    else if (flag === '--skip-ffprobe') args.skipFfprobe = true;
    else if (flag === '--list') args.list = true;
    else if (flag === '--help' || flag === '-h') {
      usage();
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${flag}`);
    }
  }
  if (!Number.isInteger(args.childId) || args.childId <= 0) throw new Error('--child-id 必须是正整数');
  return args;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const detail = typeof body === 'string' ? body : JSON.stringify(body);
    throw new Error(`${options.method || 'GET'} ${url} -> ${res.status}: ${String(detail).slice(0, 400)}`);
  }
  return body;
}

function probeVideo(filePath) {
  const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
  const result = spawnSync(
    ffprobe,
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration,size:stream=codec_name,codec_type,width,height,r_frame_rate,sample_rate,channels',
      '-of',
      'json',
      filePath,
    ],
    { encoding: 'utf8', timeout: 30000 },
  );
  if (result.error) throw new Error(`ffprobe 无法执行: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`ffprobe 失败: ${(result.stderr || '').slice(0, 400)}`);
  const parsed = JSON.parse(result.stdout);
  const video = (parsed.streams || []).find((s) => s.codec_type === 'video') || null;
  const audio = (parsed.streams || []).find((s) => s.codec_type === 'audio') || null;
  return {
    durationSec: Number(parsed.format?.duration),
    sizeBytes: Number(parsed.format?.size),
    video,
    audio,
  };
}

function check(checks, name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail: detail == null ? null : String(detail) });
  if (!ok) throw new Error(`校验失败: ${name}${detail == null ? '' : ` (${detail})`}`);
}

async function runSample({ sample, defaults, args, token }) {
  const baseUrl = args.baseUrl.replace(/\/+$/, '');
  const contentId = Number(sample.contentId);
  const engine = sample.engine || defaults.engine;
  const timeoutMs = args.timeoutMs || sample.timeoutMs || defaults.timeoutMs || 900000;
  const headers = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };
  const startedAt = Date.now();
  console.log(`\n[${sample.id}] 入队 content=${contentId} engine=${engine}`);

  const created = await requestJson(`${baseUrl}/api/learning/lessons/${contentId}/teaching-video/tasks`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      childId: args.childId,
      force: args.force,
      engine,
      autoApprove: true,
    }),
  });
  const taskId = created.taskId;
  if (!taskId) throw new Error('入队响应缺少 taskId');
  console.log(`[${sample.id}] taskId=${taskId} status=${created.status}`);

  let lastLine = '';
  let task = created;
  while (Date.now() - startedAt < timeoutMs) {
    task = await requestJson(
      `${baseUrl}/api/learning/lessons/${contentId}/teaching-video/tasks/${taskId}?childId=${args.childId}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const line = `${task.status}/${task.progress}/${task.stage || ''}`;
    if (line !== lastLine) {
      console.log(`[${sample.id}] ${line}${task.errorCode ? ` error=${task.errorCode}` : ''}`);
      lastLine = line;
    }
    if (task.status === 'completed' || task.status === 'failed') break;
    await sleep(POLL_INTERVAL_MS);
  }

  if (task.status !== 'completed') {
    throw new Error(
      `任务未完成: status=${task.status} stage=${task.stage} error=${task.errorCode || ''} ${task.errorMessage || ''}`.trim(),
    );
  }

  const elapsedMs = Date.now() - startedAt;
  const expectedEngines = sample.expectActualEngine || (defaults.video && defaults.video.actualEngines) || null;
  if (expectedEngines && !expectedEngines.includes(task.actualEngine)) {
    throw new Error(`实际引擎 ${task.actualEngine} 不在期望列表 ${expectedEngines.join(',')}`);
  }

  const downloadUrl = new URL(`${baseUrl}/api/learning/lessons/${contentId}/teaching-video`);
  downloadUrl.searchParams.set('childId', String(args.childId));
  downloadUrl.searchParams.set('taskId', String(taskId));
  const download = await fetch(downloadUrl, { headers: { authorization: `Bearer ${token}` } });
  if (!download.ok) {
    throw new Error(`下载成片失败: HTTP ${download.status} ${(await download.text()).slice(0, 300)}`);
  }
  const buffer = Buffer.from(await download.arrayBuffer());
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `video-regression-${sample.id}-`));
  const videoPath = path.join(tmpDir, 'output.mp4');
  fs.writeFileSync(videoPath, buffer);

  const checks = [];
  try {
    const minBytes = Number(sample.minBytes || 0);
    check(checks, 'http-download', buffer.length > 0, `${buffer.length} bytes`);
    if (minBytes > 0) check(checks, 'min-bytes', buffer.length >= minBytes, `${buffer.length} >= ${minBytes}`);
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

    let probe = null;
    if (!args.skipFfprobe) {
      probe = probeVideo(videoPath);
      const video = probe.video || {};
      const audio = probe.audio || {};
      const expected = defaults.video || {};
      if (expected.videoCodec) check(checks, 'video-codec', video.codec_name === expected.videoCodec, video.codec_name);
      if (expected.width) check(checks, 'width', Number(video.width) === expected.width, video.width);
      if (expected.height) check(checks, 'height', Number(video.height) === expected.height, video.height);
      if (expected.fps) check(checks, 'fps', video.r_frame_rate === `${expected.fps}/1`, video.r_frame_rate);
      if (expected.audioCodec) check(checks, 'audio-codec', audio.codec_name === expected.audioCodec, audio.codec_name);
      if (expected.sampleRate) {
        check(checks, 'audio-sample-rate', Number(audio.sample_rate) === expected.sampleRate, audio.sample_rate);
      }
      if (expected.channels) check(checks, 'audio-channels', Number(audio.channels) === expected.channels, audio.channels);
      const [minDuration, maxDuration] = sample.durationSec || [];
      if (minDuration != null) {
        check(checks, 'min-duration', probe.durationSec >= minDuration, `${probe.durationSec} >= ${minDuration}`);
      }
      if (maxDuration != null) {
        check(checks, 'max-duration', probe.durationSec <= maxDuration, `${probe.durationSec} <= ${maxDuration}`);
      }
    }

    return {
      id: sample.id,
      title: sample.title,
      domain: sample.domain,
      contentId,
      requestedEngine: engine,
      taskId,
      status: task.status,
      actualEngine: task.actualEngine,
      elapsedMs,
      bytes: buffer.length,
      sha256,
      probe,
      checks,
      passed: true,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const manifest = JSON.parse(fs.readFileSync(args.manifest, 'utf8'));
  const defaults = manifest.defaults || {};
  const allSamples = Array.isArray(manifest.samples) ? manifest.samples : [];
  const selected = args.samples ? new Set(args.samples) : null;
  const samples = allSamples.filter((sample) => !selected || selected.has(sample.id));
  if (selected) {
    const unknown = [...selected].filter((id) => !allSamples.some((sample) => sample.id === id));
    if (unknown.length) throw new Error(`未知样片: ${unknown.join(', ')}`);
  }
  if (args.list) {
    for (const sample of allSamples) {
      console.log(
        [
          sample.id,
          `content=${sample.contentId}`,
          sample.domain,
          sample.engine || defaults.engine,
          sample.optional ? 'optional' : 'required',
          sample.title,
        ].join(' | '),
      );
    }
    return;
  }

  const baseUrl = args.baseUrl.replace(/\/+$/, '');
  console.log(`回归样片: ${samples.length} 个；后端 ${baseUrl}`);
  const login = await requestJson(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone: args.phone, password: args.password }),
  });
  if (!login.token) throw new Error('登录响应缺少 token');
  console.log(`登录成功: ${login.user?.name || login.user?.id || 'unknown'}`);

  const results = [];
  for (const sample of samples) {
    if (sample.optional && !args.includeOptional) {
      console.log(`[${sample.id}] 跳过 optional 样片（--include-optional 可运行）`);
      results.push({ id: sample.id, title: sample.title, domain: sample.domain, skipped: true, reason: 'optional' });
      continue;
    }
    try {
      results.push(await runSample({ sample, defaults, args, token: login.token }));
    } catch (error) {
      results.push({
        id: sample.id,
        title: sample.title,
        domain: sample.domain,
        contentId: sample.contentId,
        requestedEngine: sample.engine || defaults.engine,
        passed: false,
        error: String(error && error.message ? error.message : error),
      });
    }
  }

  const summary = {
    total: results.length,
    passed: results.filter((r) => r.passed).length,
    failed: results.filter((r) => r.passed === false).length,
    skipped: results.filter((r) => r.skipped).length,
  };
  const report = {
    generatedAt: new Date().toISOString(),
    baseUrl,
    childId: args.childId,
    manifest: args.manifest,
    summary,
    results,
  };
  fs.mkdirSync(path.dirname(args.report), { recursive: true });
  fs.writeFileSync(args.report, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n报告: ${args.report}`);
  console.log(`结果: passed=${summary.passed} failed=${summary.failed} skipped=${summary.skipped}`);
  for (const result of results) {
    if (result.skipped) {
      console.log(`- ${result.id}: SKIP (${result.reason})`);
    } else if (result.passed) {
      const duration = result.probe ? `${result.probe.durationSec}s` : 'no-ffprobe';
      console.log(
        `- ${result.id}: PASS task=${result.taskId} engine=${result.actualEngine} ${duration} ${result.bytes}B ${result.elapsedMs}ms`,
      );
    } else {
      console.log(`- ${result.id}: FAIL ${result.error}`);
    }
  }
  if (summary.failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`回归运行失败: ${error && error.stack ? error.stack : error}`);
  process.exitCode = 1;
});
