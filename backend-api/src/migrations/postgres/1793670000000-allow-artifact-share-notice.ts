import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/**
 * An AI artifact share notice names no thread, so a notification's threadId may be empty. Existing
 * rows keep their thread.
 */
export class AllowArtifactShareNotice1793670000000 implements MigrationInterface {
  name = 'AllowArtifactShareNotice1793670000000';

  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('artifact_comment_notification'))) return;
    const table = await runner.getTable('artifact_comment_notification');
    if (!table || table.columns.find(column => column.name === 'threadId')?.isNullable) return;
    // TypeORM's PostgreSQL changeColumn drops and re-adds the column, which would empty every threadId.
    if (runner.connection.options.type === 'postgres') {
      await runner.query(
        `ALTER TABLE "${table.schema}"."artifact_comment_notification" ALTER COLUMN "threadId" DROP NOT NULL`,
      );
    }
    else
      await runner.changeColumn(
        'artifact_comment_notification',
        'threadId',
        new TableColumn({ name: 'threadId', type: 'varchar', length: '36', isNullable: true }),
      );
  }

  async down(): Promise<void> {
    throw new Error('artifact share notice rollback requires a reviewed backup plan.');
  }
}
