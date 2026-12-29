import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  UseGuards,
  Request,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ParentService } from './parent.service';
import { UsersService } from '../users/users.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  CASUAL_TOOL_CATALOG,
  isCasualToolName,
  parseCasualToolsEnv,
} from '../../common/policy/casual-tools';

@ApiTags('家长控制')
@Controller('parent')
export class ParentController {
  constructor(
    private parentService: ParentService,
    private usersService: UsersService,
    private configService: ConfigService,
  ) {}

  @Get('controls/:parentId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '获取家长控制设置' })
  async getControls(@Param('parentId') parentId: string, @Request() req: any) {
    const ownParentId = this.assertOwnParent(req, parentId);
    return this.parentService.getByParent(ownParentId);
  }

  @Post('controls')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '创建家长控制' })
  async create(@Body() body: { parentId?: number; childId: number }, @Request() req: any) {
    const parentId = this.assertOwnParent(req, body?.parentId);
    const childId = Number(body?.childId);
    if (!Number.isInteger(childId) || childId < 0) {
      throw new BadRequestException('childId 无效');
    }
    if (childId !== 0) {
      await this.assertParentChildAccess(req, childId);
    }
    return this.parentService.create(parentId, childId);
  }

  @Patch('controls/:parentId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '更新家长控制设置' })
  async update(@Param('parentId') parentId: string, @Body() body: any, @Request() req: any) {
    const ownParentId = this.assertOwnParent(req, parentId);
    if (body?.parentId !== undefined && Number(body.parentId) !== ownParentId) {
      throw new ForbiddenException('无权操作其他家长的设置');
    }

    // 防止通过请求体改写归属字段或主键
    const updateData = { ...(body || {}) };
    delete updateData.parentId;
    delete updateData.id;
    delete updateData.uuid;
    delete updateData.createdAt;
    delete updateData.updatedAt;

    if (updateData.childId !== undefined) {
      const childId = Number(updateData.childId);
      if (!Number.isInteger(childId) || childId < 0) {
        throw new BadRequestException('childId 无效');
      }
      if (childId !== 0) {
        await this.assertParentChildAccess(req, childId);
      }
      updateData.childId = childId;
    }

    // Find or create controls for this parent
    const controls = await this.parentService.getByParent(ownParentId);
    if (controls.id === 0) {
      // No existing controls — create with defaults including required fields
      const created = await this.parentService.createWithDefaults(ownParentId);
      if (Object.keys(updateData).length > 0) {
        return this.parentService.update(created.id, updateData);
      }
      return created;
    }
    return this.parentService.update(controls.id, updateData);
  }

  @Get('controls/child/:childId/casual-tools')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '获取孩子的碎碎念可用工具与当前设置' })
  async getCasualTools(@Param('childId') childId: string, @Request() req: any) {
    const id = +childId;
    await this.assertParentChildAccess(req, id);
    const override = await this.parentService.getCasualTools(id);
    const def = parseCasualToolsEnv(this.configService.get<string>('CASUAL_ALLOWED_TOOLS'));
    return {
      available: CASUAL_TOOL_CATALOG,
      default: def,
      override, // null = 跟随默认
      effective: override ?? def,
    };
  }

  @Patch('controls/child/:childId/casual-tools')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '设置孩子的碎碎念可用工具（tools=null 表示跟随默认）' })
  async setCasualTools(
    @Param('childId') childId: string,
    @Body() body: { tools: string[] | null },
    @Request() req: any,
  ) {
    const id = +childId;
    await this.assertParentChildAccess(req, id);
    const tools = body?.tools;
    if (tools !== null && !Array.isArray(tools)) {
      throw new BadRequestException('tools 必须是数组或 null');
    }
    let normalized: string[] | null = null;
    if (Array.isArray(tools)) {
      const invalid = tools.filter((t) => !isCasualToolName(t));
      if (invalid.length > 0) {
        throw new BadRequestException(`不支持的工具: ${invalid.join(', ')}`);
      }
      normalized = Array.from(new Set(tools));
    }
    const control = await this.parentService.setCasualTools(req.user.sub, id, normalized);
    return { override: control.casualTools };
  }

  private assertOwnParent(req: any, requestedParentId?: number | string): number {
    if (req.user?.type !== 'parent') {
      throw new ForbiddenException('仅家长可操作家长控制');
    }
    const ownParentId = Number(req.user?.sub);
    if (!Number.isInteger(ownParentId) || ownParentId <= 0) {
      throw new ForbiddenException('无访问权限');
    }
    if (
      requestedParentId !== undefined &&
      requestedParentId !== null &&
      Number(requestedParentId) !== ownParentId
    ) {
      throw new ForbiddenException('无权操作其他家长的设置');
    }
    return ownParentId;
  }

  private async assertParentChildAccess(req: any, childId: number) {
    if (req.user?.type !== 'parent') {
      throw new ForbiddenException('仅家长可配置碎碎念工具');
    }
    const canAccess = await this.usersService.canAccessChild(req.user.sub, req.user.type, childId);
    if (!canAccess) throw new ForbiddenException('无权访问该孩子');
  }
}
