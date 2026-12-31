import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { initSync } from '@ironcalc/wasm';
import { calculate } from './sheet-calculate';

initSync({ module: readFileSync(require.resolve('@ironcalc/wasm/wasm_bg.wasm')) });
parentPort.postMessage('ready');
parentPort.postMessage(calculate(workerData, 'UTC'));
