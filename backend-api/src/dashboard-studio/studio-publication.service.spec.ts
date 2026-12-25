import { DashboardRevision } from './entities/dashboard-revision.entity';
import { SourceCatalogEntry } from '../bi/entities/source-catalog-entry.entity';
import { User } from '../user/entities/user.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { EnterpriseResourcePolicyService } from '../enterprise/resource-policy.service';
import { EnterpriseOrganization } from '../enterprise/entities/enterprise-organization.entity';
import {
  EnterpriseGroup,
  EnterpriseGroupGrant,
  EnterpriseGroupMember,
} from '../enterprise/entities/enterprise-group.entity';
import { EnterpriseGroupDelivery } from '../enterprise/entities/enterprise-group-delivery.entity';
import { EnterpriseDashboardDelivery } from '../enterprise/entities/enterprise-dashboard-delivery.entity';
import { EnterpriseResourceGrant } from '../enterprise/entities/enterprise-resource-grant.entity';
import { EnterpriseAuditEvent } from '../enterprise/entities/enterprise-audit-event.entity';
jest.mock('../ai/ai.service', () => ({ AiService: class {} }));
import { DataSource, EntityManager } from 'typeorm';
import { AiDashboardService } from '../ai/ai-dashboard.service';
import { DuckDBService } from '../analysis/duckdb.service';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { DashboardShare } from '../dashboard/entities/dashboard_share.entity';
import { DashboardWidget } from '../dashboard/dashboard-widget/entities/dashboard-widget.entity';
import { UserMapping } from '../user/entities/user-mapping.entity';
import { Database } from '../database/entities/database.entity';
import { Dataset } from '../dataset/entities/dataset.entity';
import { Widget } from '../widget/entities/widget.entity';
import { Component } from '../component/entities/component.entity';
import { Metric } from '../metric/entities/metric.entity';
import { StudioState } from './entities/studio-state.entity';
import { StudioPublication, StudioPublicationRequest } from './entities/studio-publication.entity';
import { StudioPublicationService } from './studio-publication.service';
import { StudioRun } from './entities/studio-run.entity';
import { studioDigest } from './studio-legacy';
import { applyStudioOperation } from './studio-operations';
import { StudioService } from './studio.service';
import { SourceAccessService } from '../ownership/source-access.service';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
const draft = () => ({
  databaseId: 1,
  title: 'Studio actual',
  explanation: 'All time',
  widgets: [
    {
      title: 'Revenue',
      description: '',
      type: 'BOARD_NUMERIC',
      sql: 'SELECT sum(amount) AS value FROM source',
      valueField: 'value',
      decimalPlaces: 0,
    },
    {
      title: 'Channels',
      description: '',
      type: 'CHART_COLUMN',
      sql: 'SELECT category,sum(amount) AS value FROM source GROUP BY category',
      categoryField: 'category',
      valueField: 'value',
      decimalPlaces: 0,
    },
  ],
});
describe('T8 publication with real DuckDB aggregates and transactional metadata', () => {
  let db: DataSource,
    worker: DuckDBService,
    ai: AiDashboardService,
    studio: StudioService,
    publications: StudioPublicationService,
    root: string,
    id: number,
    connection: any;
  const previous = process.env.FILE_UPLOAD_DIR;
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-t4-'));
    process.env.FILE_UPLOAD_DIR = root;
    worker = new DuckDBService();
    const file = await worker.importFile({
      originalname: 'studio.csv',
      buffer: Buffer.from(
        'category,amount,event_time\nSite,300,2026-01-01T00:00:00Z\nMobile,200,2026-01-02T00:00:00Z\n',
      ),
    });
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [
        SourceCatalogEntry,
        User,
        EnterpriseMembership,
        EnterpriseOrganization,
        EnterpriseAuditEvent,
        EnterpriseResourceGrant,
        EnterpriseGroup,
        EnterpriseGroupMember,
        EnterpriseGroupGrant,
        EnterpriseDashboardDelivery,
        EnterpriseGroupDelivery,
        Dashboard,
        DashboardRevision,
        DashboardShare,
        DashboardWidget,
        UserMapping,
        Database,
        Dataset,
        Widget,
        Component,
        Metric,
        StudioState,
        StudioRun,
        StudioPublication,
        StudioPublicationRequest,
      ],
    }).initialize();
    await db.manager.save(Database, {
      id: 1,
      ownerId: 7,
      name: 'Source',
      connectionConfig: '{}',
      engine: 'duckdb',
      type: 'FILE',
    });
    for (const type of ['BOARD_NUMERIC', 'CHART_COLUMN', 'CHART_LINE'])
      await db.manager.save(Component, { type, title: type, option: '{}', useYn: 'Y' });
    connection = {
      captureDuckDBSnapshot: jest.fn(async () => ({ run: async callback => callback() })),
      withDuckDBSnapshot: jest.fn((_id, cb) => cb()),
      duckDBVersion: jest.fn().mockResolvedValue(studioDigest('test-source')),
      isDuckDB: jest.fn().mockResolvedValue(true),
      queryDuckDB: jest.fn((_id, sql, bindings) => worker.query(file.filename, sql, bindings)),
    };
    ai = new AiDashboardService({} as any, connection, db.getRepository(Dashboard));
    studio = new StudioService(db, ai, connection, new SourceAccessService(db));
    publications = new StudioPublicationService(db, studio, new SourceAccessService(db));
  });
  beforeEach(async () => {
    id = (await ai.save({ draft: draft() }, 7)).data.id;
  });
  afterAll(async () => {
    await worker?.onModuleDestroy();
    await db?.destroy();
    fs.rmSync(root, { recursive: true, force: true });
    if (previous === undefined) delete process.env.FILE_UPLOAD_DIR;
    else process.env.FILE_UPLOAD_DIR = previous;
  });
  const save = async (doc: any, requestId = 'request1-' + id, expectedRevision = doc.revision) =>
    studio.save(
      id,
      {
        requestId,
        expectedRevision,
        expectedSourceRevision: studioDigest('test-source'),
        document: doc,
      },
      7,
    );
  const publish = async (requestId = 'publish-' + id, settings: any = {}) => {
    const doc = (await studio.get(id, 7)).document;
    return publications.publish(
      id,
      {
        requestId,
        expectedRevision: doc.revision,
        visibility: 'link',
        allowRemix: false,
        ...settings,
      },
      7,
    );
  };
  it('closes previously issued public/remix tokens when organization policy is applied', async () => {
    const first = await publish('before-policy-' + id, { allowRemix: true });
    expect((await publications.read(first.token)).snapshot.blocks).toHaveLength(2);
    await db.manager.update(Dashboard, id, { governed: true });
    await expect(publications.read(first.token)).rejects.toMatchObject({ status: 403 });
    await expect(publications.read(first.token, 8)).rejects.toMatchObject({ status: 403 });
    await expect(publications.requireRemix(first.token, 8)).rejects.toMatchObject({ status: 403 });
    await expect(publish('after-policy-' + id)).rejects.toMatchObject({ status: 403 });
    expect((await publications.read(first.token, 7)).snapshot.blocks).toHaveLength(2);
    expect((await db.manager.findOneBy(StudioPublication, { token: first.token })).version).toBe(1);
  });
  it.each([
    ['revoked', { revokedAt: '2026-01-01T00:00:00.000Z' }, 410],
    ['remix disabled', { allowRemix: false }, 403],
    ['version changed', { version: 9 }, 409],
    ['parent changed', { dashboardId: 999999 }, 409],
    ['private visibility', { visibility: 'private' }, 403],
    ['expired', { expiresAt: '2000-01-01T00:00:00.000Z' }, 410],
    ['recipe removed', { remixTemplate: null }, 409],
  ] as const)(
    'rereads publication state after acquiring its parent (%s)',
    async (_label, change, status) => {
      const p = await publish('wait-parent-' + id, { allowRemix: true });
      await db.transaction(async manager => {
        const read = manager.findOne.bind(manager);
        let waited = false;
        const spy = jest
          .spyOn(manager, 'findOne')
          .mockImplementation(async (entity: any, options: any) => {
            if (entity === Dashboard && !waited) {
              waited = true;
              // Simulate a committed peer change while the parent acquisition was waiting.
              await manager.update(StudioPublication, { token: p.token }, change);
            }
            return read(entity, options);
          });
        try {
          await expect(
            publications.requireRemix(p.token, 8, p.version, manager),
          ).rejects.toMatchObject({ status });
          const reads = spy.mock.calls.filter(([entity]) => entity === StudioPublication);
          expect(reads).toHaveLength(2);
          expect(reads.every(([, options]) => !options.lock)).toBe(true);
        } finally {
          spy.mockRestore();
        }
      });
    },
  );

  it.each([false, true])(
    'revoke uses current publication after its parent wait (publisherChanged=%s)',
    async publisherChanged => {
      const p = await publish('revoke-wait-' + id, { allowRemix: true });
      const original = EntityManager.prototype.findOne;
      let waited = false;
      const spy = jest
        .spyOn(EntityManager.prototype, 'findOne')
        .mockImplementation(async function (entity: any, options: any) {
          if (entity === Dashboard && this.queryRunner?.isTransactionActive && !waited) {
            waited = true;
            await this.update(
              StudioPublication,
              { token: p.token },
              {
                version: 9,
                allowRemix: false,
                snapshot: '{"newSnapshot":true}',
                ...(publisherChanged ? { actorId: 8 } : {}),
              },
            );
          }
          return original.call(this, entity, options);
        });
      try {
        if (publisherChanged) {
          await expect(publications.revoke(p.token, 7)).rejects.toMatchObject({ status: 403 });
        } else {
          expect((await publications.revoke(p.token, 7)).version).toBe(9);
          expect(await db.manager.findOneBy(StudioPublication, { token: p.token })).toMatchObject({
            version: 9,
            allowRemix: false,
            snapshot: '{"newSnapshot":true}',
            revokedAt: expect.any(String),
          });
        }
        expect(waited).toBe(true);
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each([false, true])(
    'guards an execution against intervening publication changes (existing=%s)',
    async existing => {
      const first = existing ? await publish('race-first-' + id) : null;
      const basis = first ? { token: first.token, version: first.version } : null;
      const latest = await publish('race-private-' + id, { visibility: 'private' });
      const doc = (await studio.get(id, 7)).document;
      await expect(
        (publications.publish as any)(
          id,
          {
            requestId: 'race-stale-' + id,
            expectedRevision: doc.revision,
            visibility: 'link',
            allowRemix: false,
          },
          7,
          undefined,
          basis,
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(await publications.ownerMetadata(id, 7)).toEqual(latest);
      expect(await publications.committed('race-stale-' + id, 7)).toBeUndefined();
    },
  );

  it('checks publication basis again inside the snapshot transaction', async () => {
    const first = await publish('before-snapshot-' + id);
    const document = (await studio.get(id, 7)).document;
    const snapshot = studio.publicationSnapshot.bind(studio);
    const spy = jest
      .spyOn(studio, 'publicationSnapshot')
      .mockImplementationOnce(async (...args) => {
        await db.manager.update(
          StudioPublication,
          { token: first.token },
          {
            version: first.version + 1,
            visibility: 'private',
          },
        );
        return snapshot(...args);
      });
    try {
      await expect(
        publications.publish(
          id,
          {
            requestId: 'during-snapshot-' + id,
            expectedRevision: document.revision,
            visibility: 'link',
            allowRemix: false,
          },
          7,
          undefined,
          { token: first.token, version: first.version },
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(await publications.ownerMetadata(id, 7)).toMatchObject({
        version: first.version + 1,
        visibility: 'private',
      });
      expect(await publications.committed('during-snapshot-' + id, 7)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('rechecks a receipt committed while the snapshot was being prepared', async () => {
    const first = await publish('before-receipt-' + id);
    const document = (await studio.get(id, 7)).document;
    const body = {
      requestId: 'during-receipt-' + id,
      expectedRevision: document.revision,
      visibility: 'link',
      allowRemix: false,
    };
    const snapshot = studio.publicationSnapshot.bind(studio);
    const spy = jest
      .spyOn(studio, 'publicationSnapshot')
      .mockImplementationOnce(async (...args) => {
        await db.manager.insert(StudioPublicationRequest, {
          actorId: 7,
          requestId: body.requestId,
          payloadHash: studioDigest({ dashboardId: id, ...body }),
          result: JSON.stringify(first),
        });
        return snapshot(...args);
      });
    try {
      expect(await publications.publish(id, body, 7)).toEqual(first);
      expect(await publications.ownerMetadata(id, 7)).toEqual(first);
    } finally {
      spy.mockRestore();
    }
  });

  it('replays a guarded committed receipt without overwriting a later private publication', async () => {
    const doc = (await studio.get(id, 7)).document;
    const request = {
      requestId: 'guarded-replay-' + id,
      expectedRevision: doc.revision,
      visibility: 'link',
      allowRemix: false,
    };
    const first = await publications.publish(id, request, 7, undefined, null);
    const latest = await publish('guarded-newer-' + id, { visibility: 'private' });
    expect(await publications.publish(id, request, 7, undefined, null)).toEqual(first);
    expect(await publications.ownerMetadata(id, 7)).toEqual(latest);
  });

  it('publishes recomputed numbers/trends/layouts, with an explicit public whitelist and no source IDs/SQL', async () => {
    const result = await publish();
    expect(result.version).toBe(1);
    const shared = await publications.read(result.token);
    expect(shared.snapshot.blocks[0].datas).toEqual([{ value: 500 }]);
    expect(shared.snapshot.blocks[1].datas).toEqual(
      expect.arrayContaining([
        { category: 'Site', value: 300 },
        { category: 'Mobile', value: 200 },
      ]),
    );
    expect(shared.snapshot.blocks[0].trend.points).toHaveLength(2);
    expect(shared.snapshot.layouts.lg.map(g => g.id)).toEqual(['block-1', 'block-2']);
    expect(Object.keys(shared).sort()).toEqual([
      'allowRemix',
      'asOf',
      'dataVersion',
      'expiresAt',
      'snapshot',
      'token',
      'version',
      'visibility',
    ]);
    const encoded = JSON.stringify(shared);
    for (const key of [
      'sql',
      'sourceId',
      'databaseId',
      'dashboardId',
      'definitionKey',
      'measureRefs',
      'dimensionRefs',
      'connectionConfig',
      'contribution',
      'dimensionColumn',
      'column_name',
    ])
      expect(encoded).not.toContain('"' + key + '"');
    expect(await publications.ownerMetadata(id, 7)).toEqual(result);
    await expect(publications.ownerMetadata(id, 8)).rejects.toMatchObject({ status: 403 });
    await expect(publications.revoke(result.token, 8)).rejects.toMatchObject({ status: 403 });
  });
  it('freezes table and summary presentations and computed aggregates, excluding private identifiers', async () => {
    const doc = (await studio.get(id, 7)).document;
    doc.blocks[0].display.presentation = 'summary';
    doc.blocks[1].display.presentation = 'table';
    await save(doc, 'report-save-' + id);
    const published = await publish('report-' + id, { visibility: 'private' });
    const frozen = (await publications.read(published.token, 7)).snapshot;
    expect(frozen.blocks.map(b => b.display.presentation)).toEqual(['summary', 'table']);
    expect(frozen.blocks[0].datas[0].value).toBe(500);
    expect(frozen.blocks[1].datas.map(r => r.value).sort()).toEqual([200, 300]);
    expect(JSON.stringify(frozen)).not.toMatch(/sql|sourceId|measureRefs|metricId/);
    const edited = (await studio.get(id, 7)).document;
    edited.blocks[0].display.presentation = 'visual';
    edited.blocks[0].description = 'Unpublished explanation';
    await save(edited, 'report-edit-' + id);
    expect((await publications.read(published.token, 7)).snapshot).toEqual(frozen);
  });
  it('keeps old snapshot after draft edit and changes same token only on explicit republish', async () => {
    const first = await publish();
    const doc = (await studio.get(id, 7)).document;
    doc.title = 'Changed draft';
    doc.blocks[0].title = 'Changed KPI';
    await save(doc);
    expect((await publications.read(first.token)).snapshot.title).toBe('Studio actual');
    const second = await publish('second-' + id);
    expect(second.token).toBe(first.token);
    expect(second.version).toBe(2);
    expect((await publications.read(first.token)).snapshot.title).toBe('Changed draft');
    const before = await db.manager.count(StudioPublicationRequest);
    expect((await publish('second-' + id)).version).toBe(2);
    expect(await db.manager.count(StudioPublicationRequest)).toBe(before);
    await expect(publish('second-' + id, { visibility: 'private' })).rejects.toMatchObject({
      status: 409,
    });
  });
  it('gives a link without an expiry 30 days, leaves a private publication alone and caps explicit expiries at 30 days', async () => {
    const day = 86_400_000;
    const link = await publish('default-expiry-' + id);
    const days = (Date.parse(link.expiresAt) - Date.now()) / day;
    expect(days).toBeGreaterThan(29.99);
    expect(days).toBeLessThanOrEqual(30);
    expect((await publish('private-' + id, { visibility: 'private' })).expiresAt).toBeNull();
    // What the browser fills in ("now + 30 days") is accepted despite the moment it takes to arrive.
    const thirty = await publish('thirty-' + id, {
      expiresAt: new Date(Date.now() + 30 * day).toISOString(),
    });
    expect(thirty.expiresAt).toBeTruthy();
    await expect(
      publish('too-long-' + id, { expiresAt: new Date(Date.now() + 31 * day).toISOString() }),
    ).rejects.toMatchObject({ status: 400 });
    // A refused request wrote nothing: the active publication is still the one from 'thirty-'.
    expect((await publications.ownerMetadata(id, 7))?.expiresAt).toBe(thirty.expiresAt);
  });
  it('replays a request without an expiry a day later: the default is not part of the request hash', async () => {
    const first = await publish('replay-default-' + id);
    const now = Date.now();
    const spy = jest.spyOn(Date, 'now').mockReturnValue(now + 86_400_000);
    try {
      expect(await publish('replay-default-' + id)).toEqual(first);
    } finally {
      spy.mockRestore();
    }
  });
  it('deduplicates concurrent response-loss retries across service restart and never reactivates a revoked token', async () => {
    const results = await Promise.all([publish('concurrent-' + id), publish('concurrent-' + id)]);
    expect(results[0]).toEqual(results[1]);
    expect(await db.manager.count(StudioPublication, { where: { dashboardId: id } })).toBe(1);
    const restarted = new StudioPublicationService(db, studio, new SourceAccessService(db));
    const row = await publications.revoke(results[0].token, 7);
    expect(row.revokedAt).toBeTruthy();
    const doc = (await studio.get(id, 7)).document;
    expect(
      (
        await restarted.publish(
          id,
          {
            requestId: 'concurrent-' + id,
            expectedRevision: doc.revision,
            visibility: 'link',
            allowRemix: false,
          },
          7,
        )
      ).revokedAt,
    ).toBeTruthy();
    await expect(restarted.read(row.token)).rejects.toMatchObject({ status: 410 });
    const next = await publish('after-revoke-' + id);
    expect(next.token).not.toBe(row.token);
    expect(next.version).toBe(1);
    await expect(restarted.read(row.token)).rejects.toMatchObject({ status: 410 });
  });
  it('preserves snapshots while inactive and allows current owner admin revoke without source read', async () => {
    const p = await publish('inactive-stop-' + id);
    await db.manager.save(User, {
      id: 7,
      userId: 'snapshot-owner',
      email: 'snapshot-owner@example.invalid',
      password: 'unused',
      active: true,
    });
    await db.manager.save(EnterpriseMembership, {
      userId: 7,
      organizationId: 1,
      role: 'admin',
      team: '',
    });
    const managed = new StudioPublicationService(
      db,
      studio,
      new SourceAccessService(db, new EnterpriseResourcePolicyService(db)),
      connection,
    );
    await db.manager.update(Dashboard, id, { assetActive: false, assetVersion: 1 });
    await expect(publications.read(p.token)).rejects.toMatchObject({ status: 403 });
    await db.manager.update(Database, 1, { catalogActive: false });
    await managed.revoke(p.token, 7);
    await db.manager.update(Dashboard, id, { assetActive: true, assetVersion: 2 });
    await expect(publications.read(p.token)).rejects.toMatchObject({ status: 410 });
    await db.manager.update(Database, 1, { catalogActive: true });
    expect(
      (await db.manager.findOneBy(StudioPublication, { token: p.token })).revokedAt,
    ).toBeTruthy();
  });
  it('requires owner authentication for private snapshots and returns no data on expiry, revoke or unknown token', async () => {
    const first = await publish(undefined, {
      visibility: 'private',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    });
    expect((await publications.read(first.token, 7)).snapshot.title).toBe('Studio actual');
    for (const actor of [undefined, 8])
      await expect(publications.read(first.token, actor)).rejects.toMatchObject({ status: 403 });
    await db.manager.update(
      StudioPublication,
      { token: first.token },
      { expiresAt: '2020-01-01T00:00:00.000Z' },
    );
    try {
      await publications.read(first.token, 7);
      throw new Error('expected expiry');
    } catch (e) {
      expect(e.getStatus()).toBe(410);
      expect(JSON.stringify(e.getResponse())).not.toContain('snapshot');
    }
    await expect(publications.read('a'.repeat(64))).rejects.toMatchObject({ status: 404 });
  });
  it('rejects stale revisions, invalid expiry/visibility/extra properties and cancellation without writing', async () => {
    const document = (await studio.get(id, 7)).document;
    const body = {
      requestId: 'invalid-' + id,
      expectedRevision: document.revision,
      visibility: 'link',
      allowRemix: false,
    };
    for (const patch of [
      { expectedRevision: 'f'.repeat(64) },
      { visibility: 'public' },
      { expiresAt: 'bad' },
      { expiresAt: '2020-01-01T00:00:00Z' },
      { sql: 'SECRET' },
      { allowRemix: 'yes' },
    ])
      await expect(publications.publish(id, { ...body, ...patch }, 7)).rejects.toBeDefined();
    const controller = new AbortController();
    controller.abort();
    await expect(publications.publish(id, body, 7, controller.signal)).rejects.toMatchObject({
      status: 400,
    });
    expect(await db.manager.count(StudioPublication, { where: { dashboardId: id } })).toBe(0);
  });
  it('fails over 2MiB without truncating or changing the active version', async () => {
    const first = await publish();
    const realPreview = ai.preview.bind(ai);
    const preview = jest.spyOn(ai, 'preview').mockImplementation(async (...args: any[]) => {
      const result = await (realPreview as any)(...args);
      result.data.widgets[1].datas = [{ category: 'x'.repeat(2 * 1024 * 1024), value: 500 }];
      return result;
    });
    await expect(
      publications.publish(
        id,
        {
          requestId: 'large-' + id,
          expectedRevision: (await studio.get(id, 7)).document.revision,
          visibility: 'link',
          allowRemix: false,
        },
        7,
      ),
    ).rejects.toMatchObject({ status: 413 });
    preview.mockRestore();
    expect((await publications.read(first.token)).version).toBe(1);
    expect(
      (await publications.read(first.token)).snapshot.blocks[1].datas[0].category,
    ).not.toHaveLength(2 * 1024 * 1024);
    expect(
      await db.manager.count(StudioPublicationRequest, {
        where: { actorId: 7, requestId: 'large-' + id },
      }),
    ).toBe(0);
  });
  it('keeps a private publication open to an owner with a lower grade, to read and to copy, and closes the link until they are an editor again', async () => {
    const access = new SourceAccessService(db, new EnterpriseResourcePolicyService(db));
    const restricted = new StudioPublicationService(
      db,
      new StudioService(db, ai, connection, access),
      access,
    );
    // A second dashboard keeps the link and the private snapshot apart: one publication per dashboard.
    const linkId = (await ai.save({ draft: draft() }, 7)).data.id;
    const linkRevision = (await studio.get(linkId, 7)).document.revision;
    const link = await publications.publish(
      linkId,
      {
        requestId: 'viewer-link-' + linkId,
        expectedRevision: linkRevision,
        visibility: 'link',
        allowRemix: true,
      },
      7,
    );
    const priv = await publish('viewer-private-' + id, {
      visibility: 'private',
      allowRemix: true,
    });
    await db.manager.save(User, {
      id: 7,
      userId: 'snapshot-owner',
      email: 'snapshot-owner@example.invalid',
      password: 'unused',
      active: true,
    });
    const grade = (role: string) =>
      db.manager.save(EnterpriseMembership, {
        userId: 7,
        organizationId: 1,
        role: role as any,
        team: '',
      });
    try {
      await grade('viewer');
      expect((await restricted.read(priv.token, 7)).snapshot.title).toBe('Studio actual');
      await expect(restricted.read(link.token, 7)).rejects.toMatchObject({ status: 403 });
      await expect(restricted.read(link.token)).rejects.toMatchObject({ status: 403 });

      await grade('contributor');
      await expect(restricted.requireRemix(priv.token, 7)).resolves.toMatchObject({
        visibility: 'private',
      });
      await expect(restricted.ownerMetadata(id, 7)).resolves.toMatchObject({ token: priv.token });
      await expect(restricted.ownerMetadata(linkId, 7)).rejects.toMatchObject({ status: 403 });
      await expect(restricted.requireRemix(priv.token, 8)).rejects.toMatchObject({ status: 403 });
      await expect(restricted.requireRemix(link.token, 8)).rejects.toMatchObject({ status: 403 });

      await grade('editor');
      await expect(restricted.read(link.token)).resolves.toMatchObject({ visibility: 'link' });
      await expect(restricted.requireRemix(link.token, 8)).resolves.toMatchObject({
        visibility: 'link',
      });
    } finally {
      await grade('admin');
    }
  });
  it('rejects nonaggregate projections and rechecks owner/source access on publish and public reads', async () => {
    const first = await publish();
    await db.manager.update(Database, { id: 1 }, { ownerId: 8 });
    await expect(publish('lost-owner-' + id)).rejects.toMatchObject({ status: 403 });
    await expect(publications.read(first.token)).rejects.toMatchObject({ status: 403 });
    await db.manager.update(Database, { id: 1 }, { ownerId: 7 });
    const bad = draft();
    bad.widgets[1].sql = 'SELECT category,amount AS value FROM source';
    const rawId = (await ai.save({ draft: bad }, 7)).data.id;
    const doc = (await studio.get(rawId, 7)).document;
    await expect(
      publications.publish(
        rawId,
        { requestId: 'raw', expectedRevision: doc.revision, visibility: 'link', allowRemix: false },
        7,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
  it('rolls back snapshot/version when journal insert fails, keeping the previous active snapshot', async () => {
    const first = await publish();
    const realTransaction = db.transaction.bind(db);
    const transaction = jest.spyOn(db, 'transaction').mockImplementationOnce((async (run: any) =>
      realTransaction(async manager => {
        jest.spyOn(manager, 'insert').mockRejectedValueOnce(new Error('injected journal failure'));
        return run(manager);
      })) as any);
    await expect(publish('rollback-' + id)).rejects.toThrow('injected journal failure');
    transaction.mockRestore();
    expect((await publications.read(first.token)).version).toBe(1);
    expect(
      await db.manager.count(StudioPublicationRequest, {
        where: { actorId: 7, requestId: 'rollback-' + id },
      }),
    ).toBe(0);
  });
  it('rejects legacy draft/source replacement during aggregation before committing any publication', async () => {
    const realPreview = ai.preview.bind(ai);
    const doc = (await studio.get(id, 7)).document;
    for (const target of ['dashboard', 'source']) {
      const revision =
        target === 'dashboard' ? doc.revision : (await studio.get(id, 7)).document.revision;
      const preview = jest.spyOn(ai, 'preview').mockImplementationOnce(async (...args: any[]) => {
        const result = await (realPreview as any)(...args);
        if (target === 'dashboard')
          await db.manager.update(Dashboard, { id }, { title: 'Concurrent change' });
        else
          await db.manager.update(Database, { id: 1 }, { connectionConfig: '{"replaced":true}' });
        return result;
      });
      await expect(
        publications.publish(
          id,
          {
            requestId: target + '-race-' + id,
            expectedRevision: revision,
            visibility: 'link',
            allowRemix: false,
          },
          7,
        ),
      ).rejects.toMatchObject({ status: 409 });
      preview.mockRestore();
    }
    await db.manager.update(Database, { id: 1 }, { connectionConfig: '{}' });
    expect(await db.manager.count(StudioPublication, { where: { dashboardId: id } })).toBe(0);
  });
  it('publishes the Rill-style weighted CAST/NULLIF formula and exact timestamp GROUP BY while rejecting raw time rows', async () => {
    const example = draft();
    example.widgets.push(
      {
        ...example.widgets[0],
        title: 'Weighted',
        sql: 'SELECT SUM(CAST(amount AS DOUBLE))/NULLIF(SUM(CAST(amount AS DOUBLE)),0)*1 AS value FROM source',
      },
      {
        ...example.widgets[1],
        type: 'CHART_LINE',
        title: 'Timeline',
        categoryField: 'dimension',
        sql: 'SELECT event_time AS dimension,SUM(amount) AS value FROM source GROUP BY event_time ORDER BY dimension LIMIT 500',
      },
    );
    const exampleId = (await ai.save({ draft: example }, 7)).data.id;
    const doc = (await studio.get(exampleId, 7)).document;
    const published = await publications.publish(
      exampleId,
      {
        requestId: 'rill-exact-' + id,
        expectedRevision: doc.revision,
        visibility: 'link',
        allowRemix: false,
      },
      7,
    );
    const shared = await publications.read(published.token);
    expect(shared.snapshot.blocks[2].datas).toEqual([{ value: 1 }]);
    expect(shared.snapshot.blocks[3].datas.map(row => row.value)).toEqual([300, 200]);
    const bad = {
      ...example,
      widgets: [
        {
          ...example.widgets[3],
          sql: 'SELECT event_time AS dimension,amount AS value FROM source ORDER BY dimension LIMIT 500',
        },
      ],
    };
    const rawId = (await ai.save({ draft: bad }, 7)).data.id;
    const raw = (await studio.get(rawId, 7)).document;
    await expect(
      publications.publish(
        rawId,
        {
          requestId: 'rill-raw-' + id,
          expectedRevision: raw.revision,
          visibility: 'link',
          allowRemix: false,
        },
        7,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
  it('publishes the typed categorical scope with its filtered rows and keeps no-filter snapshots compatible', async () => {
    const legacy = await publish('legacy-scope-' + id);
    const unscoped = (await publications.read(legacy.token)).snapshot;
    expect(unscoped.filters).toEqual([]);
    expect(unscoped.blocks[0].datas).toEqual([{ value: 500 }]);

    const document = applyStudioOperation((await studio.get(id, 7)).document, {
      type: 'setFilters',
      filters: [{ column: 'category', values: ['Site'] }],
    });
    await save(document, 'scope-save-' + id);
    const scoped = await publish('scope-publish-' + id);
    const snapshot = (await publications.read(scoped.token)).snapshot;
    // Displayed scope metadata is the exact validated primitive filter list.
    expect(snapshot.filters).toEqual([{ column: 'category', values: ['Site'] }]);
    expect(snapshot.blocks[0].datas).toEqual([{ value: 300 }]);
    expect(snapshot.blocks[1].datas).toEqual([{ category: 'Site', value: 300 }]);
    for (const key of ['sql', 'sourceId', 'databaseId', 'dashboardId', 'connectionConfig'])
      expect(JSON.stringify(snapshot)).not.toContain('"' + key + '"');
  });

  it('publishes the exact date scope and keeps an absent scope all-time', async () => {
    const state = await studio.get(id, 7);
    const document = {
      ...state.document,
      dateRange: {
        column: 'event_time',
        start: '2026-01-01',
        end: '2026-01-01',
        timeZone: 'Asia/Seoul',
      },
    };
    const sanitize = (value: any) => (publications as any).sanitize(value, state.preview);
    const scoped = sanitize(document);
    expect(scoped.dateRange).toEqual(document.dateRange);
    expect(scoped.periodLabel).toBe('2026-01-01 ~ 2026-01-01 (Asia/Seoul)');
    const stamped = sanitize({
      ...document,
      dateRange: {
        column: 'event_time',
        start: '2026-01-01T00:00:00Z',
        end: '2026-01-02T00:00:00Z',
        precision: 'timestamp',
      },
    });
    expect(stamped.dateRange).toEqual({
      column: 'event_time',
      start: '2026-01-01T00:00:00Z',
      end: '2026-01-02T00:00:00Z',
      precision: 'timestamp',
    });
    expect(stamped.periodLabel).toBe(
      '2026-01-01T00:00:00Z ~ 2026-01-02T00:00:00Z (UTC, 종료 미포함)',
    );
    expect(() =>
      sanitize({ ...document, dateRange: { ...document.dateRange, start: '2026-01-02' } }),
    ).toThrow();
    const plain = sanitize(state.document);
    expect(plain.periodLabel).toBe('전체 기간');
    expect(Object.prototype.hasOwnProperty.call(plain, 'dateRange')).toBe(false);
  });
});
