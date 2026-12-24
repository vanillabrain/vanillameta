import * as fs from 'fs';
import * as path from 'path';

// A provider a module forgot to list stops the app from starting: scripts/boot-check.cjs catches that in CI.
// This file covers what a running app hides: a missing JwtService answers 401 instead of failing.

const modules = (directory: string): string[] =>
  fs
    .readdirSync(directory, { withFileTypes: true })
    .flatMap(entry =>
      entry.isDirectory()
        ? modules(path.join(directory, entry.name))
        : entry.name.endsWith('.module.ts')
        ? [path.join(directory, entry.name)]
        : [],
    );

/**
 * Names inside every `key: [ ... ]` in a module file, brackets balanced (so `forFeature([A, B])` does not
 * end one). Every occurrence counts: a dynamic module can hold a nested `imports:` before its real one.
 */
export const arrayNames = (text: string, key: string): string[] => {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const names: string[] = [];
  const opening = new RegExp(`\\b${key}:\\s*\\[`, 'g');
  for (let start = opening.exec(code); start; start = opening.exec(code)) {
    let depth = 1;
    let end = start.index + start[0].length;
    for (; end < code.length && depth > 0; end += 1) {
      if (code[end] === '[') depth += 1;
      else if (code[end] === ']') depth -= 1;
    }
    names.push(
      ...(code.slice(start.index + start[0].length, end - 1).match(/\b[A-Z][A-Za-z0-9]*\b/g) ?? []),
    );
  }
  return names;
};

/** The module lists JwtService as a provider, or a module that provides it among its imports. */
export const providesJwt = (text: string): boolean =>
  [...arrayNames(text, 'imports'), ...arrayNames(text, 'providers')].some(name =>
    ['JwtService', 'JwtModule', 'AuthModule'].includes(name),
  );

describe('module wiring', () => {
  // JwtAuthGuard injects JwtService, and so do the guards that extend it. A module that mounts a controller
  // behind one of them without JwtService (or a module that exports it) answers every request 401
  // 'accessTokenExpired', which the client takes for an expired session and answers with a token refresh.
  // The usage endpoint shipped like that.
  describe('guards that need JwtService', () => {
    const JWT_GUARDS = /\b(JwtAuthGuard|LegacyOperationsGuard|StudioPublicationGuard)\b/;

    const rel = (file: string) => path.relative(__dirname, file).split(path.sep).join('/');

    const controllerFiles = (file: string): { found: string[]; unresolved: string[] } => {
      const text = fs.readFileSync(file, 'utf8');
      const listed = arrayNames(text, 'controllers');
      const found: string[] = [];
      const unresolved: string[] = [];
      for (const name of listed) {
        const from = new RegExp(
          `import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*'(\\.[^']+)'`,
        ).exec(text)?.[1];
        const resolved = from ? path.resolve(path.dirname(file), from) + '.ts' : '';
        if (resolved && fs.existsSync(resolved)) found.push(resolved);
        else unresolved.push(`${rel(file)}: ${name}`);
      }
      return { found, unresolved };
    };
    const scanned = modules(__dirname).map(file => ({ file, ...controllerFiles(file) }));
    const guarded = scanned
      .filter(m => m.found.some(c => JWT_GUARDS.test(fs.readFileSync(c, 'utf8'))))
      .map(m => m.file);

    it('resolves every controller it is asked about, so the rule cannot lose coverage quietly', () => {
      expect(scanned.flatMap(m => m.unresolved)).toEqual([]);
    });

    it('finds the modules that serve guarded controllers, including those behind a subclass of the guard', () => {
      const names = guarded.map(rel);
      expect(names).toEqual(
        expect.arrayContaining([
          'usage/usage.module.ts',
          'ai/ai.module.ts',
          'bi/bi.module.ts',
          'common/optimization/cache.module.ts',
        ]),
      );
      expect(names.length).toBeGreaterThan(15);
    });

    it('every such module provides JwtService or imports a module that does', () => {
      const lacking = guarded.filter(file => !providesJwt(fs.readFileSync(file, 'utf8')));
      expect(lacking.map(rel)).toEqual([]);
    });

    it('notices the shapes the usage module had: a comment naming JwtService, or a bare import line', () => {
      const comment =
        '@Module({\n  // JwtAuthGuard injects JwtService\n  imports: [TypeOrmModule.forFeature([A])],\n})';
      const bareImport =
        "import { JwtModule } from '@nestjs/jwt';\n@Module({ imports: [TypeOrmModule.forFeature([A, B])], providers: [S] })";
      const ok =
        '@Module({ imports: [TypeOrmModule.forFeature([A, B]), JwtModule], providers: [S] })';
      const viaProvider = '@Module({ providers: [A, JwtService] })';
      expect(providesJwt(comment)).toBe(false);
      expect(providesJwt(bareImport)).toBe(false);
      expect(providesJwt(ok)).toBe(true);
      expect(providesJwt(viaProvider)).toBe(true);
      // A dynamic module: a nested `imports:` (for the queue's config) comes before the module's own.
      const dynamic =
        '@Module({}) class R {}\nfn() { const q = [Bull.registerQueueAsync({ imports: [ConfigModule] })]; return { imports: [AuthModule, ...q] }; }';
      expect(providesJwt(dynamic)).toBe(true);
      const dynamicWithout =
        'fn() { const q = [Bull.registerQueueAsync({ imports: [ConfigModule] })]; return { imports: [...q] }; }';
      expect(providesJwt(dynamicWithout)).toBe(false);
    });
  });
});
