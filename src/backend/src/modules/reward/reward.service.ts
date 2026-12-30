import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between, MoreThan, EntityManager } from 'typeorm';
import { BehaviorTemplate } from '../../database/entities/behavior-template.entity';
import { PointRecord } from '../../database/entities/point-record.entity';
import { Gift } from '../../database/entities/gift.entity';
import { RedemptionRecord } from '../../database/entities/redemption-record.entity';

@Injectable()
export class RewardService {
  private readonly logger = new Logger('RewardService');

  constructor(
    @InjectRepository(BehaviorTemplate)
    private behaviorRepo: Repository<BehaviorTemplate>,
    @InjectRepository(PointRecord)
    private pointRecordRepo: Repository<PointRecord>,
    @InjectRepository(Gift)
    private giftRepo: Repository<Gift>,
    @InjectRepository(RedemptionRecord)
    private redemptionRepo: Repository<RedemptionRecord>,
  ) {}

  // ==================== 行为模板 ====================

  async getBehaviors(userId: number) {
    return this.behaviorRepo.find({
      where: { userId },
      order: { sortOrder: 'ASC', createdAt: 'ASC' },
    });
  }

  /** 获取行为模板，空时自动种子默认模板 */
  async getBehaviorsWithAutoSeed(userId: number) {
    const behaviors = await this.getBehaviors(userId);
    if (behaviors.length === 0) {
      this.logger.log(`No behaviors found for user ${userId}, auto-seeding defaults...`);
      await this.seedDefaultBehaviors(userId);
      return this.getBehaviors(userId);
    }
    return behaviors;
  }

  /** 按 ID 查询单个行为模板（用于归属校验） */
  async getBehaviorById(id: number) {
    return this.behaviorRepo.findOne({ where: { id } });
  }

  async createBehavior(data: {
    userId: number;
    name: string;
    emoji?: string;
    points: number;
    category?: string;
    isDefault?: boolean;
    sortOrder?: number;
  }) {
    // 如果未指定 sortOrder，自动分配：取同分类下最大 sortOrder + 1
    let sortOrder = data.sortOrder;
    if (sortOrder === undefined || sortOrder === null) {
      const existing = await this.behaviorRepo.find({
        where: { userId: data.userId, category: data.category || 'daily' },
        order: { sortOrder: 'DESC' },
        take: 1,
      });
      const maxSort = existing.length > 0 ? existing[0].sortOrder : 0;
      sortOrder = maxSort + 1;
    }
    const behavior = this.behaviorRepo.create({
      userId: data.userId,
      name: data.name,
      emoji: data.emoji || '⭐',
      points: data.points,
      category: data.category || 'daily',
      isDefault: data.isDefault || false,
      sortOrder,
    });
    return this.behaviorRepo.save(behavior);
  }

  async updateBehavior(id: number, data: Partial<BehaviorTemplate>) {
    await this.behaviorRepo.update(id, data);
    return this.behaviorRepo.findOne({ where: { id } });
  }

  async deleteBehavior(id: number) {
    return this.behaviorRepo.delete(id);
  }

  async toggleBehavior(id: number) {
    const behavior = await this.behaviorRepo.findOne({ where: { id } });
    if (!behavior) return null;
    behavior.isEnabled = !behavior.isEnabled;
    return this.behaviorRepo.save(behavior);
  }

  // ==================== 积分记录 ====================

  async getPointRecords(childId: number, page = 1, limit = 20) {
    const [records, total] = await this.pointRecordRepo.findAndCount({
      where: { childId },
      order: { recordedAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return { records, total, page, limit };
  }

  async getTodayRecords(childId: number) {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayEnd = new Date(todayStart);
    todayEnd.setDate(todayEnd.getDate() + 1);

    const records = await this.pointRecordRepo.find({
      where: { childId, recordedAt: Between(todayStart, todayEnd) },
      order: { recordedAt: 'DESC' },
    });
    return records;
  }

  async getBehaviorAnalysis(childId: number, days = 7) {
    const now = new Date();
    const startDate = new Date(now);
    startDate.setDate(startDate.getDate() - days);

    const records = await this.pointRecordRepo.find({
      where: { childId, recordedAt: MoreThan(startDate) },
      order: { recordedAt: 'DESC' },
    });

    // 统计各行为频率
    const behaviorStats: Record<string, { count: number; totalPoints: number }> = {};
    for (const record of records) {
      if (!behaviorStats[record.behaviorName]) {
        behaviorStats[record.behaviorName] = { count: 0, totalPoints: 0 };
      }
      behaviorStats[record.behaviorName].count++;
      behaviorStats[record.behaviorName].totalPoints += record.points;
    }

    const totalPoints = records.reduce((sum, r) => sum + r.points, 0);
    const positiveRecords = records.filter((r) => r.points > 0);
    const negativeRecords = records.filter((r) => r.points < 0);

    return {
      days,
      totalRecords: records.length,
      totalPoints,
      positiveCount: positiveRecords.length,
      negativeCount: negativeRecords.length,
      behaviorStats: Object.entries(behaviorStats).map(([name, stats]) => ({
        name,
        count: stats.count,
        totalPoints: stats.totalPoints,
      })),
    };
  }

  async recordPoints(
    data: {
      childId: number;
      templateId?: number;
      behaviorName: string;
      points: number;
      note?: string;
      recordedBy: number;
      recordedAt?: Date;
    },
    manager?: EntityManager,
  ) {
    const pointRecordRepo = manager?.getRepository(PointRecord) ?? this.pointRecordRepo;
    // 补打卡日期校验
    if (data.recordedAt) {
      const now = new Date();
      // 不能选择未来日期
      if (data.recordedAt > now) {
        throw new BadRequestException('不能选择未来日期打卡');
      }
      // 最多补打卡30天内的记录
      const diffDays = Math.floor((now.getTime() - data.recordedAt.getTime()) / (24 * 3600 * 1000));
      if (diffDays > 30) {
        throw new BadRequestException('最多只能补打卡30天内的记录');
      }
    }

    // 检查指定日期是否已打卡该行为（防止重复打卡，支持补打卡）
    const checkDate = data.recordedAt || new Date();
    const dayStart = new Date(checkDate.getFullYear(), checkDate.getMonth(), checkDate.getDate());
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayEnd.getDate() + 1);

    const existingRecord = await pointRecordRepo.findOne({
      where: {
        childId: data.childId,
        behaviorName: data.behaviorName,
        recordedAt: Between(dayStart, dayEnd),
      },
    });

    if (existingRecord) {
      this.logger.warn(
        `Duplicate check-in blocked: child=${data.childId}, behavior="${data.behaviorName}" already checked in on ${dayStart.toISOString().split('T')[0]}`,
      );
      return null; // 返回 null 表示重复打卡被拒绝
    }

    const record = pointRecordRepo.create({
      childId: data.childId,
      templateId: data.templateId || null,
      behaviorName: data.behaviorName,
      points: data.points,
      note: data.note || null,
      recordedBy: data.recordedBy,
      recordedAt: data.recordedAt || new Date(),
    });
    const saved = await pointRecordRepo.save(record);
    this.logger.log(
      `Points recorded: child=${data.childId}, behavior="${data.behaviorName}", points=${data.points}`,
    );
    return saved;
  }

  async deletePointRecord(id: number) {
    return this.pointRecordRepo.delete(id);
  }

  /** 按 ID 查询单条积分记录（用于归属校验） */
  async getPointRecordById(id: number) {
    return this.pointRecordRepo.findOne({ where: { id } });
  }

  async getPointsSummary(childId: number) {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekStart = new Date(todayStart);
    weekStart.setDate(weekStart.getDate() - weekStart.getDay() + 1);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    // 总积分
    const allRecords = await this.pointRecordRepo.find({
      where: { childId },
    });
    const totalPoints = allRecords.reduce((sum, r) => sum + r.points, 0);

    // 今日积分
    const todayRecords = await this.pointRecordRepo.find({
      where: { childId, recordedAt: Between(todayStart, now) },
    });
    const todayPoints = todayRecords.reduce((sum, r) => sum + r.points, 0);

    // 本周积分
    const weekRecords = await this.pointRecordRepo.find({
      where: { childId, recordedAt: Between(weekStart, now) },
    });
    const weekPoints = weekRecords.reduce((sum, r) => sum + r.points, 0);

    // 本月积分
    const monthRecords = await this.pointRecordRepo.find({
      where: { childId, recordedAt: Between(monthStart, now) },
    });
    const monthPoints = monthRecords.reduce((sum, r) => sum + r.points, 0);

    // 连续打卡天数
    const streak = await this.calculateStreak(childId);

    return {
      totalPoints: Math.max(0, totalPoints),
      todayPoints,
      weekPoints,
      monthPoints,
      streak,
      todayRecordCount: todayRecords.length,
    };
  }

  private async calculateStreak(childId: number): Promise<number> {
    const records = await this.pointRecordRepo.find({
      where: { childId },
      order: { recordedAt: 'DESC' },
    });

    if (records.length === 0) return 0;

    const uniqueDays = new Set<string>();
    for (const r of records) {
      const d = new Date(r.recordedAt);
      uniqueDays.add(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`);
    }

    const sortedDays = Array.from(uniqueDays).sort((a, b) => {
      const [ay, am, ad] = a.split('-').map(Number);
      const [by, bm, bd] = b.split('-').map(Number);
      return new Date(by, bm, bd).getTime() - new Date(ay, am, ad).getTime();
    });

    let streak = 1;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (let i = 0; i < sortedDays.length - 1; i++) {
      const [cy, cm, cd] = sortedDays[i].split('-').map(Number);
      const [ny, nm, nd] = sortedDays[i + 1].split('-').map(Number);
      const current = new Date(cy, cm, cd);
      const next = new Date(ny, nm, nd);
      const diff = (current.getTime() - next.getTime()) / (1000 * 60 * 60 * 24);

      if (diff === 1) {
        streak++;
      } else {
        break;
      }
    }

    // 检查最后一天是否是今天或昨天
    const [ly, lm, ld] = sortedDays[0].split('-').map(Number);
    const lastDay = new Date(ly, lm, ld);
    const dayDiff = (today.getTime() - lastDay.getTime()) / (1000 * 60 * 60 * 24);
    if (dayDiff > 1) return 0;

    return streak;
  }

  // ==================== 礼品管理 ====================

  async getGifts(userId: number) {
    return this.giftRepo.find({
      where: { userId },
      order: { sortOrder: 'ASC', pointsCost: 'ASC' },
    });
  }

  /** 获取礼品列表，空时自动种子默认礼品 */
  async getGiftsWithAutoSeed(userId: number) {
    const gifts = await this.getGifts(userId);
    if (gifts.length === 0) {
      this.logger.log(`No gifts found for user ${userId}, auto-seeding defaults...`);
      await this.seedDefaultGifts(userId);
      return this.getGifts(userId);
    }
    return gifts;
  }

  /** 按 ID 查询单个礼品（用于归属校验） */
  async getGiftById(id: number) {
    return this.giftRepo.findOne({ where: { id } });
  }

  async createGift(data: {
    userId: number;
    name: string;
    emoji?: string;
    description?: string;
    pointsCost: number;
    category?: string;
    stock?: number;
    sortOrder?: number;
  }) {
    // 如果未指定 sortOrder，自动分配：取同分类下最大 sortOrder + 1
    let sortOrder = data.sortOrder;
    if (sortOrder === undefined || sortOrder === null) {
      const existing = await this.giftRepo.find({
        where: { userId: data.userId, category: data.category || 'other' },
        order: { sortOrder: 'DESC' },
        take: 1,
      });
      const maxSort = existing.length > 0 ? existing[0].sortOrder : 0;
      sortOrder = maxSort + 1;
    }
    const gift = this.giftRepo.create({
      userId: data.userId,
      name: data.name,
      emoji: data.emoji || '🎁',
      description: data.description || null,
      pointsCost: data.pointsCost,
      category: data.category || 'other',
      stock: data.stock ?? -1,
      sortOrder,
    });
    return this.giftRepo.save(gift);
  }

  async updateGift(id: number, data: Partial<Gift>) {
    await this.giftRepo.update(id, data);
    return this.giftRepo.findOne({ where: { id } });
  }

  async deleteGift(id: number) {
    return this.giftRepo.delete(id);
  }

  // ==================== 兑换管理 ====================

  async getRedemptions(childId: number) {
    return this.redemptionRepo.find({
      where: { childId },
      order: { redeemedAt: 'DESC' },
    });
  }

  /** 按 ID 查询单条兑换记录（用于归属校验） */
  async getRedemptionById(id: number) {
    return this.redemptionRepo.findOne({ where: { id } });
  }

  async redeemGift(data: {
    childId: number;
    giftId: number;
    giftName: string;
    pointsCost: number;
  }) {
    // 检查积分是否足够
    const summary = await this.getPointsSummary(data.childId);
    if (summary.totalPoints < data.pointsCost) {
      throw new Error(`积分不足！当前 ${summary.totalPoints}，需要 ${data.pointsCost}`);
    }

    const record = this.redemptionRepo.create({
      childId: data.childId,
      giftId: data.giftId,
      giftName: data.giftName,
      pointsCost: data.pointsCost,
      status: 'pending',
    });
    const saved = await this.redemptionRepo.save(record);

    // 直接记录积分扣减（绕过重复打卡检查，兑换不受每日一次限制）
    const pointRecord = this.pointRecordRepo.create({
      childId: data.childId,
      templateId: null,
      behaviorName: `兑换: ${data.giftName}`,
      points: -data.pointsCost,
      note: `兑换礼品 #${data.giftId}`,
      recordedBy: data.childId,
      recordedAt: new Date(),
    });
    await this.pointRecordRepo.save(pointRecord);

    this.logger.log(
      `Redemption created: child=${data.childId}, gift="${data.giftName}", cost=${data.pointsCost}`,
    );
    return saved;
  }

  async updateRedemptionStatus(id: number, status: string, approvedBy?: number) {
    const data: Partial<RedemptionRecord> = { status };
    if (approvedBy) data.approvedBy = approvedBy;
    if (status === 'completed') data.completedAt = new Date();
    await this.redemptionRepo.update(id, data);
    return this.redemptionRepo.findOne({ where: { id } });
  }

  // ==================== 统计 ====================

  async getWeeklyStats(childId: number) {
    const now = new Date();
    const stats: { date: string; points: number }[] = [];

    for (let i = 6; i >= 0; i--) {
      const day = new Date(now);
      day.setDate(day.getDate() - i);
      const dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate());
      const dayEnd = new Date(dayStart);
      dayEnd.setDate(dayEnd.getDate() + 1);

      const records = await this.pointRecordRepo.find({
        where: { childId, recordedAt: Between(dayStart, dayEnd) },
      });
      const points = records.reduce((sum, r) => sum + r.points, 0);
      const dayNames = ['日', '一', '二', '三', '四', '五', '六'];
      stats.push({
        date: dayNames[day.getDay()],
        points,
      });
    }

    return stats;
  }

  // ==================== 日历 ====================

  async getCalendarData(childId: number, year: number, month: number) {
    const monthStart = new Date(year, month - 1, 1);
    const monthEnd = new Date(year, month, 0, 23, 59, 59);

    const records = await this.pointRecordRepo.find({
      where: { childId, recordedAt: Between(monthStart, monthEnd) },
      order: { recordedAt: 'ASC' },
    });

    // 按日分组
    const dailyMap: Record<string, { points: number; count: number; behaviors: string[] }> = {};
    for (const r of records) {
      const d = new Date(r.recordedAt);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (!dailyMap[key]) {
        dailyMap[key] = { points: 0, count: 0, behaviors: [] };
      }
      dailyMap[key].points += r.points;
      dailyMap[key].count += 1;
      dailyMap[key].behaviors.push(r.behaviorName);
    }

    return {
      year,
      month,
      totalPoints: records.reduce((sum, r) => sum + r.points, 0),
      totalRecords: records.length,
      dailyData: dailyMap,
    };
  }

  async getDayRecords(childId: number, date: string) {
    // date 格式: "2026-06-27" (本地日期字符串)
    // 需要将其视为本地时间，而不是 UTC
    const [year, month, day] = date.split('-').map(Number);

    // 创建本地时间的起止点
    const dayStart = new Date(year, month - 1, day, 0, 0, 0, 0);
    const dayEnd = new Date(year, month - 1, day + 1, 0, 0, 0, 0);

    return this.pointRecordRepo.find({
      where: { childId, recordedAt: Between(dayStart, dayEnd) },
      order: { recordedAt: 'DESC' },
    });
  }

  // ==================== 种子数据 ====================

  async seedDefaultBehaviors(userId: number) {
    const defaults = [
      { name: '起床洗漱', emoji: '🌅', points: 2, category: 'daily', sortOrder: 1 },
      { name: '早餐', emoji: '🥣', points: 1, category: 'daily', sortOrder: 2 },
      { name: '学习/作业', emoji: '📚', points: 3, category: 'daily', sortOrder: 3 },
      { name: '中午吃饭', emoji: '🍱', points: 1, category: 'daily', sortOrder: 4 },
      { name: '晚上吃饭', emoji: '🍽️', points: 1, category: 'daily', sortOrder: 5 },
      { name: '晚上洗漱', emoji: '🪥', points: 2, category: 'daily', sortOrder: 6 },
      { name: '睡觉', emoji: '😴', points: 2, category: 'daily', sortOrder: 7 },
      { name: '课外阅读', emoji: '📖', points: 3, category: 'extra', sortOrder: 10 },
      { name: '运动', emoji: '🏃', points: 3, category: 'extra', sortOrder: 11 },
      { name: '帮忙做家务', emoji: '🧹', points: 2, category: 'extra', sortOrder: 12 },
      { name: '练琴/乐器', emoji: '🎹', points: 3, category: 'extra', sortOrder: 13 },
      { name: '画画', emoji: '🎨', points: 2, category: 'extra', sortOrder: 14 },
      { name: '发脾气/哭闹', emoji: '😤', points: -2, category: 'negative', sortOrder: 20 },
      { name: '超时使用电子设备', emoji: '📱', points: -3, category: 'negative', sortOrder: 21 },
      { name: '说谎', emoji: '❌', points: -5, category: 'negative', sortOrder: 22 },
      { name: '乱扔东西', emoji: '🗑️', points: -1, category: 'negative', sortOrder: 23 },
      { name: '迟到/拖延', emoji: '⏰', points: -1, category: 'negative', sortOrder: 24 },
      { name: '打人/骂人', emoji: '😠', points: -5, category: 'negative', sortOrder: 25 },
    ];

    const existing = await this.behaviorRepo.count({ where: { userId } });
    if (existing > 0) return { created: 0, message: '已有行为模板' };

    for (const d of defaults) {
      await this.behaviorRepo.save(
        this.behaviorRepo.create({
          userId,
          ...d,
          isDefault: true,
          isEnabled: true,
        }),
      );
    }

    this.logger.log(`Seeded ${defaults.length} default behaviors for user ${userId}`);
    return { created: defaults.length };
  }

  async seedDefaultGifts(userId: number) {
    const defaults = [
      {
        name: '看动画片 30分钟',
        emoji: '📺',
        pointsCost: 10,
        category: 'entertainment',
        sortOrder: 1,
      },
      { name: '选一个小零食', emoji: '🍪', pointsCost: 15, category: 'food', sortOrder: 2 },
      { name: '去公园玩', emoji: '🏞️', pointsCost: 30, category: 'outing', sortOrder: 3 },
      { name: '买一本新书', emoji: '📚', pointsCost: 50, category: 'study', sortOrder: 4 },
      { name: '买一个玩具', emoji: '🎮', pointsCost: 100, category: 'entertainment', sortOrder: 5 },
      { name: '去游乐园', emoji: '🎢', pointsCost: 200, category: 'outing', sortOrder: 6 },
    ];

    const existing = await this.giftRepo.count({ where: { userId } });
    if (existing > 0) return { created: 0, message: '已有礼品' };

    for (const d of defaults) {
      await this.giftRepo.save(
        this.giftRepo.create({
          userId,
          ...d,
          isEnabled: true,
          stock: -1,
        }),
      );
    }

    this.logger.log(`Seeded ${defaults.length} default gifts for user ${userId}`);
    return { created: defaults.length };
  }
}
