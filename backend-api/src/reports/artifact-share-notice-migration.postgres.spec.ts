import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AddArtifactCommentNotification1793590000000 } from '../migrations/postgres/1793590000000-add-artifact-comment-notification';
import { AllowArtifactShareNotice1793670000000 } from '../migrations/postgres/1793670000000-allow-artifact-share-notice';

describe('artifact share notice migration', () => {
  it('drops NOT NULL only while the column still has it, and refuses a rollback', async () => {
    const runner = {
      connection: { options: { type: 'postgres' } },
      hasTable: jest.fn(async () => true),
      getTable: jest.fn(async () => ({
        schema: 'public',
        columns: [{ name: 'threadId', isNullable: false }],
      })),
      query: jest.fn(async () => undefined),
      changeColumn: jest.fn(async () => undefined),
    };
    const migration = new AllowArtifactShareNotice1793670000000();
    await migration.up(runner as never);
    expect(runner.query.mock.calls).toEqual([
      [
        'ALTER TABLE "public"."artifact_comment_notification" ALTER COLUMN "threadId" DROP NOT NULL',
      ],
    ]);
    expect(runner.changeColumn).not.toHaveBeenCalled();

    runner.getTable.mockResolvedValueOnce({
      schema: 'public',
      columns: [{ name: 'threadId', isNullable: true }],
    });
    await migration.up(runner as never);
    runner.hasTable.mockResolvedValueOnce(false);
    await migration.up(runner as never);
    expect(runner.query).toHaveBeenCalledTimes(1);

    runner.connection.options.type = 'sqlite';
    await migration.up(runner as never);
    expect(runner.changeColumn).toHaveBeenCalledTimes(1);
    expect(runner.query).toHaveBeenCalledTimes(1);

    await expect(migration.down()).rejects.toThrow('backup plan');
  });

  // Opt-in against PostgreSQL, same switches as report-comment-migration.spec.ts.
  (process.env.VM_REPORT_COMMENT_POSTGRES_PORT ? it : it.skip)(
    'keeps the notifications that exist and accepts a share notice, on PostgreSQL',
    async () => {
      const connection = {
        type: 'postgres' as const,
        host: process.env.VM_REPORT_COMMENT_POSTGRES_HOST || '127.0.0.1',
        port: Number(process.env.VM_REPORT_COMMENT_POSTGRES_PORT),
        username: process.env.VM_REPORT_COMMENT_POSTGRES_USER || 'postgres',
        password: process.env.VM_REPORT_COMMENT_POSTGRES_PASSWORD,
        database: process.env.VM_REPORT_COMMENT_POSTGRES_DB || 'postgres',
      };
      const schema = 'vm_share_notice_' + randomUUID().replace(/-/g, '').slice(0, 16);
      const admin = await new DataSource(connection).initialize();
      await admin.query(`CREATE SCHEMA "${schema}"`);
      const db = await new DataSource({
        ...connection,
        extra: { options: `-c search_path=${schema},public` },
        entities: [],
      }).initialize();
      try {
        const runner = db.createQueryRunner();
        try {
          await new AddArtifactCommentNotification1793590000000().up(runner);
        } finally {
          await runner.release();
        }
        const thread = randomUUID();
        await db.query(
          `INSERT INTO "artifact_comment_notification"
            ("id", "recipientId", "organizationKey", "artifactKind", "artifactId", "threadId",
             "event", "actorKind", "actorId", "createdAt")
           VALUES ($1, 2, 1, 'ai_artifact', $2, $3, 'thread.created', 'user', 1, '2026-12-01T00:00:00Z')`,
          [randomUUID(), randomUUID(), thread],
        );

        const migration = new AllowArtifactShareNotice1793670000000();
        const second = db.createQueryRunner();
        try {
          await migration.up(second);
          await migration.up(second);
        } finally {
          await second.release();
        }

        expect(
          await db.query(
            `SELECT "threadId" FROM "artifact_comment_notification" WHERE "event" = 'thread.created'`,
          ),
        ).toEqual([{ threadId: thread }]);
        expect(
          await db.query(
            `SELECT "is_nullable" FROM information_schema.columns
             WHERE table_schema = $1 AND table_name = 'artifact_comment_notification' AND column_name = 'threadId'`,
            [schema],
          ),
        ).toEqual([{ is_nullable: 'YES' }]);
        await db.query(
          `INSERT INTO "artifact_comment_notification"
            ("id", "recipientId", "organizationKey", "artifactKind", "artifactId", "threadId",
             "event", "actorKind", "actorId", "createdAt")
           VALUES ($1, 2, 1, 'ai_artifact', $2, NULL, 'artifact.shared', 'user', 1, '2026-12-02T00:00:00Z')`,
          [randomUUID(), randomUUID()],
        );
        await expect(migration.down()).rejects.toThrow('backup plan');
      } finally {
        await db.destroy();
        await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        await admin.destroy();
      }
    },
  );
});
