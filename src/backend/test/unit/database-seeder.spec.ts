import { DatabaseSeederService } from '../../src/database/seeds/seeder.service';

describe('DatabaseSeederService', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  let userRepository: any;
  let service: DatabaseSeederService;
  let seedUsers: jest.SpyInstance;
  let syncContents: jest.SpyInstance;
  let _logSpy: jest.SpyInstance;

  const setNodeEnv = (value?: string) => {
    if (value === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = value;
  };

  beforeEach(() => {
    userRepository = {
      count: jest.fn().mockResolvedValue(0),
      save: jest.fn(),
    };
    const contentRepository = { count: jest.fn(), save: jest.fn() };
    service = new DatabaseSeederService(userRepository, contentRepository as any);
    seedUsers = jest.spyOn(service as any, 'seedUsers').mockResolvedValue(undefined);
    // 77d81b9 起 seeder 私有方法 seedContents 改名 syncContents
    syncContents = jest.spyOn(service as any, 'syncContents').mockResolvedValue(undefined);
    _logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    setNodeEnv(originalNodeEnv);
    // restoreAllMocks 已覆盖 logSpy；之前多余的 logSpy.mockRestore() 在
    // beforeEach 失败（spy 目标改名）时 logSpy 未赋值，afterEach 跟着抛错，
    // 造成每个用例被报两次
    jest.restoreAllMocks();
  });

  it('never creates the well-known demo accounts in production', async () => {
    setNodeEnv('production');
    await service.seed();

    expect(seedUsers).not.toHaveBeenCalled();
    // Curriculum content is still seeded so a fresh deployment is usable.
    expect(syncContents).toHaveBeenCalledTimes(1);
  });

  it('seeds demo accounts outside production', async () => {
    setNodeEnv('development');
    await service.seed();

    expect(seedUsers).toHaveBeenCalledTimes(1);
    expect(syncContents).toHaveBeenCalledTimes(1);
  });

  it('skips user seeding when users already exist, but still syncs content', async () => {
    setNodeEnv('production');
    userRepository.count.mockResolvedValue(1);
    await service.seed();

    expect(seedUsers).not.toHaveBeenCalled();
    // 内容同步与用户种子独立：有数据也照样跑，保持课程库最新
    expect(syncContents).toHaveBeenCalledTimes(1);
  });
});
