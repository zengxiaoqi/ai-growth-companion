import { DataSource } from 'typeorm';
import { Poem } from '../../src/modules/poetry/entities/poem.entity';
import { Author } from '../../src/modules/poetry/entities/author.entity';
import { Dynasty } from '../../src/modules/poetry/entities/dynasty.entity';
import { initializePoetryDatabase } from '../../src/modules/poetry/poetry-database';
import { PoetryService } from '../../src/modules/poetry/poetry.service';

describe('poetry database bootstrap', () => {
  let source: DataSource;
  beforeEach(() => {
    source = new DataSource({ type: 'sqlite', database: ':memory:', entities: [Poem, Author, Dynasty], synchronize: false });
  });
  afterEach(async () => { if (source.isInitialized) await source.destroy(); });

  it('initializes an absent catalogue with queryable poems, authors and dynasties', async () => {
    await initializePoetryDatabase(source);
    const service = new PoetryService(source.getRepository(Poem), source.getRepository(Author), source.getRepository(Dynasty));
    const result = await service.findAll();
    expect(result.total).toBe(3);
    expect(await service.findRandom()).not.toBeNull();
    expect((await service.findAuthors()).total).toBe(1);
    expect(await service.findDynasties()).toHaveLength(1);
    await initializePoetryDatabase(source);
    expect(await source.getRepository(Poem).count()).toBe(3);
  });

  it('does not modify an imported catalogue, even an empty one', async () => {
    await source.initialize();
    await source.query('CREATE TABLE poems (id INTEGER PRIMARY KEY, custom_column TEXT)');
    await initializePoetryDatabase(source);
    expect(await source.query('SELECT * FROM poems')).toEqual([]);
    const columns = await source.query('PRAGMA table_info(poems)');
    expect(columns.map((c: { name: string }) => c.name)).toEqual(['id', 'custom_column']);
  });
});
