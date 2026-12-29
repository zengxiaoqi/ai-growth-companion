import { Controller, Get, Param, Req, Res, UseGuards, ForbiddenException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { Subscription } from 'rxjs';
import { SseService } from './sse.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { UsersService } from '../users/users.service';

@ApiTags('实时事件')
@Controller('sse')
export class SseController {
  constructor(
    private sseService: SseService,
    private usersService: UsersService,
  ) {}

  @Get('subscribe/:userId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'SSE 订阅实时事件' })
  async subscribe(
    @Param('userId') userId: string,
    @Req() req: Request & { user?: any },
    @Res() res: Response,
  ) {
    const targetUserId = Number(userId);
    const viewer = req.user;
    if (!viewer) {
      throw new ForbiddenException('无权订阅该用户的事件');
    }
    // 默认仅允许订阅自己；跨主体（家长订阅孩子）复用家庭归属校验。
    const canAccess =
      Number.isInteger(targetUserId) &&
      targetUserId > 0 &&
      (await this.usersService.canAccessChild(viewer.sub, viewer.type, targetUserId));
    if (!canAccess) {
      throw new ForbiddenException('无权订阅该用户的事件');
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const subject = this.sseService.addClient(targetUserId);
    const subscription: Subscription = subject.subscribe({
      next: (event) => {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      },
      complete: () => {
        res.end();
      },
    });

    // Send initial heartbeat
    res.write(`data: ${JSON.stringify({ type: 'heartbeat', data: { ts: Date.now() } })}\n\n`);

    // Cleanup on disconnect
    req.on('close', () => {
      subscription.unsubscribe();
      this.sseService.removeClient(targetUserId);
    });
  }
}
