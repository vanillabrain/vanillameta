import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { DuckDBService } from '../analysis/duckdb.service';
import { User } from '../user/entities/user.entity';
import { CommerceService } from './commerce.service';
import { CommerceRun } from './entities/commerce-run.entity';
import { CommerceSource } from './entities/commerce-source.entity';
jest.mock('../ai/ai.service', () => ({ AiService: class {} }));

describe('deleting a sales project with its real files', () => {
  let root: string;
  let previous: string | undefined;
  let db: DataSource;
  let duckdb: DuckDBService;
  let service: CommerceService;

  beforeEach(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vm-project-')));
    previous = process.env.FILE_UPLOAD_DIR;
    process.env.FILE_UPLOAD_DIR = root;
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [User, CommerceSource, CommerceRun],
    }).initialize();
    for (const id of [7, 8])
      await db.getRepository(User).insert({
        id,
        userId: `user-${id}`,
        email: `user-${id}@example.invalid`,
        password: 'synthetic',
      });
    duckdb = new DuckDBService();
    service = new CommerceService(
      db.getRepository(CommerceSource),
      db.getRepository(CommerceRun),
      duckdb,
      {} as never,
    );
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await duckdb.onModuleDestroy();
    await db.destroy();
    if (previous === undefined) delete process.env.FILE_UPLOAD_DIR;
    else process.env.FILE_UPLOAD_DIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const sample = async (owner = 7) => (await service.openSample(owner)).data.projectId as number;
  const folder = async (id: number) =>
    path.dirname(
      (await db.getRepository(CommerceSource).findOneByOrFail({ id })).publishedFilename,
    );

  it('removes the project, its runs and its files, and nothing of another person', async () => {
    const mine = await sample();
    const theirs = await sample(8);
    const files = await folder(mine);
    expect(fs.existsSync(files)).toBe(true);

    await service.removeProject(7, mine, 0);

    expect(fs.existsSync(files)).toBe(false);
    expect(fs.existsSync(await folder(theirs))).toBe(true);
    expect((await db.getRepository(CommerceSource).find()).map(row => row.id)).toEqual([theirs]);
    expect((await db.getRepository(CommerceRun).find()).map(row => row.ownerId)).toEqual([8]);
    await expect(service.removeProject(7, mine, 0)).rejects.toMatchObject({ status: 404 });
  });

  /** Folders under the upload root that still hold imported data. */
  const folders = () =>
    fs.readdirSync(root).filter(name => fs.existsSync(path.join(root, name, 'data.duckdb'))).length;
  const bundle = (amount: number) => {
    const text = {
      orders: `order_id,customer_id,ordered_at,order_status,currency,subtotal,tax_amount,shipping_amount,order_total\nK1,C1,2025-01-01T00:00:00Z,completed,USD,${amount},0,0,${amount}\n`,
      payments: `payment_id,order_id,paid_at,payment_status,amount\nP1,K1,2025-01-01T01:00:00Z,succeeded,${amount}\n`,
      refunds:
        'refund_id,payment_id,order_id,refunded_at,refund_reason,amount\nR1,P1,K1,2025-01-03T00:00:00Z,return,1\n',
    };
    const into = fs.mkdtempSync(path.join(root, 'incoming-'));
    return Object.fromEntries(
      Object.entries(text).map(([name, content]) => {
        const file = path.join(into, name + '.csv');
        fs.writeFileSync(file, content);
        return [name, [{ path: file, originalname: name + '.csv', size: content.length }]];
      }),
    );
  };

  it('keeps one set of files per project when it is imported again', async () => {
    const id = await sample();
    const first = await folder(id);
    await service.importBundle(7, id, bundle(20));
    expect(await folder(id)).not.toBe(first);
    expect(fs.existsSync(first)).toBe(false);
    expect(folders()).toBe(1);

    await service.removeProject(7, id, 0);
    expect(folders()).toBe(0);
  });

  it('leaves no files when the project is deleted while an import runs', async () => {
    const id = await sample();
    const run = duckdb.importCommerce.bind(duckdb);
    jest.spyOn(duckdb, 'importCommerce').mockImplementationOnce(async input => {
      const result = await run(input);
      await service.removeProject(7, id, 0);
      return result;
    });
    await expect(service.importBundle(7, id, bundle(20))).rejects.toMatchObject({ status: 404 });
    expect(folders()).toBe(0);
    expect(await db.getRepository(CommerceSource).count()).toBe(0);
    expect(await db.getRepository(CommerceRun).count()).toBe(0);
  });

  it('keeps a version that was imported while the project was being deleted', async () => {
    const id = await sample();
    const remove = duckdb.removeOwnedImport.bind(duckdb);
    jest.spyOn(duckdb, 'removeOwnedImport').mockImplementationOnce(async (...args) => {
      await service.importBundle(7, id, bundle(20));
      await remove(...args);
    });
    await expect(service.removeProject(7, id, 0)).rejects.toMatchObject({ status: 409 });
    expect(fs.existsSync(await folder(id))).toBe(true);
    expect(folders()).toBe(1);
  });

  it('lists projects without what was written from their data', async () => {
    const id = await sample();
    await db
      .getRepository(CommerceSource)
      .update(id, { presentationJson: '{"explanation":"Refunds rose to 4,457"}' });
    const { data } = await service.listProjects(7);
    expect(data.map(item => item.id)).toEqual([id]);
    expect(JSON.stringify(data)).not.toContain('4,457');
  });

  it('refuses another person and an ended session', async () => {
    const id = await sample();
    await expect(service.removeProject(8, id, 0)).rejects.toMatchObject({ status: 404 });
    await expect(service.removeProject(7, id, 3)).rejects.toMatchObject({ status: 403 });
    expect(fs.existsSync(await folder(id))).toBe(true);
  });

  it('keeps the project when its files cannot be removed, and finishes on the next try', async () => {
    const id = await sample();
    const files = await folder(id);
    jest.spyOn(duckdb, 'removeOwnedImport').mockRejectedValueOnce(new Error('disk'));
    await expect(service.removeProject(7, id, 0)).rejects.toMatchObject({ status: 503 });
    expect(await db.getRepository(CommerceSource).countBy({ id })).toBe(1);
    expect(await db.getRepository(CommerceRun).countBy({ sourceId: id })).toBe(1);

    // As after a commit that failed once the files were gone.
    fs.rmSync(files, { recursive: true });
    await service.removeProject(7, id, 0);
    expect(await db.getRepository(CommerceSource).countBy({ id })).toBe(0);
  });
});
