import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Post,
  Put,
  Request,
  HttpException,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  ParentLlmConfigService,
  SaveParentLlmConfigInput,
  TestParentLlmConfigInput,
} from './parent-llm-config.service';
import { TestRateLimiter } from './test-rate-limiter';

@ApiTags('家长模型接入')
@Controller('parent/llm-config')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class ParentLlmConfigController {
  // Per-process limit: at most 5 connectivity tests per parent per minute.
  private readonly testLimiter = new TestRateLimiter(5, 60_000);

  constructor(private readonly service: ParentLlmConfigService) {}

  private ownParentId(req: any): number {
    const user = req?.user;
    if (!user || user.type !== 'parent') {
      throw new ForbiddenException('仅家长账号可管理模型接入配置');
    }
    const parentId = Number(user.sub);
    if (!Number.isInteger(parentId) || parentId <= 0) {
      throw new ForbiddenException('无效的家长账号');
    }
    return parentId;
  }

  /** Reject an explicit foreign parentId instead of silently ignoring it. */
  private assertBodyParent(body: any, parentId: number): void {
    if (body?.parentId !== undefined && body?.parentId !== null && Number(body.parentId) !== parentId) {
      throw new ForbiddenException('无权操作其他家长的模型配置');
    }
  }

  @Get()
  @ApiOperation({ summary: '获取当前家长的模型接入配置（不含 Key 明文）' })
  async get(@Request() req: any) {
    return this.service.getView(this.ownParentId(req));
  }

  @Put()
  @ApiOperation({ summary: '保存或更新当前家长的模型接入配置' })
  async save(@Request() req: any, @Body() body: SaveParentLlmConfigInput) {
    const parentId = this.ownParentId(req);
    this.assertBodyParent(body, parentId);
    return this.service.save(parentId, body ?? {});
  }

  @Delete()
  @ApiOperation({ summary: '清除当前家长的模型接入配置' })
  async remove(@Request() req: any) {
    return this.service.remove(this.ownParentId(req));
  }

  @Post('test')
  @ApiOperation({ summary: '测试模型接口连通性（15 秒超时）' })
  async test(@Request() req: any, @Body() body: TestParentLlmConfigInput) {
    const parentId = this.ownParentId(req);
    this.assertBodyParent(body, parentId);
    if (!this.testLimiter.allow(String(parentId))) {
      throw new HttpException('测试过于频繁，请一分钟后再试', HttpStatus.TOO_MANY_REQUESTS);
    }
    return this.service.testConnection(parentId, body ?? {});
  }
}
