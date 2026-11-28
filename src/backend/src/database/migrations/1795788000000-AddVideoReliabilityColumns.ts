import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

export class AddVideoReliabilityColumns1795788000000 implements MigrationInterface {
  name = 'AddVideoReliabilityColumns1795788000000';

  private static readonly TABLE = 'video_generation_tasks';

  private static readonly COLUMNS: TableColumn[] = [
    new TableColumn({ name: 'stage', type: 'varchar', length: '20', default: "'queued'" }),
    new TableColumn({ name: 'errorCode', type: 'varchar', length: '50', isNullable: true }),
    new TableColumn({ name: 'attemptToken', type: 'varchar', length: '36', isNullable: true }),
    new TableColumn({ name: 'qaEvidence', type: 'text', isNullable: true }),
  ];

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable(AddVideoReliabilityColumns1795788000000.TABLE))) return;
    for (const column of AddVideoReliabilityColumns1795788000000.COLUMNS) {
      if (await queryRunner.hasColumn(AddVideoReliabilityColumns1795788000000.TABLE, column.name)) {
        continue;
      }
      await queryRunner.addColumn(AddVideoReliabilityColumns1795788000000.TABLE, column);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable(AddVideoReliabilityColumns1795788000000.TABLE))) return;
    for (const column of [...AddVideoReliabilityColumns1795788000000.COLUMNS].reverse()) {
      if (await queryRunner.hasColumn(AddVideoReliabilityColumns1795788000000.TABLE, column.name)) {
        await queryRunner.dropColumn(AddVideoReliabilityColumns1795788000000.TABLE, column.name);
      }
    }
  }
}
