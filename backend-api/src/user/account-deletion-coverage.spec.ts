import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource, EntityManager } from 'typeorm';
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
  'analysis_creation_receipt',
  'analytics_collected_events',
  'artifact_comment',
  'artifact_comment_receipt',
  'artifact_comment_thread',
  'artifact_suggestion',
  'batch_jobs',
  'bi_condition_report',
  'bi_organization',
  'bi_organization_member',
  'bi_policy_audit',
  'client_analytics_events',
  'commerce_run',
  'commerce_source',
  'dashboard_delete_receipt',
  'dashboard_lifecycle_receipt',
  'dashboard_publication',
  'dashboard_revision',
  'database',
  'document_share',
  'document_summary',
  'enterprise_audit_event',
  'enterprise_bundle_handover',
  'enterprise_classification_request',
  'enterprise_dashboard_delivery',
  'enterprise_delivery_receipt',
  'enterprise_enrollment',
  'enterprise_group_delivery',
  'enterprise_group_grant',
  'enterprise_group_member',
  'enterprise_group_request',
  'enterprise_handover_proposal',
  'enterprise_handover_transfer',
  'enterprise_notification_audience',
  'enterprise_notification_state',
  'enterprise_resource_grant',
  'enterprise_source_handover',
  'enterprise_staff_departure',
  'enterprise_staff_transfer',
  'event_sessions',
  'explore_view',
  'export_job',
  'file_refresh',
  'invite_redemption',
  'job_metrics',
  'login_history',
  'mcp_oauth_grant',
  'metric_delete_receipt',
  'performance_metrics',
  'personal_library_state',
  'personal_view',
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
  'source_model_receipt',
  'studio_execution',
  'studio_publication',
  'studio_publication_request',
  'studio_remix_request',
  'studio_run',
  'user_mapping',
  'user_quota',
];

/** Rows kept on purpose after the account is gone. Give the reason and who decided. */
const KEPT: Record<string, string> = {};

describe('account deletion covers every table that names a person', () => {
  let db: DataSource;
  const removed = new Set<string>();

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
      id: 7,
      userId: 'leaver',
      email: 'leaver@example.com',
      password: hashPassword('Leaver!1'),
    } as never);
    const original = EntityManager.prototype.delete;
    const spy = jest
      .spyOn(EntityManager.prototype, 'delete')
      .mockImplementation(function (this: EntityManager, target, criteria) {
        removed.add(this.connection.getMetadata(target).tableName);
        return original.call(this, target, criteria);
      });
    const service = new UserService(db.getRepository(User), {} as never, {} as never);
    expect(await service.deleteUser('leaver', 'Leaver!1')).toBe('success');
    spy.mockRestore();
  });
  afterAll(() => db?.destroy());

  const naming = () =>
    db.entityMetadatas
      .filter(meta =>
        meta.columns.some(
          column =>
            PERSON.test(column.propertyName) &&
            !meta.foreignKeys.some(key => key.columns.includes(column)),
        ),
      )
      .map(meta => meta.tableName);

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

  it('removes the person and the tables known to need it', () => {
    expect([...removed]).toEqual(
      expect.arrayContaining(['user', 'ai_artifact', 'ai_artifact_share', 'artifact_file']),
    );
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
