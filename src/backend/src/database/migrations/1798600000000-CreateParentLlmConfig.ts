import { MigrationInterface, QueryRunner, Table } from 'typeorm';

/**
 * Per-parent custom LLM endpoint configuration.
 *
 * Matches what `synchronize` emits for ParentLlmConfig on both SQLite and
 * PostgreSQL so the migration chain and entity metadata never drift.
 */
export class CreateParentLlmConfig1798600000000 implements MigrationInterface {
  name = 'CreateParentLlmConfig1798600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPostgres = queryRunner.connection.options.type === 'postgres';
    const DATE = isPostgres ? 'timestamp' : 'datetime';
    const NOW = isPostgres ? 'now()' : "datetime('now')";
    const bool = (value: boolean): string | number => (isPostgres ? String(value) : value ? 1 : 0);

    await queryRunner.createTable(
      new Table({
        name: 'parent_llm_config',
        columns: [
          {
            name: 'id',
            type: 'integer',
            isPrimary: true,
            isGenerated: true,
            generationStrategy: 'increment',
          },
          { name: 'parentId', type: 'integer', isUnique: true },
          { name: 'baseUrl', type: 'varchar', length: '512' },
          { name: 'model', type: 'varchar', length: '200' },
          { name: 'casualModel', type: 'varchar', length: '200', isNullable: true },
          { name: 'apiKeyCipher', type: 'text', isNullable: true },
          { name: 'enabled', type: 'boolean', default: bool(true) },
          { name: 'createdAt', type: DATE, default: NOW },
          { name: 'updatedAt', type: DATE, default: NOW },
        ],
      }),
      true,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('parent_llm_config', true);
  }
}
