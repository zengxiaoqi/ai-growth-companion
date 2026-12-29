import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import { ContentsService } from '../../src/modules/contents/contents.service';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Content } from '../../src/database/entities/content.entity';
import { ParentControl } from '../../src/database/entities/parent-control.entity';
import { UsersService } from '../../src/modules/users/users.service';

describe('ContentsService', () => {
  let service: ContentsService;

  const mockRepository = {
    findAndCount: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    createQueryBuilder: jest.fn().mockReturnValue({
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
      getCount: jest.fn().mockResolvedValue(0),
      getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
    }),
  };

  const mockControlRepository = {
    findOne: jest.fn(),
  };

  const mockUsersService = {
    canAccessChild: jest.fn(),
    findByParentId: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ContentsService,
        { provide: getRepositoryToken(Content), useValue: mockRepository },
        {
          provide: getRepositoryToken(ParentControl),
          useValue: mockControlRepository,
        },
        { provide: UsersService, useValue: mockUsersService },
      ],
    }).compile();

    service = module.get<ContentsService>(ContentsService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('findAll', () => {
    it('should return paginated contents', async () => {
      const mockContents = [
        { id: 1, title: '内容1', ageRange: '3-4', domain: 'language' },
        { id: 2, title: '内容2', ageRange: '3-4', domain: 'math' },
      ];

      // Mock createQueryBuilder chain
      mockRepository.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([mockContents, 2]),
      });

      const result = await service.findAll({ page: 1, limit: 10 });

      expect(result).toHaveProperty('list');
      expect(result.list).toHaveLength(2);
      expect(result.total).toBe(2);
    });

    it('should filter by ageRange', async () => {
      mockRepository.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
      });

      await service.findAll({ ageRange: '4-5' });

      expect(mockRepository.createQueryBuilder).toHaveBeenCalledWith('content');
    });

    it('should filter by domain', async () => {
      mockRepository.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
      });

      await service.findAll({ domain: 'science' });

      expect(mockRepository.createQueryBuilder).toHaveBeenCalledWith('content');
    });
  });

  describe('findById', () => {
    it('should return a single content by id', async () => {
      const mockContent = {
        id: 1,
        title: '内容1',
        status: 'published',
        parentId: null,
        childId: null,
      };
      mockRepository.findOne.mockResolvedValue(mockContent);

      const result = await service.findById(1);

      expect(result).toEqual(mockContent);
      expect(mockRepository.findOne).toHaveBeenCalledWith({
        where: { id: 1 },
      });
    });

    it('should return null if content not found', async () => {
      mockRepository.findOne.mockResolvedValue(null);

      const result = await service.findById(999);

      expect(result).toBeNull();
    });

    it('allows anonymous access to published public content', async () => {
      const publicContent = {
        id: 2,
        status: 'published',
        parentId: null,
        childId: null,
      };
      mockRepository.findOne.mockResolvedValue(publicContent);

      await expect(service.findById(2)).resolves.toEqual(publicContent);
    });

    it('rejects anonymous access to unpublished public content', async () => {
      mockRepository.findOne.mockResolvedValue({
        id: 3,
        status: 'draft',
        parentId: null,
        childId: null,
      });

      await expect(service.findById(3)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('rejects anonymous access to private content', async () => {
      mockRepository.findOne.mockResolvedValue({
        id: 4,
        status: 'published',
        parentId: 1,
        childId: 2,
      });

      await expect(service.findById(4)).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockUsersService.canAccessChild).not.toHaveBeenCalled();
    });

    it('allows the owning family to read private content via canAccessChild', async () => {
      const privateContent = {
        id: 5,
        status: 'draft',
        parentId: 1,
        childId: 2,
      };
      mockRepository.findOne.mockResolvedValue(privateContent);
      mockUsersService.canAccessChild.mockResolvedValue(true);

      const result = await service.findById(5, { sub: 2, type: 'child' });

      expect(result).toEqual(privateContent);
      expect(mockUsersService.canAccessChild).toHaveBeenCalledWith(2, 'child', 2);
    });

    it('rejects another family from reading private content', async () => {
      mockRepository.findOne.mockResolvedValue({
        id: 6,
        status: 'published',
        parentId: 1,
        childId: 2,
      });
      mockUsersService.canAccessChild.mockResolvedValue(false);

      await expect(service.findById(6, { sub: 9, type: 'parent' })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(mockUsersService.canAccessChild).toHaveBeenCalledWith(9, 'parent', 2);
    });

    it('allows parent-owned content without childId for the owner parent', async () => {
      const parentContent = {
        id: 7,
        status: 'published',
        parentId: 1,
        childId: null,
      };
      mockRepository.findOne.mockResolvedValue(parentContent);

      await expect(service.findById(7, { sub: 1, type: 'parent' })).resolves.toEqual(
        parentContent,
      );

      await expect(service.findById(7, { sub: 2, type: 'parent' })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('渲染派生视图优先于作者字段', async () => {
      mockRepository.findOne.mockResolvedValue({
        id: 5,
        status: 'published',
        parentId: null,
        childId: null,
        content: {
          videoLesson: { shots: [{ shot: '作者镜头' }] },
          visualStory: { scenes: [{ scene: '作者场景' }] },
          renderedVideoLesson: { shots: [{ shot: '渲染镜头' }] },
          renderedVisualStory: { scenes: [{ scene: '渲染场景' }] },
        },
      });

      const result: any = await service.findById(5);

      expect(result.content.videoLesson).toEqual({ shots: [{ shot: '渲染镜头' }] });
      expect(result.content.visualStory).toEqual({ scenes: [{ scene: '渲染场景' }] });
    });

    it('没有派生视图时保持作者字段', async () => {
      const stored = {
        id: 6,
        status: 'published',
        parentId: null,
        childId: null,
        content: {
          videoLesson: { shots: [{ shot: '作者镜头' }] },
          visualStory: { scenes: [{ scene: '作者场景' }] },
        },
      };
      mockRepository.findOne.mockResolvedValue(stored);

      const result: any = await service.findById(6);

      expect(result.content.videoLesson).toEqual({ shots: [{ shot: '作者镜头' }] });
      expect(result.content.visualStory).toEqual({ scenes: [{ scene: '作者场景' }] });
    });
  });

  describe('create', () => {
    it('should create a new content', async () => {
      const data = { title: '新内容', ageRange: '3-4', domain: 'language' };
      const createdContent = { id: 1, ...data };

      mockRepository.create.mockReturnValue(createdContent);
      mockRepository.save.mockResolvedValue(createdContent);

      const result = await service.create(data);

      expect(result).toEqual(createdContent);
      expect(mockRepository.create).toHaveBeenCalledWith(data);
      expect(mockRepository.save).toHaveBeenCalledWith(createdContent);
    });
  });

  describe('findAll — parent control filters', () => {
    it('applies allowedDomains filter when childId has parent control', async () => {
      mockControlRepository.findOne.mockResolvedValue({
        childId: 1,
        allowedDomains: ['language', 'math'],
        blockedTopics: [],
      });

      const getManyAndCount = jest.fn().mockResolvedValue([[], 0]);
      const skip = jest.fn().mockReturnThis();
      const take = jest.fn().mockReturnThis();
      const orderBy = jest.fn().mockReturnThis();
      const andWhere = jest.fn().mockReturnThis();

      mockRepository.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere,
        skip,
        take,
        orderBy,
        getManyAndCount,
      });

      await service.findAll({ childId: 1 });
      expect(mockControlRepository.findOne).toHaveBeenCalledWith({
        where: { childId: 1 },
      });
    });

    it('applies blockedTopics filter when childId has blocked topics', async () => {
      mockControlRepository.findOne.mockResolvedValue({
        childId: 1,
        allowedDomains: [],
        blockedTopics: ['violence', 'horror'],
      });

      const getManyAndCount = jest.fn().mockResolvedValue([[], 0]);
      const andWhere = jest.fn().mockReturnThis();

      mockRepository.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere,
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getManyAndCount,
      });

      await service.findAll({ childId: 1 });
      expect(mockControlRepository.findOne).toHaveBeenCalledWith({
        where: { childId: 1 },
      });
    });

    it('does not crash when childId has no parent control record', async () => {
      mockControlRepository.findOne.mockResolvedValue(null);

      const getManyAndCount = jest.fn().mockResolvedValue([[], 0]);

      mockRepository.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getManyAndCount,
      });

      await service.findAll({ childId: 999 });
      // Should not throw
    });

    it('combines ageRange and childId filters', async () => {
      mockControlRepository.findOne.mockResolvedValue({
        childId: 1,
        allowedDomains: ['science'],
        blockedTopics: [],
      });

      const getManyAndCount = jest.fn().mockResolvedValue([[], 0]);

      mockRepository.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getManyAndCount,
      });

      await service.findAll({ ageRange: '3-4', childId: 1 });
      expect(mockControlRepository.findOne).toHaveBeenCalledWith({
        where: { childId: 1 },
      });
    });
  });

  describe('findAll — default pagination', () => {
    it('uses default page=1 and limit=20 when not provided', async () => {
      const getManyAndCount = jest.fn().mockResolvedValue([[], 0]);
      const skip = jest.fn().mockReturnThis();
      const take = jest.fn().mockReturnThis();
      const orderBy = jest.fn().mockReturnThis();

      mockRepository.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        skip,
        take,
        orderBy,
        getManyAndCount,
      });

      const result = await service.findAll({});
      expect(skip).toHaveBeenCalledWith(0);
      expect(take).toHaveBeenCalledWith(20);
      expect(result).toEqual({ list: [], total: 0, page: 1, limit: 20 });
    });
  });

  describe('findAll — visibility / family ownership', () => {
    const buildQueryBuilder = () => {
      const andWhere = jest.fn().mockReturnThis();
      const qb = {
        where: jest.fn().mockReturnThis(),
        andWhere,
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
      };
      mockRepository.createQueryBuilder.mockReturnValue(qb);
      return qb;
    };

    it('anonymous list only includes published public content (no family)', async () => {
      const qb = buildQueryBuilder();

      await service.findAll({});

      expect(qb.andWhere).toHaveBeenCalledWith(
        '(content.parentId IS NULL AND content.childId IS NULL)',
        {},
      );
      expect(mockUsersService.findByParentId).not.toHaveBeenCalled();
    });

    it('authenticated parent sees public plus own and children private content', async () => {
      const qb = buildQueryBuilder();
      mockUsersService.findByParentId.mockResolvedValue([{ id: 2 }, { id: 3 }]);

      await service.findAll({}, { sub: 1, type: 'parent' });

      expect(mockUsersService.findByParentId).toHaveBeenCalledWith(1);
      const [clause, params] = qb.andWhere.mock.calls[0];
      expect(clause).toContain('content.parentId IS NULL AND content.childId IS NULL');
      expect(clause).toContain('content.parentId IN (:...visibleParentIds)');
      expect(clause).toContain('content.childId IN (:...visibleChildIds)');
      expect(params).toEqual({
        visibleParentIds: [1],
        visibleChildIds: [1, 2, 3],
      });
    });

    it('authenticated child sees public plus own private content only', async () => {
      const qb = buildQueryBuilder();

      await service.findAll({}, { sub: 2, type: 'child' });

      expect(mockUsersService.findByParentId).not.toHaveBeenCalled();
      const [clause, params] = qb.andWhere.mock.calls[0];
      expect(clause).not.toContain('visibleParentIds');
      expect(params).toEqual({ visibleChildIds: [2] });
    });
  });
});
