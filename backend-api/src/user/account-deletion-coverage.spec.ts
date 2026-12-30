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
  /^(owner|user|userInfo|recipient|author|actor|grantee|member|reviewer|requester|publisher|subject|sourceOwner)Id$|^(created|updated|resolved|requested|reviewed|decided|accepted|completed|saved)By$/;

/** Entity files are found by name; the first test below fails when one is named otherwise. */
const ENTITY_FILE = /\.(entity|entities)\.ts$/;

/** Rows that stop the deletion until the person removes them (account-holdings.ts). */
const BLOCKING = ['database', 'private_report'];

/** Rows kept on purpose after the account is gone, and why. Decided with the owner on 2026-12-24. */
const KEPT: Record<string, string> = {
  // Records of who did what.
  bi_policy_audit: 'audit',
  enterprise_audit_event: 'audit',
  enterprise_notification_audience: 'audit: whom an event was about',
  enterprise_staff_departure: 'approval record',
  enterprise_staff_transfer: 'approval record',
  enterprise_handover_proposal: 'approval record of both people',
  enterprise_handover_transfer: 'approval record of both people',
  enterprise_source_handover: 'approval record of both people',
  enterprise_bundle_handover: 'approval record of both people',
  dashboard_delete_receipt: 'record of a deletion',
  dashboard_lifecycle_receipt: 'record of an archive or restore',
  metric_delete_receipt: 'record of a deletion',
  source_delete_receipt: 'record of a deletion, and the plan for files still to be removed',
  login_history: 'sign-in record',
  invite_redemption: 'sign-up record',
  ai_usage_ledger: 'AI usage and cost',
  ai_settings: 'who last changed the server AI settings',
  ai_model: 'who added an AI to the server AI settings',

  // Content and history that other people still read.
  artifact_comment: 'shown as written by a person who left',
  artifact_comment_thread: 'shown as written by a person who left',
  artifact_suggestion: 'shown as written by a person who left',
  ai_artifact_version:
    'shown as saved by a person who left; its artifact is removed with the owner',
  bi_organization: 'its groups and members belong to other people too',
  dashboard_revision: 'history of a dashboard that may have a new owner',
  source_catalog_entry: 'history of a source that may have a new owner',
  source_condition_entry: 'history of a source that may have a new owner',
  dashboard_publication: 'a live link blocks the deletion; an ended one is history',
  studio_publication: 'a live link blocks the deletion; an ended one is history',

  // Rows that cannot be there once the deletion is allowed: each needs a report of the same owner.
  private_report_revision: 'needs a private_report',
  private_report_request: 'needs a private_report',
  private_report_delivery_receipt: 'needs a private_report',

  file_refresh: 'the file cleanup finds what to remove by these rows',

  // Operation logs. Only slow_query_logs is written with a person today.
  client_analytics_events: 'operation log',
  event_sessions: 'operation log',
  job_metrics: 'operation log',
  performance_metrics: 'operation log',
  queue_jobs: 'operation log',
  slow_query_logs: 'operation log',
};

/** Foreign keys to the user. The database refuses the deletion while such a row exists. */
const USER_KEYS = [
  'background_jobs',
  'document_authorization',
  'document_connection',
  // Checked before anything is removed: a member leaves the organization first.
  'enterprise_membership',
];

/** Columns that name the leaver in a row that belongs to somebody else. */
const OTHERS_ROW: Record<string, string[]> = {
  // The recipient's notice. It goes when the recipient or the commented artifact does.
  artifact_comment_notification: ['actorId'],
  // The requester's file. It expires on its own.
  export_job: ['sourceOwnerId'],
  // The owner's artifact is removed; a teammate's writes on it still show who wrote them.
  // A teammate's copy says whose it was; the name is gone with the account.
  ai_artifact: ['updatedBy', 'sourceOwnerId'],
  // Cannot be there once the deletion is allowed: it needs a report of the same owner.
  private_report_delivery: ['ownerId'],
};

/** Tables that hold the login name instead of the id. */
const BY_LOGIN = ['analytics_collected_events', 'batch_jobs'];

const LEAVER = 7;
const STAYER = 8;
const person = (meta: EntityMetadata, id: number) =>
  BY_LOGIN.includes(meta.tableName) ? (id === LEAVER ? 'leaver' : 'stayer') : id;
let serial = 0;
/** Any value the column accepts, different every time so unique indexes hold. */
function filler(column: ColumnMetadata) {
  serial += 1;
  if (column.propertyName === 'artifactKind') return 'ai_artifact';
  if (column.propertyName === 'visibility') return 'private';
  if (column.propertyName === 'permission') return 'view';
  // Only a sales project without files goes with the account; any other stops the deletion.
  if (column.entityMetadata.tableName === 'commerce_source' && column.propertyName === 'status')
    return 'empty';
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
  /** One row per person column naming the leaver there and others elsewhere, and one of the stayer. */
  const seed = async () => {
    for (const meta of db.entityMetadatas) {
      if (!people(meta).length || BLOCKING.includes(meta.tableName)) continue;
      for (const named of [...people(meta), null]) {
        const row = {};
        for (const column of meta.columns)
          if (!column.isGenerated)
            column.setEntityValue(
              row,
              people(meta).includes(column)
                ? column === named
                  ? person(meta, LEAVER)
                  : named
                  ? 1000 + (serial += 1)
                  : person(meta, STAYER)
                : filler(column),
            );
        await db.getRepository(meta.target).insert(row);
      }
    }
  };

  beforeAll(async () => {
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
    // The rows only have to name people; the reports and documents they point at do not exist.
    await db.query('PRAGMA foreign_keys = OFF');
    await seed();
    await db.query('PRAGMA foreign_keys = ON');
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
          (await repository.countBy({ [propertyName]: person(meta, LEAVER) }))
        )
          left.push(`${meta.tableName}.${propertyName}`);
      for (const column of OTHERS_ROW[meta.tableName] ?? [])
        if (!(await repository.countBy({ [column]: person(meta, LEAVER) })))
          lost.push(`${meta.tableName}.${column}`);
      const stayer = Object.fromEntries(
        people(meta).map(column => [column.propertyName, person(meta, STAYER)]),
      );
      if ((await repository.countBy(stayer)) !== 1) lost.push(meta.tableName);
    }
    expect({ left, lost }).toEqual({ left: [], lost: [] });
  });

  it('keeps every row it says it keeps', async () => {
    const lost: string[] = [];
    for (const meta of db.entityMetadatas.filter(({ tableName }) => tableName in KEPT))
      for (const { propertyName } of people(meta))
        if (
          !(await db.getRepository(meta.target).countBy({ [propertyName]: person(meta, LEAVER) }))
        )
          lost.push(`${meta.tableName}.${propertyName}`);
    expect(lost).toEqual([]);
  });

  it('has a decision for every table that names a person', () => {
    // Remove the rows in account-rows.ts, block the deletion in account-holdings.ts, or say in KEPT why they stay.
    expect(
      naming().filter(
        table => !removed.has(table) && !(table in KEPT) && !BLOCKING.includes(table),
      ),
    ).toEqual([]);
  });

  it('knows every foreign key to the user', () => {
    const keys = db.entityMetadatas
      .filter(meta => meta.foreignKeys.some(key => key.referencedEntityMetadata.target === User))
      .map(meta => meta.tableName);
    expect(keys.sort()).toEqual(USER_KEYS);
  });

  it('keeps no entry that is no longer needed', () => {
    const names = naming();
    expect(
      [...BLOCKING, ...Object.keys(KEPT)].filter(
        table => removed.has(table) || !names.includes(table),
      ),
    ).toEqual([]);
  });
});
