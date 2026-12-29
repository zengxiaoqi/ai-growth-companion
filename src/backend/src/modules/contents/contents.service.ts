import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Content } from '../../database/entities/content.entity';
import { ParentControl } from '../../database/entities/parent-control.entity';
import { UsersService } from '../users/users.service';
import { withRenderedContentView } from '../learning/video/derived-content-view';

export interface ContentViewer {
  sub: number;
  type: string;
}

@Injectable()
export class ContentsService {
  constructor(
    @InjectRepository(Content)
    private contentsRepository: Repository<Content>,
    @InjectRepository(ParentControl)
    private controlRepository: Repository<ParentControl>,
    private readonly usersService: UsersService,
  ) {}

  async findAll(query: any = {}, viewer?: ContentViewer) {
    const { ageRange, domain, page = 1, limit = 20, childId } = query;

    // Apply parent control filters if childId is provided
    let allowedDomains: string[] | null = null;
    let blockedTopics: string[] = [];
    if (childId) {
      const control = await this.controlRepository.findOne({
        where: { childId: +childId },
      });
      if (control) {
        if (control.allowedDomains?.length > 0) {
          allowedDomains = control.allowedDomains;
        }
        if (control.blockedTopics?.length > 0) {
          blockedTopics = control.blockedTopics;
        }
      }
    }

    // Build query with filters
    const qb = this.contentsRepository
      .createQueryBuilder('content')
      .where('content.status = :status', { status: 'published' });

    // 公共课程：已发布且无家庭归属；私有课程仅所属家庭可见。
    const visibility = await this.buildVisibilityFilter(viewer);
    qb.andWhere(visibility.clause, visibility.params);

    if (ageRange) {
      qb.andWhere('content.ageRange = :ageRange', { ageRange });
    }
    if (domain) {
      qb.andWhere('content.domain = :domain', { domain });
    }
    if (allowedDomains) {
      qb.andWhere('content.domain IN (:...allowedDomains)', { allowedDomains });
    }
    if (blockedTopics.length > 0) {
      qb.andWhere('content.topic NOT IN (:...blockedTopics)', {
        blockedTopics,
      });
    }

    const [list, total] = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .orderBy('content.id', 'DESC')
      .getManyAndCount();

    // 出片链路只把渲染出来的分镜写进派生键（作者字段保持原样），读者这里取派生优先的视图。
    return { list: list.map((item) => withRenderedContentView(item)), total, page, limit };
  }

  async findById(id: number, viewer?: ContentViewer) {
    const content = await this.contentsRepository.findOne({ where: { id } });
    if (!content) return null;
    if (!(await this.canViewContent(viewer, content))) {
      throw new ForbiddenException('无权访问该内容');
    }
    return withRenderedContentView(content);
  }

  async create(data: Partial<Content>) {
    const content = this.contentsRepository.create(data);
    return this.contentsRepository.save(content);
  }

  /**
   * 公共课程：已发布且无 parentId/childId，保持匿名可读。
   * 私有课程：仅所属家庭可读（复用 UsersService.canAccessChild 的家庭关系校验）。
   */
  private async canViewContent(viewer: ContentViewer | undefined, content: Content) {
    const hasOwner = content.parentId != null || content.childId != null;
    if (!hasOwner) {
      return content.status === 'published';
    }
    if (!viewer) return false;

    if (content.childId != null) {
      const canAccessChild = await this.usersService.canAccessChild(
        viewer.sub,
        viewer.type,
        content.childId,
      );
      if (canAccessChild) return true;
    }
    if (content.parentId != null && viewer.type === 'parent' && viewer.sub === content.parentId) {
      return true;
    }
    return false;
  }

  private async buildVisibilityFilter(viewer?: ContentViewer): Promise<{
    clause: string;
    params: Record<string, any>;
  }> {
    const publicClause = '(content.parentId IS NULL AND content.childId IS NULL)';
    if (!viewer) {
      return { clause: publicClause, params: {} };
    }

    const visibleParentIds: number[] = [];
    const visibleChildIds: number[] = [];

    if (viewer.type === 'parent') {
      visibleParentIds.push(viewer.sub);
      // canAccessChild 允许家长访问 childId === parentId 的记录
      visibleChildIds.push(viewer.sub);
      const children = await this.usersService.findByParentId(viewer.sub);
      for (const child of children) {
        visibleChildIds.push(child.id);
      }
    } else if (viewer.type === 'child') {
      visibleChildIds.push(viewer.sub);
    }

    const clauses = [publicClause];
    const params: Record<string, any> = {};
    if (visibleParentIds.length > 0) {
      clauses.push('content.parentId IN (:...visibleParentIds)');
      params.visibleParentIds = Array.from(new Set(visibleParentIds));
    }
    if (visibleChildIds.length > 0) {
      clauses.push('content.childId IN (:...visibleChildIds)');
      params.visibleChildIds = Array.from(new Set(visibleChildIds));
    }

    return { clause: `(${clauses.join(' OR ')})`, params };
  }
}
