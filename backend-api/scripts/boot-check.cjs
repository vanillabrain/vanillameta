// Starts the built app against a real PostgreSQL and waits for it to answer. A provider that a module
// forgot to list fails here and nowhere else: the build and the unit tests do not resolve the whole app.
// Run after `npm run build`, with DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD and DB_NAME of a server where it
// may create a database: npm run check:boot. The app gets a new database of its own, dropped at the end, so
// DB_NAME is only connected to and never changed.
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const { Client } = require('pg');

const LIMIT_MS = 120_000;
const missing = ['DB_HOST', 'DB_PORT', 'DB_USERNAME', 'DB_NAME'].filter(name => !process.env[name]);
if (missing.length) {
  console.error(
    `boot-check needs ${missing.join(', ')} of a server where it may create a database`,
  );
  process.exit(2);
}

const scratch = `boot_check_${process.pid}_${Date.now()}`;
const onServer = async sql => {
  const client = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
};

/** A port nobody uses, so an answer can only come from the app started here. */
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = net.createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(String(port)));
    });
  });

const health = port =>
  fetch(`http://127.0.0.1:${port}/v1/health`, { signal: AbortSignal.timeout(5000) })
    .then(response => response.status)
    .catch(() => 0);

async function check() {
  const port = await freePort();
  const app = spawn(process.execPath, [path.join(__dirname, '../dist/src/main.js')], {
    cwd: path.join(__dirname, '..'),
    env: {
      ACCESS_SECRET: 'boot-check',
      REFRESH_SECRET: 'boot-check',
      JWT_ACCESS_SECRET: 'boot-check',
      URL_ACCESS_SECRET: 'boot-check',
      CONFIG_SECRET_KEY: 'boot-check',
      CLOUDWATCH_METRICS_ENABLED: 'false',
      ...process.env,
      NODE_ENV: 'dev',
      METADATA_DB_TYPE: 'postgres',
      DB_NAME: scratch,
      HOST: '127.0.0.1',
      PORT: port,
    },
  });
  let log = '';
  let exited = null;
  for (const stream of [app.stdout, app.stderr]) stream.on('data', chunk => (log += chunk));
  const gone = new Promise(resolve =>
    app.on('exit', code => {
      exited = code ?? 'a signal';
      resolve();
    }),
  );
  const started = Date.now();
  let status = 0;
  while (exited === null && status !== 200 && Date.now() - started < LIMIT_MS) {
    await new Promise(resolve => setTimeout(resolve, 500));
    status = await health(port);
  }
  const ok = status === 200 && exited === null;
  if (ok) console.log(`boot-check: healthy after ${Math.round((Date.now() - started) / 1000)} s`);
  else {
    console.error(log.split('\n').slice(-40).join('\n'));
    console.error(
      exited === null
        ? `The app did not answer 200 on /v1/health within ${LIMIT_MS / 1000} s (last: ${status}).`
        : `The app exited (${exited}). "Nest can't resolve dependencies of X" means the named module must list or import the provider in brackets.`,
    );
  }
  app.kill('SIGKILL');
  await gone;
  return ok;
}

(async () => {
  await onServer(`CREATE DATABASE ${scratch}`);
  try {
    process.exitCode = (await check()) ? 0 : 1;
  } finally {
    await onServer(`DROP DATABASE ${scratch} WITH (FORCE)`);
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
