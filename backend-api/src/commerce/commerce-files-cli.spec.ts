import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { DuckDBService } from '../analysis/duckdb.service';
import { User } from '../user/entities/user.entity';
import { encryptConnectionConfig } from '../utils/crypto.util';
import { runCommerceFilesCommand } from './commerce-files-cli';
import { CommerceService } from './commerce.service';
jest.mock('../ai/ai.service', () => ({ AiService: class {} }));

describe('commerce-files-cli with real import folders', () => {
  const previous = { ...process.env };
  let root: string;
  let db: DataSource;
  let duckdb: DuckDBService;
  let current: string;
  let printed: any[];
  const run = async (...argv: string[]) => {
    printed = [];
    await runCommerceFilesCommand(db, root, argv, value => printed.push(value));
    return printed;
  };
  const exists = (name: string) => fs.existsSync(path.join(root, name));
  const age = (name: string, hours: number) => {
    const then = new Date(Date.now() - hours * 3_600_000);
    fs.utimesSync(path.join(root, name, 'import.json'), then, then);
  };
  /** What a re-import used to leave: a complete folder that no record names. */
  const leftover = (hours = 48, manifest: object = {}) => {
    const name = randomUUID();
    fs.cpSync(path.join(root, current), path.join(root, name), { recursive: true });
    const file = path.join(root, name, 'import.json');
    const merged = { ...JSON.parse(fs.readFileSync(file, 'utf8')), ...manifest };
    fs.writeFileSync(file, JSON.stringify(merged));
    age(name, hours);
    return name;
  };
  const addSource = (connectionConfig: string) =>
    db.getRepository('Database').insert({
      name: 'source',
      engine: 'duckdb',
      type: 'duckdb',
      ownerId: 7,
      connectionConfig,
    } as never);

  beforeEach(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vm-files-cli-')));
    process.env.FILE_UPLOAD_DIR = root;
    process.env.CONFIG_SECRET_KEY = 'synthetic';
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [__dirname + '/../**/*.entity.ts', __dirname + '/../**/*.entities.ts'],
    }).initialize();
    await db.getRepository(User).insert({
      id: 7,
      userId: 'user-7',
      email: 'user-7@example.invalid',
      password: 'synthetic',
    });
    duckdb = new DuckDBService();
    await new CommerceService(
      db.getRepository('CommerceSource') as never,
      db.getRepository('CommerceRun') as never,
      duckdb,
      {} as never,
    ).openSample(7);
    [current] = fs.readdirSync(root).filter(name => exists(path.join(name, 'data.duckdb')));
    age(current, 48);
  });
  afterEach(async () => {
    await duckdb.onModuleDestroy();
    await db.destroy();
    process.env = { ...previous };
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('lists what nothing uses and deletes only that, after the count is repeated', async () => {
    const old = leftover();
    const list = await run();
    expect(list.map(line => line.name ?? line.unused)).toEqual([old, 1]);
    expect(list[1]).toMatchObject({ inUse: 1 });
    expect(list[0].bytes).toBeGreaterThan(0);
    expect(exists(old)).toBe(true);

    await expect(run('--delete', '2')).rejects.toThrow('found 1 unused folders, not 2');
    expect(exists(old)).toBe(true);

    expect(await run('--delete', '1')).toEqual([{ deleted: 1, failed: 0 }]);
    expect(exists(old)).toBe(false);
    expect(exists(current)).toBe(true);
    expect((await run())[0]).toMatchObject({ unused: 0, inUse: 1 });
  });

  it('leaves out imports that may be running, other kinds of import, and registered sources', async () => {
    leftover(1);
    leftover(48, { kind: undefined });
    leftover(48, { databaseId: 3 });
    expect(await run()).toEqual([{ unused: 0, bytes: 0, inUse: 1 }]);
  });

  it('keeps a folder that only the encrypted settings of a source name', async () => {
    const used = leftover();
    const filename = path.join('/another/mount', used, 'data.duckdb');
    await addSource(encryptConnectionConfig(JSON.stringify({ connection: { filename } })));
    expect(await run()).toEqual([{ unused: 0, bytes: 0, inUse: 2 }]);
  });

  it('deletes nothing when a source cannot be read', async () => {
    const old = leftover();
    await addSource('enc:v1:broken:broken:broken');
    await expect(run('--delete', '1')).rejects.toThrow();
    expect(exists(old)).toBe(true);
  });

  it.each([[['--delete']], [['--delete', '0']], [['--force']]])('refuses %j', async argv => {
    await expect(run(...argv)).rejects.toThrow('usage:');
  });
});
