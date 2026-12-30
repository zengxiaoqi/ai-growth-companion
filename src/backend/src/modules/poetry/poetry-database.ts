import { DataSource } from 'typeorm';

// Minimal bootstrap corpus from data/poetry.json (public-domain Tang poetry).
const SEEDS = [
  { title: '帝京篇十首 一', content: '秦川雄帝宅，函谷壯皇居。\n綺殿千尋起，離宮百雉餘。\n連甍遙接漢，飛觀迥凌虛。\n雲日隱層闕，風煙出綺疎。', type: '五言律诗' },
  { title: '帝京篇十首 二', content: '巖廊罷機務，崇文聊駐輦。\n玉匣啓龍圖，金繩披鳳篆。\n韋編斷仍續，縹帙舒還卷。\n對此乃淹留，欹案觀墳典。', type: '五言律诗' },
  { title: '帝京篇十首 三', content: '移步出詞林，停輿欣武宴。\n琱弓寫明月，駿馬疑流電。\n驚雁落虛弦，啼猿悲急箭。\n閱賞誠多美，於茲乃忘倦。', type: '五言律诗' },
];

/** Bootstrap only a new/empty catalogue, never synchronize an imported schema. */
export async function initializePoetryDatabase(source: DataSource): Promise<DataSource> {
  if (!source.isInitialized) await source.initialize();
  const runner = source.createQueryRunner();
  try {
    if (await runner.hasTable('poems')) return source;
    await runner.startTransaction();
    await runner.query('CREATE TABLE IF NOT EXISTS dynasties (id INTEGER PRIMARY KEY AUTOINCREMENT, name VARCHAR NOT NULL, name_zh_hant VARCHAR, sort_order INTEGER)');
    await runner.query('CREATE TABLE IF NOT EXISTS authors (id INTEGER PRIMARY KEY AUTOINCREMENT, name VARCHAR NOT NULL, name_zh_hant VARCHAR, dynasty_id INTEGER)');
    await runner.query('CREATE TABLE poems (id INTEGER PRIMARY KEY AUTOINCREMENT, title VARCHAR NOT NULL, content TEXT NOT NULL, author_id INTEGER, dynasty_id INTEGER, type VARCHAR, title_zh_hant VARCHAR, content_zh_hant TEXT)');
    await runner.query('INSERT INTO dynasties (name, sort_order) VALUES (?, ?)', ['唐', 1]);
    const [dynasty] = await runner.query('SELECT last_insert_rowid() AS id');
    await runner.query('INSERT INTO authors (name, dynasty_id) VALUES (?, ?)', ['太宗皇帝', dynasty.id]);
    const [author] = await runner.query('SELECT last_insert_rowid() AS id');
    for (const poem of SEEDS) {
      await runner.query('INSERT INTO poems (title, content, type, author_id, dynasty_id) VALUES (?, ?, ?, ?, ?)', [poem.title, poem.content, poem.type, author.id, dynasty.id]);
    }
    await runner.commitTransaction();
    return source;
  } catch (error) {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    throw error;
  } finally {
    await runner.release();
  }
}
