/**
 * LoadSkillTool — lets the LLM load skill content on demand.
 *
 * Instead of injecting all skill bodies into the system prompt upfront,
 * the LLM sees a compact skill index and calls this tool when it needs
 * the full instructions for a specific skill.
 */

import { Injectable, Logger } from '@nestjs/common';
import { BaseTool } from '../base-tool';
import { RegisterTool } from '../decorators/register-tool';
import type { ToolMetadata, ToolResult, ToolExecutionContext } from '../../core';
import { SkillRegistryService } from '../../skills/skill-registry.service';

type LoadSkillArgs = {
  skillId: string;
};

@Injectable()
@RegisterTool()
export class LoadSkillTool extends BaseTool<LoadSkillArgs, string> {
  private readonly logger = new Logger(LoadSkillTool.name);

  readonly metadata: ToolMetadata = {
    name: 'loadSkill',
    description:
      '加载指定技能的完整指导内容和资源索引。需要阅读 references、scripts 或 rules 中的文件时，再调用 readSkillResource。',
    inputSchema: {
      type: 'object',
      properties: {
        skillId: {
          type: 'string',
          description: "技能 ID（如 'remotion-video-creation', 'hyperframes', 'gsap'）",
        },
      },
      required: ['skillId'],
    },
    concurrencySafe: true,
    readOnly: true,
    requiresChildId: false,
    requiresParentId: false,
    requiresAgeGroup: false,
  };

  constructor(private readonly skillRegistry: SkillRegistryService) {
    super();
  }

  async execute(args: LoadSkillArgs, context: ToolExecutionContext): Promise<ToolResult<string>> {
    const skillId = args?.skillId?.trim();
    if (!skillId) return this.fail('skillId is required');

    const allowedSkillIds = context?.extra?.allowedSkillIds;
    if (!this.skillRegistry.canAccessSkill(skillId, allowedSkillIds)) {
      return this.fail(`Skill is not allowed for this agent: "${skillId}"`);
    }
    const skill = this.skillRegistry.get(skillId);
    if (!skill) {
      const available = this.skillRegistry
        .getSkillsForAgent(Array.isArray(allowedSkillIds) ? allowedSkillIds : undefined)
        .map((item) => item.definition.id)
        .join(', ');
      return this.fail(`Skill not found: "${skillId}". Available: ${available}`);
    }
    const ageGroups = skill.definition.ageGroups;
    if (
      ageGroups?.length &&
      context?.ageGroup !== 'parent' &&
      !ageGroups.includes(context?.ageGroup as (typeof ageGroups)[number])
    ) {
      return this.fail(`Skill "${skillId}" does not apply to age group ${context?.ageGroup}`);
    }

    skill.ensureContentLoaded?.();

    const def = skill.definition;
    const parts: string[] = [];
    if (def.body) parts.push(def.body);
    if (def.rules && def.rules.length > 0) {
      for (const rule of def.rules) {
        parts.push(`---\n## Rule: ${rule.name}\n\n${rule.content}`);
      }
    }
    if (parts.length === 0) return this.fail(`Skill "${skillId}" has no content.`);

    const resources = (def.resources || [])
      .map((resource) => `- ${resource.path} (${resource.kind}, ${resource.size} bytes)`)
      .join('\n');
    const header = [
      `Skill: ${def.id}`,
      def.description,
      resources
        ? `Resources (read on demand with readSkillResource):\n${resources}`
        : 'Resources: none',
    ].join('\n\n');
    this.logger.log(`Loaded skill content: ${skillId} (${parts.join('').length} chars)`);
    return this.ok(`${header}\n\n---\n\n${parts.join('\n\n')}`);
  }
}
