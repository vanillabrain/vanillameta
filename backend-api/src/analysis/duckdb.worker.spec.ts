import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Worker } from 'worker_threads';

// Finite, but runs for seconds unless something stops it.
const SLOW = 'SELECT sum(a.range * b.range) AS n FROM range(60000) a CROSS JOIN range(60000) b';

describe('DuckDB worker cancellation', () => {
  let directory: string;
  let worker: Worker;

  beforeAll(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'analysis-cancel-'));
    // Holds the statement back until the worker has handled the cancel, so the cancel always
    // arrives while the connection exists but the engine is not executing yet.
    fs.writeFileSync(
      path.join(directory, 'hold.cjs'),
      `const { parentPort } = require('worker_threads');
const { DuckDBConnection } = require(${JSON.stringify(require.resolve('@duckdb/node-api'))});
const original = DuckDBConnection.prototype.streamAndReadUntil;
DuckDBConnection.prototype.streamAndReadUntil = async function (...args) {
  const cancelled = new Promise(resolve =>
    parentPort.on('message', message => message.kind === 'cancel' && resolve()),
  );
  parentPort.postMessage({ holding: true });
  await cancelled;
  return original.apply(this, args);
};`,
    );
    worker = new Worker(path.join(__dirname, 'duckdb.worker.ts'), {
      execArgv: [
        '-r',
        path.join(__dirname, '../../scripts/typescript-api-compat.cjs'),
        '-r',
        require.resolve('ts-node/register/transpile-only'),
        '-r',
        path.join(directory, 'hold.cjs'),
      ],
    });
  });

  afterAll(async () => {
    await worker.terminate();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const task = (id: string, fields: Record<string, unknown>) => ({
    id,
    filename: path.join(directory, 'data.duckdb'),
    maxResultBytes: 1024,
    memoryLimit: '512MB',
    tempLimit: '1GB',
    threads: 2,
    tempDirectory: path.join(directory, 'spill'),
    ...fields,
  });

  it('stops a query whose cancel arrives before the engine starts executing it', async () => {
    const replies: any[] = [];
    let held = false;
    let answered: () => void;
    let failed: (error: Error) => void;
    worker.on('error', error => failed(error));
    worker.on('exit', code => failed(new Error(`worker exited with ${code}`)));
    worker.on('message', message => {
      if (message.holding) {
        held = true;
        return worker.postMessage({ kind: 'cancel' });
      }
      replies.push(message);
      answered();
    });
    const send = async (message: unknown) => {
      const next = new Promise<void>((resolve, reject) => {
        answered = resolve;
        failed = reject;
      });
      worker.postMessage(message);
      await next;
    };
    const csv = path.join(directory, 'values.csv');
    fs.writeFileSync(csv, 'n\n1\n');
    await send(task('import', { kind: 'import', sourcePath: csv, extension: '.csv' }));

    await send(task('slow', { kind: 'query', sql: SLOW, bindings: [], maxRows: 10 }));

    // Without the hold this test would prove nothing about the early cancel.
    expect(held).toBe(true);
    expect(replies).toEqual([
      { id: 'import', result: { rows: 1 } },
      { id: 'slow', error: expect.stringMatching(/interrupt/i) },
    ]);
  }, 60000);
});
