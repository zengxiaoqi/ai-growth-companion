import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ReportService } from './report.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
    throw new BadRequestException(`${name} 必须是正整数`);
  }
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new BadRequestException(`${name} 超出范围`);
  return result;
}

function reportUserId(userId?: string, childId?: string): number {
  const id = positiveInteger(userId ?? childId, 'userId/childId');
  if (childId !== undefined && positiveInteger(childId, 'childId') !== id) {
    throw new BadRequestException('userId 与 childId 不一致');
  }
  return id;
}

@Controller('report')
export class ReportController {
  constructor(private readonly reportService: ReportService) {}

  @UseGuards(JwtAuthGuard)
  @Get()
  async generateReport(
    @Query('userId') userId: string,
    @Query('period') period: 'daily' | 'weekly' | 'monthly' = 'weekly',
    @Query('childId') childId?: string,
  ) {
    if (!['daily', 'weekly', 'monthly'].includes(period)) {
      throw new BadRequestException('period 无效');
    }
    return this.reportService.generateReport({
      userId: reportUserId(userId, childId),
      period,
    });
  }

  @UseGuards(JwtAuthGuard)
  @Get('trend')
  async getAbilityTrend(
    @Query('userId') userId: string,
    @Query('weeks') weeks: string = '6',
    @Query('childId') childId?: string,
  ) {
    return this.reportService.getAbilityTrend(reportUserId(userId, childId), positiveInteger(weeks, 'weeks'));
  }

  @UseGuards(JwtAuthGuard)
  @Get('recent-skills')
  async getRecentSkills(
    @Query('userId') userId: string,
    @Query('limit') limit: string = '3',
    @Query('childId') childId?: string,
  ) {
    return this.reportService.getRecentMasteredSkills(reportUserId(userId, childId), positiveInteger(limit, 'limit'));
  }
}
