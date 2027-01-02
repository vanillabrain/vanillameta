import { SourceDeletionService } from './source-deletion.service';
import { User } from '../user/entities/user.entity';
jest.mock('../connection/connection.service', () => ({ ConnectionService: class {} }));
import { DataSource, Repository } from 'typeorm';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Database } from './entities/database.entity';
import { DatabaseService } from './database.service';
import { AnalysisUpload, DuckDBService } from '../analysis/duckdb.service';
import { decryptConnectionConfig } from '../utils/crypto.util';
import { DuckDBInstance } from '@duckdb/node-api';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

describe('file version replacement', () => {
  let db: DataSource;
  let worker: DuckDBService;
  let service: DatabaseService;
  let root: string;
  let id: number;
  const previous = {
    FILE_UPLOAD_DIR: process.env.FILE_UPLOAD_DIR,
    CONFIG_SECRET_KEY: process.env.CONFIG_SECRET_KEY,
  };
  const file = (amount = 10, originalname = 'sales.csv') => ({
    originalname,
    buffer: Buffer.from(`day,channel,amount\n2026-01-01,online,${amount}\n`),
  });
  const directories = () => fs.readdirSync(root).filter(n => /^[a-f0-9-]{36}$/.test(n));
  const row = () => db.getRepository(Database).findOneBy({ id });
  const config = async () => JSON.parse(decryptConnectionConfig((await row()).connectionConfig));
  const sum = async () =>
    (
      await worker.query(
        (
          await config()
        ).connection.filename,
        'SELECT SUM(amount) AS n FROM uploaded_data',
      )
    ).datas[0].n;
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-version-'));
    process.env.FILE_UPLOAD_DIR = root;
    process.env.CONFIG_SECRET_KEY = 'test-secret';
    worker = new DuckDBService();
    db = new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [Database, User],
    });
    await db.initialize();
    await db.manager.save(User, {
      id: 7,
      userId: 'owner',
      email: 'owner@example.invalid',
      password: 'synthetic',
    });
    service = new DatabaseService(
      db.getRepository(Database),
      {} as any,
      {
        query: jest.fn().mockResolvedValue({ affected: 0 }),
        delete: jest.fn().mockResolvedValue({ affected: 0 }),
      } as any,
      { delete: jest.fn() } as any,
      { removeKnex: jest.fn() } as any,
      worker,
    );
  });
  beforeEach(async () => {
    await db.getRepository(Database).clear();
    for (const name of directories())
      await fs.promises.rm(path.join(root, name), { recursive: true, force: true });
    id = (await service.uploadFile(file(), 7, 0)).data.id;
  });
  afterAll(async () => {
    await worker.onModuleDestroy();
    await db.destroy();
    fs.rmSync(root, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  it('atomically replaces and restores data without changing source ID and retains old files', async () => {
    const before = (await service.fileVersions(id, 7)).data;
    const oldFile = (await config()).connection.filename;
    const after = (await service.replaceFile(id, file(30), before.revision, 7, 0)).data;
    expect(after.sourceId).toBe(id);
    expect(after.revision).not.toBe(before.revision);
    expect(after.versions).toHaveLength(2);
    expect(await sum()).toBe(30);
    expect(fs.existsSync(oldFile)).toBe(true);
    expect(JSON.stringify(after)).not.toContain(root);
    const restored = (
      await service.restoreFile(
        id,
        { expectedRevision: after.revision, versionId: before.currentVersionId },
        7,
        0,
      )
    ).data;
    expect(restored.currentVersionId).toBe(before.currentVersionId);
    expect(await sum()).toBe(10);
    expect(restored.versions).toHaveLength(2);
  });
  describe('times with a zone in JSON', () => {
    const orders = (...times: (string | null)[]) => ({
      originalname: 'orders.json',
      buffer: Buffer.from(JSON.stringify(times.map(time => ({ 'paid at': time, amount: 1 })))),
    });
    const upload = async (json: ReturnType<typeof orders>) => {
      id = (await service.uploadFile(json, 7, 0)).data.id;
    };
    const replace = async (json: ReturnType<typeof orders>) =>
      service.replaceFile(id, json, (await service.fileVersions(id, 7)).data.revision, 7, 0);
    const times = async () => {
      const { datas } = await worker.query(
        (
          await config()
        ).connection.filename,
        'SELECT typeof(paid_at) AS type, CAST(paid_at AS VARCHAR) AS at FROM uploaded_data',
      );
      return { type: datas[0].type, at: datas.map(({ at }) => at) };
    };

    it.each([
      ['2026-12-27T15:30:00Z', '2026-12-27 15:30:00+00'],
      ['2026-12-28T00:30:00.5+09:00', '2026-12-27 15:30:00.5+00'],
      ['2026-12-28T00:30:00+0900', '2026-12-27 15:30:00+00'],
    ])('keep the zone of %s, in the next file too', async (written, at) => {
      await upload(orders(written, null));
      expect(await times()).toEqual({ type: 'TIMESTAMP WITH TIME ZONE', at: [at, null] });
      await replace(orders(written, written));
      expect(await times()).toEqual({ type: 'TIMESTAMP WITH TIME ZONE', at: [at, at] });
    });

    it('leave a time without a zone and a date as they are written', async () => {
      await upload(orders('2026-12-28T00:30:00'));
      expect(await times()).toEqual({ type: 'TIMESTAMP', at: ['2026-12-28 00:30:00'] });
      await upload(orders('2026-12-28'));
      expect(await times()).toEqual({ type: 'DATE', at: ['2026-12-28'] });
    });

    it('stay in UTC in a source that was made without the zone, which still takes its next file', async () => {
      const importFile = worker.importFile.bind(worker);
      const spy = jest
        .spyOn(worker, 'importFile')
        .mockImplementationOnce(json => importFile(json, ['paid_at']));
      await upload(orders('2026-12-21T00:30:00+09:00'));
      spy.mockRestore();
      expect(await times()).toEqual({ type: 'TIMESTAMP', at: ['2026-12-20 15:30:00'] });
      await replace(orders('2026-12-28T00:30:00+09:00'));
      expect(await times()).toEqual({ type: 'TIMESTAMP', at: ['2026-12-27 15:30:00'] });
    });
  });
  describe.each([
    ['original headers', false],
    ['original headers of a source from before its names kept Korean', true],
  ])('%s', (_, isOld) => {
    type Rows = Record<string, unknown>[];
    // In an old source 매출 is __ and 할인 ___, by their order alone.
    const week = (매출: number, 할인: number) => [{ 매출, 할인, 점: 'a' }];
    const swappedWeek = (매출: number, 할인: number) => [{ 할인, 점: 'a', 매출 }];
    const csv = (rows: Rows) => ({
      originalname: 'sales.csv',
      buffer: Buffer.from(
        [Object.keys(rows[0]), ...rows.map(row => Object.values(row))].join('\n') + '\n',
      ),
    });
    const json = (rows: Rows) => ({
      originalname: 'sales.json',
      buffer: Buffer.from(JSON.stringify(rows)),
    });
    const parquet = async (rows: Rows) => {
      const [from, to] = ['rows.json', 'rows.parquet'].map(name => path.join(root, name));
      fs.writeFileSync(from, JSON.stringify(rows));
      const connection = await (await DuckDBInstance.create(':memory:')).connect();
      await connection.run(`COPY (FROM read_json_auto('${from}')) TO '${to}' (FORMAT parquet)`);
      connection.closeSync();
      return { originalname: 'sales.parquet', buffer: fs.readFileSync(to) };
    };
    const upload = async (next: AnalysisUpload) => {
      id = (await service.uploadFile(next, 7, 0)).data.id;
      if (isOld)
        await change(async (run, columns) => {
          const names = new Set<string>();
          for (const [header, column] of columns) {
            let name = header.trim().replace(/[^A-Za-z0-9_]/g, '_');
            while (names.has(name)) name += '_';
            names.add(name);
            if (name === column) continue;
            await run(`ALTER TABLE uploaded_data RENAME "${column}" TO "${name}"`);
            await run(`COMMENT ON COLUMN uploaded_data."${name}" IS '${header.trim()}'`);
          }
        });
      saved = (await query('DESCRIBE uploaded_data'))
        .filter(column => column.column_type === 'BIGINT' && column.column_name !== 'id')
        .map(column => column.column_name);
    };
    const change = async (
      work: (run: (sql: string) => Promise<unknown>, columns: string[][]) => Promise<void>,
    ) => {
      const { filename } = (await config()).connection;
      const instance = await DuckDBInstance.create(filename);
      const connection = await instance.connect();
      const reader = await connection.runAndReadAll(
        "SELECT comment FROM duckdb_tables() WHERE table_name = 'uploaded_data'",
      );
      const headers: string[] = JSON.parse(String(reader.getRowObjects()[0].comment));
      const described = await connection.runAndReadAll('DESCRIBE uploaded_data');
      const names = described.getRowObjects().map(row => String(row.column_name));
      await work(
        sql => connection.run(sql),
        headers.map((header, index) => [header, names[index]]),
      );
      connection.closeSync();
      instance.closeSync();
    };
    const versions = async () => (await service.fileVersions(id, 7)).data as any;
    const replace = async (next: AnalysisUpload, correction?: any) =>
      service.replaceFile(id, next, (await versions()).revision, 7, 0, correction);
    const query = async (sql: string) =>
      (await worker.query((await config()).connection.filename, sql)).datas;
    // What saved metrics on 매출 and 할인 show: they keep the names of the first upload.
    let saved: string[];
    const totals = async () =>
      Object.values(
        (
          await query(
            `SELECT ${saved.map(name => `SUM("${name}") AS "${name}"`)} FROM uploaded_data`,
          )
        )[0],
      );
    it('names the columns', async () => {
      await upload(csv(week(100, 1)));
      expect(saved).toEqual(isOld ? ['__', '___'] : ['매출', '할인']);
      await replace(csv(swappedWeek(200, 2)));
      expect((await query('DESCRIBE uploaded_data')).map(column => column.column_name)).toEqual(
        isOld ? ['__', '___', '_'] : ['매출', '할인', '점'],
      );
    });
    /** A file from before the import stored the headers. */
    const withoutComments = () =>
      change(async (run, columns) => {
        for (const [, column] of columns)
          await run(`COMMENT ON COLUMN uploaded_data."${column}" IS NULL`);
        await run('COMMENT ON TABLE uploaded_data IS NULL');
      });

    it.each([
      ['CSV', csv],
      ['JSON', json],
      ['Parquet', parquet],
    ])('%s: keep each column under its name when the order changes', async (_, make) => {
      await upload(await make(week(100, 1)));
      expect(await totals()).toEqual([100, 1]);
      const first = (await versions()).currentVersionId;
      await replace(await make(swappedWeek(200, 2)));
      expect(await totals()).toEqual([200, 2]);
      await replace(await make(week(300, 3)));
      expect(await totals()).toEqual([300, 3]);
      await replace(await make(swappedWeek(400, 4)));
      expect(await totals()).toEqual([400, 4]);
      const { revision } = await versions();
      await service.restoreFile(id, { expectedRevision: revision, versionId: first }, 7, 0);
      expect(await totals()).toEqual([100, 1]);
      await replace(await make(swappedWeek(500, 5)));
      expect(await totals()).toEqual([500, 5]);
      expect(await versions()).not.toHaveProperty('headersUnknown');
    });

    it.each([
      ['JSON', json],
      ['Parquet', parquet],
    ])('%s: a blank at either end is no change', async (_, make) => {
      await upload(await make([{ '매출 ': 100, 할인: 1, 점: 'a' }]));
      await replace(await make([{ 할인: 2, ' 점': 'a', 매출: 200 }]));
      expect(await totals()).toEqual([200, 2]);
      await replace(await make([{ '할인 ': 3, 점: 'a', '매출 ': 300 }]));
      expect(await totals()).toEqual([300, 3]);
    });

    it('composed in another way are no change', async () => {
      await upload(csv(week(100, 1)));
      const decomposed = Object.fromEntries(
        Object.entries(week(200, 2)[0]).map(([header, value]) => [header.normalize('NFD'), value]),
      );
      await replace(csv([decomposed]));
      expect(await totals()).toEqual([200, 2]);
    });

    it('that only a blank tells apart stay two columns', async () => {
      await upload(json([{ 매출: 100, '매출 ': 1, 점: 'a' }]));
      await replace(json([{ '매출 ': 2, 점: 'a', 매출: 200 }]));
      expect(await totals()).toEqual([200, 2]);
      await expect(replace(json([{ ' 매출': 3, 점: 'a', 매출: 300 }]))).rejects.toMatchObject({
        response: { code: 'FILE_SCHEMA_CHANGED' },
      });
    });

    it('refuse another header in the same place, and name both as people wrote them', async () => {
      await upload(csv(week(100, 1)));
      const error = await replace(csv([{ 이익: 100, 할인: 1, 점: 'a' }])).catch(e => e);
      expect(error.getResponse()).toMatchObject({
        code: 'FILE_SCHEMA_CHANGED',
        changes: {
          removed: [{ name: saved[0], ...(isOld && { header: '매출' }), type: 'BIGINT' }],
          added: [{ name: '이익', type: 'BIGINT' }],
          typeChanged: [],
        },
      });
      expect(await totals()).toEqual([100, 1]);
    });

    it('name a column that changed its type', async () => {
      await upload(csv(week(100, 1)));
      const error = await replace(csv([{ 할인: 1, 매출: '백', 점: 'a' }])).catch(e => e);
      expect(error.getResponse().changes).toMatchObject({
        removed: [],
        added: [],
        typeChanged: [
          { name: saved[0], ...(isOld && { header: '매출' }), from: 'BIGINT', to: 'VARCHAR' },
        ],
      });
    });

    it('match a correction by header', async () => {
      const day = (매출: number, 할인: number, at: string) => ({ id: 1, 매출, 할인, at });
      await upload(csv([day(100, 1, '2026-01-01')]));
      const { 매출, 할인, ...rest } = day(200, 2, '2026-01-02');
      const correction = { keyColumn: 'id', updatedAtColumn: 'at' };
      await replace(csv([{ 할인, 매출, ...rest }]), correction);
      expect(await totals()).toEqual([200, 2]);
      await replace(csv([day(300, 3, '2026-01-03')]), correction);
      expect(await totals()).toEqual([300, 3]);
    });

    it('are read from the kept upload of a source that was made before they were stored', async () => {
      await upload(csv(week(100, 1)));
      await withoutComments();
      expect(await versions()).not.toHaveProperty('headersUnknown');
      await replace(csv(swappedWeek(200, 2)));
      expect(await totals()).toEqual([200, 2]);
    });

    it('are read from the data when the upload is gone', async () => {
      await upload(csv(week(100, 1)));
      fs.rmSync(path.join(path.dirname((await config()).connection.filename), 'source.csv'));
      expect(await versions()).not.toHaveProperty('headersUnknown');
      await replace(csv(swappedWeek(200, 2)));
      expect(await totals()).toEqual([200, 2]);
    });

    it('still take the weekly file when nothing can tell them, and say so until then', async () => {
      await upload(csv(week(100, 1)));
      await withoutComments();
      fs.rmSync(path.join(path.dirname((await config()).connection.filename), 'source.csv'));
      expect(await versions()).toHaveProperty('headersUnknown', true);
      const replaced = await replace(csv(week(200, 2)));
      expect(replaced.data).not.toHaveProperty('headersUnknown');
      expect(await totals()).toEqual([200, 2]);
    });
  });
  it('same raw file is a no-op even when renamed', async () => {
    const before = (await service.fileVersions(id, 7)).data;
    const importSpy = jest.spyOn(worker, 'importFile');
    const res = await service.replaceFile(id, file(10, 'renamed.csv'), before.revision, 7, 0);
    expect(importSpy).not.toHaveBeenCalled();
    importSpy.mockRestore();
    expect(res).toMatchObject({ unchanged: true, data: before });
    expect(directories()).toHaveLength(1);
  });
  it.each([
    'day,channel,other\n2026-01-01,online,30\n',
    'day,channel,amount\n2026-01-01,online,hello\n',
    'day,channel,amount,extra\n2026-01-01,online,30,1\n',
  ])('rejects changed names/types/extra columns while preserving last good version', async csv => {
    const before = (await service.fileVersions(id, 7)).data;
    await expect(
      service.replaceFile(
        id,
        { originalname: 'changed.csv', buffer: Buffer.from(csv) },
        before.revision,
        7,
        0,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect((await service.fileVersions(id, 7)).data).toEqual(before);
    expect(await sum()).toBe(10);
    expect(directories()).toHaveLength(1);
  });
  const schemaError = async (csv: string, originalname = 'changed.csv') => {
    const before = (await service.fileVersions(id, 7)).data;
    const error: any = await service
      .replaceFile(id, { originalname, buffer: Buffer.from(csv) }, before.revision, 7)
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    return { before, error };
  };
  it('returns a structured FILE_SCHEMA_CHANGED payload for a removed and added column', async () => {
    const { before, error } = await schemaError('day,channel,other\n2026-01-01,online,30\n');
    expect(error).toBeInstanceOf(BadRequestException);
    const payload: any = error.getResponse();
    expect(payload.code).toBe('FILE_SCHEMA_CHANGED');
    expect(payload.message).toBe(
      '컬럼 이름 또는 타입이 기존 파일과 다릅니다. 기존 데이터는 유지됩니다. 같은 형식으로 수정하거나 새 데이터 소스로 연결해 주세요.',
    );
    expect(Object.keys(payload).sort()).toEqual(['changes', 'code', 'message']);
    expect(Object.keys(payload.changes).sort()).toEqual([
      'added',
      'removed',
      'truncated',
      'typeChanged',
    ]);
    expect(payload.changes.removed.map((c: any) => c.name)).toEqual(['amount']);
    expect(payload.changes.added.map((c: any) => c.name)).toEqual(['other']);
    expect(payload.changes.typeChanged).toEqual([]);
    expect(payload.changes.truncated).toBe(false);
    for (const entry of [...payload.changes.removed, ...payload.changes.added]) {
      expect(Object.keys(entry).sort()).toEqual(['name', 'type']);
      expect(typeof entry.type).toBe('string');
    }
    const json = JSON.stringify(payload);
    expect(json).not.toContain(root);
    expect(json).not.toContain('.duckdb');
    expect(json).not.toContain('SELECT');
    expect((await service.fileVersions(id, 7)).data).toEqual(before);
    expect(await sum()).toBe(10);
    expect(directories()).toHaveLength(1);
  });
  it('reports a type change as from/to and keeps the active version', async () => {
    const { before, error } = await schemaError('day,channel,amount\n2026-01-01,online,hello\n');
    expect(error).toBeInstanceOf(BadRequestException);
    const payload: any = error.getResponse();
    expect(payload.code).toBe('FILE_SCHEMA_CHANGED');
    expect(payload.changes.typeChanged.map((c: any) => c.name)).toEqual(['amount']);
    expect(Object.keys(payload.changes.typeChanged[0]).sort()).toEqual(['from', 'name', 'to']);
    expect(payload.changes.removed).toEqual([]);
    expect(payload.changes.added).toEqual([]);
    expect(payload.changes.truncated).toBe(false);
    expect(JSON.stringify(payload)).not.toContain(root);
    expect((await service.fileVersions(id, 7)).data).toEqual(before);
    expect(await sum()).toBe(10);
    expect(directories()).toHaveLength(1);
  });
  it('reports an extra column as added without touching the last good version', async () => {
    const { before, error } = await schemaError(
      'day,channel,amount,extra\n2026-01-01,online,30,1\n',
    );
    const payload: any = error.getResponse();
    expect(payload.code).toBe('FILE_SCHEMA_CHANGED');
    expect(payload.changes.added.map((c: any) => c.name)).toEqual(['extra']);
    expect(payload.changes.removed).toEqual([]);
    expect(payload.changes.typeChanged).toEqual([]);
    expect((await service.fileVersions(id, 7)).data).toEqual(before);
    expect(await sum()).toBe(10);
    expect(directories()).toHaveLength(1);
  });
  it('rejects malformed input without any pointer or directory change', async () => {
    const before = (await service.fileVersions(id, 7)).data;
    await expect(
      service.replaceFile(
        id,
        { originalname: 'bad.json', buffer: Buffer.from('{broken') },
        before.revision,
        7,
        0,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect((await service.fileVersions(id, 7)).data).toEqual(before);
    expect(directories()).toHaveLength(1);
  });
  it('cleans incoming stale requests and rejects restore path injection', async () => {
    const before = (await service.fileVersions(id, 7)).data;
    await service.replaceFile(id, file(30), before.revision, 7, 0);
    const incoming = path.join(root, 'incoming.csv');
    fs.writeFileSync(incoming, file(90).buffer);
    await expect(
      service.replaceFile(id, { originalname: 'new.csv', path: incoming }, before.revision, 7, 0),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(fs.existsSync(incoming)).toBe(false);
    const now = (await service.fileVersions(id, 7)).data;
    await expect(
      service.restoreFile(
        id,
        { expectedRevision: now.revision, versionId: '../data.duckdb' },
        7,
        0,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await sum()).toBe(30);
  });
  it('CAS allows exactly one concurrent replacement, removing only the losing candidate', async () => {
    const before = (await service.fileVersions(id, 7)).data;
    const results = await Promise.allSettled([
      service.replaceFile(id, file(30), before.revision, 7, 0),
      service.replaceFile(id, file(90), before.revision, 7, 0),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find(r => r.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(ConflictException);
    expect(directories()).toHaveLength(2);
    expect([30, 90]).toContain(await sum());
  });
  it('CAS allows exactly one concurrent restoration and preserves both retained files', async () => {
    const original = (await service.fileVersions(id, 7)).data;
    const replaced = (await service.replaceFile(id, file(40), original.revision, 7, 0)).data;
    const retained = [...(await config()).fileVersions].map(version => version.filename);
    const body = { expectedRevision: replaced.revision, versionId: original.currentVersionId };
    const results = await Promise.allSettled([
      service.restoreFile(id, body, 7, 0),
      service.restoreFile(id, body, 7, 0),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ConflictException);
    expect((await service.fileVersions(id, 7)).data.currentVersionId).toBe(
      original.currentVersionId,
    );
    expect(await sum()).toBe(10);
    for (const filename of retained) expect(fs.existsSync(filename)).toBe(true);
  });
  it('caps retained versions at five but still permits same-file no-op and restore', async () => {
    for (const n of [20, 30, 40, 50])
      await service.replaceFile(
        id,
        file(n),
        (
          await service.fileVersions(id, 7)
        ).data.revision,
        7,
        0,
      );
    const before = (await service.fileVersions(id, 7)).data;
    expect(before.versions).toHaveLength(5);
    await expect(service.replaceFile(id, file(60), before.revision, 7, 0)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(await service.replaceFile(id, file(50), before.revision, 7, 0)).toMatchObject({
      unchanged: true,
    });
    await service.restoreFile(
      id,
      { expectedRevision: before.revision, versionId: before.versions[0].id },
      7,
      0,
    );
    expect(await sum()).toBe(10);
    expect(directories()).toHaveLength(5);
  });
  it('takes an empty confirmation as none, below the limit', async () => {
    const { revision } = (await service.fileVersions(id, 7)).data;
    const { data } = await service.replaceFile(
      id,
      file(20),
      revision,
      7,
      0,
      undefined,
      undefined,
      '',
    );
    expect(data.versions).toHaveLength(2);
  });
  it('deletes the oldest version only when the person confirms the one they saw', async () => {
    for (const n of [20, 30, 40, 50])
      await service.replaceFile(
        id,
        file(n),
        (
          await service.fileVersions(id, 7)
        ).data.revision,
        7,
        0,
      );
    const before = (await service.fileVersions(id, 7)).data;
    const oldest = before.versions[0];
    expect(before.dropVersionId).toBe(oldest.id);
    await expect(
      service.replaceFile(
        id,
        file(60),
        before.revision,
        7,
        0,
        undefined,
        undefined,
        before.versions[1].id,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(directories()).toHaveLength(5);
    const after = (
      await service.replaceFile(
        id,
        file(60),
        before.revision,
        7,
        0,
        undefined,
        undefined,
        oldest.id,
      )
    ).data;
    expect(after.versions.map(v => v.id)).not.toContain(oldest.id);
    expect(after.versions).toHaveLength(5);
    expect(await sum()).toBe(60);
    expect(directories()).toHaveLength(5);
    expect(directories()).not.toContain(oldest.id);
  });
  it('never deletes the current version when choosing what a replacement drops', async () => {
    for (const n of [20, 30, 40, 50])
      await service.replaceFile(
        id,
        file(n),
        (
          await service.fileVersions(id, 7)
        ).data.revision,
        7,
        0,
      );
    const oldest = (await service.fileVersions(id, 7)).data.versions[0];
    const restored = (
      await service.restoreFile(
        id,
        {
          expectedRevision: (await service.fileVersions(id, 7)).data.revision,
          versionId: oldest.id,
        },
        7,
        0,
      )
    ).data;
    expect(restored.currentVersionId).toBe(oldest.id);
    expect(restored.dropVersionId).toBe(restored.versions[1].id);
    const after = (
      await service.replaceFile(
        id,
        file(60),
        restored.revision,
        7,
        0,
        undefined,
        undefined,
        restored.dropVersionId,
      )
    ).data;
    expect(after.versions.map(v => v.id)).toContain(oldest.id);
    expect(after.versions.map(v => v.id)).not.toContain(restored.versions[1].id);
    expect(directories()).toHaveLength(5);
  });
  describe('when the files of a dropped version could not be removed', () => {
    let oldest: string;
    let removal: jest.SpyInstance;
    const replace = async (amount: number) => {
      const { revision, dropVersionId } = (await service.fileVersions(id, 7)).data;
      return service.replaceFile(
        id,
        file(amount),
        revision,
        7,
        0,
        undefined,
        undefined,
        dropVersionId,
      );
    };
    beforeEach(async () => {
      for (const n of [20, 30, 40, 50]) await replace(n);
      oldest = (await service.fileVersions(id, 7)).data.versions[0].id;
      removal = jest
        .spyOn(worker, 'removeOwnedImport')
        .mockRejectedValue(new Error('server stopped'));
      await replace(60);
      expect(directories()).toContain(oldest);
    });
    afterEach(() => removal.mockRestore());

    it('removes them at the next replacement and leaves one in progress alone', async () => {
      const inProgress = await worker.importFile(file(99));
      removal.mockRestore();
      await replace(70);
      expect(directories()).not.toContain(oldest);
      expect(directories().sort()).toEqual(
        [
          ...(await service.fileVersions(id, 7)).data.versions.map(v => v.id),
          path.basename(path.dirname(inProgress.filename)),
        ].sort(),
      );
      await worker.discardImport(inProgress.filename);
    });
    it('keeps them for a later replacement while removal keeps failing', async () => {
      await replace(70);
      removal.mockRestore();
      await replace(80);
      expect(directories()).toHaveLength(5);
    });
    it('frees their space before the next replacement is checked against the storage limit', async () => {
      removal.mockRestore();
      const limit = jest.spyOn(service, 'assertUploadWithinLimits').mockImplementation(async () => {
        expect(directories()).not.toContain(oldest);
      });
      try {
        await replace(70);
        expect(limit).toHaveBeenCalled();
      } finally {
        limit.mockRestore();
      }
    });
    it('does not show their paths in the source list', async () => {
      expect(JSON.stringify(await service.findAll())).not.toContain(oldest);
    });
  });
  it('denies foreign ownership before import and removes this incoming upload', async () => {
    const incoming = path.join(root, 'foreign.csv');
    fs.writeFileSync(incoming, file(90).buffer);
    await expect(service.fileVersions(id, 8)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.replaceFile(id, { originalname: 'new.csv', path: incoming }, 'a'.repeat(64), 8, 0),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.restoreFile(id, {}, 8, 0)).rejects.toBeInstanceOf(ForbiddenException);
    expect(fs.existsSync(incoming)).toBe(false);
    expect(directories()).toHaveLength(1);
  });
  it('keeps active version intact if metadata commit fails', async () => {
    const before = (await service.fileVersions(id, 7)).data;
    const spy = jest
      .spyOn(Repository.prototype, 'update')
      .mockRejectedValueOnce(new Error('metadata unavailable'));
    await expect(service.replaceFile(id, file(30), before.revision, 7, 0)).rejects.toThrow(
      'metadata unavailable',
    );
    spy.mockRestore();
    expect((await service.fileVersions(id, 7)).data).toEqual(before);
    expect(directories()).toHaveLength(1);
  });
  it('reads a legacy file without rewriting metadata and adopts it on first replacement', async () => {
    const cfg = await config();
    delete cfg.fileVersions;
    await db.getRepository(Database).update({ id }, { connectionConfig: JSON.stringify(cfg) });
    const raw = (await row()).connectionConfig;
    const before = (await service.fileVersions(id, 7)).data;
    expect((await row()).connectionConfig).toBe(raw);
    expect(before.versions[0].rows).toBe(1);
    const after = (await service.replaceFile(id, file(30), before.revision, 7, 0)).data;
    expect(after.versions).toHaveLength(2);
    expect(after.versions[0].id).toBe(before.versions[0].id);
  });
  it('discards an unregistered candidate when its schema query is rejected as saturated', async () => {
    const before = (await service.fileVersions(id, 7)).data;
    const original = worker.fileColumns.bind(worker);
    let describes = 0;
    const columnsSpy = jest.spyOn(worker, 'fileColumns').mockImplementation(filename => {
      if (++describes === 2)
        return Promise.reject(new ServiceUnavailableException('analysis worker busy; retry later'));
      return original(filename);
    });
    const currentFilename = (await config()).connection.filename;
    const removeSpy = jest.spyOn(worker, 'removeImport');
    await expect(service.replaceFile(id, file(30), before.revision, 7, 0)).rejects.toThrow(
      'analysis worker busy; retry later',
    );
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy.mock.calls[0][0]).not.toBe(currentFilename);
    expect(fs.existsSync(removeSpy.mock.calls[0][0])).toBe(false);
    columnsSpy.mockRestore();
    removeSpy.mockRestore();
    expect((await service.fileVersions(id, 7)).data).toEqual(before);
    expect(directories()).toHaveLength(1);
    expect(await sum()).toBe(10);
  });
  it('omits retained private paths and hashes from the general source list', async () => {
    const oldFilename = (await config()).connection.filename;
    await service.replaceFile(
      id,
      file(30),
      (
        await service.fileVersions(id, 7)
      ).data.revision,
      7,
      0,
    );
    const stored = await config();
    const list = await service.findAll();
    const json = JSON.stringify(list);
    expect(list.data[0].connectionConfig['fileVersions']).toBeUndefined();
    expect(json).not.toContain(oldFilename);
    for (const version of stored.fileVersions) expect(json).not.toContain(version.sha256);
    expect(stored.fileVersions).toHaveLength(2);
  });
  it('refuses replacement after Source deletion during schema SQL and removes only the unregistered candidate', async () => {
    const original = worker.fileColumns.bind(worker);
    let describes = 0;
    const retained = directories();
    const before = (await service.fileVersions(id, 7)).data;
    const spy = jest.spyOn(worker, 'fileColumns').mockImplementation(async filename => {
      expect(db.createQueryRunner().isTransactionActive).toBe(false);
      const result = await original(filename);
      if (++describes === 2) await db.manager.delete(Database, id);
      return result;
    });
    try {
      await expect(service.replaceFile(id, file(30), before.revision, 7, 0)).rejects.toMatchObject({
        status: 403,
      });
      expect(await row()).toBeNull();
      expect(directories()).toEqual(retained);
    } finally {
      spy.mockRestore();
    }
  });
  it('refuses restore after Source deletion during schema SQL without changing retained files', async () => {
    await service.replaceFile(
      id,
      file(30),
      (
        await service.fileVersions(id, 7)
      ).data.revision,
      7,
      0,
    );
    const before = (await service.fileVersions(id, 7)).data;
    const retained = directories();
    const original = worker.fileColumns.bind(worker);
    const spy = jest.spyOn(worker, 'fileColumns').mockImplementation(async filename => {
      expect(db.createQueryRunner().isTransactionActive).toBe(false);
      const result = await original(filename);
      await db.manager.delete(Database, id);
      return result;
    });
    try {
      await expect(
        service.restoreFile(
          id,
          {
            expectedRevision: before.revision,
            versionId: before.versions.find(v => !v.current).id,
          },
          7,
          0,
        ),
      ).rejects.toMatchObject({ status: 403 });
      expect(await row()).toBeNull();
      expect(directories()).toEqual(retained);
    } finally {
      spy.mockRestore();
    }
  });
  it('requires explicit impact confirmation and never cascades through the retired DatabaseService.remove', async () => {
    await service.replaceFile(
      id,
      file(30),
      (
        await service.fileVersions(id, 7)
      ).data.revision,
      7,
      0,
    );
    const before = await row();
    const retained = directories();
    const deletion = new SourceDeletionService(db, worker, { removeKnex: jest.fn() } as any);
    await expect(deletion.remove(id, 7, {})).rejects.toMatchObject({ status: 400 });
    expect((service as any).remove).toBeUndefined();
    expect(await row()).toEqual(before);
    expect(directories()).toEqual(retained);
    expect((await config()).fileVersions).toHaveLength(2);
  });
  it('keeps an activated file when metadata commit succeeds but its result is lost', async () => {
    const before = (await service.fileVersions(id, 7)).data;
    const transaction = db.manager.transaction.bind(db.manager);
    const spy = jest.spyOn(db.manager, 'transaction').mockImplementationOnce(async (run: any) => {
      await transaction(run);
      throw new Error('metadata result lost after commit');
    });
    await expect(service.replaceFile(id, file(42), before.revision, 7, 0)).rejects.toThrow(
      'result lost',
    );
    spy.mockRestore();
    expect(await sum()).toBe(42);
    const after = (await service.fileVersions(id, 7)).data;
    expect(after.versions).toHaveLength(2);
    expect(after.currentVersionId).not.toBe(before.currentVersionId);
    expect(fs.existsSync((await config()).connection.filename)).toBe(true);
  });
});
