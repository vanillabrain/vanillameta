import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/**
 * The owner's session epoch of a file link. Links of an owner who may not have one any more (inactive,
 * a grade without publish, another organization than the file's) get none, so they stay closed.
 */
export class AddFileLinkEpoch1793660000000 implements MigrationInterface {
  name = 'AddFileLinkEpoch1793660000000';

  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('artifact_file'))) return;
    if (await runner.hasColumn('artifact_file', 'shareAuthVersion')) return;
    await runner.addColumn(
      'artifact_file',
      new TableColumn({ name: 'shareAuthVersion', type: 'integer', isNullable: true }),
    );
    await runner.query(`
      UPDATE "artifact_file" f SET "shareAuthVersion" = u."authVersion"
      FROM "user" u LEFT JOIN "enterprise_membership" m ON m."userId" = u."id"
      WHERE u."id" = f."ownerId" AND f."shareHash" IS NOT NULL AND u."active" IS NOT FALSE
        AND (m."userId" IS NULL OR (
          m."role" IN ('admin', 'editor', 'member')
          AND (f."organizationId" IS NULL OR f."organizationId" = m."organizationId")
        ))`);
  }

  async down(): Promise<void> {
    throw new Error('file link epoch rollback requires a reviewed backup plan.');
  }
}
