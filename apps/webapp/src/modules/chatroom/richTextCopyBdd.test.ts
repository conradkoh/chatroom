import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../../../..');
const WEBAPP_ROOT = path.join(REPO_ROOT, 'apps/webapp');
const DOC_PATH = path.join(REPO_ROOT, 'docs/features/rich-text-copy-and-keyboard-navigation.md');
const E2E_SPEC_PATH = path.join(
  WEBAPP_ROOT,
  'tests/e2e/specs/downstream/rich-text-focus-and-copy.spec.ts'
);

function readDoc(): string {
  return fs.readFileSync(DOC_PATH, 'utf8');
}

function parseScenarios(doc: string): { id: string; title: string }[] {
  const scenarios: { id: string; title: string }[] = [];
  const pattern = /^Scenario: (R\d+-S\d+) (.+)$/gm;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(doc)) !== null) {
    scenarios.push({ id: match[1], title: match[2].trim() });
  }
  return scenarios;
}

function collectTestFiles(dir: string, into: string[] = []): string[] {
  if (!fs.existsSync(dir)) return into;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTestFiles(fullPath, into);
    } else if (/\.(test|spec)\.tsx?$/.test(entry.name)) {
      into.push(fullPath);
    }
  }
  return into;
}

function allTestFiles(): string[] {
  return collectTestFiles(path.join(WEBAPP_ROOT, 'src'));
}

function expectGivenWhenThen(doc: string): void {
  const lines = doc.split('\n');
  let index = 0;
  while (index < lines.length) {
    const scenarioMatch = /^Scenario: (R\d+-S\d+) /.exec(lines[index]);
    if (!scenarioMatch) {
      index += 1;
      continue;
    }
    const id = scenarioMatch[1];
    let block = '';
    let cursor = index + 1;
    while (
      cursor < lines.length &&
      !lines[cursor].startsWith('Scenario:') &&
      !lines[cursor].startsWith('## ') &&
      !lines[cursor].startsWith('# ')
    ) {
      block += `${lines[cursor]}\n`;
      cursor += 1;
    }
    expect(block, `${id} should have Given, When, and Then steps`).toMatch(/^Given /m);
    expect(block, `${id} should have Given, When, and Then steps`).toMatch(/^When /m);
    expect(block, `${id} should have Given, When, and Then steps`).toMatch(/^Then /m);
    index = cursor;
  }
}

describe('rich text copy and keyboard navigation BDD document', () => {
  it('R9-S1 The behaviour document defines the five terms and groups scenarios by requirement id', () => {
    const doc = readDoc();
    expect(doc).toContain('Feature: Read-only rich text copy, selection, and keyboard navigation');
    const terms = ['link target', 'link block', 'selection gesture', 'edit mode', 'rich-text body'];
    for (const term of terms) {
      expect(doc).toContain(`**${term}**`);
    }
    for (let requirement = 1; requirement <= 10; requirement += 1) {
      expect(doc).toContain(`## R${requirement} — `);
    }
    const scenarios = parseScenarios(doc);
    expect(scenarios.length).toBeGreaterThan(0);
    for (const scenario of scenarios) {
      expect(scenario.id).toMatch(/^R\d+-S\d+$/);
      expect(doc).toContain(`Scenario: ${scenario.id} ${scenario.title}`);
    }
    expectGivenWhenThen(doc);
  });

  it('R9-S2 Every scenario id traces to a test file in the traceability table', () => {
    const doc = readDoc();
    const scenarios = parseScenarios(doc);
    const tableStart = doc.indexOf('## Traceability');
    expect(tableStart).toBeGreaterThanOrEqual(0);
    const rows = doc.slice(tableStart).split('\n');
    const rowPattern = /^\|\s*(R\d+-S\d+)\s*\|[^|]+\|([^|]+)\|$/;

    for (const scenario of scenarios) {
      const row = rows.find((line) => rowPattern.exec(line)?.[1] === scenario.id);
      expect(row, `${scenario.id} should have a traceability row`).toBeTruthy();
      const files = Array.from(row!.matchAll(/`([^`]+)`/g), (match) => match[1]);
      expect(files.length, `${scenario.id} should list at least one test file`).toBeGreaterThan(0);
      for (const relativePath of files) {
        const absolutePath = path.join(REPO_ROOT, relativePath);
        expect(fs.existsSync(absolutePath), `${relativePath} should exist`).toBe(true);
        expect(
          fs.readFileSync(absolutePath, 'utf8'),
          `${relativePath} should reference ${scenario.id}`
        ).toContain(scenario.id);
      }
    }
  });

  it('R9-S3 Every scenario id appears in an automated test title', () => {
    const doc = readDoc();
    const scenarios = parseScenarios(doc);
    const fileContents = allTestFiles().map((filePath) => fs.readFileSync(filePath, 'utf8'));
    const e2eContents = fs.existsSync(E2E_SPEC_PATH) ? fs.readFileSync(E2E_SPEC_PATH, 'utf8') : '';
    const combined = [...fileContents, e2eContents];

    for (const scenario of scenarios) {
      const marker = `${scenario.id} ${scenario.title}`;
      const found = combined.some((content) => content.includes(marker));
      expect(found, `a test title should contain "${marker}"`).toBe(true);
    }
  });

  it('R9-S4 The downstream Playwright spec covers real-browser focus, selection, and copy with the downstream tag', () => {
    expect(fs.existsSync(E2E_SPEC_PATH)).toBe(true);
    const spec = fs.readFileSync(E2E_SPEC_PATH, 'utf8');
    expect(spec).toContain('TAG_DOWNSTREAM');
    expect(spec).toContain('tag: [TAG_DOWNSTREAM]');
    for (const requiredId of [
      'R7-S2 ',
      'R7-S3 ',
      'R7-S4 ',
      'R7-S8 ',
      'R5-S1 ',
      'R5-S4 ',
      'R3-S1 ',
    ]) {
      expect(spec, `spec should cover ${requiredId.trim()}`).toContain(requiredId);
    }
    expect(spec).toContain('clipboard');
  });
});
