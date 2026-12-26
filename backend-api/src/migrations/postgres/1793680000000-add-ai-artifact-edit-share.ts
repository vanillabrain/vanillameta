import { MigrationInterface, QueryRunner, TableCheck, TableColumn } from 'typeorm';

const PERMISSION_CHECK = 'CHK_ai_artifact_share_permission';

/**
 * Edit rights on a share, and who wrote each revision. Existing shares read as 'view'. The columns
 * have no foreign key, so a departed person's id stays and is shown as such. Adds only what is
 * missing, so a rerun changes nothing.
 */
export class AddAiArtifactEditShare1793680000000 implements MigrationInterface {
  name = 'AddAiArtifactEditShare1793680000000';

  async up(runner: QueryRunner): Promise<void> {
    if (
      (await runner.hasTable('ai_artifact')) &&
      !(await runner.hasColumn('ai_artifact', 'updatedBy'))
    )
      await runner.addColumn(
        'ai_artifact',
        new TableColumn({ name: 'updatedBy', type: 'integer', isNullable: true }),
      );
    if (
      (await runner.hasTable('ai_artifact_version')) &&
      !(await runner.hasColumn('ai_artifact_version', 'savedBy'))
    )
      await runner.addColumn(
        'ai_artifact_version',
        new TableColumn({ name: 'savedBy', type: 'integer', isNullable: true }),
      );
    if (!(await runner.hasTable('ai_artifact_share'))) return;
    if (!(await runner.hasColumn('ai_artifact_share', 'permission')))
      await runner.addColumn(
        'ai_artifact_share',
        new TableColumn({
          name: 'permission',
          type: 'varchar',
          length: '8',
          default: "'view'",
          isNullable: false,
        }),
      );
    const table = await runner.getTable('ai_artifact_share');
    if (!table?.checks.some(check => check.name === PERMISSION_CHECK))
      await runner.createCheckConstraint(
        'ai_artifact_share',
        new TableCheck({ name: PERMISSION_CHECK, expression: "permission IN ('view', 'edit')" }),
      );
  }

  async down(): Promise<void> {
    throw new Error('ai artifact edit share rollback requires a reviewed backup plan.');
  }
}
