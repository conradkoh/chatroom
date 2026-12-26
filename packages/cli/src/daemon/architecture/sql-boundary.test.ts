/**
 * Daemon SQL boundary guard.
 *
 * Scans every production TypeScript file under `packages/cli/src/daemon` and
 * fails when raw SQL appears outside the schema DDL arrays and connect openers.
 * The scanner is a pure function so the guard proof can feed it synthetic
 * violations. Test files may use raw SQL for fixtures.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const cliPackageRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const daemonRoot = join(cliPackageRoot, 'src/daemon');

type DaemonSource = { path: string; source: string };

/**
 * Files allowed to hold raw SQL: the frozen DDL arrays and database openers.
 * The Drizzle client also runs one `SELECT 1` capability probe before wrapping
 * the connection; it does not read or write an application table.
 */
const ALLOWED_SQL_FILE_PATTERNS = [
  /(?:^|\/)repository\/(?:.*\/)?schema\.ts$/,
  /(?:^|\/)repository\/(?:.*\/)?open-[^/]+\.ts$/,
  /(?:^|\/)repository\/sqlite\/drizzle-client\.ts$/,
];

const PREPARE_PATTERN = /\.prepare\s*\(/;
const EXEC_LITERAL_PATTERN = /\.exec\s*\(\s*([`'"])((?:\\.|(?!\1)[\s\S])*?)\1/g;
const SQL_EXEC_KEYWORD_PATTERN = /\b(?:CREATE|PRAGMA|BEGIN|COMMIT|ROLLBACK)\b/;
const SQL_KEYWORD_PATTERN =
  /\b(?:SELECT\s|INSERT\s+INTO\b|UPDATE\s|DELETE\s+FROM\b|CREATE\b|PRAGMA\b|BEGIN\b|COMMIT\b|ROLLBACK\b)/;
const LITERAL_PATTERN = /(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g;

function listProductionSources(dir: string = daemonRoot, root: string = dir): DaemonSource[] {
  const sources: DaemonSource[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      sources.push(...listProductionSources(full, root));
      continue;
    }
    if (!entry.endsWith('.ts') || entry.endsWith('.test.ts') || entry.endsWith('.spec.ts')) {
      continue;
    }
    sources.push({
      path: posix.relative(root.split(sep).join('/'), full.split(sep).join('/')),
      source: readFileSync(full, 'utf8'),
    });
  }
  return sources;
}

function isAllowedSqlFile(filePath: string): boolean {
  return ALLOWED_SQL_FILE_PATTERNS.some((pattern) => pattern.test(filePath));
}

/** Raw SQL findings in one source text; empty when the source stays in Drizzle. */
function findRawSql(source: string): string[] {
  const findings: string[] = [];
  if (PREPARE_PATTERN.test(source)) findings.push('raw SQL: prepare() call');

  for (const execMatch of source.matchAll(EXEC_LITERAL_PATTERN)) {
    if (SQL_EXEC_KEYWORD_PATTERN.test(execMatch[2] ?? '')) {
      findings.push('raw SQL: exec() statement');
    }
  }

  for (const literal of source.matchAll(LITERAL_PATTERN)) {
    if (SQL_KEYWORD_PATTERN.test(literal[2] ?? '')) {
      findings.push('raw SQL: keyword in string or template literal');
    }
  }
  return [...new Set(findings)];
}

describe('daemon SQL boundary', () => {
  it('keeps raw SQL only in schema and opener files', () => {
    const offenders = listProductionSources()
      .filter(({ path }) => !isAllowedSqlFile(path))
      .flatMap(({ path, source }) => findRawSql(source).map((finding) => `${path}: ${finding}`));
    expect(offenders).toEqual([]);
  });
});

describe('SQL boundary scanner (guard proof)', () => {
  it('reports prepare(), exec() DDL, and SQL keywords in literals', () => {
    expect(findRawSql("const stmt = db.prepare('SELECT * FROM users');")).toEqual(
      expect.arrayContaining([
        'raw SQL: prepare() call',
        'raw SQL: keyword in string or template literal',
      ])
    );
    expect(findRawSql("db.exec('CREATE TABLE users (id INTEGER)');")).toEqual(
      expect.arrayContaining(['raw SQL: exec() statement'])
    );
    expect(findRawSql("db.exec(''); db.exec('CREATE TABLE users (id INTEGER)');")).toContain(
      'raw SQL: exec() statement'
    );
    expect(findRawSql("const stmt = 'BEGIN TRANSACTION'; db.exec(stmt);")).toContain(
      'raw SQL: keyword in string or template literal'
    );
    expect(findRawSql('const query = `INSERT INTO users(id) VALUES (1)`;')).toContain(
      'raw SQL: keyword in string or template literal'
    );
    expect(findRawSql("const notice = 'creation completed';")).toEqual([]);
  });

  it('allows schema and opener paths and rejects other paths', () => {
    expect(isAllowedSqlFile('infrastructure/repository/log/schema.ts')).toBe(true);
    expect(isAllowedSqlFile('infrastructure/repository/log/open-database.ts')).toBe(true);
    expect(
      isAllowedSqlFile(
        'services/task-service/infrastructure/repository/task-state/open-database.ts'
      )
    ).toBe(true);
    expect(isAllowedSqlFile('infrastructure/repository/log/log-repository.ts')).toBe(false);
    expect(isAllowedSqlFile('services/task-service/service/task-service.ts')).toBe(false);
  });
});
