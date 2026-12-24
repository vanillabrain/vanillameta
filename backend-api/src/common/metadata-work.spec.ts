import { metadataTransaction, serializeMetadataWork, serializeWrites } from './metadata-work';
import { DataSource, EntitySchema } from 'typeorm';
const gate = () => {
  let resolve: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve: () => resolve() };
};
const db = () => ({ options: { type: 'sqlite' } } as DataSource);

describe('NFR005/008 metadata operation scopes', () => {
  it('composes awaited nested operations without blocking itself and recovers after failure', async () => {
    const connection = db();
    expect(
      await serializeMetadataWork(connection, () =>
        serializeMetadataWork(connection, async () => 42),
      ),
    ).toBe(42);
    await expect(
      serializeMetadataWork(connection, async () => {
        throw new Error('expected');
      }),
    ).rejects.toThrow('expected');
    expect(await serializeMetadataWork(connection, async () => 43)).toBe(43);
  });
  it('does not block an independent connection or a non-SQLite driver', async () => {
    const a = db(),
      b = db(),
      entered = gate(),
      release = gate();
    const first = serializeMetadataWork(a, async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;
    try {
      expect(await serializeMetadataWork(b, async () => true)).toBe(true);
      expect(
        await serializeMetadataWork({ options: { type: 'mysql' } } as DataSource, async () => true),
      ).toBe(true);
    } finally {
      release.resolve();
      await first;
    }
  });
  it('does not let detached work re-enter after its parent operation has ended', async () => {
    const connection = db(),
      fire = gate(),
      held = gate(),
      release = gate();
    let detached: Promise<void>,
      started = false;
    await serializeMetadataWork(connection, async () => {
      detached = (async () => {
        await fire.promise;
        await serializeMetadataWork(connection, async () => {
          started = true;
        });
      })();
    });
    const blocker = serializeMetadataWork(connection, async () => {
      held.resolve();
      await release.promise;
    });
    await held.promise;
    fire.resolve();
    await new Promise(resolve => setImmediate(resolve));
    const bypassed = started;
    release.resolve();
    await Promise.all([blocker, detached]);
    expect(bypassed).toBe(false);
    expect(started).toBe(true);
  });
});

describe('writes on the one SQLite connection', () => {
  const Note = new EntitySchema<{ id: number; text: string }>({
    name: 'note',
    columns: { id: { type: Number, primary: true }, text: { type: String } },
  });
  let connection: DataSource;
  beforeEach(async () => {
    connection = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [Note],
    }).initialize();
    serializeWrites(connection);
  });
  afterEach(() => connection.destroy());

  it.each([
    ['save()', () => connection.getRepository(Note).save({ id: 1 })],
    ['transaction()', () => connection.transaction(manager => manager.insert(Note, { id: 1 }))],
  ])('keeps what was committed while a failing %s was open', async (_name, write) => {
    const opened = gate(),
      release = gate();
    connection.subscribers.push({
      afterTransactionStart: () => {
        connection.subscribers.length = 0;
        opened.resolve();
        return release.promise;
      },
    });
    const failing = expect(write()).rejects.toThrow('NOT NULL');
    await opened.promise;
    const committed = metadataTransaction(connection, manager =>
      manager.insert(Note, { id: 2, text: 'kept' }),
    );
    // More statements than the insert needs, had it not waited.
    for (let i = 0; i < 10; i++) await connection.query('SELECT 1');
    release.resolve();
    await Promise.all([failing, committed]);
    expect(await connection.getRepository(Note).find()).toEqual([{ id: 2, text: 'kept' }]);
  });

  it.each([
    ['insert()', () => connection.getRepository(Note).insert({ id: 2, text: 'kept' })],
    ['update()', () => connection.getRepository(Note).update(1, { id: 2, text: 'kept' })],
    [
      'a query builder',
      () =>
        connection
          .createQueryBuilder()
          .insert()
          .into(Note)
          .values({ id: 2, text: 'kept' })
          .execute(),
    ],
    ['query()', () => connection.query("INSERT INTO note (id, text) VALUES (2, 'kept')")],
  ])('keeps what %s wrote while a failing transaction was open', async (_name, write) => {
    await connection.getRepository(Note).insert({ id: 1, text: 'first' });
    const opened = gate(),
      release = gate();
    const failing = metadataTransaction(connection, async () => {
      opened.resolve();
      await release.promise;
      throw new Error('refused');
    });
    await opened.promise;
    const written = write();
    for (let i = 0; i < 10; i++) await connection.query('SELECT 1');
    release.resolve();
    await expect(failing).rejects.toThrow('refused');
    await written;
    expect(await connection.getRepository(Note).findOneBy({ id: 2 })).toEqual({
      id: 2,
      text: 'kept',
    });
  });

  it('lets queued work save without waiting for itself', async () => {
    await serializeMetadataWork(connection, async () => {
      await connection.getRepository(Note).save({ id: 1, text: 'first' });
      await connection.transaction(manager => manager.save(Note, { id: 2, text: 'second' }));
    });
    expect(await connection.getRepository(Note).count()).toBe(2);
  });
});
