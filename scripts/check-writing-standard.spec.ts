import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'bun:test';

import { collectViolations } from './check-writing-standard';

// The CLI cases run the real entry point inside a temporary Git checkout, so the tracked-only input
// and the baseline file are exercised exactly as `bun scripts/check-writing-standard.ts` runs them.
const CHECKER = join(dirname(fileURLToPath(import.meta.url)), 'check-writing-standard.ts');
const BASELINE = 'scripts/writing-standard-baseline.json';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** A sentence of exactly `count` words; each word is one letter-and-digit run. */
function sentenceOf(count: number): string {
  return `${Array.from({ length: count }, (_, index) => `term${index}`).join(' ')}.`;
}

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: gitEnv(),
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
}

/** Child processes must not inherit a parent repository from a hook environment. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return env;
}

function writeRepoFile(root: string, path: string, content: string): void {
  const absolutePath = join(root, path);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, content);
}

function runChecker(root: string, args: string[] = []): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [CHECKER, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: gitEnv(),
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function parseBaseline(root: string): Record<string, number> {
  return JSON.parse(readFileSync(join(root, BASELINE), 'utf8')) as Record<string, number>;
}

/**
 * Creates a checkout with the shared fixtures. The clean file hides violating examples in forms
 * the checker must ignore. The ignored `.chatroom/` file and the untracked file also carry
 * violations that must not count.
 */
function createCheckout(): string {
  const root = mkdtempSync(join(tmpdir(), 'writing-standard-'));
  roots.push(root);

  git(root, 'init', '-q', '-b', 'master');

  writeRepoFile(
    root,
    'docs/clean.md',
    [
      '# Clean note',
      '',
      sentenceOf(25),
      '',
      "The reader's goal is clear.",
      '',
      '```md',
      `${sentenceOf(26)} don't should`,
      '```',
      '',
      'The team should review it.',
      '',
      "Use `should` and `don't` inline code here.",
      '',
      '| Column | Notes |',
      '| --- | --- |',
      "| x | you don't should may |",
      '',
      'The team should review it.',
      '',
      "See [the label](https://example.com/should-not-count?don't) and https://example.com/may.",
      '',
    ].join('\n')
  );

  writeRepoFile(
    root,
    'docs/legacy.md',
    [
      '# Legacy notes',
      '',
      "This team doesn't ship it. They can't stop.",
      '',
      'This team should review it.',
      '',
      sentenceOf(26),
      '',
    ].join('\n')
  );

  writeRepoFile(root, 'docs/lower.md', "This team doesn't ship it. This team should review it.\n");

  writeRepoFile(
    root,
    '.chatroom/ignored.md',
    `${sentenceOf(26)} This line should not count and don't count.\n`
  );

  git(root, 'add', 'docs/clean.md', 'docs/legacy.md', 'docs/lower.md', '.chatroom/ignored.md');

  // Untracked: present in the working tree but not in the index.
  writeRepoFile(root, 'docs/notes.md', `${sentenceOf(26)} It should not count.\n`);

  return root;
}

describe('check-writing-standard', () => {
  it('passes when every file is within its baseline and ignores clean or hidden forms', () => {
    const root = createCheckout();
    writeRepoFile(
      root,
      BASELINE,
      `${JSON.stringify({ 'docs/legacy.md': 4, 'docs/lower.md': 4 }, null, 2)}\n`
    );

    // The clean file has two trailing hedges after its fence and table; no baseline entry yet.
    const unbaselined = runChecker(root);
    expect(unbaselined.status).toBe(1);
    expect(unbaselined.output).toContain(
      'docs/clean.md: 2 findings, baseline 0 (hedged-requirement-verb: 2)'
    );

    writeRepoFile(
      root,
      BASELINE,
      `${JSON.stringify({ 'docs/clean.md': 2, 'docs/legacy.md': 4, 'docs/lower.md': 4 }, null, 2)}\n`
    );

    const result = runChecker(root);

    expect(result.status).toBe(0);
    expect(result.output).toContain('writing-standard: ok, 3 tracked Markdown file(s)');
    expect(result.output).not.toContain('docs/clean.md');
    expect(result.output).not.toContain('docs/lower.md');
    expect(result.output).not.toContain('docs/notes.md');
    expect(result.output).not.toContain('.chatroom/ignored.md');
  });

  it('fails with the failing path and named rules when a working-tree edit raises the count', () => {
    const root = createCheckout();
    writeRepoFile(
      root,
      BASELINE,
      `${JSON.stringify({ 'docs/clean.md': 2, 'docs/legacy.md': 4, 'docs/lower.md': 4 }, null, 2)}\n`
    );

    writeRepoFile(
      root,
      'docs/clean.md',
      [
        '# Clean note',
        '',
        sentenceOf(25),
        '',
        "Teams can't finish this today. Teams won’t finish it either. Teams couldn't finish it.",
        '',
        'Teams might review the shoulder, mayor, and considerate notes. Teams should check it.',
        '',
        sentenceOf(26),
        '',
      ].join('\n')
    );

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.output).toContain(
      'docs/clean.md: 6 findings, baseline 2 (contraction: 3, hedged-requirement-verb: 2, sentence-over-25-words: 1)'
    );
    expect(result.output).not.toContain('docs/legacy.md:');
    expect(result.output).not.toContain('docs/lower.md:');
  });

  it('writes the baseline with exact positive counts in stable order with a final newline', () => {
    const root = createCheckout();

    const update = runChecker(root, ['--update-baseline']);

    expect(update.status).toBe(0);
    expect(parseBaseline(root)).toEqual({
      'docs/clean.md': 2,
      'docs/legacy.md': 4,
      'docs/lower.md': 2,
    });

    const raw = readFileSync(join(root, BASELINE), 'utf8');
    expect(raw).toBe('{\n  "docs/clean.md": 2,\n  "docs/legacy.md": 4,\n  "docs/lower.md": 2\n}\n');

    // Fix the legacy file; its entry must disappear on regeneration.
    writeRepoFile(root, 'docs/legacy.md', '# Legacy notes\n\nThis note is clean.\n');
    const regenerated = runChecker(root, ['--update-baseline']);
    expect(regenerated.status).toBe(0);
    expect(parseBaseline(root)).toEqual({ 'docs/clean.md': 2, 'docs/lower.md': 2 });

    const normal = runChecker(root);
    expect(normal.status).toBe(0);
  });

  it('fails a normal run when the baseline file is absent', () => {
    const root = createCheckout();

    const result = runChecker(root);

    expect(result.status).toBe(1);
    expect(result.output).toContain('--update-baseline');
  });

  it('follows a tracked symlink alias and counts it at the same total as its target', () => {
    const root = createCheckout();
    writeRepoFile(root, 'AGENTS.md', `${sentenceOf(26)}\n`);
    symlinkSync('AGENTS.md', join(root, 'CLAUDE.md'));
    git(root, 'add', 'AGENTS.md', 'CLAUDE.md');

    const update = runChecker(root, ['--update-baseline']);

    expect(update.status).toBe(0);
    expect(parseBaseline(root)['AGENTS.md']).toBe(1);
    expect(parseBaseline(root)['CLAUDE.md']).toBe(1);
  });
});

describe('collectViolations', () => {
  it('treats exactly 25 words as clean and 26 words as one sentence finding', () => {
    expect(collectViolations(sentenceOf(25))).toEqual([]);
    expect(collectViolations(sentenceOf(26))).toEqual(['sentence-over-25-words']);
  });

  it('skips fenced code, inline code, tables, and URL text and keeps link labels', () => {
    const hedge = 'The team should review it.';
    const markdown = [
      '```md',
      `${sentenceOf(26)} don't should`,
      '```',
      '',
      hedge,
      '',
      "Use `should` and `don't` here.",
      '',
      '| a | b |',
      '| --- | --- |',
      "| x | don't should |",
      '',
      hedge,
      '',
      "See [the label](https://example.com/should?don't) and https://example.com/may.",
    ].join('\n');

    expect(collectViolations(markdown)).toEqual([
      'hedged-requirement-verb',
      'hedged-requirement-verb',
    ]);
  });

  it('counts each contraction and hedge occurrence and ignores possessives and word fragments', () => {
    expect(collectViolations("Teams can't stop. Teams might stop.")).toEqual([
      'contraction',
      'hedged-requirement-verb',
    ]);
    expect(collectViolations('Teams won’t stop.')).toEqual(['contraction']);
    expect(collectViolations("The reader's goal is clear.")).toEqual([]);
    expect(collectViolations('The shoulder, mayor, considerate, maybe.')).toEqual([]);
  });

  it('skips a tilde fence inside a blockquote', () => {
    const markdown = [
      '> ~~~',
      "> It doesn't compile.",
      '> ~~~',
      '>',
      '> The team should review it.',
    ].join('\n');
    expect(collectViolations(markdown)).toEqual(['hedged-requirement-verb']);
  });

  it('skips a tab-separated list fence and reads the prose after it', () => {
    const markdown = [
      '-\t```text',
      '\tIt doesn’t compile.',
      '\t```',
      '',
      'The team should review it.',
    ].join('\n');
    expect(collectViolations(markdown)).toEqual(['hedged-requirement-verb']);
  });

  it('treats indented code inside a blockquote as code and reads the quoted prose', () => {
    const markdown = ['>     ~~~', '>', '> The team should review it.'].join('\n');
    expect(collectViolations(markdown)).toEqual(['hedged-requirement-verb']);
  });

  it('skips a one-column table with pipe-free header and body and reads the prose after it', () => {
    const markdown = [
      'Result',
      '---|',
      'It doesn’t compile.',
      '',
      'The team should review it.',
    ].join('\n');
    expect(collectViolations(markdown)).toEqual(['hedged-requirement-verb']);
  });

  it('ends a table at a heading that contains a pipe and reads the heading text', () => {
    const markdown = ['| Result |', '| --- |', 'Valid row', '# You should check | now'].join('\n');
    expect(collectViolations(markdown)).toEqual(['hedged-requirement-verb']);
  });

  it('ends a table at an HTML comment and reads the paragraph after it', () => {
    const markdown = [
      '| Result |',
      '| --- |',
      'Valid row',
      '<!-- note -->',
      'The team should review it.',
    ].join('\n');
    expect(collectViolations(markdown)).toEqual(['hedged-requirement-verb']);
  });

  it('reads rows as prose when the header and delimiter cell counts differ', () => {
    const markdown = ['| A | B |', '| --- |', 'The team should review it.'].join('\n');
    expect(collectViolations(markdown)).toEqual(['hedged-requirement-verb']);
  });

  it('keeps the label of a relative link with a titled destination', () => {
    expect(collectViolations("[what doesn’t work](/article_(old)/should 'Reference')")).toEqual([
      'contraction',
    ]);
  });

  it('keeps the label of a relative link whose destination ends in an escaped backslash', () => {
    // An ordinary string: `String.raw` under Bun 1.3.9 escapes the non-ASCII apostrophe.
    const markdown = '[what doesn’t work](/article_(old)/should\\\\)';
    expect(collectViolations(markdown)).toEqual(['contraction']);
  });

  it('resumes prose scanning after a fence opened on a list item', () => {
    const markdown = [
      '- ```text',
      "  It doesn't compile.",
      '  ```',
      '',
      'The team should review it.',
    ].join('\n');
    expect(collectViolations(markdown)).toEqual(['hedged-requirement-verb']);
  });

  it('skips a pipe-free row in a one-column table', () => {
    const markdown = [
      '| Result |',
      '| --- |',
      "It doesn't compile.",
      '',
      'The team should review it.',
    ].join('\n');
    expect(collectViolations(markdown)).toEqual(['hedged-requirement-verb']);
  });

  it('keeps the label of a link with balanced parentheses in its destination', () => {
    const markdown = "Read [what doesn't work](https://example.test/article_(old)/should).";
    expect(collectViolations(markdown)).toEqual(['contraction']);
  });

  it('joins soft-wrapped lines and treats each list item as its own unit', () => {
    expect(collectViolations('Term\nshould wrap\nacross lines.')).toEqual([
      'hedged-requirement-verb',
    ]);
    expect(collectViolations('- should one\n- should two')).toEqual([
      'hedged-requirement-verb',
      'hedged-requirement-verb',
    ]);
  });
});
