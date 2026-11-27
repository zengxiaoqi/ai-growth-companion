import { Injectable, Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import { promises as fs, existsSync } from 'fs';
import * as path from 'path';
import { BaseTool } from '../base-tool';
import { RegisterTool } from '../decorators/register-tool';
import type { ToolExecutionContext, ToolMetadata, ToolResult } from '../../core';

type RenderWhiteboardArgs = {
  imagePath: string;
  annotationPath: string;
  outputName: string;
  confirmed: boolean;
  matchBgThreshold?: number;
  inkPath?: 'grid' | 'skeleton';
  colorFill?: 'contour-wipe' | 'brush';
  bareTip?: boolean;
};

type WhiteboardAnnotation = {
  canvas?: { width?: unknown; height?: unknown };
  sceneDurationMs?: unknown;
  elements?: Array<{
    sequence?: unknown;
    region?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
    reveal?: { startMs?: unknown; durationMs?: unknown };
  }>;
};

const RENDER_TIMEOUT = 300_000;
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_ANNOTATION_BYTES = 1024 * 1024;

@Injectable()
@RegisterTool()
export class RenderWhiteboardVideoTool extends BaseTool<RenderWhiteboardArgs> {
  private readonly logger = new Logger(RenderWhiteboardVideoTool.name);

  readonly metadata: ToolMetadata = {
    name: 'renderWhiteboardVideo',
    description:
      '在用户明确确认最终标注和时序后，用本地 SRT 白板 Skill 渲染已确认素材。仅用于人工精品课创作，不进入自动出课主链路。',
    inputSchema: {
      type: 'object',
      properties: {
        imagePath: { type: 'string', description: '白板工作目录内的无文字 PNG/JPEG 源图相对路径' },
        annotationPath: {
          type: 'string',
          description: '工作目录内已确认的 annotation.json 相对路径',
        },
        outputName: { type: 'string', description: '成片文件名，例如 scene-01-shapes' },
        confirmed: { type: 'boolean', enum: [true], description: '用户已明确确认最终标注与时序' },
        matchBgThreshold: { type: 'integer', minimum: 0, maximum: 765, default: 28 },
        inkPath: { type: 'string', enum: ['grid', 'skeleton'] },
        colorFill: { type: 'string', enum: ['contour-wipe', 'brush'] },
        bareTip: { type: 'boolean' },
      },
      required: ['imagePath', 'annotationPath', 'outputName', 'confirmed'],
    },
    concurrencySafe: false,
    readOnly: false,
    requiresChildId: false,
    requiresParentId: false,
    requiresAgeGroup: false,
  };

  async execute(args: RenderWhiteboardArgs, _context: ToolExecutionContext): Promise<ToolResult> {
    if (!/^(?:1|true|on)$/i.test(String(process.env.SRT_WHITEBOARD_AGENT_ENABLED || '').trim())) {
      return this.fail('SRT 白板 Agent 创作能力未启用，请配置 SRT_WHITEBOARD_AGENT_ENABLED=true');
    }
    if (args?.confirmed !== true) {
      return this.fail('必须先由用户明确确认最终标注与时序，才能渲染成片');
    }

    const skillDir = this.findSkillDir();
    const workDir = this.resolveConfiguredPath('SRT_WHITEBOARD_WORK_DIR');
    if (!skillDir || !workDir) {
      return this.fail('未找到 SRT 白板 Skill 或未配置 SRT_WHITEBOARD_WORK_DIR');
    }

    try {
      const root = await fs.realpath(workDir);
      const image = await this.resolveInput(root, args.imagePath, 'imagePath');
      const annotation = await this.resolveInput(root, args.annotationPath, 'annotationPath');
      const outputName = this.parseOutputName(args.outputName);
      const outputDir = path.join(root, 'renders');
      await fs.mkdir(outputDir, { recursive: true });
      const resolvedOutputDir = await fs.realpath(outputDir);
      const outputRelative = path.relative(root, resolvedOutputDir);
      if (!outputRelative || outputRelative.startsWith('..') || path.isAbsolute(outputRelative)) {
        return this.fail('成片目录越出白板工作目录');
      }
      const output = path.join(resolvedOutputDir, `${outputName}.mp4`);
      if (existsSync(output)) return this.fail(`成片已存在，请更换 outputName：${outputName}.mp4`);

      const imageStat = await fs.stat(image);
      if (
        !/\.(?:png|jpe?g)$/i.test(image) ||
        imageStat.size > MAX_IMAGE_BYTES ||
        imageStat.size === 0
      ) {
        return this.fail('源图必须是小于 16MB 的 PNG/JPEG 文件');
      }
      const annotationStat = await fs.stat(annotation);
      if (!/\.json$/i.test(annotation) || annotationStat.size > MAX_ANNOTATION_BYTES) {
        return this.fail('标注必须是小于 1MB 的 JSON 文件');
      }
      const annotationData: WhiteboardAnnotation = JSON.parse(
        await fs.readFile(annotation, 'utf-8'),
      );
      this.validateAnnotation(annotationData);

      const python = this.resolvePython(skillDir);
      if (!existsSync(python)) return this.fail(`白板 Python 环境不存在：${python}`);
      const script = path.join(skillDir, 'scripts', 'render_stream_whiteboard.py');
      if (!existsSync(script)) return this.fail(`白板渲染脚本不存在：${script}`);

      const threshold = args.matchBgThreshold ?? 28;
      if (!Number.isInteger(threshold) || threshold < 0 || threshold > 765) {
        return this.fail('matchBgThreshold 必须是 0 到 765 的整数');
      }
      const renderArgs = [script, image, annotation, output];
      if (args.bareTip === true) renderArgs.push('--bare-tip');
      renderArgs.push(
        '--ink-path',
        args.inkPath || 'grid',
        '--color-fill',
        args.colorFill || 'contour-wipe',
        '--match-bg-threshold',
        String(threshold),
      );

      this.logger.log(`Rendering confirmed whiteboard: ${outputName}.mp4`);
      await this.runPython(python, renderArgs, skillDir);
      const stat = await fs.stat(output);
      if (stat.size === 0) return this.fail('白板渲染未生成有效视频');
      return this.ok({
        videoPath: output,
        fileSize: stat.size,
        matchBgThreshold: threshold,
        inkPath: args.inkPath || 'grid',
        colorFill: args.colorFill || 'contour-wipe',
      });
    } catch (error: unknown) {
      return this.fail(error instanceof Error ? error.message : String(error));
    }
  }

  private findSkillDir(): string | null {
    const configured = String(process.env.SRT_WHITEBOARD_SKILL_DIR || '').trim();
    const candidates = [
      configured,
      path.resolve(process.cwd(), '.workbuddy', 'skills', 'srt-whiteboard-animation'),
      path.resolve(process.cwd(), '..', '..', '.workbuddy', 'skills', 'srt-whiteboard-animation'),
    ].filter(Boolean);
    return candidates.find((candidate) => existsSync(path.join(candidate, 'SKILL.md'))) || null;
  }

  private resolveConfiguredPath(key: string): string | null {
    const configured = String(process.env[key] || '').trim();
    if (!configured) return null;
    return path.isAbsolute(configured) ? configured : path.resolve(process.cwd(), configured);
  }

  private resolvePython(skillDir: string): string {
    const configured = String(process.env.SRT_WHITEBOARD_PYTHON || '').trim();
    if (configured) {
      return path.isAbsolute(configured) ? configured : path.resolve(skillDir, configured);
    }
    return process.platform === 'win32'
      ? path.join(skillDir, '.venv', 'Scripts', 'python.exe')
      : path.join(skillDir, '.venv', 'bin', 'python');
  }

  private async resolveInput(root: string, input: string, field: string): Promise<string> {
    if (typeof input !== 'string' || !input.trim() || path.isAbsolute(input)) {
      throw new Error(`${field} 必须是工作目录内的相对路径`);
    }
    const resolved = await fs.realpath(path.resolve(root, input));
    const relative = path.relative(root, resolved);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`${field} 越出白板工作目录`);
    }
    return resolved;
  }

  private parseOutputName(value: string): string {
    const outputName = typeof value === 'string' ? value.trim().replace(/\.mp4$/i, '') : '';
    if (!/^[\p{L}\p{N}_-]{1,80}$/u.test(outputName)) {
      throw new Error('outputName 只能包含文字、数字、下划线和连字符，最长 80 字符');
    }
    return outputName;
  }

  private validateAnnotation(annotation: WhiteboardAnnotation): void {
    const width = annotation.canvas?.width;
    const height = annotation.canvas?.height;
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      Number(width) < 64 ||
      Number(height) < 64
    ) {
      throw new Error('annotation.canvas 必须包含有效的整数宽高');
    }
    const elements = annotation.elements;
    if (!Array.isArray(elements) || elements.length < 1 || elements.length > 8) {
      throw new Error('annotation.elements 必须包含 1 到 8 个区域');
    }
    elements.forEach((element, index) => {
      if (element.sequence !== index + 1) {
        throw new Error(`第 ${index + 1} 个区域的 sequence 必须为 ${index + 1}`);
      }
      const rect = element.region;
      const values = [rect?.x, rect?.y, rect?.width, rect?.height];
      if (!values.every(Number.isInteger)) throw new Error(`区域 ${index + 1} 的坐标必须是整数`);
      const [x, y, regionWidth, regionHeight] = values as number[];
      if (
        x < 0 ||
        y < 0 ||
        regionWidth <= 0 ||
        regionHeight <= 0 ||
        x + regionWidth > Number(width) ||
        y + regionHeight > Number(height)
      ) {
        throw new Error(`区域 ${index + 1} 超出画布范围`);
      }
      const startMs = element.reveal?.startMs;
      const durationMs = element.reveal?.durationMs;
      if (
        !Number.isFinite(startMs) ||
        !Number.isFinite(durationMs) ||
        Number(startMs) < 0 ||
        Number(durationMs) <= 0
      ) {
        throw new Error(`区域 ${index + 1} 的 reveal 时间无效`);
      }
    });
  }

  private runPython(python: string, args: string[], cwd: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(python, args, { cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = (stdout + chunk.toString()).slice(-4000);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-4000);
      });
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, RENDER_TIMEOUT);
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (timedOut) return reject(new Error('白板渲染超时（5 分钟）'));
        if (code !== 0) {
          return reject(new Error(`白板渲染失败：${(stderr || stdout).slice(-1200)}`));
        }
        resolve();
      });
    });
  }
}
