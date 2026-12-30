import { MigrationInterface, QueryRunner, Table } from 'typeorm';

export class CreateBrainTrainingAttempts1798500000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.createTable(
      new Table({
        name: 'brain_training_attempts',
        columns: [
          { name: 'id', type: 'varchar', length: '36', isPrimary: true },
          { name: 'childId', type: 'integer' },
          { name: 'theme', type: 'varchar', length: '20' },
          { name: 'difficulty', type: 'varchar', length: '20' },
          { name: 'seed', type: 'varchar', length: '10' },
          { name: 'generatorVersion', type: 'integer', default: 1 },
          { name: 'questions', type: 'text' },
          { name: 'result', type: 'text', isNullable: true },
          { name: 'rewardDay', type: 'varchar', length: '10', isNullable: true },
          {
            name: 'createdAt',
            type: runner.connection.options.type === 'postgres' ? 'timestamp' : 'datetime',
            default: runner.connection.options.type === 'postgres' ? 'now()' : "datetime('now')",
          },
        ],
        indices: [
          {
            name: 'UQ_brain_training_daily_reward',
            columnNames: ['childId', 'rewardDay'],
            isUnique: true,
          },
        ],
      }),
      true,
    );
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.dropTable('brain_training_attempts', true);
  }
}
