import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource, EntityManager, EntityMetadata } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { hashPassword } from '../utils/password.util';
import { User } from './entities/user.entity';
import { UserService } from './user.service';

/**
 * No database constraint removes a row that names a person by a plain id, so deleteUser has to. AI
 * artifacts, file artifacts and their share links each shipped without that. A new table that names a
 * person fails here until deleteUser removes its rows, or it is listed below with the reason to keep them.
 */
const PERSON =
  /^(owner|user|userInfo|recipient|author|actor|grantee|member|reviewer|requester|publisher|subject|sourceOwner)Id$|^(created|updated|resolved|requested|reviewed|decided|accepted|completed)By$/;

/** Entity files are found by name; the first test below fails when one is named otherwise. */
const ENTITY_FILE = /\.(entity|entities)\.ts$/;

/** Tables from before this check. Nobody has decided whether deleteUser should clear them: do not add here. */
const UNDECIDED = [
  'ai_settings',
  'ai_usage_ledger',
  'analytics_collected_events',
  'artifact_comment',
  'artifact_comment_thread',
  'artifact_suggestion',
  'batch_jobs',
  'bi_condition_report',
  'bi_organization',
  'bi_policy_audit',
  'client_analytics_events',
  'commerce_run',
  'commerce_source',
  'dashboard_delete_receipt',
  'dashboard_lifecycle_receipt',
  'dashboard_publication',
  'dashboard_revision',
  'database',
  'document_summary',
  'enterprise_audit_event',
  'enterprise_bundle_handover',
  'enterprise_delivery_receipt',
  'enterprise_handover_proposal',
  'enterprise_handover_transfer',
  'enterprise_notification_audience',
  'enterprise_notification_state',
  'enterprise_source_handover',
  'enterprise_staff_departure',
  'enterprise_staff_transfer',
  'event_sessions',
  'export_job',
  'file_refresh',
  'invite_redemption',
  'job_metrics',
  'login_history',
  'metric_delete_receipt',
  'performance_metrics',
  'private_report',
  'private_report_delivery',
  'private_report_delivery_receipt',
  'private_report_request',
  'private_report_revision',
  'queue_jobs',
  'slow_query_logs',
  'source_catalog_entry',
  'source_condition_entry',
  'source_delete_receipt',
  'studio_execution',
  'studio_publication',
  'studio_run',
  'user_mapping',
];

/** Rows kept on purpose after the account is gone. Give the reason and who decided. */
const KEPT: Record<string, string> = {};

/** Columns that name the leaver in a row that belongs to somebody else. */
const OTHERS_ROW: Record<string, string[]> = {
  // The recipient's notice. It goes when the recipient or the commented artifact does.
  artifact_comment_notification: ['actorId'],
};

const LEAVER = 7;
const STAYER = 8;
let serial = 0;
/** Any value the column accepts, different every time so unique indexes hold. */
function filler(column: ColumnMetadata) {
  serial += 1;
  if (column.propertyName === 'artifactKind') return 'ai_artifact';
  if (column.type === 'boolean' || column.type === Boolean) return false;
  if (/date|time/.test(String(column.type)) || column.type === Date) return new Date();
  if (/json/.test(String(column.type))) return {};
  if (/int|decimal|float|real|double|numeric/.test(String(column.type)) || column.type === Number)
    return 1000 + serial;
  return String(serial).padStart(8, '0');
}

describe('account deletion covers every table that names a person', () => {
  let db: DataSource;
  /** Tables cleared by a column that names the person. */
  const removed = new Set<string>();
  const people = (meta: EntityMetadata) =>
    meta.columns.filter(
      column =>
        // user.userId is the login name.
        meta.target !== User &&
        PERSON.test(column.propertyName) &&
        !meta.foreignKeys.some(key => key.columns.includes(column)),
    );
  /** One row per person column naming the leaver there and the stayer elsewhere, and one of the stayer. */
  const seed = async () => {
    for (const meta of db.entityMetadatas) {
      if (!people(meta).length || UNDECIDED.includes(meta.tableName)) continue;
      for (const named of [...people(meta), null]) {
        const row = {};
        for (const column of meta.columns)
          if (!column.isGenerated)
            column.setEntityValue(
              row,
              people(meta).includes(column) ? (column === named ? LEAVER : STAYER) : filler(column),
            );
        await db.getRepository(meta.target).insert(row);
      }
    }
  };

  beforeAll(async () => {
    // analytics-event.entity.ts picks a column type SQLite has only for this value.
    process.env.NODE_ENV = 'local';
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [__dirname + '/../**/*.entity.ts', __dirname + '/../**/*.entities.ts'],
      synchronize: true,
    }).initialize();
    await db.getRepository(User).insert({
      id: LEAVER,
      userId: 'leaver',
      email: 'leaver@example.com',
      password: hashPassword('Leaver!1'),
    } as never);
    await seed();
    const original = EntityManager.prototype.delete;
    const spy = jest
      .spyOn(EntityManager.prototype, 'delete')
      .mockImplementation(function (this: EntityManager, target, criteria) {
        // Rows that go with something the person owned do not count: others' rows go that way too.
        if (Object.keys(criteria).some(key => PERSON.test(key)))
          removed.add(this.connection.getMetadata(target).tableName);
        return original.call(this, target, criteria);
      });
    const service = new UserService(db.getRepository(User), {} as never, {} as never);
    expect(await service.deleteUser('leaver', 'Leaver!1')).toBe('success');
    spy.mockRestore();
  });
  afterAll(() => db?.destroy());

  const naming = () =>
    db.entityMetadatas.filter(meta => people(meta).length).map(meta => meta.tableName);

  it('looks at every entity the app declares', () => {
    const files = (folder: string): string[] =>
      readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
        entry.isDirectory() ? files(join(folder, entry.name)) : [join(folder, entry.name)],
      );
    const declared = files(join(__dirname, '..')).filter(
      file => file.endsWith('.ts') && /^@Entity\(/m.test(readFileSync(file, 'utf8')),
    );
    expect(declared.filter(file => !ENTITY_FILE.test(file))).toEqual([]);
    expect(db.entityMetadatas.length).toBeGreaterThanOrEqual(declared.length);
  });

  it('removes the person and the tables known to need it', async () => {
    expect(await db.getRepository(User).count()).toBe(0);
    expect([...removed]).toEqual(
      expect.arrayContaining(['ai_artifact', 'ai_artifact_share', 'artifact_file']),
    );
  });

  it('removes the rows of the leaver by every column that names a person, and nobody else', async () => {
    const left: string[] = [];
    const lost: string[] = [];
    for (const meta of db.entityMetadatas) {
      if (!removed.has(meta.tableName) || !people(meta).length) continue;
      const repository = db.getRepository(meta.target);
      for (const { propertyName } of people(meta))
        if (
          !OTHERS_ROW[meta.tableName]?.includes(propertyName) &&
          (await repository.countBy({ [propertyName]: LEAVER }))
        )
          left.push(`${meta.tableName}.${propertyName}`);
      for (const column of OTHERS_ROW[meta.tableName] ?? [])
        if (!(await repository.countBy({ [column]: LEAVER })))
          lost.push(`${meta.tableName}.${column}`);
      const stayer = Object.fromEntries(people(meta).map(column => [column.propertyName, STAYER]));
      if ((await repository.countBy(stayer)) !== 1) lost.push(meta.tableName);
    }
    expect({ left, lost }).toEqual({ left: [], lost: [] });
  });

  it('leaves no table undecided except the ones from before this check', () => {
    const open = naming().filter(
      table => !removed.has(table) && !(table in KEPT) && !UNDECIDED.includes(table),
    );
    // Delete the rows in UserService.deleteUser (user.service.ts), in its transaction.
    expect(open).toEqual([]);
  });

  it('keeps no entry that is no longer needed', () => {
    const names = naming();
    expect(
      [...UNDECIDED, ...Object.keys(KEPT)].filter(
        table => removed.has(table) || !names.includes(table),
      ),
    ).toEqual([]);
  });
});
