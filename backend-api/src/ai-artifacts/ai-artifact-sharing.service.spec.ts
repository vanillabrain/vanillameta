// ESM-only packages that Jest cannot load; the sharing rules are what is under test.
jest.mock('ai', () => ({
  generateText: jest.fn(),
  Output: { json: jest.fn() },
  APICallError: class {},
  NoObjectGeneratedError: class {},
}));
jest.mock('@ai-sdk/anthropic', () => ({ createAnthropic: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }));
jest.mock('@ai-sdk/openai-compatible', () => ({ createOpenAICompatible: jest.fn() }));
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import { Database } from '../database/entities/database.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { EnterpriseResourceGrant } from '../enterprise/entities/enterprise-resource-grant.entity';
import { Metric } from '../metric/entities/metric.entity';
import { User } from '../user/entities/user.entity';
import {
  ArtifactCommentNotification,
  REPORT_COMMENT_ENTITIES,
} from '../reports/report-comment.entity';
import { AiArtifactLink } from './ai-artifact-link.entity';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { metricReads } from './page-metric-reads';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactTurn } from './ai-artifact-turn.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { AiArtifactEntry } from './ai-artifact-entry.entity';
import { AiArtifactImage } from './ai-artifact-image.entity';
import { AiArtifactWeekReport } from './ai-artifact-week-report.entity';
import { AiArtifactWeek } from './ai-artifact-week.entity';
import { AiArtifact } from './ai-artifact.entity';
import { AiArtifactsService } from './ai-artifacts.service';

const ORG = 7;
const OTHER_ORG = 8;

describe('AI artifact sharing', () => {
  let db: DataSource, artifacts: AiArtifactsService, sharing: AiArtifactSharingService;
  let owner: number, mate: number, admin: number, peer: number, outsider: number, loner: number;
  /** Who may read which saved metric now, as "metric:person". */
  let rights: Set<string>;
  let deleted: Set<number>;
  let checks: { actor: number; inTransaction: boolean }[];
  let otherAdmin: number;
  let artifactId: string;

  const person = async (name: string, role?: string, organizationId = ORG) => {
    const user = await db
      .getRepository(User)
      .save({ userId: name, email: `${name}@example.com`, password: 'x' });
    if (role)
      await db
        .getRepository(EnterpriseMembership)
        .insert({ userId: user.id, organizationId, role: role as any, team: `${name}-team` });
    return user.id;
  };
  const setUser = (id: number, patch: Partial<User>) => db.getRepository(User).update(id, patch);
  const setMember = (userId: number, patch: Partial<EnterpriseMembership>) =>
    db.getRepository(EnterpriseMembership).update({ userId }, patch as any);
  const rows = () => db.getRepository(AiArtifactShare).count();

  beforeEach(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [
        User,
        EnterpriseMembership,
        EnterpriseResourceGrant,
        Database,
        Metric,
        AiArtifact,
        AiArtifactLink,
        AiArtifactShare,
        AiArtifactTurn,
        AiArtifactVersion,
        AiArtifactEntry,
        AiArtifactImage,
        AiArtifactWeek,
        AiArtifactWeekReport,
        ...REPORT_COMMENT_ENTITIES,
      ],
      synchronize: true,
    }).initialize();
    artifacts = new AiArtifactsService(db.getRepository(AiArtifact));
    rights = new Set();
    deleted = new Set();
    checks = [];
    sharing = new AiArtifactSharingService(db.getRepository(AiArtifactShare), {
      canReadMetric: async (metricId, actor) => {
        // All of SQLite shares one connection, so this sees the transaction of the share.
        checks.push({ actor, inTransaction: db.createQueryRunner().isTransactionActive });
        return rights.has(`${metricId}:${actor}`) && !deleted.has(metricId);
      },
      canReadKeptNumber: async (metricId, actor) => {
        checks.push({ actor, inTransaction: db.createQueryRunner().isTransactionActive });
        return rights.has(`${metricId}:${actor}`);
      },
    });
    owner = await person('owner', 'editor');
    mate = await person('mate', 'viewer');
    admin = await person('boss', 'admin');
    peer = await person('peer', 'contributor');
    outsider = await person('outsider', 'editor', OTHER_ORG);
    otherAdmin = await person('other-boss', 'admin', OTHER_ORG);
    loner = await person('loner');
    artifactId = (
      await artifacts.create({ actorId: owner }, ORG, {
        kind: 'document',
        title: 'Plan',
        content: { markdown: '# Plan' },
      })
    ).id;
  });
  afterEach(() => db.destroy());

  const shareWithMate = () => sharing.share(owner, artifactId, { recipientId: mate });

  describe('the company metric numbers a page reads', () => {
    const page = (html: string) =>
      artifacts.create({ actorId: owner }, ORG, {
        kind: 'html',
        title: 'Sales',
        content: { html },
      });

    it('tells the sharer what each recipient can see, with the rights they have now', async () => {
      const id = (await page('<script>vanillameta.metric(7); vanillameta.metric(8)</script>')).id;
      rights = new Set([`7:${owner}`, `8:${owner}`, `7:${mate}`, `8:${mate}`, `8:${peer}`]);

      expect(await sharing.share(owner, id, { recipientId: mate })).toMatchObject({
        metrics: 'all',
      });
      await sharing.share(owner, id, { recipientId: peer });
      expect(await sharing.shares(owner, id)).toMatchObject({
        readsMetrics: true,
        items: [
          { userId: 'mate', metrics: 'all' },
          { userId: 'peer', metrics: 'partly' },
        ],
      });
    });

    it('counts a deleted metric as one that nobody can see, and still answers for the others', async () => {
      const id = (await page('<script>vanillameta.metric(7); vanillameta.metric(8)</script>')).id;
      rights = new Set([`7:${owner}`, `8:${owner}`, `7:${mate}`, `8:${mate}`]);
      deleted = new Set([8]);
      await sharing.share(owner, id, { recipientId: mate });
      await sharing.share(owner, id, { recipientId: peer });
      const seen = async () =>
        (await sharing.shares(owner, id)).items.map(({ metrics }) => metrics);
      expect(await seen()).toEqual(['partly', 'none']);

      rights = new Set([`7:${owner}`, `7:${mate}`]);
      expect(await seen()).toEqual(['unchecked', 'unchecked']);
    });

    it('says the recipient sees none of the numbers when they have no right to them', async () => {
      const id = (await page('<script>vanillameta.metric(7)</script>')).id;
      rights = new Set([`7:${owner}`]);
      await sharing.share(owner, id, { recipientId: peer });

      expect(await sharing.shares(owner, id)).toMatchObject({
        items: [{ userId: 'peer', metrics: 'none' }],
      });
    });

    const source = async (metricId: number, name: string, ownerId: number) => {
      const { id } = await db.getRepository(Database).save({
        name,
        ownerId,
        description: '',
        engine: 'duckdb',
        type: 'file',
        connectionConfig: '{}',
      });
      await db.getRepository(Metric).insert({
        id: metricId,
        databaseId: id,
        name: `metric-${metricId}`,
        tableName: 'uploaded_data',
        aggregation: 'SUM' as any,
        expression: 'amount',
        definition: '{}',
      });
      return id;
    };
    const grant = (resourceId: number, patch: Partial<EnterpriseResourceGrant> = {}) =>
      db.getRepository(EnterpriseResourceGrant).insert({
        resourceKind: 'source',
        resourceId,
        recipientId: mate,
        organizationId: ORG,
        ownerId: owner,
        version: 4,
        ...patch,
      });

    it('names the data a recipient has no right to: what the sharer can give, and whose the rest is', async () => {
      const { id } = await page(
        '<script>vanillameta.metric(7); vanillameta.metric(8); vanillameta.metric(9)</script>',
      );
      const orders = await source(7, 'Orders', owner);
      const costs = await source(8, 'Costs', peer);
      await source(9, 'Visits', owner);
      await grant(orders);
      rights = new Set([`7:${owner}`, `8:${owner}`, `9:${owner}`, `9:${mate}`]);

      expect(await sharing.share(owner, id, { recipientId: mate })).toMatchObject({
        metrics: 'partly',
        missing: [
          { sourceId: orders, name: 'Orders', mine: true, version: 4 },
          { sourceId: costs, name: 'Costs', mine: false, ownerName: 'peer' },
        ],
      });

      rights = new Set([7, 8, 9].flatMap(metric => [`${metric}:${owner}`, `${metric}:${mate}`]));
      expect((await sharing.shares(owner, id)).items).toMatchObject([
        { metrics: 'all', missing: [] },
      ]);
    });

    it('offers no right for the data of a deleted metric, which no right brings back', async () => {
      const { id } = await page('<script>vanillameta.metric(7); vanillameta.metric(8)</script>');
      await source(7, 'Orders', owner);
      await source(8, 'Visits', owner);
      rights = new Set([`7:${owner}`, `8:${owner}`, `7:${mate}`, `8:${mate}`, `8:${peer}`]);
      deleted = new Set([8]);

      expect(await sharing.share(owner, id, { recipientId: mate })).toMatchObject({
        metrics: 'partly',
        missing: [],
      });
      expect(await sharing.share(owner, id, { recipientId: peer })).toMatchObject({
        metrics: 'none',
        missing: [{ name: 'Orders' }],
      });
    });

    it('says that a metric was deleted, to whoever sees the rest too', async () => {
      const { id } = await page('<script>vanillameta.metric(7); vanillameta.metric(8)</script>');
      rights = new Set([`7:${owner}`, `8:${owner}`, `7:${mate}`, `8:${mate}`]);
      expect(await sharing.share(owner, id, { recipientId: mate })).toMatchObject({
        metrics: 'all',
        deleted: false,
      });

      deleted = new Set([8]);
      expect((await sharing.shares(owner, id)).items).toMatchObject([
        { metrics: 'partly', deleted: true },
      ]);

      // One that the sharer cannot read may still be there.
      rights.delete(`8:${owner}`);
      expect((await sharing.shares(owner, id)).items).toMatchObject([
        { metrics: 'unchecked', deleted: false },
      ]);
    });

    it('lets the sharer choose among their own data when the page does not show which it reads', async () => {
      const cards = 'const CARDS = [{ id: 7 }]; CARDS.forEach(card => vanillameta.metric(card.id))';
      const { id } = await page(`<script>${cards}</script>`);
      const orders = await source(7, 'Orders', owner);
      await source(8, 'Costs', peer);
      const visits = await source(9, 'Visits', owner);
      await source(10, 'Seen', owner);
      await source(11, 'Unused', owner);
      await db.getRepository(Metric).update({ id: 11 }, { useYn: 'N' });
      await grant(orders);
      rights = new Set([7, 8, 9, 10, 11].map(metric => `${metric}:${owner}`));
      rights.add(`10:${mate}`);

      expect(await sharing.share(owner, id, { recipientId: mate })).toMatchObject({
        metrics: 'unchecked',
        missing: [],
        choices: [
          { sourceId: orders, name: 'Orders', mine: true, version: 4 },
          { sourceId: visits, name: 'Visits', mine: true, version: 0 },
        ],
      });

      rights.add(`7:${mate}`).add(`9:${mate}`);
      expect((await sharing.shares(owner, id)).items).toMatchObject([
        { metrics: 'unchecked', choices: [] },
      ]);
    });

    it('starts from version 0 when the right was of an owner before', async () => {
      const { id } = await page('<script>vanillameta.metric(7)</script>');
      await grant(await source(7, 'Orders', owner), { ownerId: peer });
      rights = new Set([`7:${owner}`]);

      expect((await sharing.share(owner, id, { recipientId: mate })).missing).toMatchObject([
        { mine: true, version: 0 },
      ]);
    });

    it('names no data that the sharer cannot read', async () => {
      const { id } = await page('<script>vanillameta.metric(7); vanillameta.metric(8)</script>');
      await source(7, 'Orders', owner);
      await source(8, 'Salaries', peer);
      rights = new Set([`7:${owner}`]);

      const shared = await sharing.share(owner, id, { recipientId: mate });
      expect(shared).toMatchObject({
        metrics: 'unchecked',
        missing: [{ name: 'Orders' }],
        choices: [],
      });
      expect(JSON.stringify(shared)).not.toContain('Salaries');
    });

    it('does not tell the sharer about a metric they cannot read, nor about a computed id: it could not be checked', async () => {
      const hidden = (await page('<script>vanillameta.metric(7)</script>')).id;
      const computed = (
        await page('<script>const id = Number("7"); vanillameta.metric(id)</script>')
      ).id;
      rights = new Set([`7:${mate}`]);
      await sharing.share(owner, hidden, { recipientId: mate });
      await sharing.share(owner, computed, { recipientId: mate });

      expect((await sharing.shares(owner, hidden)).items).toMatchObject([{ metrics: 'unchecked' }]);
      expect((await sharing.shares(owner, computed)).items).toMatchObject([
        { metrics: 'unchecked' },
      ]);
    });

    it('tells the sharer of a sheet what the recipient can see of the metric in its formulas', async () => {
      const id = (
        await artifacts.create({ actorId: owner }, ORG, {
          kind: 'sheet',
          title: 'Costs',
          content: { columns: ['Metric'], rows: [['=METRIC(7)']] },
        })
      ).id;
      rights = new Set([`7:${owner}`]);

      await sharing.share(owner, id, { recipientId: peer });
      expect(await sharing.shares(owner, id)).toMatchObject({
        readsMetrics: true,
        items: [{ userId: 'peer', metrics: 'none' }],
      });
    });

    it('shows no reach for a page that reads no metric', async () => {
      await shareWithMate();

      const shares = await sharing.shares(owner, artifactId);
      expect(shares.readsMetrics).toBe(false);
      expect(shares.items[0]).not.toHaveProperty('metrics');
    });

    it.each([
      ['vanillameta?.metric(7)', 'all'],
      ["vanillameta['metric'](7)", 'all'],
      ['window.vanillameta?.metric?.(7)', 'all'],
      ['if (window.vanillameta) vanillameta.metric(7)', 'all'],
      ["const { save } = vanillameta; vanillameta.metric(7, { by: 'branch' })", 'all'],
      ['const v = window.vanillameta; if (v) v.metric(7)', 'all'],
      ["window['vanillameta'].metric(7)", 'all'],
      ["button.title = 'metric'; /* vanillameta.metric(id) */ vanillameta.metric(7)", 'all'],
      ['if (vanillameta && vanillameta.metric) vanillameta.metric(7)', 'all'],
      ['vanillameta.metric(7); const v = vanillameta; v.metric(8)', 'partly'],
      ['const { metric } = vanillameta; metric(7)', 'unchecked'],
      ['const read = vanillameta.metric; read(7)', 'unchecked'],
      ['vanillameta.metric.call(null, 7)', 'unchecked'],
      ["vanillameta['met' + 'ric'](7)", 'unchecked'],
      ['Object.values(vanillameta)[0](7)', 'unchecked'],
      ['for (const name in vanillameta) vanillameta[name](7)', 'unchecked'],
      ['draw(window.vanillameta)', 'unchecked'],
      ['box.innerHTML = `<button onclick="vanillameta.metric(${id})">`', 'unchecked'],
      ['vanillameta.metric(7', 'unchecked'],
      ['vanillameta.metric(99999999999)', 'unchecked'],
      // An id that the page passes on: 7 may be read by the recipient, and 8 only by the owner.
      ['const SALES = 7; vanillameta.metric(SALES)', 'all'],
      ["const load = async (id, how) => vanillameta.metric(id, how); load(7, { by: 'a' })", 'all'],
      [
        'const SALES = 7; function load(id) { return vanillameta.metric(id) } load(SALES); load(8)',
        'partly',
      ],
      ['Promise.all([7, 8].map(id => vanillameta.metric(id)))', 'partly'],
      ['const ids = [7, 8]; ids.forEach((id, at) => vanillameta.metric(id))', 'partly'],
      ['const ids = [7]; for (const id of ids) vanillameta.metric(id)', 'all'],
      ['const load = id => vanillameta.metric(id); [7, 8].map(load)', 'partly'],
      ['let id = 7; id = other(); vanillameta.metric(id)', 'unchecked'],
      ['const id = 7; { const id = 8; vanillameta.metric(id) }', 'none'],
      [
        'const a = async (id, box) => vanillameta.metric(id); async function b(id) { vanillameta.metric(id) } a(7); b(8)',
        'partly',
      ],
      ['const load = id => vanillameta.metric(id); [7].forEach(id => load(id))', 'all'],
      ['const id = 7; row.id = 8; vanillameta.metric(id)', 'all'],
      ['const v = vanillameta; const draw = v => v + 1; draw(8); v.metric(7)', 'all'],
      ['{ function load(id) { vanillameta.metric(id) } load(7) } load(8)', 'unchecked'],
      ['var id = 7; var id = 8; vanillameta.metric(id)', 'unchecked'],
      ['let id = 7; eval(code); vanillameta.metric(id)', 'unchecked'],
      ['const id = 7; with (row) vanillameta.metric(id)', 'unchecked'],
      ['var id = 7; window[name] = 8; vanillameta.metric(id)', 'unchecked'],
      ['var id = 7; window.id = 8; vanillameta.metric(id)', 'unchecked'],
      ['var id = 7; Object.assign(window, { id: 8 }); vanillameta.metric(id)', 'unchecked'],
      ['var id = 7; this[name] = 8; vanillameta.metric(id)', 'unchecked'],
      ['let id = 7; [id] = [8]; vanillameta.metric(id)', 'unchecked'],
      ['const go = function next(id) { vanillameta.metric(id); next(id + 1) }; go(7)', 'unchecked'],
      ['const id = 7; try { go() } catch (id) { vanillameta.metric(id) }', 'unchecked'],
      ['const ids = [7]; ids.push(8); ids.map(id => vanillameta.metric(id))', 'unchecked'],
      [
        'const ids = [7]; ids.map((x, at, all) => all.push(8)); for (const id of ids) vanillameta.metric(id)',
        'unchecked',
      ],
      ['const load = id => vanillameta.metric(id); load(7); draw(load)', 'unchecked'],
      ['const load = id => vanillameta.metric(id); load(7); load(pick())', 'unchecked'],
      [
        'const load = id => vanillameta.metric(id); load(7); box.innerHTML = `<b onclick="load(${n})">`',
        'unchecked',
      ],
      ['function load(id) { vanillameta.metric(id); load(id) } load(7)', 'unchecked'],
      ['const load = id => vanillameta.metric(id)', 'unchecked'],
      ['const load = (id = 8) => vanillameta.metric(id); load()', 'unchecked'],
      [
        "'use strict'; function load(id) { vanillameta.metric(id) } function show() { { function load() {} } load(8) } load(7); show()",
        'unchecked',
      ],
      [
        'const id = 8; function f(a = vanillameta.metric(id)) { var id = 7; return id } f()',
        'unchecked',
      ],
      [
        'const v = vanillameta; function f(a = v.metric(8)) { var v = {} } f(); v.metric(7)',
        'unchecked',
      ],
      [
        'vanillameta.metric(7); box.innerHTML = `<b onclick="v.metric(${n})">`; const v = vanillameta',
        'unchecked',
      ],
      ['var v = vanillameta; v.metric(7); window.v.metric(8)', 'unchecked'],
      ["vanillameta.metric(7); const key = 'vanillameta'; window[key].metric(8)", 'unchecked'],
      ["vanillameta.metric(7); const key = 'vanilla' + 'meta'; window[key].metric(8)", 'unchecked'],
      ["if ('vanillameta' in window) vanillameta.metric(7)", 'all'],
      ["const load = id => vanillameta.metric(id); addEventListener('load', () => load(7))", 'all'],
      ['const ids = [7]; ids.map(); ids.map(id => vanillameta.metric(id))', 'unchecked'],
    ])('answers for a page that reads with %s: %s', async (script, metrics) => {
      const { id } = await page(
        `<style>.metric-card { color: red }</style><p class="metric">x</p><script>${script}</script>`,
      );
      rights = new Set(
        [7, 99999999999].flatMap(metric => [`${metric}:${owner}`, `${metric}:${mate}`]),
      ).add(`8:${owner}`);

      expect(await sharing.share(owner, id, { recipientId: mate })).toMatchObject({ metrics });
    });

    it.each([
      "vanillameta.save('metric', 1)",
      "vanillameta?.entries('votes')",
      "vanillameta['save']('votes', 1)",
      "const { save, entries } = vanillameta; save('votes', 1)",
      "const metric = 'metric'; draw(metric)",
      "if (window.vanillameta) vanillameta.save('votes', 1)",
      "const v = window.vanillameta; if (typeof v !== 'undefined') v.save('votes', 1)",
      '// vanillameta.metric(7)',
    ])('says nothing for a page that reads no metric: %s', async script => {
      const { id } = await page(
        `<!-- <script>vanillameta.metric(7)</script> --><p class="metric">vanillameta.metric(7)</p><script>${script}</script>`,
      );

      expect(await sharing.share(owner, id, { recipientId: mate })).not.toHaveProperty('metrics');
      expect(await sharing.shares(owner, id)).toMatchObject({ readsMetrics: false });
    });

    it('reads what a button of the page does', async () => {
      const { id } = await page('<button onclick="vanillameta.metric(7)">Show</button>');
      rights = new Set([`7:${owner}`]);

      expect(await sharing.share(owner, id, { recipientId: mate })).toMatchObject({
        metrics: 'none',
      });
    });

    it.each([
      ['<button onclick="load(8, &quot;서울&quot;)">Show</button>', 'none'],
      ["<button onclick='load(8, &#39;서울&#39;)'>Show</button>", 'none'],
      ['<button onclick="event &amp;&amp; load(8)">Show</button>', 'none'],
      ['<a href="javascript:load(8)">Show</a>', 'none'],
      ['<a href="/list?a=1&amp;b=load(8)">Show</a><button onclick="load(7)">Show</button>', 'all'],
      ['<button onclick="load(8,">Show</button>', 'unchecked'],
      ['<script type="text/template"><b onclick="load(8)"></b></script>', 'unchecked'],
    ])('reads the code of %s as the browser does: %s', async (markup, metrics) => {
      const { id } = await page(
        `<script>function load(id) { vanillameta.metric(id) }</script>${markup}`,
      );
      rights = new Set([`7:${owner}`, `7:${mate}`, `8:${owner}`]);

      expect(await sharing.share(owner, id, { recipientId: mate })).toMatchObject({ metrics });
    });

    it.each([
      '<!-->',
      '<!--->',
      '<!-- a --!>',
      '<style><!-- p {}</style>',
      '<title><!-- a</title>',
      '<TEXTAREA><!-- a</textarea >',
      '<textarea><script>vanillameta.metric(8)</script></textarea>',
      '<title>a</titles><script>vanillameta.metric(8)</script></title>',
      '<svg><title/></svg>',
      '<!-- <textarea> <script>vanillameta.metric(8)</script> -->',
    ])('reads the script after %s as the browser does', markup => {
      expect(metricReads(`${markup}<script>vanillameta.metric(7)</script>`)).toEqual([7]);
    });

    it('reads what a text area does', () => {
      const script = '<script>function load(id) { vanillameta.metric(id) }</script>';
      expect(metricReads(`${script}<textarea onclick="load(8)"><!--</textarea>`)).toEqual([8]);
    });

    it('cannot tell for a page too deep to follow, and does not fail', () => {
      const chain = Array.from({ length: 9500 }, (_, i) => `const a${i + 1} = a${i};`).join('');
      const html = `<script>const a0 = 7;${chain}vanillameta.metric(a9500)</script>`;

      expect(metricReads(html)).toEqual([null]);
    });

    it('does not take a name in a button for the one of the scripts: it can be the id of the button', async () => {
      const { id } = await page(
        '<script>const id = 7</script><button id="8" onclick="vanillameta.metric(id)">Show</button>',
      );
      rights = new Set([`7:${owner}`, `7:${mate}`]);

      expect(await sharing.share(owner, id, { recipientId: mate })).toMatchObject({
        metrics: 'unchecked',
      });
    });

    it.each([
      ['="see METRIC(7)"', undefined],
      ['=MYMETRIC(7)', undefined],
      ['="see METRIC(8)"&METRIC(7)', 'all'],
      ['=METRIC(99999999999)', 'unchecked'],
    ])('answers for a sheet with %s: %s', async (formula, metrics) => {
      const { id } = await artifacts.create({ actorId: owner }, ORG, {
        kind: 'sheet',
        title: 'Costs',
        content: { columns: ['Metric'], rows: [[formula]] },
      });
      rights = new Set(
        [7, 99999999999].flatMap(metric => [`${metric}:${owner}`, `${metric}:${mate}`]),
      );

      expect((await sharing.share(owner, id, { recipientId: mate })).metrics).toBe(metrics);
    });

    it('shares, lists and revokes when the rights cannot be checked', async () => {
      const { id } = await page('<script>vanillameta.metric(7)</script>');
      rights.has = () => {
        throw new Error('database gone');
      };

      expect(await sharing.share(owner, id, { recipientId: mate })).toMatchObject({
        status: 'active',
        metrics: 'unchecked',
      });
      expect(await sharing.shares(owner, id)).toMatchObject({
        readsMetrics: true,
        items: [{ userId: 'mate', metrics: 'unchecked' }],
      });
      await sharing.revoke(owner, id, String(mate));
      expect((await sharing.shares(owner, id)).items).toEqual([]);
    });

    it('checks up to the 30 metrics a page can ask for, and none of a page that names more', async () => {
      const reading = async (count: number) => {
        const ids = Array.from({ length: count }, (_, index) => index + 1);
        rights = new Set(ids.flatMap(id => [`${id}:${owner}`, `${id}:${mate}`]));
        const calls = ids.map(id => `vanillameta.metric(${id})`).join(';');
        const { id } = await page(`<script>${calls}</script>`);
        checks = [];
        return sharing.share(owner, id, { recipientId: mate });
      };

      expect(await reading(30)).toMatchObject({ metrics: 'all' });
      expect(await reading(31)).toMatchObject({ metrics: 'unchecked' });
      expect(checks).toEqual([]);
    });

    it('asks for the rights of the owner once, and only when the share no longer holds the artifact', async () => {
      const { id } = await page('<script>vanillameta.metric(7)</script>');
      rights = new Set([`7:${owner}`]);
      await sharing.share(owner, id, { recipientId: mate });
      await sharing.share(owner, id, { recipientId: peer });
      expect(checks.length).toBeGreaterThan(0);
      expect(checks.some(check => check.inTransaction)).toBe(false);

      checks = [];
      await sharing.shares(owner, id);
      expect(checks.map(check => check.actor)).toEqual([owner, mate, peer]);
    });
  });

  it('lets the owner share what they made on the screen, and an account without an organization keep it', async () => {
    const input = { kind: 'document', title: 'Mine', content: { markdown: 'x' } };
    const mine = await artifacts.createOwn({ actorId: owner }, input);
    const alone = await artifacts.createOwn({ actorId: loner }, input);

    await sharing.share(owner, mine.id, { recipientId: mate });
    expect(await sharing.view(mate, mine.id)).toMatchObject({
      title: 'Mine',
      ownership: 'received',
    });
    expect(await sharing.view(loner, alone.id)).toMatchObject({
      ownership: 'owned',
      canShare: false,
    });
  });

  it('does not show the team a moved recipient has in another organization', async () => {
    await shareWithMate();
    await setMember(mate, { organizationId: OTHER_ORG, team: 'their-new-team' });

    expect((await sharing.shares(owner, artifactId)).items).toEqual([
      expect.objectContaining({ recipientId: mate, team: '', status: 'suspended' }),
    ]);
  });

  it('tells the screen whether the owner may still delete', async () => {
    await expect(sharing.view(owner, artifactId)).resolves.toMatchObject({ canDelete: true });
    await setMember(owner, { role: 'viewer' as any });
    await expect(sharing.view(owner, artifactId)).resolves.toMatchObject({ canDelete: false });
    await setMember(owner, { role: 'editor' as any });
    await shareWithMate();
    await expect(sharing.view(mate, artifactId)).resolves.toMatchObject({ canDelete: false });
  });

  it('lets the recipient find and read a shared artifact', async () => {
    await shareWithMate();

    expect((await sharing.shared(mate)).items).toEqual([
      expect.objectContaining({ id: artifactId, title: 'Plan', ownerName: 'owner' }),
    ]);
    await expect(sharing.view(mate, artifactId)).resolves.toMatchObject({
      content: { markdown: '# Plan' },
      ownership: 'received',
      ownerName: 'owner',
      canShare: false,
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    await expect(sharing.view(owner, artifactId)).resolves.toMatchObject({
      ownership: 'owned',
      canShare: true,
    });
  });

  it('shows nothing to people it was not shared with, administrators included', async () => {
    await shareWithMate();

    for (const stranger of [admin, peer, outsider, loner]) {
      await expect(sharing.view(stranger, artifactId)).rejects.toThrow(NotFoundException);
      expect((await sharing.shared(stranger)).items).toEqual([]);
    }
  });

  it('does not let a recipient change or delete the artifact', async () => {
    await shareWithMate();

    await expect(
      artifacts.update({ actorId: mate }, { id: artifactId, expectedRevision: 1, title: 'x' }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      artifacts.delete({ actorId: mate }, { id: artifactId, expectedRevision: 1 }),
    ).rejects.toThrow(NotFoundException);
    await expect(sharing.share(mate, artifactId, { recipientId: peer })).rejects.toThrow(
      NotFoundException,
    );
    await expect(sharing.shares(mate, artifactId)).rejects.toThrow(NotFoundException);
    await expect(sharing.peers(mate, artifactId, {})).rejects.toThrow(NotFoundException);
  });

  it('refuses a recipient outside the organization, inactive, or the owner', async () => {
    await setUser(peer, { active: false });

    for (const recipientId of [outsider, loner, peer, owner, 999999])
      await expect(sharing.share(owner, artifactId, { recipientId })).rejects.toThrow(
        BadRequestException,
      );
    await expect(sharing.share(owner, artifactId, { recipientId: 'x' })).rejects.toThrow(
      BadRequestException,
    );
    expect(await rows()).toBe(0);
  });

  it('refuses an owner whose grade may not share', async () => {
    await setMember(owner, { role: 'contributor' });

    await expect(shareWithMate()).rejects.toThrow(ForbiddenException);
    await expect(sharing.view(owner, artifactId)).resolves.toMatchObject({ canShare: false });
    expect(await rows()).toBe(0);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['the recipient session epoch moved', () => setUser(mate, { authVersion: 1 })],
    ['the owner session epoch moved', () => setUser(owner, { authVersion: 1 })],
    ['the recipient was deactivated', () => setUser(mate, { active: false })],
    ['the owner was deactivated', () => setUser(owner, { active: false })],
    ['the recipient moved organization', () => setMember(mate, { organizationId: OTHER_ORG })],
    ['the owner left', () => db.getRepository(EnterpriseMembership).delete({ userId: owner })],
    ['the recipient role is unknown', () => setMember(mate, { role: 'ghost' as any })],
  ])('stops opening the share when %s', async (_name, change) => {
    await shareWithMate();
    await change();

    await expect(sharing.view(mate, artifactId)).rejects.toThrow(NotFoundException);
    expect((await sharing.shared(mate)).items).toEqual([]);
    expect((await sharing.adminShares(admin)).items).toEqual([
      expect.objectContaining({ recipientId: mate, status: 'suspended' }),
    ]);
  });

  it('opens again when the owner shares again after the epoch moved', async () => {
    await shareWithMate();
    await setUser(mate, { authVersion: 3 });
    expect((await sharing.shares(owner, artifactId)).items).toEqual([
      expect.objectContaining({ recipientId: mate, userId: 'mate', status: 'suspended' }),
    ]);

    await shareWithMate();

    expect((await sharing.shares(owner, artifactId)).items).toEqual([
      expect.objectContaining({ recipientId: mate, status: 'active' }),
    ]);
    await expect(sharing.view(mate, artifactId)).resolves.toMatchObject({ id: artifactId });
    expect(await rows()).toBe(1);
  });

  it.each(['owner', 'administrator'])('closes at once when the %s revokes', async who => {
    await shareWithMate();

    await sharing.revoke(who === 'owner' ? owner : admin, artifactId, String(mate));

    await expect(sharing.view(mate, artifactId)).rejects.toThrow(NotFoundException);
    expect(await rows()).toBe(0);
  });

  it('refuses revocation by anyone else', async () => {
    await shareWithMate();

    for (const stranger of [mate, peer, otherAdmin, outsider, loner])
      await expect(sharing.revoke(stranger, artifactId, String(mate))).rejects.toThrow(
        NotFoundException,
      );
    await expect(sharing.revoke(owner, artifactId, 'abc')).rejects.toThrow(BadRequestException);
    expect(await rows()).toBe(1);
  });

  it('never hands a recipient content from before the share was opened', async () => {
    const read = db.manager.findOne.bind(db.manager);
    // The owner replaces the content and shares it right after the recipient's first read.
    jest.spyOn(db.manager, 'findOne').mockImplementationOnce(async (...args: [any, any]) => {
      const stale = await read(...args);
      await artifacts.update(
        { actorId: owner },
        { id: artifactId, expectedRevision: 1, content: { markdown: '# Cleaned' } },
      );
      await shareWithMate();
      return stale;
    });

    await expect(sharing.view(mate, artifactId)).resolves.toMatchObject({
      revision: 2,
      content: { markdown: '# Cleaned' },
    });
  });

  it('removes the shares when the artifact is deleted', async () => {
    await shareWithMate();

    await artifacts.delete({ actorId: owner }, { id: artifactId, expectedRevision: 1 });

    expect(await rows()).toBe(0);
    await expect(sharing.view(mate, artifactId)).rejects.toThrow(NotFoundException);
    await expect(sharing.view(owner, artifactId)).rejects.toThrow(NotFoundException);
    expect((await sharing.adminShares(admin)).items).toEqual([]);
  });

  it('keeps the shares when the delete is refused', async () => {
    await shareWithMate();

    await expect(
      artifacts.delete({ actorId: owner }, { id: artifactId, expectedRevision: 9 }),
    ).rejects.toThrow('revision mismatch');

    expect(await rows()).toBe(1);
  });

  it('finds teammates for the owner only inside the organization', async () => {
    await setUser(admin, { active: false });

    const all = await sharing.peers(owner, artifactId, {});
    expect(all.items.map(item => item.userId)).toEqual(['mate', 'peer']);
    expect(all.nextCursor).toBeNull();
    expect((await sharing.peers(owner, artifactId, { q: 'peer-team' })).items).toEqual([
      { id: peer, userId: 'peer', team: 'peer-team' },
    ]);
    expect((await sharing.peers(owner, artifactId, { q: '%' })).items).toEqual([]);
  });

  it('lists the organization shares for its administrators only', async () => {
    await shareWithMate();

    expect((await sharing.adminShares(admin)).items).toEqual([
      expect.objectContaining({
        artifactId,
        title: 'Plan',
        ownerName: 'owner',
        recipientId: mate,
        recipientName: 'mate',
        status: 'active',
      }),
    ]);
    expect((await sharing.adminShares(otherAdmin)).items).toEqual([]);
    for (const stranger of [owner, mate, loner])
      await expect(sharing.adminShares(stranger)).rejects.toThrow(ForbiddenException);
  });

  it('stops at 50 recipients but lets an existing one be shared again', async () => {
    await db.getRepository(AiArtifactShare).insert(
      Array.from({ length: 50 }, (_, index) => ({
        artifactId,
        recipientId: 1000 + index,
        ownerAuthVersion: 0,
        recipientAuthVersion: 0,
        createdAt: new Date().toISOString(),
      })),
    );

    await expect(shareWithMate()).rejects.toThrow(BadRequestException);

    await db.getRepository(AiArtifactShare).delete({ artifactId, recipientId: 1000 });
    await shareWithMate();
    await expect(shareWithMate()).resolves.toBeDefined();
    expect(await rows()).toBe(50);
  });

  const revise = (expectedRevision: number, markdown: string, title?: string) =>
    artifacts.update(
      { actorId: owner },
      { id: artifactId, expectedRevision, content: { markdown }, title },
    );

  it('lists and opens the earlier revisions for the owner', async () => {
    await expect(sharing.versions(owner, artifactId)).resolves.toEqual({ items: [], limit: 100 });
    await revise(1, '# two', 'Second');
    await revise(2, '# three');

    const { items } = await sharing.versions(owner, artifactId);
    expect(items).toEqual([
      { revision: 2, title: 'Second', savedAt: expect.any(String), writer: null },
      { revision: 1, title: 'Plan', savedAt: expect.any(String), writer: null },
    ]);
    await expect(sharing.version(owner, artifactId, '1')).resolves.toEqual({
      revision: 1,
      kind: 'document',
      title: 'Plan',
      content: { markdown: '# Plan' },
      images: {},
      savedAt: items[1].savedAt,
    });
  });

  it('answers 404 for the current revision and for one that never existed, 400 for nonsense', async () => {
    await revise(1, '# two');

    await expect(sharing.version(owner, artifactId, '2')).rejects.toBeInstanceOf(NotFoundException);
    await expect(sharing.version(owner, artifactId, '9')).rejects.toBeInstanceOf(NotFoundException);
    for (const revision of ['0', '-1', '1.5', 'x', '', '9999999999'])
      await expect(sharing.version(owner, artifactId, revision)).rejects.toBeInstanceOf(
        BadRequestException,
      );
  });

  it('shows earlier revisions to nobody but the owner, recipients and administrators included', async () => {
    await revise(1, '# two');
    await shareWithMate();
    await expect(sharing.view(mate, artifactId)).resolves.toMatchObject({ ownership: 'received' });

    for (const actor of [mate, admin, peer, outsider]) {
      await expect(sharing.versions(actor, artifactId)).rejects.toBeInstanceOf(NotFoundException);
      await expect(sharing.version(actor, artifactId, '1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    }
  });

  it('has no revisions to show once the artifact is deleted', async () => {
    await revise(1, '# two');
    await artifacts.delete({ actorId: owner }, { id: artifactId, expectedRevision: 2 });

    await expect(sharing.versions(owner, artifactId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(sharing.version(owner, artifactId, '1')).rejects.toBeInstanceOf(NotFoundException);
  });

  describe('public link', () => {
    const TOKEN = /^[A-Za-z0-9_-]{43}$/;
    const DAY = 86_400_000;
    const later = (ms = DAY) => new Date(Date.now() + ms).toISOString();
    const make = (actor = owner, expiresAt: string | null = later(), version = 0) =>
      sharing.createLink(actor, version, artifactId, { expiresAt });
    const links = () => db.getRepository(AiArtifactLink);
    const setLink = (patch: Partial<AiArtifactLink>) =>
      links().update({ artifactId }, patch as never);
    const closed = (token: string) =>
      expect(sharing.readLink(token)).rejects.toBeInstanceOf(NotFoundException);

    it('opens for anyone holding the token, with only kind, title, content and its pictures, and keeps the published revision', async () => {
      const { token } = await make();
      expect(token).toMatch(TOKEN);

      expect(await sharing.readLink(token)).toStrictEqual({
        kind: 'document',
        title: 'Plan',
        content: { markdown: '# Plan' },
        images: {},
      });
      await revise(1, '# two', 'Plan two');
      await revise(2, '# three', 'Plan three');
      expect(await sharing.readLink(token)).toStrictEqual({
        kind: 'document',
        title: 'Plan',
        content: { markdown: '# Plan' },
        images: {},
      });
      expect((await sharing.shares(owner, artifactId)).link).toMatchObject({ revision: 1 });
      expect(await sharing.view(owner, artifactId)).toMatchObject({
        revision: 3,
        publishedRevision: 1,
      });
    });

    it('keeps the published revision when a colleague with edit rights saves, and tells only the owner', async () => {
      await setMember(mate, { role: 'editor' as any });
      await sharing.share(owner, artifactId, { recipientId: mate, permission: 'edit' });
      const { token } = await make();
      await artifacts.update(
        { actorId: mate },
        { id: artifactId, expectedRevision: 1, content: { markdown: '# theirs' } },
        undefined,
        'editor',
      );

      expect(await sharing.readLink(token)).toMatchObject({ content: { markdown: '# Plan' } });
      expect(await sharing.view(mate, artifactId)).toMatchObject({ publishedRevision: null });
      expect((await sharing.adminLinks(admin)).items).toEqual([
        expect.objectContaining({ title: 'Plan' }),
      ]);
    });

    it('keeps the published revision after the version history dropped it, and after a restore', async () => {
      const { token } = await make();
      await revise(1, '# two', 'Plan two');
      await revise(2, '# three', 'Plan three');
      await db.getRepository(AiArtifactVersion).delete({ artifactId, revision: 1 });
      await artifacts.restore(
        { actorId: owner },
        { id: artifactId, revision: 2, expectedRevision: 3 },
      );
      expect(await sharing.readLink(token)).toMatchObject({ title: 'Plan' });
    });

    it('publishes the current revision on the same address, and the next save leaves that one there', async () => {
      const { token, expiresAt } = await make();
      await revise(1, '# two', 'Plan two');

      await expect(
        sharing.publishLink(owner, 0, artifactId, { expectedRevision: 2 }),
      ).resolves.toEqual({ revision: 2 });
      expect(await sharing.readLink(token)).toMatchObject({ title: 'Plan two' });
      await revise(2, '# three', 'Plan three');
      expect(await sharing.readLink(token)).toStrictEqual({
        kind: 'document',
        title: 'Plan two',
        content: { markdown: '# two' },
        images: {},
      });
      expect((await sharing.shares(owner, artifactId)).link).toMatchObject({
        revision: 2,
        expiresAt,
      });
    });

    it('publishes nothing that the owner has not seen', async () => {
      await revise(1, '# two', 'Plan two');
      const stale = { expiresAt: null, expectedRevision: 1 };
      await expect(sharing.createLink(owner, 0, artifactId, stale)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(await links().count()).toBe(0);

      const { token } = await make();
      await revise(2, '# three', 'Plan three');
      await expect(
        sharing.publishLink(owner, 0, artifactId, { expectedRevision: 2 }),
      ).rejects.toBeInstanceOf(ConflictException);
      for (const body of [undefined, {}, { expectedRevision: 0 }, { expectedRevision: '3' }])
        await expect(sharing.publishLink(owner, 0, artifactId, body)).rejects.toBeInstanceOf(
          BadRequestException,
        );
      expect(await sharing.readLink(token)).toMatchObject({ title: 'Plan two' });
    });

    it('lets only the owner with a publishing grade and this session publish again, and needs a link', async () => {
      const now = { expectedRevision: 1 };
      await expect(sharing.publishLink(owner, 0, artifactId, now)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await make();
      for (const actor of [mate, admin, outsider])
        await expect(sharing.publishLink(actor, 0, artifactId, now)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      await expect(sharing.publishLink(owner, 1, artifactId, now)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await setMember(owner, { role: 'contributor' as any });
      await expect(sharing.publishLink(owner, 0, artifactId, now)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('stores only the SHA-256 of the token, so the token is nowhere in the database', async () => {
      const { token } = await make();
      const [row] = await links().find();

      expect(row.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
      expect(JSON.stringify(await links().find())).not.toContain(token);
      expect(JSON.stringify(await db.getRepository(AiArtifact).find())).not.toContain(token);
    });

    it('lets an editor make the link and refuses a contributor and a viewer with 403', async () => {
      for (const role of ['contributor', 'viewer']) {
        await setMember(owner, { role: role as any });
        await expect(make()).rejects.toThrow(ForbiddenException);
      }
      expect(await links().count()).toBe(0);
    });

    it('answers 404 to another member, a stranger and an administrator of another organization', async () => {
      for (const actor of [mate, peer, admin, loner, otherAdmin, outsider])
        await expect(make(actor)).rejects.toBeInstanceOf(NotFoundException);
      expect(await links().count()).toBe(0);
    });

    it('refuses a missing, malformed or past date with 400', async () => {
      const past = new Date(Date.now() - DAY).toISOString();
      for (const body of [
        undefined,
        {},
        { expiresAt: undefined },
        { expiresAt: 'soon' },
        { expiresAt: 12 },
        { expiresAt: '2099-13-40T00:00:00Z' },
        { expiresAt: past },
      ])
        await expect(sharing.createLink(owner, 0, artifactId, body)).rejects.toBeInstanceOf(
          BadRequestException,
        );
      expect(await links().count()).toBe(0);
    });

    it('takes no end date when the date is null', async () => {
      const { token, expiresAt } = await make(owner, null);

      expect(expiresAt).toBeNull();
      await expect(sharing.readLink(token)).resolves.toMatchObject({ title: 'Plan' });
    });

    it('stores a date written with +09:00 in UTC', async () => {
      const local = '2099-01-02T09:00:00+09:00';
      await expect(make(owner, local)).resolves.toMatchObject({
        expiresAt: '2099-01-02T00:00:00.000Z',
      });
      expect((await links().findOneByOrFail({ artifactId })).expiresAt).toBe(
        '2099-01-02T00:00:00.000Z',
      );
    });

    it('stores the authVersion of the request, and needs an active owner with that same version', async () => {
      await setUser(owner, { authVersion: 3 });
      await expect(make(owner, later(), 2)).rejects.toBeInstanceOf(UnauthorizedException);
      await make(owner, later(), 3);
      expect((await links().findOneByOrFail({ artifactId })).ownerAuthVersion).toBe(3);

      await setUser(owner, { active: false });
      await expect(make(owner, later(), 3)).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('replaces an earlier link at once and keeps one row per artifact', async () => {
      const first = (await make()).token;
      const second = (await make()).token;

      expect(first).not.toBe(second);
      await closed(first);
      expect(await sharing.readLink(second)).toMatchObject({ title: 'Plan' });
      expect(await links().count()).toBe(1);
    });

    it('stops at once after the owner revokes, and revoking again is not an error', async () => {
      const { token } = await make();

      await expect(sharing.revokeLink(owner, artifactId)).resolves.toEqual({ revoked: true });
      await closed(token);
      await expect(sharing.revokeLink(owner, artifactId)).resolves.toEqual({ revoked: true });
    });

    it('lets an administrator of the same organization revoke, and refuses the others with 404', async () => {
      const { token } = await make();
      for (const actor of [mate, peer, otherAdmin, loner, outsider])
        await expect(sharing.revokeLink(actor, artifactId)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      await expect(sharing.readLink(token)).resolves.toMatchObject({ title: 'Plan' });

      await expect(sharing.revokeLink(admin, artifactId)).resolves.toEqual({ revoked: true });
      await closed(token);
    });

    it('stops when the artifact is deleted, and the row goes with it', async () => {
      const { token } = await make();
      await artifacts.delete({ actorId: owner }, { id: artifactId, expectedRevision: 1 });

      await closed(token);
      expect(await links().count()).toBe(0);
    });

    it('stops after the expiry, and shows the link as expired', async () => {
      const { token } = await make(owner, later(DAY));
      await setLink({ expiresAt: new Date(Date.now() - 1000).toISOString() });

      await closed(token);
      expect((await sharing.shares(owner, artifactId)).link).toMatchObject({ status: 'expired' });
    });

    it('stops when the owner is deactivated and stays stopped after reactivation', async () => {
      const { token } = await make();
      await setUser(owner, { active: false, authVersion: 1 });
      await closed(token);
      expect((await sharing.shares(owner, artifactId)).link).toMatchObject({ status: 'suspended' });

      await setUser(owner, { active: true, authVersion: 2 });
      await closed(token);
    });

    it('stops when the owner moves to another organization and stays stopped when they come back', async () => {
      const { token } = await make();
      await setMember(owner, { organizationId: OTHER_ORG, role: 'member' as any });
      await closed(token);
      await setUser(owner, { authVersion: 1 });

      await setMember(owner, { organizationId: ORG, role: 'editor' as any });
      await closed(token);
    });

    it('stops while the grade of the owner may not publish', async () => {
      const { token } = await make();
      await setMember(owner, { role: 'viewer' as any });

      await closed(token);
      expect((await sharing.shares(owner, artifactId)).link).toMatchObject({ status: 'suspended' });
    });

    it('refuses a token of the wrong shape, or none, with the same 404', async () => {
      await make();
      for (const token of [undefined, '', 'short', 'a'.repeat(44), `${'a'.repeat(42)}!`, 7])
        await closed(token as string);
    });

    it('lists the link state for the owner and for administrators of the organization', async () => {
      const { expiresAt } = await make();
      expect((await sharing.shares(owner, artifactId)).link).toEqual({
        status: 'active',
        expiresAt,
        revision: 1,
        createdAt: expect.any(String),
      });

      await expect(sharing.adminLinks(admin)).resolves.toMatchObject({
        items: [
          {
            artifactId,
            title: 'Plan',
            ownerName: 'owner',
            expiresAt,
            status: 'active',
          },
        ],
        nextOffset: null,
      });
      await expect(sharing.adminLinks(otherAdmin)).resolves.toMatchObject({ items: [] });
      await expect(sharing.adminLinks(mate)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('shows no link to the owner when there is none', async () => {
      await expect(sharing.shares(owner, artifactId)).resolves.toMatchObject({ link: null });
    });
  });

  describe('edit rights', () => {
    const shareAs = (recipientId: number, permission?: 'view' | 'edit') =>
      sharing.share(owner, artifactId, permission ? { recipientId, permission } : { recipientId });
    const rowOf = (recipientId: number) =>
      db.getRepository(AiArtifactShare).findOneByOrFail({ artifactId, recipientId });
    const notices = () =>
      db
        .getRepository(ArtifactCommentNotification)
        .countBy({ artifactId, event: 'artifact.shared' });
    /** The screen's PUT: the grade and the share are checked as the route and the service check them. */
    const put = (actorId: number, expectedRevision: number, patch: Record<string, unknown> = {}) =>
      artifacts.update(
        { actorId },
        { id: artifactId, expectedRevision, title: 'Edited', ...patch },
        undefined,
        'editor',
      );

    it('follows the rules table for the owner, an edit recipient, a view recipient and a stranger', async () => {
      await shareAs(peer, 'edit');
      await shareAs(mate, 'view');

      await expect(sharing.view(owner, artifactId)).resolves.toMatchObject({ canEdit: true });
      await expect(sharing.view(peer, artifactId)).resolves.toMatchObject({
        canEdit: true,
        canShare: false,
        canDelete: false,
      });
      await expect(sharing.view(mate, artifactId)).resolves.toMatchObject({ canEdit: false });
      await expect(sharing.view(admin, artifactId)).rejects.toThrow(NotFoundException);

      await expect(put(peer, 1)).resolves.toMatchObject({ revision: 2, title: 'Edited' });
      await expect(put(owner, 2)).resolves.toMatchObject({ revision: 3 });
      await expect(put(mate, 3)).rejects.toThrow(NotFoundException);
      await expect(put(admin, 3)).rejects.toThrow(NotFoundException);

      await expect(sharing.share(peer, artifactId, { recipientId: loner })).rejects.toThrow(
        NotFoundException,
      );
      await expect(
        artifacts.delete({ actorId: peer }, { id: artifactId, expectedRevision: 3 }),
      ).rejects.toThrow(NotFoundException);
      await expect(sharing.versions(peer, artifactId)).rejects.toThrow(NotFoundException);
      await expect(sharing.version(peer, artifactId, '1')).rejects.toThrow(NotFoundException);
      await expect(
        artifacts.restore({ actorId: peer }, { id: artifactId, revision: 1, expectedRevision: 3 }),
      ).rejects.toThrow(NotFoundException);
    });

    it('keeps the edit right closed while the share is suspended or revoked', async () => {
      await shareAs(peer, 'edit');
      await setUser(peer, { authVersion: 7 });

      await expect(put(peer, 1)).rejects.toThrow(NotFoundException);
      await expect(sharing.view(peer, artifactId)).rejects.toThrow(NotFoundException);

      await setUser(peer, { authVersion: 0 });
      await expect(put(peer, 1)).resolves.toMatchObject({ revision: 2 });
      await sharing.revoke(owner, artifactId, String(peer));
      await expect(put(peer, 2)).rejects.toThrow(NotFoundException);
    });

    it('changes the grade of an open share without touching createdAt or writing a notice', async () => {
      await shareAs(peer, 'view');
      const before = await rowOf(peer);
      const noticesBefore = await notices();

      await shareAs(peer, 'edit');
      expect(await rowOf(peer)).toMatchObject({ permission: 'edit', createdAt: before.createdAt });
      expect(await notices()).toBe(noticesBefore);

      // Omitted, an open share keeps the grade it has.
      await shareAs(peer);
      expect(await rowOf(peer)).toMatchObject({ permission: 'edit', createdAt: before.createdAt });
      await expect(shareAs(peer, 'view')).resolves.toMatchObject({ permission: 'view' });
      expect(await notices()).toBe(noticesBefore);
    });

    it('does not share again when only the grade of a closed share was to change', async () => {
      const change = () =>
        sharing.share(owner, artifactId, {
          recipientId: peer,
          permission: 'view',
          onlyIfOpen: true,
        });
      await shareAs(peer, 'edit');
      await expect(change()).resolves.toMatchObject({ permission: 'view' });

      await sharing.revoke(owner, artifactId, String(peer));
      const noticesBefore = await notices();
      await expect(change()).rejects.toThrow(ConflictException);
      await expect(rowOf(peer)).rejects.toThrow();
      expect(await notices()).toBe(noticesBefore);

      await shareAs(peer, 'edit');
      await setUser(peer, { authVersion: 9 });
      const suspended = await rowOf(peer);
      await expect(change()).rejects.toThrow(ConflictException);
      expect(await rowOf(peer)).toEqual(suspended);
      await setUser(peer, { authVersion: 0 });
    });

    it('starts a new, renewed or MCP share at view', async () => {
      await shareAs(peer, 'edit');
      await sharing.revoke(owner, artifactId, String(peer));
      await shareAs(peer);
      expect(await rowOf(peer)).toMatchObject({ permission: 'view' });

      await shareAs(peer, 'edit');
      await setUser(peer, { authVersion: 9 });
      await shareAs(peer);
      expect(await rowOf(peer)).toMatchObject({ permission: 'view' });

      await sharing.revoke(owner, artifactId, String(peer));
      await db.transaction(manager =>
        sharing.shareByLogin(manager, { id: owner, kind: 'ai', clientName: 'Claude' }, ORG, {
          id: artifactId,
          recipientUserIds: ['peer'],
          expectedRevision: 1,
        }),
      );
      expect(await rowOf(peer)).toMatchObject({ permission: 'view' });
    });

    it('names who wrote the current revision and each earlier one, and a departed writer by null', async () => {
      await shareAs(peer, 'edit');
      await put(peer, 1);

      await expect(sharing.view(owner, artifactId)).resolves.toMatchObject({
        writer: { name: 'peer' },
      });
      await expect(sharing.view(peer, artifactId)).resolves.toMatchObject({
        writer: { name: 'peer' },
      });
      expect((await sharing.versions(owner, artifactId)).items).toEqual([
        expect.objectContaining({ revision: 1, writer: null }),
      ]);

      await put(owner, 2);
      await expect(sharing.view(owner, artifactId)).resolves.toMatchObject({ writer: null });
      expect((await sharing.versions(owner, artifactId)).items).toEqual([
        expect.objectContaining({ revision: 2, writer: { name: 'peer' } }),
        expect.objectContaining({ revision: 1, writer: null }),
      ]);

      await put(peer, 3);
      await db.getRepository(EnterpriseMembership).delete({ userId: peer });
      await db.getRepository(User).delete(peer);
      await expect(sharing.view(owner, artifactId)).resolves.toMatchObject({
        writer: { name: null },
      });
    });

    it('records the writer on every write: owner, recipient, restore and the MCP update', async () => {
      await shareAs(peer, 'edit');
      await put(owner, 1);
      expect(await db.getRepository(AiArtifact).findOneByOrFail({ id: artifactId })).toMatchObject({
        updatedBy: owner,
      });

      await put(peer, 2);
      expect(await db.getRepository(AiArtifact).findOneByOrFail({ id: artifactId })).toMatchObject({
        updatedBy: peer,
      });
      // The revision the recipient replaced is kept with its writer, the owner.
      expect(
        await db.getRepository(AiArtifactVersion).findOneByOrFail({ artifactId, revision: 2 }),
      ).toMatchObject({
        savedBy: owner,
      });

      await artifacts.restore(
        { actorId: owner },
        { id: artifactId, revision: 1, expectedRevision: 3 },
      );
      expect(await db.getRepository(AiArtifact).findOneByOrFail({ id: artifactId })).toMatchObject({
        updatedBy: owner,
      });
      expect(
        await db.getRepository(AiArtifactVersion).findOneByOrFail({ artifactId, revision: 3 }),
      ).toMatchObject({
        savedBy: peer,
      });

      // An MCP update is the owner's own update: the principal's user is recorded.
      await artifacts.update(
        { actorId: owner },
        { id: artifactId, expectedRevision: 4, title: 'Mcp' },
      );
      expect(await db.getRepository(AiArtifact).findOneByOrFail({ id: artifactId })).toMatchObject({
        updatedBy: owner,
        title: 'Mcp',
      });
    });

    it('lets a recipient undo their own change with an ordinary save of the earlier text', async () => {
      await shareAs(peer, 'edit');
      await put(peer, 1, { title: 'Plan', content: { markdown: '# Plan' } });
      await put(peer, 2, { title: 'Changed', content: { markdown: '# Changed' } });

      await expect(
        put(peer, 3, { title: 'Plan', content: { markdown: '# Plan' } }),
      ).resolves.toMatchObject({ revision: 4, title: 'Plan' });
      await expect(sharing.view(peer, artifactId)).resolves.toMatchObject({
        title: 'Plan',
        content: { markdown: '# Plan' },
      });
    });
  });

  describe('versions for an edit recipient', () => {
    const later = () => new Promise(resolve => setTimeout(resolve, 5));
    const write = (actorId: number, expectedRevision: number, markdown: string) =>
      artifacts.update({ actorId }, { id: artifactId, expectedRevision, content: { markdown } });

    it('lists, reads and restores only the versions saved after the edit share began', async () => {
      await write(owner, 1, 'Written before the share: ZQX-SECRET');
      await later();
      await sharing.share(owner, artifactId, { recipientId: peer, permission: 'edit' });
      await later();
      await write(owner, 2, 'Written after the share');
      await later();
      await write(owner, 3, 'Written later still');

      const listed = await sharing.sharedVersions(peer, artifactId);
      expect(listed.items.map(item => item.revision)).toEqual([3]);
      expect(JSON.stringify(listed)).not.toContain('ZQX-SECRET');
      await expect(sharing.sharedVersion(peer, artifactId, '2')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(sharing.sharedVersion(peer, artifactId, '1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(sharing.sharedVersion(peer, artifactId, '3')).resolves.toMatchObject({
        revision: 3,
        content: { markdown: 'Written after the share' },
      });

      await sharing.share(owner, artifactId, { recipientId: mate, permission: 'view' });
      for (const actor of [mate, outsider, owner])
        await expect(sharing.sharedVersions(actor, artifactId)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      await expect(
        artifacts.restore(
          { actorId: mate },
          { id: artifactId, revision: 3, expectedRevision: 4 },
          undefined,
          'editor',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);

      await expect(
        artifacts.restore(
          { actorId: peer },
          { id: artifactId, revision: 2, expectedRevision: 4 },
          undefined,
          'editor',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      await artifacts.restore(
        { actorId: peer },
        { id: artifactId, revision: 3, expectedRevision: 4 },
        undefined,
        'editor',
      );
      const head = await db.getRepository(AiArtifact).findOneByOrFail({ id: artifactId });
      expect(head).toMatchObject({ revision: 5, updatedBy: peer });
      expect(JSON.stringify(await sharing.sharedVersions(peer, artifactId))).not.toContain(
        'ZQX-SECRET',
      );
      expect(JSON.stringify(await sharing.version(owner, artifactId, '2'))).toContain('ZQX-SECRET');

      await sharing.revoke(owner, artifactId, String(peer));
      await expect(sharing.sharedVersions(peer, artifactId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('leaves out what was saved after the share was revoked while the answer was made', async () => {
      const race = async (read: () => Promise<unknown>) => {
        await sharing.share(owner, artifactId, { recipientId: peer, permission: 'edit' });
        await later();
        const { revision } = await db.getRepository(AiArtifact).findOneByOrFail({ id: artifactId });
        const runner = db.createQueryRunner();
        const query = runner.query.bind(runner);
        const spy = jest.spyOn(runner, 'query').mockImplementation(async (sql, ...rest) => {
          if (/FROM "ai_artifact_version"/.test(sql)) {
            spy.mockRestore();
            await sharing.revoke(owner, artifactId, String(peer));
            await write(owner, revision, 'ZQX-PRIVATE');
            await write(owner, revision + 1, 'Public again');
          }
          return query(sql, ...rest);
        });
        return JSON.stringify(await read().catch(error => error.message));
      };
      await expect(race(() => sharing.sharedVersions(peer, artifactId))).resolves.toContain(
        '"items":[]',
      );
      const { revision } = await db.getRepository(AiArtifact).findOneByOrFail({ id: artifactId });
      await expect(
        race(() => sharing.sharedVersion(peer, artifactId, String(revision + 1))),
      ).resolves.toBe('"Not Found"');
      expect(
        JSON.stringify(await sharing.version(owner, artifactId, String(revision + 1))),
      ).toContain('ZQX-PRIVATE');
    });
  });
});
