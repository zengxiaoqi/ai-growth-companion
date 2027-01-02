import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Response } from 'express';
import { Repository } from 'typeorm';
import { Content } from '../../database/entities/content.entity';
import { VideoGenerationTask } from '../../database/entities/video-generation-task.entity';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { UsersService } from '../users/users.service';
import { LearningArchiveService, WrongQuestionReviewItem } from './learning-archive.service';
import { LessonContentService } from './lesson-content.service';
import { LessonVideoQueueService } from './lesson-video-queue.service';
import { videoTaskState } from './quick-video-task';
import { QuickVideoService } from './quick-video.service';
import { AssetGenService } from './asset-gen.service';
import { LearningService } from './learning.service';
import { LearningTrackerService } from './learning-tracker.service';
import type { VideoRenderEngine } from '../../database/entities/video-generation-task.entity';
import {
  StartLearningDto,
  CompleteLearningDto,
  RecordActivityDto,
  QuickVideoGenerateDto,
  GenerateDraftDto,
  SaveDraftDto,
  UpdateDraftDto,
  ModifyDraftDto,
  ConfirmLessonDto,
  CreateVideoTaskDto,
  ApproveVideoDto,
  CompleteStepDto,
} from './learning.dto';

@ApiTags('学习记录')
@Controller('learning')
export class LearningController {
  constructor(
    private readonly learningService: LearningService,
    private readonly learningTracker: LearningTrackerService,
    private readonly learningArchive: LearningArchiveService,
    private readonly lessonContentService: LessonContentService,
    private readonly lessonVideoQueue: LessonVideoQueueService,
    private readonly usersService: UsersService,
    @InjectRepository(Content)
    private readonly contentRepo: Repository<Content>,
    @InjectRepository(VideoGenerationTask)
    private readonly videoTaskRepo: Repository<VideoGenerationTask>,
    private readonly quickVideoService: QuickVideoService,
    private readonly assetGenService: AssetGenService,
  ) {}

  private async assertAccessToChild(req: any, childId: number): Promise<void> {
    const viewerId = req.user?.sub;
    const viewerType = req.user?.type;

    if (viewerType === 'child') {
      if (viewerId !== childId) {
        throw new ForbiddenException('无权查看其他学生的数据');
      }
      return;
    }

    if (viewerType === 'parent') {
      const child = await this.usersService.findById(childId);
      if (!child || child.parentId !== viewerId) {
        throw new ForbiddenException('仅可查看已关联孩子的数据');
      }
      return;
    }

    throw new ForbiddenException('无访问权限');
  }

  private resolveChildId(req: any, childId?: string): number {
    const viewerType = req.user?.type;
    const numeric = viewerType === 'child' ? Number(req.user?.sub) : Number(childId);

    if (!Number.isInteger(numeric) || numeric <= 0) {
      throw new BadRequestException('childId is required');
    }
    return numeric;
  }

  @Post('start')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '开始学习' })
  async start(@Request() req: any, @Body() body: StartLearningDto) {
    await this.assertAccessToChild(req, body.childId);
    return this.learningService.create(body.childId, body.contentId);
  }

  @Post('complete/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '完成学习' })
  async complete(@Request() req: any, @Param('id') id: string, @Body() body: CompleteLearningDto) {
    const record = await this.learningService.findById(+id);
    if (!record) return null;

    await this.assertAccessToChild(req, record.userId);
    if (record.status === 'completed') return record;
    const nowMs = Date.now();
    const startedAtMs = record.startedAt ? new Date(record.startedAt).getTime() : nowMs;
    const fallbackDurationSeconds = Math.max(1, Math.floor((nowMs - startedAtMs) / 1000));
    const requestedDuration =
      typeof body.durationSeconds === 'number' ? body.durationSeconds : null;
    const durationSeconds =
      requestedDuration && Number.isFinite(requestedDuration)
        ? Math.max(1, Math.floor(requestedDuration))
        : fallbackDurationSeconds;

    try {
      const content = await this.contentRepo.findOne({ where: { id: record.contentId } });
      const result = await this.learningTracker.recordActivity({
        type: 'content_completion',
        recordId: record.id,
        childId: record.userId,
        contentId: record.contentId,
        domain: content?.domain || 'language',
        score: body.score ?? record.score,
        durationSeconds,
        answers: body.answers,
        interactionData: body.interactionData,
      });
      return result.learningRecord;
    } catch (error) {
      // Preserve successful completion if a subsequent tracker side effect fails.
      const completed = await this.learningService.findById(record.id);
      if (completed?.status === 'completed') return completed;
      throw error;
    }
  }

  @Post('record-activity')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '记录互动学习活动（AI对话等）' })
  async recordActivity(@Request() req: any, @Body() body: RecordActivityDto) {
    await this.assertAccessToChild(req, body.childId);

    const reviewItems =
      (body.reviewItems as WrongQuestionReviewItem[] | undefined) ||
      ((body.interactionData?.reviewData || body.interactionData?.reviewItems) as
        | WrongQuestionReviewItem[]
        | undefined);

    const result = await this.learningTracker.recordActivity({
      type: 'interactive_activity',
      childId: body.childId,
      domain: body.domain || 'language',
      score: body.score,
      durationSeconds: body.durationSeconds,
      sessionId: body.sessionId,
      activityType: body.activityType,
      interactionData: body.interactionData,
      reviewItems,
      topic: body.topic,
    });

    return {
      success: true,
      recordId: result.learningRecord.id,
      abilityUpdated: result.abilityUpdated,
      achievementsAwarded: result.achievementsAwarded,
    };
  }

  @Get('history/:userId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '学习历史' })
  async history(
    @Request() req: any,
    @Param('userId') userId: string,
    @Query('limit') limit?: string,
  ) {
    await this.assertAccessToChild(req, +userId);
    return this.learningService.findByUser(+userId, +limit || 10);
  }

  @Get('today/:userId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '今日学习统计' })
  async today(@Request() req: any, @Param('userId') userId: string) {
    await this.assertAccessToChild(req, +userId);
    return this.learningService.getTodayStats(+userId);
  }

  @Get('today-detail/:userId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '今日学习统计（含来源分类）' })
  async todayDetail(@Request() req: any, @Param('userId') userId: string) {
    await this.assertAccessToChild(req, +userId);
    return this.learningService.getTodayStatsWithSources(+userId);
  }

  @Get('points/:childId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '学习点历史' })
  async getLearningPoints(
    @Request() req: any,
    @Param('childId') childId: string,
    @Query('domain') domain?: string,
    @Query('status') status?: 'cooldown' | 'available',
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const numericChildId = +childId;
    await this.assertAccessToChild(req, numericChildId);
    return this.learningArchive.getLearningPoints({
      childId: numericChildId,
      domain,
      status,
      from,
      to,
      page: page ? +page : undefined,
      limit: limit ? +limit : undefined,
    });
  }

  @Get('wrong-questions/:childId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '错题本' })
  async getWrongQuestions(
    @Request() req: any,
    @Param('childId') childId: string,
    @Query('domain') domain?: string,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const numericChildId = +childId;
    await this.assertAccessToChild(req, numericChildId);
    return this.learningArchive.getWrongQuestions({
      childId: numericChildId,
      domain,
      status,
      page: page ? +page : undefined,
      limit: limit ? +limit : undefined,
    });
  }

  // ─── Structured Lesson Endpoints ───────────────────────────────────

  @Get('lessons/drafts')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '获取当前孩子的课程草稿列表' })
  async getDraftLessons(
    @Request() req: any,
    @Query('childId') childId: string,
    @Query('includeFailed') includeFailed?: string,
  ) {
    if (req.user?.type !== 'parent') {
      throw new ForbiddenException('仅家长可查看课程草稿');
    }
    const numericChildId = Number(childId);
    if (!Number.isInteger(numericChildId) || numericChildId <= 0) {
      throw new BadRequestException('childId is required');
    }
    await this.assertAccessToChild(req, numericChildId);
    return this.lessonContentService.listDraftLessonsForChild(
      numericChildId,
      includeFailed === 'true',
    );
  }

  @Post('lessons/generate')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '一键生成结构化课程（四步学习）' })
  async generateLesson(@Request() req: any, @Body() body: GenerateDraftDto) {
    const parentId = req.user?.sub;
    const viewerType = req.user?.type;
    if (viewerType !== 'parent') {
      throw new ForbiddenException('仅家长可生成课程');
    }
    await this.assertAccessToChild(req, body.childId);

    return this.lessonContentService.generateDraft({
      ...body,
      parentId,
    });
  }

  @Post('lessons/draft')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '直接保存课程草稿（绕过LLM，纯CRUD）' })
  async createDraft(@Request() req: any, @Body() body: SaveDraftDto) {
    const parentId = req.user?.sub;
    if (req.user?.type !== 'parent') {
      throw new ForbiddenException('仅家长可创建课程草稿');
    }
    await this.assertAccessToChild(req, body.childId);

    if (!body.title?.trim()) {
      throw new BadRequestException('title is required');
    }

    return this.lessonContentService.saveDraftDirectly({
      title: body.title,
      subtitle: body.subtitle,
      domain: body.domain,
      topic: body.topic,
      ageGroup: body.ageGroup,
      difficulty: body.difficulty,
      durationMinutes: body.durationMinutes,
      content: body.content,
      childId: body.childId,
      parentId,
    });
  }

  @Put('lessons/:id/draft')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '直接更新课程草稿（绕过LLM，纯CRUD）' })
  async updateDraft(@Request() req: any, @Param('id') id: string, @Body() body: UpdateDraftDto) {
    if (req.user?.type !== 'parent') {
      throw new ForbiddenException('仅家长可修改课程草稿');
    }

    const content = await this.contentRepo.findOne({ where: { id: +id } });
    if (!content) throw new NotFoundException('Content not found');
    if (content.status !== 'draft') {
      throw new ForbiddenException('仅可修改草稿状态的课程');
    }
    await this.assertAccessToChild(req, content.childId!);

    return this.lessonContentService.updateDraftDirectly(+id, {
      title: body.title,
      subtitle: body.subtitle,
      domain: body.domain,
      topic: body.topic,
      ageGroup: body.ageGroup,
      difficulty: body.difficulty,
      durationMinutes: body.durationMinutes,
      content: body.content,
    });
  }

  @Post('lessons/:id/retry')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '重试失败的课程生成任务（原地重跑）' })
  async retryLessonGeneration(@Request() req: any, @Param('id') id: string) {
    if (req.user?.type !== 'parent') {
      throw new ForbiddenException('仅家长可重试课程生成');
    }
    const content = await this.contentRepo.findOne({ where: { id: +id } });
    if (!content) throw new NotFoundException('Content not found');
    await this.assertAccessToChild(req, content.childId!);
    return this.lessonContentService.retryGeneration(+id);
  }

  @Delete('lessons/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '删除课程草稿或失败的生成记录' })
  async deleteLessonDraft(@Request() req: any, @Param('id') id: string) {
    if (req.user?.type !== 'parent') {
      throw new ForbiddenException('仅家长可删除课程草稿');
    }
    const content = await this.contentRepo.findOne({ where: { id: +id } });
    if (!content) throw new NotFoundException('Content not found');
    await this.assertAccessToChild(req, content.childId!);
    return this.lessonContentService.deleteDraft(+id);
  }

  @Post('lessons/:id/modify')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '异步修改课程草稿（AI对话式修改，后台执行+前端轮询）' })
  async modifyLessonAsync(
    @Request() req: any,
    @Param('id') id: string,
    @Body() body: ModifyDraftDto,
  ) {
    const parentId = req.user?.sub;
    if (req.user?.type !== 'parent') {
      throw new ForbiddenException('仅家长可修改课程');
    }
    if (!body?.modification?.trim()) {
      throw new BadRequestException('modification is required');
    }
    const content = await this.contentRepo.findOne({ where: { id: +id } });
    if (!content) throw new NotFoundException('Content not found');
    await this.assertAccessToChild(req, content.childId!);
    return this.lessonContentService.startModification(+id, parentId, body.modification, {
      stepId: body.stepId,
    });
  }

  @Patch('lessons/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '修改课程草稿（同步，场景编辑保存用）' })
  async modifyLesson(@Request() req: any, @Param('id') id: string, @Body() body: ModifyDraftDto) {
    const parentId = req.user?.sub;
    if (req.user?.type !== 'parent') {
      throw new ForbiddenException('仅家长可修改课程');
    }
    if (!body?.modification?.trim()) {
      throw new BadRequestException('modification is required');
    }
    return this.lessonContentService.modifyDraft(+id, parentId, body.modification, {
      stepId: body.stepId,
    });
  }

  @Post('lessons/:id/confirm')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '确认并发布课程' })
  async confirmLesson(
    @Request() req: any,
    @Param('id') id: string,
    @Body() body: ConfirmLessonDto,
  ) {
    const parentId = req.user?.sub;
    if (req.user?.type !== 'parent') {
      throw new ForbiddenException('仅家长可确认课程');
    }
    await this.assertAccessToChild(req, body.childId);
    return this.lessonContentService.confirmAndPublish(+id, parentId, body.childId);
  }

  @Get('lessons/:id/progress')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '查询课程步骤进度' })
  async getLessonProgress(
    @Request() req: any,
    @Param('id') id: string,
    @Query('childId') childId: string,
  ) {
    const numericChildId = +childId;
    await this.assertAccessToChild(req, numericChildId);
    return this.lessonContentService.getLessonProgress(+id, numericChildId);
  }

  @Post('lessons/:id/teaching-video/tasks')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '创建教学视频生成任务（异步）' })
  async enqueueLessonTeachingVideoTask(
    @Request() req: any,
    @Param('id') id: string,
    @Body() body: CreateVideoTaskDto,
  ) {
    const resolvedChildId = this.resolveChildId(
      req,
      body?.childId != null ? String(body.childId) : undefined,
    );
    await this.assertAccessToChild(req, resolvedChildId);

    const task = await this.lessonVideoQueue.enqueue(
      +id,
      resolvedChildId,
      !!body.force,
      (body?.engine || 'auto') as VideoRenderEngine,
      !!body.autoApprove,
    );
    return {
      taskId: task.id,
      status: task.status,
      state: videoTaskState(task.status),
      stage: task.stage,
      progress: task.progress,
      attemptCount: task.attemptCount,
      qaScore: task.qaScore ?? null,
      qaPassed: task.qaPassed ?? null,
      qaRounds: task.qaRounds ?? null,
      provider: task.provider,
      renderEngine: task.renderEngine,
      actualEngine: task.actualEngine || null,
      errorCode: task.errorCode || null,
      errorMessage: task.errorMessage || null,
      retryable: task.status === 'failed',
      ready: task.status === 'completed',
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
  }

  @Get('lessons/:id/teaching-video/tasks/:taskId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '查询教学视频任务状态' })
  async getLessonTeachingVideoTask(
    @Request() req: any,
    @Param('id') id: string,
    @Param('taskId') taskId: string,
    @Query('childId') childId?: string,
  ) {
    const resolvedChildId = this.resolveChildId(req, childId);
    await this.assertAccessToChild(req, resolvedChildId);

    const numericTaskId = Number(taskId);
    if (!Number.isInteger(numericTaskId) || numericTaskId <= 0) {
      throw new BadRequestException('taskId is invalid');
    }

    const task = await this.lessonVideoQueue.getTask(+id, numericTaskId, resolvedChildId);
    return {
      taskId: task.id,
      status: task.status,
      state: videoTaskState(task.status),
      stage: task.stage,
      progress: task.progress,
      attemptCount: task.attemptCount,
      qaScore: task.qaScore ?? null,
      qaPassed: task.qaPassed ?? null,
      qaRounds: task.qaRounds ?? null,
      provider: task.provider,
      renderEngine: task.renderEngine,
      actualEngine: task.actualEngine || null,
      errorCode: task.errorCode || null,
      errorMessage: task.errorMessage || null,
      retryable: task.status === 'failed',
      ready: task.status === 'completed',
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
  }

  @Get('activity-image/:subject')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '幼儿游戏 tap_target 的情景图（按需生成并缓存）' })
  async getActivityImage(@Param('subject') subjectParam: string, @Res() res: Response) {
    let subject: string;
    try {
      subject = decodeURIComponent(subjectParam);
    } catch {
      throw new BadRequestException('无效的图片主体');
    }
    // Only short plain labels are valid subjects — no paths, no markup.
    if (!subject || subject.length > 12 || /[\\/\x00-\x1f<>]/.test(subject)) {
      throw new BadRequestException('无效的图片主体');
    }

    const image = await this.assetGenService.loadActivityImage(subject);
    if (!image) {
      // Client falls back to the emoji when the picture is unavailable.
      throw new NotFoundException('情景图暂不可用');
    }

    res.setHeader('Content-Type', image.mimeType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(image.body);
  }

  @Get('lessons/:id/teaching-video')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '下载已生成的课程教学视频（MP4）' })
  async getLessonTeachingVideo(
    @Request() req: any,
    @Param('id') id: string,
    @Res() res: Response,
    @Query('childId') childId?: string,
    @Query('taskId') taskId?: string,
  ) {
    const resolvedChildId = this.resolveChildId(req, childId);
    await this.assertAccessToChild(req, resolvedChildId);

    const numericTaskId = Number(taskId);
    const task =
      Number.isInteger(numericTaskId) && numericTaskId > 0
        ? await this.lessonVideoQueue.getTask(+id, numericTaskId, resolvedChildId)
        : await this.lessonVideoQueue.getLatestTask(+id, resolvedChildId);

    if (!task) {
      throw new NotFoundException('视频任务不存在，请先创建任务');
    }
    if (task.status !== 'completed') {
      throw new BadRequestException('视频尚未生成完成');
    }

    // Student must have approved video; parent can always view
    if (req.user?.type === 'child' && task.approvalStatus !== 'approved') {
      throw new ForbiddenException('视频尚未通过审批');
    }

    const content = await this.contentRepo.findOne({ where: { id: +id } });
    const safeTitle = String(content?.title || `lesson-${id}`)
      .replace(/[\\/:*?"<>|]+/g, '-')
      .trim();
    const body = await this.lessonVideoQueue.readVideoBuffer(task);
    const filename = `${safeTitle || `lesson-${id}`}-teaching-video.mp4`;
    const totalSize = body.length;

    // A regenerated lesson must never replay the previous MP4 from a browser/CDN cache.
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');

    // HTTP Range request support for video seeking/scrubbing
    const range = req.headers.range;

    if (range) {
      // Parse Range header (e.g., "bytes=0-1023")
      const matches = /bytes=(\d*)-(\d*)/.exec(range);
      if (!matches) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`);
        return res.send();
      }

      const start = matches[1] ? parseInt(matches[1], 10) : 0;
      const end = matches[2] ? parseInt(matches[2], 10) : totalSize - 1;

      // Validate range
      if (start >= totalSize || end >= totalSize || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`);
        return res.send();
      }

      const chunkSize = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Length', chunkSize);
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader(
        'Content-Disposition',
        "inline; filename*=UTF-8''" + encodeURIComponent(filename),
      );
      return res.send(body.subarray(start, end + 1));
    }

    // Full file response (no Range header)
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader(
      'Content-Disposition',
      "inline; filename*=UTF-8''" + encodeURIComponent(filename),
    );
    res.setHeader('Content-Length', totalSize);
    res.setHeader('Accept-Ranges', 'bytes');
    res.send(body);
  }

  @Get('lessons/:id/video-status')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '查询视频任务状态及审批状态' })
  async getVideoStatus(
    @Request() req: any,
    @Param('id') id: string,
    @Query('childId') childId?: string,
    @Query('taskId') taskId?: string,
  ) {
    const resolvedChildId = this.resolveChildId(req, childId);
    await this.assertAccessToChild(req, resolvedChildId);

    const numericTaskId = Number(taskId);
    const task =
      Number.isInteger(numericTaskId) && numericTaskId > 0
        ? await this.lessonVideoQueue.getTask(+id, numericTaskId, resolvedChildId)
        : await this.lessonVideoQueue.getLatestTask(+id, resolvedChildId);

    if (!task) {
      return { exists: false };
    }

    return {
      exists: true,
      taskId: task.id,
      status: task.status,
      stage: task.stage,
      progress: task.progress,
      attemptCount: task.attemptCount,
      qaScore: task.qaScore ?? null,
      qaPassed: task.qaPassed ?? null,
      qaRounds: task.qaRounds ?? null,
      approvalStatus: task.approvalStatus,
      rejectionReason: task.rejectionReason || null,
      errorCode: task.errorCode || null,
      errorMessage: task.errorMessage || null,
      retryable: task.status === 'failed',
      ready: task.status === 'completed',
      createdAt: task.createdAt,
    };
  }

  @Post('lessons/:id/video-approve')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '审批教学视频（家长）' })
  async approveVideo(@Request() req: any, @Param('id') id: string, @Body() body: ApproveVideoDto) {
    if (req.user?.type !== 'parent') {
      throw new ForbiddenException('仅家长可审批视频');
    }
    await this.assertAccessToChild(req, body.childId);

    const task = body.taskId
      ? await this.lessonVideoQueue.getTask(+id, body.taskId, body.childId)
      : await this.lessonVideoQueue.getLatestTask(+id, body.childId);

    if (!task) {
      throw new NotFoundException('视频任务不存在');
    }
    if (task.status !== 'completed') {
      throw new BadRequestException('视频尚未生成完成');
    }

    task.approvalStatus = body.approved ? 'approved' : 'rejected';
    task.rejectionReason = body.approved ? null : (body.feedback || '').slice(0, 500) || null;
    await this.videoTaskRepo.save(task);

    return {
      success: true,
      approvalStatus: task.approvalStatus,
    };
  }

  @Post('lessons/:id/complete-step')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '完成课程的一个步骤' })
  async completeLessonStep(
    @Request() req: any,
    @Param('id') id: string,
    @Body() body: CompleteStepDto,
  ) {
    await this.assertAccessToChild(req, body.childId);
    return this.lessonContentService.completeStep({
      contentId: +id,
      childId: body.childId,
      stepId: body.stepId,
      score: body.score,
      durationSeconds: body.durationSeconds,
      interactionData: body.interactionData,
    });
  }

  // ─── Existing Endpoints ────────────────────────────────────────────

  @Get('plans/:childId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '学习计划历史' })
  async getStudyPlans(
    @Request() req: any,
    @Param('childId') childId: string,
    @Query('sourceType') sourceType?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const numericChildId = +childId;
    await this.assertAccessToChild(req, numericChildId);
    return this.learningArchive.getStudyPlans({
      childId: numericChildId,
      sourceType,
      page: page ? +page : undefined,
      limit: limit ? +limit : undefined,
    });
  }

  // ─── POST /learning/video/quick-generate ────────────────

  @Post('video/quick-generate')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '一键生成教学视频 — AI自动生成内容并入队渲染' })
  async quickGenerateVideo(@Request() req: any, @Body() dto: QuickVideoGenerateDto) {
    await this.assertAccessToChild(req, dto.childId);
    return this.quickVideoService.createContentAndEnqueue({
      topic: dto.topic,
      ageGroup: dto.ageGroup,
      childId: dto.childId,
      durationSec: dto.durationSec,
      style: dto.style,
      force: dto.force,
      renderEngine: dto.renderEngine as VideoRenderEngine,
    });
  }

  // ─── GET /learning/video/render-metrics ───────────────────
  // 出片耗时 p50/p75/p95、失败率、降级率与最近失败证据（仅聚合值）

  @Get('video/render-metrics')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '获取出片任务聚合指标与最近失败证据' })
  async getRenderMetrics(@Query('days') days?: string) {
    return this.lessonVideoQueue.getRenderMetrics(days ? +days : 7);
  }

  // ─── GET /learning/video/quick-generate/tasks ────────────
  // 获取快速视频生成的历史任务列表

  @Get('video/quick-generate/tasks')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '获取快速视频生成历史任务列表' })
  async getQuickGenerateTaskList(
    @Request() req: any,
    @Query('childId') childId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const resolvedChildId = this.resolveChildId(req, childId);
    await this.assertAccessToChild(req, resolvedChildId);
    const tasks = await this.lessonVideoQueue.getQuickGenerateTasks(
      resolvedChildId,
      limit ? Math.min(+limit, 100) : 50,
      offset ? +offset : 0,
    );
    return tasks.map((task) => ({
      taskId: task.id,
      contentId: task.contentId,
      title: task.title || task.topic || '',
      topic: task.topic || '',
      description: task.description || '',
      status: task.status,
      state: videoTaskState(task.status),
      stage: task.stage,
      progress: task.progress,
      qaScore: task.qaScore ?? null,
      qaPassed: task.qaPassed ?? null,
      qaRounds: task.qaRounds ?? null,
      errorCode: task.errorCode || null,
      errorMessage: task.errorMessage || null,
      retryable: task.status === 'failed',
      ready: task.status === 'completed',
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      completedAt: task.completedAt,
      startedAt: task.startedAt,
      attemptCount: task.attemptCount,
      hasVideo: !!(task.status === 'completed' && task.localVideoPath),
    }));
  }

  // ─── POST /learning/video/quick-generate/tasks/:taskId/retry ──
  // 重试失败的任务

  @Post('video/quick-generate/tasks/:taskId/retry')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '重试失败的快速视频生成任务' })
  async retryQuickGenerateTask(
    @Request() req: any,
    @Param('taskId') taskId: string,
    @Body('childId') childId: number,
  ) {
    await this.assertAccessToChild(req, childId);
    const numericTaskId = Number(taskId);
    if (!Number.isInteger(numericTaskId) || numericTaskId <= 0) {
      throw new BadRequestException('taskId is invalid');
    }
    const task = await this.lessonVideoQueue.retryTask(numericTaskId, childId);
    return {
      taskId: task.id,
      contentId: task.contentId,
      status: task.status,
      state: videoTaskState(task.status),
      stage: task.stage,
      progress: task.progress,
      errorCode: task.errorCode || null,
      retryable: task.status === 'failed',
      message: '任务已重新加入队列',
    };
  }
}
