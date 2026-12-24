// The source files under src, and the scanner the architecture checks share (utils/sourceScan.util.ts): it knows
// strings, template literals (with their tag and interpolations), comments and regular expression literals, so a
// check can tell code from text.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Literal, Scanned } from '../../src/utils/sourceScan.util.ts';

export { scan, type Literal, type Scanned } from '../../src/utils/sourceScan.util.ts';

// The only modules that build SQL for customer systems (tests/architecture/sql.test.ts),
// and the builder they use.
export const SQL_MODULES = [
  'services/connect-runtime/protocols/sql/',
  'services/connect-runtime/protocols/bigquery/',
  'services/warehouse-schema/generator/',
];
export const SQL_BUILDER = 'utils/sqlBuilder.util.ts';

export const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : full.endsWith('.ts') ? [full] : [];
  });
}

/** Every .ts file under src, with a path relative to src using forward slashes. */
export const all = files(SRC).map((file) => ({
  file: path.relative(SRC, file).split(path.sep).join('/'),
  source: readFileSync(file, 'utf8'),
}));

/** The module specifiers a file imports or re-exports, static and dynamic. */
export const imports = (source: string): string[] =>
  [...source.matchAll(/(?:import|export)[^'"]*?from\s+'([^']+)'|import\(\s*'([^']+)'\s*\)|^import\s+'([^']+)'/gm)]
    .map((m) => m[1] ?? m[2] ?? m[3]!);

/** A relative import as a path under src ('../infra/x.ts' from 'services/a/b.ts' gives 'services/infra/x.ts'). */
export const resolveImport = (file: string, specifier: string): string =>
  specifier.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)) : specifier;

/** Whether a literal is the specifier of an import or export. */
export const isImportSpecifier = (scanned: Scanned, literal: Literal): boolean =>
  /(?:\bfrom|\bimport\s*\(|^\s*import|\brequire\s*\()\s*$/m.test(scanned.blank.slice(Math.max(0, literal.start - 40), literal.start));
