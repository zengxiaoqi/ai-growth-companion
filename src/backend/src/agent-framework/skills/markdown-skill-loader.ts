import type { Logger } from '@nestjs/common';
import matter from 'gray-matter';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type {
  AgeGroup,
  SkillDefinition,
  SkillDiagnostic,
  SkillResource,
  SkillResourceContent,
  SkillRule,
  SkillSource,
  SkillVariable,
} from '../core';

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const MAX_RESOURCE_BYTES = 256 * 1024;
const MAX_RESOURCE_CHARS = 3000;
const MAX_RESOURCE_ENTRIES = 300;
const SKIPPED_DIRECTORIES = new Set(['.git', '.venv', 'node_modules', '__pycache__']);
const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.avif',
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.mp4',
  '.mov',
  '.webm',
  '.avi',
  '.zip',
  '.gz',
  '.pdf',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.db',
  '.sqlite',
]);
const LINGXI_FIELDS = [
  'id',
  'triggers',
  'variables',
  'requiredTools',
  'ageGroups',
  'chainTo',
] as const;

type Frontmatter = Record<string, any>;

export function discoverSkillDirectories(options?: {
  cwd?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  builtInDir?: string;
}): SkillSource[] {
  const cwd = path.resolve(options?.cwd || process.cwd());
  const env = options?.env || process.env;
  const homeDir = options.homeDir || env.USERPROFILE || os.homedir();
  const projectCandidates = Array.from(new Set([cwd, path.resolve(cwd, '..', '..')]));
  const sources: SkillSource[] = [];
  const seen = new Set<string>();

  const add = (dir: string, origin: string) => {
    const resolved = path.resolve(dir);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) return;
    seen.add(key);
    sources.push({ path: resolved, origin, priority: sources.length });
  };

  if (options?.builtInDir) add(options.builtInDir, 'builtin');
  for (const projectRoot of projectCandidates) {
    add(path.join(projectRoot, '.agents', 'skills'), 'project-agents');
    add(path.join(projectRoot, '.qoder', 'skills'), 'project-qoder');
  }
  add(path.join(homeDir, '.agents', 'skills'), 'user-agents');
  add(path.join(homeDir, '.qoder-cn', 'skills'), 'user-qoder');
  for (const projectRoot of projectCandidates) {
    add(path.join(projectRoot, 'skills'), 'legacy-project');
  }

  const configured = String(env.SKILLS_DIR || '').trim();
  if (configured) {
    configured
      .split(path.delimiter)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .forEach((entry) => add(path.resolve(cwd, entry), 'configured'));
  }

  return sources;
}

export function loadSkillsFromDirectory(
  dirPath: string,
  logger: Logger,
  diagnostics: SkillDiagnostic[] = [],
  source?: Partial<SkillSource>,
): SkillDefinition[] {
  const resolvedDir = path.resolve(dirPath);
  const origin = source?.origin || 'external';
  if (!fs.existsSync(resolvedDir)) {
    logger.warn(`Skills directory not found: ${resolvedDir}`);
    return [];
  }

  const skillSource: SkillSource = {
    path: resolvedDir,
    origin,
    priority: source?.priority ?? 0,
  };
  const skillFiles: Array<{ file: string; dir: string }> = [];
  if (fs.existsSync(path.join(resolvedDir, 'SKILL.md'))) {
    skillFiles.push({ file: path.join(resolvedDir, 'SKILL.md'), dir: resolvedDir });
  } else {
    for (const entry of fs.readdirSync(resolvedDir, { withFileTypes: true })) {
      const skillDir = path.join(resolvedDir, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          if (!fs.statSync(skillDir).isDirectory()) continue;
        } catch {
          continue;
        }
      } else if (!entry.isDirectory()) {
        continue;
      }
      const skillFile = path.join(skillDir, 'SKILL.md');
      if (fs.existsSync(skillFile)) skillFiles.push({ file: skillFile, dir: skillDir });
    }
  }

  const skills: SkillDefinition[] = [];
  for (const { file, dir } of skillFiles) {
    try {
      const definition = parseSkill(file, dir, skillSource, diagnostics);
      skills.push(definition);
      logger.log(`Loaded skill: ${definition.id} source=${dir}`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      diagnostics.push({ level: 'error', source: file, message });
      logger.warn(`Failed to load skill from ${dir}: ${message}`);
    }
  }
  return skills;
}

function parseSkill(
  skillMdPath: string,
  skillDir: string,
  source: SkillSource,
  diagnostics: SkillDiagnostic[],
): SkillDefinition {
  const raw = fs.readFileSync(skillMdPath, 'utf-8');
  const { data: frontmatter } = matter(raw) as { data: Frontmatter };
  const dirName = path.basename(skillDir);
  const rawName = asOptionalString(frontmatter.name);
  const description = asOptionalString(frontmatter.description);

  if (!rawName) throw new Error('Missing required frontmatter field: name');
  if (rawName.length > MAX_NAME_LENGTH) {
    throw new Error(`name exceeds ${MAX_NAME_LENGTH} characters`);
  }
  if (!description) throw new Error('Missing required frontmatter field: description');
  if (/[\r\n]/.test(description)) throw new Error('description must be a single-line string');
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw new Error(`description exceeds ${MAX_DESCRIPTION_LENGTH} characters`);
  }

  const rawId = asOptionalString(frontmatter.id);
  const legacyFormat = !SLUG_PATTERN.test(rawName) || Boolean(rawId);
  const id = SLUG_PATTERN.test(rawName)
    ? rawName
    : rawId && SLUG_PATTERN.test(rawId)
      ? rawId
      : dirName;
  if (!SLUG_PATTERN.test(id)) throw new Error(`Invalid skill name: ${rawName}`);
  if (SLUG_PATTERN.test(rawName) && rawName !== dirName && !rawId) {
    throw new Error(`Skill name "${rawName}" does not match directory "${dirName}"`);
  }
  if (legacyFormat) {
    diagnostics.push({
      level: 'warning',
      source: skillMdPath,
      message: `Legacy skill metadata adapted as "${id}"; use name: ${id} and metadata.lingxi`,
    });
  }

  const metadata = isRecord(frontmatter.metadata) ? frontmatter.metadata : {};
  const hasLingxiNamespace = Object.prototype.hasOwnProperty.call(metadata, 'lingxi');
  const lingxi = hasLingxiNamespace && isRecord(metadata.lingxi) ? metadata.lingxi : {};
  if (hasLingxiNamespace && !isRecord(metadata.lingxi)) {
    diagnostics.push({
      level: 'warning',
      source: skillMdPath,
      message: 'metadata.lingxi must be an object; extension fields were ignored',
    });
  }
  const usesLegacyFields = LINGXI_FIELDS.some((field) => frontmatter[field] !== undefined);
  if (usesLegacyFields && !hasLingxiNamespace) {
    diagnostics.push({
      level: 'warning',
      source: skillMdPath,
      message: 'Top-level Lingxi fields are deprecated; move them under metadata.lingxi',
    });
  }
  const extension = hasLingxiNamespace ? lingxi : frontmatter;
  const ageGroups = asStringArray(extension.ageGroups, undefined)?.filter(isAgeGroup);
  const declaredTools = [
    ...asStringArray(frontmatter.tools, []),
    ...parseAllowedTools(frontmatter['allowed-tools']),
  ];

  return {
    id,
    sourceDir: skillDir,
    source,
    name: legacyFormat && rawName !== id ? rawName : asOptionalString(frontmatter.title) || id,
    title: legacyFormat && rawName !== id ? rawName : undefined,
    description,
    triggers: asStringArray(extension.triggers, []),
    variables: parseVariables(extension.variables),
    requiredTools: asStringArray(extension.requiredTools, undefined),
    allowedTools: declaredTools.length > 0 ? declaredTools : undefined,
    whenToUse: asOptionalString(frontmatter.when_to_use || frontmatter.whenToUse),
    argumentHint: asOptionalString(frontmatter['argument-hint']),
    arguments: Array.isArray(frontmatter.arguments) ? frontmatter.arguments : undefined,
    model: asOptionalString(frontmatter.model),
    metadata,
    chainTo: asOptionalString(extension.chainTo),
    ageGroups: ageGroups as AgeGroup[] | undefined,
    resources: indexSkillResources(skillDir),
  };
}

export function indexSkillResources(skillDir: string): SkillResource[] {
  const resources: SkillResource[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 5 || resources.length >= MAX_RESOURCE_ENTRIES) return;
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (resources.length >= MAX_RESOURCE_ENTRIES) return;
      if (entry.isSymbolicLink()) continue;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
        walk(absolute, depth + 1);
        continue;
      }
      if (!entry.isFile() || entry.name === 'SKILL.md') continue;
      const relative = path.relative(skillDir, absolute).split(path.sep).join('/');
      const stat = fs.statSync(absolute);
      resources.push({ path: relative, kind: resourceKind(relative), size: stat.size });
    }
  };
  walk(skillDir, 0);
  return resources;
}

export function loadSkillBody(skillDir: string): string {
  const raw = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf-8');
  return matter(raw).content.trim();
}

export function loadSkillRules(skillDir: string): SkillRule[] {
  const rulesDir = path.join(skillDir, 'rules');
  if (!fs.existsSync(rulesDir) || fs.lstatSync(rulesDir).isSymbolicLink()) return [];
  return fs
    .readdirSync(rulesDir)
    .filter((file) => {
      const filePath = path.join(rulesDir, file);
      const stat = fs.lstatSync(filePath);
      return file.endsWith('.md') && stat.isFile() && !stat.isSymbolicLink();
    })
    .sort()
    .map((file) => ({
      name: file,
      path: `rules/${file}`,
      content: fs.readFileSync(path.join(rulesDir, file), 'utf-8').trim(),
    }));
}

export function readSkillResource(
  skillDir: string,
  resources: SkillResource[] | undefined,
  relativePath: string,
  options?: { offset?: number; limit?: number },
): SkillResourceContent {
  const normalized = String(relativePath || '')
    .trim()
    .replace(/\\/g, '/');
  if (!normalized || path.posix.isAbsolute(normalized) || path.win32.isAbsolute(normalized)) {
    throw new Error('Resource path must be relative to the skill directory');
  }
  const segments = normalized.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error('Resource path traversal is not allowed');
  }
  if (!resources?.some((resource) => resource.path === normalized)) {
    throw new Error(`Resource is not indexed by this skill: ${normalized}`);
  }

  const root = fs.realpathSync(skillDir);
  const target = fs.realpathSync(path.join(root, ...segments));
  const relative = path.relative(root, target);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Resource path escapes the skill directory');
  }
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw new Error('Resource path must point to a file');
  if (stat.size > MAX_RESOURCE_BYTES) {
    throw new Error(`Resource too large: ${stat.size} bytes (max ${MAX_RESOURCE_BYTES})`);
  }
  if (BINARY_EXTENSIONS.has(path.extname(target).toLowerCase())) {
    throw new Error('Binary resources cannot be read as text');
  }

  const buffer = fs.readFileSync(target);
  if (buffer.includes(0)) throw new Error('Binary resources cannot be read as text');
  const text = buffer.toString('utf-8');
  const totalChars = text.length;
  const offset = Math.max(0, Math.trunc(Number(options?.offset) || 0));
  const limit = Math.min(
    MAX_RESOURCE_CHARS,
    Math.max(1, Math.trunc(Number(options?.limit) || MAX_RESOURCE_CHARS)),
  );
  const end = Math.min(totalChars, offset + limit);
  if (offset > totalChars) throw new Error('Resource offset is beyond the end of the file');
  const nextOffset = end < totalChars ? end : undefined;
  return {
    path: normalized,
    content: text.slice(offset, end),
    size: stat.size,
    totalChars,
    offset,
    nextOffset,
    truncated: nextOffset !== undefined,
  };
}

function parseVariables(raw: unknown): SkillVariable[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((value): value is Record<string, unknown> => isRecord(value) && Boolean(value.name))
    .map((value) => ({
      name: String(value.name),
      type: (['string', 'number', 'boolean'].includes(String(value.type))
        ? String(value.type)
        : 'string') as SkillVariable['type'],
      required: value.required !== false,
      defaultValue: value.defaultValue,
      description: String(value.description || ''),
    }));
}

function asStringArray(value: unknown, fallback: string[] | undefined): string[] | undefined {
  if (!Array.isArray(value)) return fallback;
  return value.map((entry) => String(entry).trim()).filter(Boolean);
}

function parseAllowedTools(value: unknown): string[] {
  if (Array.isArray(value)) return asStringArray(value, []) || [];
  if (typeof value === 'string') return value.split(/\s+/).filter(Boolean);
  return [];
}

function asOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.trim() || undefined;
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isAgeGroup(value: string): boolean {
  return value === '3-4' || value === '5-6';
}

function resourceKind(relativePath: string): SkillResource['kind'] {
  const root = relativePath.split('/')[0];
  if (root === 'references') return 'reference';
  if (root === 'scripts') return 'script';
  if (root === 'assets') return 'asset';
  if (root === 'rules') return 'rule';
  return 'document';
}
