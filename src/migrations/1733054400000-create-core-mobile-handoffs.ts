import { MigrationInterface, QueryRunner, Table, TableIndex } from 'typeorm';

export class CreateCoreMobileHandoffs1733054400000 implements MigrationInterface {
  name = 'CreateCoreMobileHandoffs1733054400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('traveler_core_mobile_handoffs')) return;
    await queryRunner.createTable(new Table({
      name: 'traveler_core_mobile_handoffs',
      columns: [
        { name: 'id', type: 'varchar', length: '36', isPrimary: true, isNullable: false },
        { name: 'code_hash', type: 'varchar', length: '64', isNullable: false },
        { name: 'subject', type: 'varchar', length: '36', isNullable: false },
        { name: 'source_client', type: 'varchar', length: '64', isNullable: false },
        { name: 'target_client', type: 'varchar', length: '64', isNullable: false },
        { name: 'expires_at', type: 'datetime', isNullable: false },
        { name: 'used_at', type: 'datetime', isNullable: true },
        { name: 'created_at', type: 'datetime', default: 'CURRENT_TIMESTAMP', isNullable: false },
      ],
    }));
    await queryRunner.createIndex('traveler_core_mobile_handoffs', new TableIndex({ name: 'UQ_core_mobile_handoffs_code_hash', columnNames: ['code_hash'], isUnique: true }));
    await queryRunner.createIndex('traveler_core_mobile_handoffs', new TableIndex({ name: 'IDX_core_mobile_handoffs_expires_at', columnNames: ['expires_at'] }));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('traveler_core_mobile_handoffs')) await queryRunner.dropTable('traveler_core_mobile_handoffs');
  }
}
