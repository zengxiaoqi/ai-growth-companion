/**
 * Skill interface — defines pluggable, reusable capability templates.
 *
 * Skills are higher-level than tools. They combine:
 * - A prompt template with variable placeholders
 * - A set of required tools
 * - Optional chaining to other skills
 *
 * Skills can be defined as JSON/YAML files and loaded at runtime,
 * enabling zero-code capability extensions.
 */

import type { AgeGroup } from '../types';
import type { ExecutionResult } from './agent.interface';

/** A variable expected by a skill's prompt template */
export interface SkillVariable {
  name: string;
  type: 'string' | 'number' | 'boolean';
  required: boolean;
  defaultValue?: unknown;
  description: string;
}

/** A supporting rule file within a skill directory */
export interface SkillRule {
  /** Rule file name (e.g. "audio.md") */
  name: string;
  /** Skill-relative path using forward slashes */
  path?: string;
  /** Rule file content (Markdown) */
  content: string;
}

export type SkillResourceKind = 'reference' | 'script' | 'asset' | 'rule' | 'document';

export interface SkillResource {
  path: string;
  kind: SkillResourceKind;
  size: number;
}

export interface SkillDiagnostic {
  level: 'warning' | 'error';
  source: string;
  message: string;
}

export interface SkillSource {
  path: string;
  origin: string;
  priority: number;
}

export interface SkillResourceContent {
  path: string;
  content: string;
  size: number;
  totalChars: number;
  offset: number;
  nextOffset?: number;
  truncated: boolean;
}

/** Static definition of a skill — can be loaded from Markdown or JSON */
export interface SkillDefinition {
  /** Canonical skill identifier (the standard frontmatter name) */
  id: string;
  /** Filesystem directory this skill was loaded from, when available */
  sourceDir?: string;
  /** Discovery source and precedence */
  source?: SkillSource;
  /** Human-readable display name */
  name: string;
  /** Standard skill title when a legacy display name was adapted */
  title?: string;
  /** What this skill does and when to use it */
  description: string;
  /** Keywords/patterns that trigger this skill */
  triggers: string[];
  /** @deprecated Use body for Markdown skills */
  promptTemplate?: string;
  /** Markdown body content (replaces promptTemplate) */
  body?: string;
  /** Variables expected by the template */
  variables: SkillVariable[];
  /** Tools this skill requires */
  requiredTools?: string[];
  /** Tools declared by the skill; advisory only, never a permission grant */
  allowedTools?: string[];
  /** Optional routing hint retained from generic skill metadata */
  whenToUse?: string;
  argumentHint?: string;
  arguments?: unknown[];
  model?: string;
  /** Unmodified standard frontmatter metadata */
  metadata?: Record<string, unknown>;
  /** Chain to another skill after completion */
  chainTo?: string;
  /** Age groups this skill applies to (empty = all) */
  ageGroups?: AgeGroup[];
  /** Supporting rule files from rules/ directory */
  rules?: SkillRule[];
  /** Skill-relative resources discovered without loading their contents */
  resources?: SkillResource[];
}

/** Context available during skill execution */
export interface SkillExecutionContext {
  childId?: number;
  parentId?: number;
  ageGroup: AgeGroup | 'parent';
  conversationId: string;
}

/** The skill interface */
export interface ISkill {
  /** This skill's static definition */
  readonly definition: SkillDefinition;
  /**
   * Execute the skill with the provided variables and context.
   * Returns the LLM-generated result.
   */
  execute(
    variables: Record<string, unknown>,
    context: SkillExecutionContext,
  ): Promise<ExecutionResult>;
  /** Ensure body + rules are loaded (lazy-load for Markdown skills) */
  ensureContentLoaded?(): void;
  /** Read a text resource relative to the skill directory */
  readResource?(
    relativePath: string,
    options?: { offset?: number; limit?: number },
  ): SkillResourceContent;
}
