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
