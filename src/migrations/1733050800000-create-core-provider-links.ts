import { MigrationInterface, QueryRunner, Table, TableIndex } from 'typeorm';

/** Provider identities must be deployed explicitly before products can rely on Core SSO. */
export class CreateCoreProviderLinks1733050800000 implements MigrationInterface {
  name = 'CreateCoreProviderLinks1733050800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('traveler_core_provider_links')) return;
    await queryRunner.createTable(new Table({
      name: 'traveler_core_provider_links',
      columns: [
        { name: 'id', type: 'varchar', length: '36', isPrimary: true, isNullable: false },
        { name: 'provider', type: 'varchar', length: '32', isNullable: false },
        { name: 'provider_subject', type: 'varchar', length: '255', isNullable: false },
        { name: 'subject', type: 'varchar', length: '36', isNullable: false },
      ],
    }));
    await queryRunner.createIndex('traveler_core_provider_links', new TableIndex({
      name: 'IDX_core_provider_links_provider_subject',
      columnNames: ['provider', 'provider_subject'],
      isUnique: true,
    }));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('traveler_core_provider_links')) {
      await queryRunner.dropTable('traveler_core_provider_links');
    }
  }
}
