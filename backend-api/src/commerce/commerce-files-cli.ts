import { promises as fs } from 'fs';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { inspectDeletionImport, removeDeletionImport } from '../analysis/source-file-deletion';
import { SourceDeleteReceipt } from '../database/entities/source-delete-receipt.entity';
import { Database } from '../database/entities/database.entity';
import { decryptConnectionConfig, parseConnectionConfig } from '../utils/crypto.util';
import { CommerceSource } from './entities/commerce-source.entity';

const USAGE = `usage:
  commerce-files-cli                list the sales import folders that nothing uses
  commerce-files-cli --delete N     delete them; N is the number the list ended with`;
const FOLDER = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** An import publishes its folder in the database only when it ends, so a younger one may still be in use. */
const MINIMUM_AGE_MS = 24 * 60 * 60 * 1000;

type Folder = { name: string; bytes: number; modifiedAt: string };

/** Every folder a record names, whichever kind of record it is. Compared by name, as a mount path may differ. */
async function foldersInUse(db: DataSource): Promise<Set<string>> {
  const texts: string[] = [];
  for (const { publishedFilename } of await db.getRepository(CommerceSource).find())
    if (publishedFilename) texts.push(publishedFilename);
  // One that cannot be read may name any folder, so it stops the command.
  for (const source of await db.getRepository(Database).find())
    if (String(source.engine).toLowerCase() === 'duckdb')
      texts.push(JSON.stringify(parseConnectionConfig(source.connectionConfig)));
  for (const receipt of await db.getRepository(SourceDeleteReceipt).find())
    if (receipt.cleanupStatus !== 'complete') texts.push(decryptConnectionConfig(receipt.filePlan));
  return new Set(texts.flatMap(text => text.match(FOLDER) ?? []));
}

/** The sales folders on disk. Folders of other imports, and any this cannot read, are left out. */
async function salesFolders(root: string): Promise<Folder[]> {
  const found: Folder[] = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.replace(FOLDER, '') !== '') continue;
    const directory = path.join(root, entry.name);
    const manifest = await fs
      .readFile(path.join(directory, 'import.json'), 'utf8')
      .then(JSON.parse)
      .catch(() => null);
    // One with a databaseId belongs to a source, which has its own cleanup.
    if (manifest?.kind !== 'commerce' || manifest.databaseId !== undefined) continue;
    const { mtimeMs } = await fs.stat(path.join(directory, 'import.json'));
    if (Date.now() - mtimeMs < MINIMUM_AGE_MS) continue;
    let bytes = 0;
    for (const name of await fs.readdir(directory))
      bytes += (await fs.lstat(path.join(directory, name))).size;
    found.push({ name: entry.name, bytes, modifiedAt: new Date(mtimeMs).toISOString() });
  }
  return found;
}

/**
 * Removes customer files that re-imports before December 2026 left behind. Replacing a project's data
 * kept the previous folder, and nothing recorded it.
 */
export async function runCommerceFilesCommand(
  db: DataSource,
  root: string,
  argv: string[],
  write: (value: unknown) => void,
): Promise<void> {
  const expected = argv.length ? Number(argv[1]) : undefined;
  if (argv.length && (argv.length !== 2 || argv[0] !== '--delete' || !/^[1-9]\d*$/.test(argv[1])))
    throw new Error(USAGE);

  // The disk first: a folder published in between is then found in the database.
  const onDisk = await salesFolders(root);
  const inUse = await foldersInUse(db);
  const unused = onDisk.filter(folder => !inUse.has(folder.name));
  if (expected === undefined) {
    for (const folder of unused) write(folder);
    write({
      unused: unused.length,
      bytes: unused.reduce((sum, { bytes }) => sum + bytes, 0),
      inUse: onDisk.length - unused.length,
    });
    return;
  }
  if (expected !== unused.length)
    throw new Error(`found ${unused.length} unused folders, not ${expected}; list them again`);
  let deleted = 0;
  for (const { name } of unused) {
    const filename = path.join(root, name, 'data.duckdb');
    try {
      const proof = await inspectDeletionImport(root, filename, undefined, {
        allowUnregistered: true,
      });
      await removeDeletionImport(root, filename, undefined, proof);
      deleted += 1;
    } catch (error) {
      write({ name, error: error instanceof Error ? error.message : String(error) });
    }
  }
  write({ deleted, failed: unused.length - deleted });
  if (deleted !== unused.length) throw new Error('some folders were not deleted');
}

async function main(): Promise<void> {
  // Imported lazily so that tests of runCommerceFilesCommand do not open a connection.
  const { default: dataSource } = await import('../data-source');
  await dataSource.initialize();
  try {
    await runCommerceFilesCommand(
      dataSource,
      path.resolve(process.env.FILE_UPLOAD_DIR || 'uploads'),
      process.argv.slice(2),
      value => console.log(JSON.stringify(value)),
    );
  } finally {
    if (dataSource.isInitialized) await dataSource.destroy().catch(() => undefined);
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
