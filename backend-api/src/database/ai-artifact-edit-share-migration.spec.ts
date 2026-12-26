import { DataSource } from 'typeorm';
import { AiArtifactShare } from '../ai-artifacts/ai-artifact-share.entity';
import { AiArtifactVersion } from '../ai-artifacts/ai-artifact-version.entity';
import { AiArtifact } from '../ai-artifacts/ai-artifact.entity';
import { AddAiArtifactEditShare1793680000000 } from '../migrations/postgres/1793680000000-add-ai-artifact-edit-share';

/** A schema that already has the three columns, or lacks them, decided by `present`. */
function runnerWith(present: Set<string>) {
  const added: string[] = [];
  const checks = new Set<string>();
  return {
    added,
    checks,
    runner: {
      hasTable: jest.fn(async () => true),
      hasColumn: jest.fn(async (table: string, column: string) =>
        present.has(`${table}.${column}`),
      ),
      addColumn: jest.fn(async (table: string, column: { name: string }) => {
        added.push(`${table}.${column.name}`);
        present.add(`${table}.${column.name}`);
      }),
      getTable: jest.fn(async () => ({ checks: [...checks].map(name => ({ name })) })),
      createCheckConstraint: jest.fn(async (_table: string, check: { name: string }) => {
        checks.add(check.name);
      }),
    },
  };
}

describe('AI artifact edit share PostgreSQL migration', () => {
  it('adds the permission, updater and saver columns and the permission check, once', async () => {
    const { runner, added, checks } = runnerWith(new Set());
    const migration = new AddAiArtifactEditShare1793680000000();
    await migration.up(runner as never);

    expect(added).toEqual([
      'ai_artifact.updatedBy',
      'ai_artifact_version.savedBy',
      'ai_artifact_share.permission',
    ]);
    expect([...checks]).toEqual(['CHK_ai_artifact_share_permission']);

    await migration.up(runner as never);
    expect(added).toHaveLength(3);
    expect(runner.createCheckConstraint).toHaveBeenCalledTimes(1);
  });

  it('names the same columns and check that the entities declare', async () => {
    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [AiArtifact, AiArtifactVersion, AiArtifactShare],
      synchronize: true,
    }).initialize();
    const declared = (
      entity: typeof AiArtifact | typeof AiArtifactShare | typeof AiArtifactVersion,
    ) => db.getMetadata(entity).columns.map(column => column.databaseName);
    expect(declared(AiArtifact)).toContain('updatedBy');
    expect(declared(AiArtifactVersion)).toContain('savedBy');
    expect(declared(AiArtifactShare)).toContain('permission');
    expect(db.getMetadata(AiArtifactShare).checks.map(check => check.name)).toEqual([
      'CHK_ai_artifact_share_permission',
    ]);
    await db.destroy();
  });

  it('refuses a rollback', async () => {
    await expect(new AddAiArtifactEditShare1793680000000().down()).rejects.toThrow('backup plan');
  });
});
