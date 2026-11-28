import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type {
  AgeGroup,
  ISkill,
  ISkillRegistry,
  SkillDefinition,
  SkillDiagnostic,
  SkillExecutionContext,
  SkillResourceContent,
  SkillSource,
} from '../core';
import {
  discoverSkillDirectories,
  loadSkillBody,
  loadSkillRules,
  loadSkillsFromDirectory,
  readSkillResource,
} from './markdown-skill-loader';
import * as path from 'path';
import { existsSync } from 'fs';

const INTENT_STOP_WORDS = new Set([
  'about',
  'after',
  'also',
  'asked',
  'asks',
  'because',
  'been',
  'before',
  'being',
  'create',
  'from',
  'have',
  'into',
  'just',
  'like',
  'make',
  'more',
  'most',
  'only',
  'other',
  'over',
  'same',
  'should',
  'some',
  'such',
  'than',
  'that',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'under',
  'use',
  'user',
  'using',
  'very',
  'want',
  'wants',
  'what',
  'when',
  'where',
  'which',
  'while',
  'will',
  'with',
  'would',
  'your',
  '当用户',
  '需要',
  '进行',
  '使用',
  '工作',
  '内容',
  '技能',
]);

@Injectable()
export class SkillRegistryService implements ISkillRegistry, OnModuleInit {
  private readonly logger = new Logger(SkillRegistryService.name);
  private readonly skills: Map<string, ISkill> = new Map();
  private readonly diagnostics: SkillDiagnostic[] = [];

  async onModuleInit(): Promise<void> {
    const builtInDir = path.join(__dirname, 'definitions');
    const sources = discoverSkillDirectories({ builtInDir });
    await this.loadSkillDirectories(sources.filter((source) => existsSync(source.path)));
    const errors = this.diagnostics.filter((diagnostic) => diagnostic.level === 'error').length;
    this.logger.log(
      `Skill registry initialized: ${this.skills.size} skills, ${errors} load errors`,
    );
  }

  register(skill: ISkill): void {
    const existing = this.skills.get(skill.definition.id);
    if (existing) {
      const message = `Overwriting skill ${skill.definition.id} from ${
        existing.definition.source?.origin || existing.definition.sourceDir || 'unknown'
      } to ${skill.definition.source?.origin || skill.definition.sourceDir || 'unknown'}`;
      this.diagnostics.push({
        level: 'warning',
        source: skill.definition.sourceDir || skill.definition.id,
        message,
      });
      this.logger.warn(message);
    }
    this.skills.set(skill.definition.id, skill);
  }

  get(id: string): ISkill | undefined {
    return this.skills.get(id);
  }

  getAll(): ISkill[] {
    return Array.from(this.skills.values());
  }

  getDiagnostics(): SkillDiagnostic[] {
    return this.diagnostics.map((diagnostic) => ({ ...diagnostic }));
  }

  canAccessSkill(id: string, allowedSkillIds?: string[]): boolean {
    if (!Array.isArray(allowedSkillIds)) return false;
    return allowedSkillIds.includes('*') || allowedSkillIds.includes(id);
  }

  findByTrigger(keyword: string): ISkill[] {
    const normalized = String(keyword || '')
      .trim()
      .toLowerCase();
    if (!normalized) return [];
    return this.getAll().filter((skill) =>
      skill.definition.triggers.some((trigger) => {
        const candidate = trigger.toLowerCase();
        return normalized.includes(candidate) || candidate.includes(normalized);
      }),
    );
  }

  async loadSkillDirectories(dirPaths: Array<string | SkillSource>): Promise<void> {
    for (const entry of dirPaths) {
      const source: SkillSource =
        typeof entry === 'string' ? { path: entry, origin: 'external', priority: 0 } : entry;
      const definitions = loadSkillsFromDirectory(
        source.path,
        this.logger,
        this.diagnostics,
        source,
      );
      for (const definition of definitions) {
        this.register(new MarkdownSkill(definition));
      }
    }
  }

  getSkillsForAgent(allowedSkills?: string[], ageGroup?: AgeGroup | 'parent'): ISkill[] {
    if (!allowedSkills || allowedSkills.length === 0) return [];
    const skills = allowedSkills.includes('*')
      ? this.getAll()
      : allowedSkills
          .map((id) => this.skills.get(id))
          .filter((skill): skill is ISkill => Boolean(skill));
    return skills.filter((skill) => {
      const groups = skill.definition.ageGroups;
      return !groups?.length || !ageGroup || ageGroup === 'parent' || groups.includes(ageGroup);
    });
  }

  findByIntent(input: string, allowedSkills?: string[], ageGroup?: AgeGroup | 'parent'): ISkill[] {
    const normalized = String(input || '')
      .trim()
      .toLowerCase();
    if (!normalized) return [];
    const inputTokens = intentTokens(normalized);
    return this.getSkillsForAgent(allowedSkills, ageGroup)
      .map((skill) => ({ skill, score: intentScore(skill.definition, normalized, inputTokens) }))
      .filter((match) => match.score > 0)
      .sort(
        (a, b) => b.score - a.score || a.skill.definition.id.localeCompare(b.skill.definition.id),
      )
      .map((match) => match.skill);
  }
}

class MarkdownSkill implements ISkill {
  readonly definition: SkillDefinition;
  private bodyLoaded = false;
  private rulesLoaded = false;

  constructor(definition: SkillDefinition) {
    this.definition = definition;
  }

  ensureContentLoaded(): void {
    const dir = this.definition.sourceDir;
    if (!dir) return;
    if (!this.bodyLoaded) {
      this.definition.body = loadSkillBody(dir) || undefined;
      this.bodyLoaded = true;
    }
    if (!this.rulesLoaded) {
      const rules = loadSkillRules(dir);
      this.definition.rules = rules.length > 0 ? rules : undefined;
      this.rulesLoaded = true;
    }
  }

  readResource(
    relativePath: string,
    options?: { offset?: number; limit?: number },
  ): SkillResourceContent {
    if (!this.definition.sourceDir) throw new Error('Skill has no source directory');
    return readSkillResource(
      this.definition.sourceDir,
      this.definition.resources,
      relativePath,
      options,
    );
  }

  async execute(variables: Record<string, unknown>, context: SkillExecutionContext): Promise<any> {
    return { definition: this.definition, variables, context };
  }
}

function intentScore(definition: SkillDefinition, input: string, inputTokens: Set<string>): number {
  let score = 0;
  for (const trigger of definition.triggers) {
    const candidate = trigger.trim().toLowerCase();
    if (candidate.length >= 2 && (input.includes(candidate) || candidate.includes(input))) {
      score = Math.max(score, 100 + candidate.length);
    }
  }
  const name = definition.id.replace(/-/g, ' ');
  if (input.includes(definition.id.toLowerCase()) || input.includes(name)) score += 80;

  const descriptionTokens = intentTokens(`${definition.description} ${definition.whenToUse || ''}`);
  const shared = [...inputTokens].filter((token) => descriptionTokens.has(token));
  if (shared.length > 0) {
    score += inputTokens.size === 1 && shared.length === 1 ? 5 : shared.length * 2;
  }
  return score;
}

function intentTokens(input: string): Set<string> {
  const tokens = new Set<string>();
  for (const word of input.toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) || []) {
    if (!INTENT_STOP_WORDS.has(word)) tokens.add(word);
  }
  for (const sequence of input.match(/[\u3400-\u9fff]+/g) || []) {
    if (sequence.length <= 2) {
      if (!INTENT_STOP_WORDS.has(sequence)) tokens.add(sequence);
      continue;
    }
    for (let index = 0; index < sequence.length - 1; index += 1) {
      const token = sequence.slice(index, index + 2);
      if (!INTENT_STOP_WORDS.has(token)) tokens.add(token);
    }
  }
  return tokens;
}
