import { Injectable, Logger } from '@nestjs/common';
import { BaseTool } from '../base-tool';
import { RegisterTool } from '../decorators/register-tool';
import type { ToolMetadata, ToolResult, ToolExecutionContext } from '../../core';
import { SkillRegistryService } from '../../skills/skill-registry.service';

type ReadSkillResourceArgs = {
  skillId: string;
  path: string;
  offset?: number;
  limit?: number;
};

@Injectable()
@RegisterTool()
export class ReadSkillResourceTool extends BaseTool<ReadSkillResourceArgs> {
  private readonly logger = new Logger(ReadSkillResourceTool.name);

  readonly metadata: ToolMetadata = {
    name: 'readSkillResource',
    description:
      '按技能 ID 和技能内相对路径读取 references、scripts、rules 或文档资源。返回分页文本，二进制资源不能读取。',
    inputSchema: {
      type: 'object',
      properties: {
        skillId: { type: 'string', description: '技能 ID' },
        path: { type: 'string', description: '技能目录内的相对路径，如 references/workflow.md' },
        offset: { type: 'integer', minimum: 0, description: '字符偏移，默认 0' },
        limit: { type: 'integer', minimum: 1, maximum: 3000, description: '最多返回字符数' },
      },
      required: ['skillId', 'path'],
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

  async execute(args: ReadSkillResourceArgs, context: ToolExecutionContext): Promise<ToolResult> {
    const skillId = args?.skillId?.trim();
    const resourcePath = args?.path?.trim();
    if (!skillId || !resourcePath) return this.fail('skillId and path are required');
    if (!this.skillRegistry.canAccessSkill(skillId, context?.extra?.allowedSkillIds)) {
      return this.fail(`Skill is not allowed for this agent: "${skillId}"`);
    }

    const skill = this.skillRegistry.get(skillId);
    if (!skill?.readResource) return this.fail(`Skill resource is unavailable: "${skillId}"`);
    const ageGroups = skill.definition.ageGroups;
    if (
      ageGroups?.length &&
      context?.ageGroup !== 'parent' &&
      !ageGroups.includes(context?.ageGroup as (typeof ageGroups)[number])
    ) {
      return this.fail(`Skill "${skillId}" does not apply to age group ${context?.ageGroup}`);
    }

    try {
      const result = skill.readResource(resourcePath, {
        offset: args.offset,
        limit: args.limit,
      });
      this.logger.log(
        `Read skill resource: ${skillId}/${result.path} offset=${result.offset} chars=${result.content.length}`,
      );
      return this.ok(result);
    } catch (error: unknown) {
      return this.fail(error instanceof Error ? error.message : String(error));
    }
  }
}
