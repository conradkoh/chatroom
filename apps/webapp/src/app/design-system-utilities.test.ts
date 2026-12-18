import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Design-system guards over the webapp production source (docs/application/design/theme.md).
 *
 * - Colors use the chatroom tokens, never a Tailwind palette utility and never a
 *   shadcn neutral utility, so the theme switch needs no `dark:` pair.
 * - Every `*-chatroom-*` utility names a `--color-chatroom-*` entry in `@theme inline`,
 *   so a misspelled token cannot silently render no style.
 * - The smallest label is `text-label` (10px). No 8px text remains.
 * - The 10px label recipe lives only in `chatroomLabelClassName`.
 * - Sub-10px text is micro mono text only: `text-[9px]` needs `font-mono` on the same line.
 * - Every radius utility is `rounded-none`.
 * - Every `animate-spin` utility stops under `prefers-reduced-motion`.
 *
 * The design-system audit leaves four paths out of scope: the landing page and the
 * `/test`, `/dev` and `/developer` harnesses.
 */

/** The webapp `src` root. Violation paths read relative to it. */
const SRC_ROOT = path.resolve(__dirname, '..');

/** Paths with an accepted audit exception, relative to the webapp `src` root and using `/`. */
const OUT_OF_SCOPE_PATHS = ['app/page.tsx', 'app/test/', 'app/dev/', 'app/developer/'];

const PALETTE_UTILITY =
  /\b(?:text|bg|border|ring|from|to|via|fill|stroke|shadow|outline|divide|placeholder|decoration|accent|caret)-(?:emerald|green|amber|yellow|red|rose|orange|blue|sky|cyan|purple|violet|fuchsia|pink|lime|teal|indigo|slate|gray|zinc|neutral|stone)-\d{2,3}\b/g;

/** Captures the chatroom token name behind a color utility, for example `chatroom-text-primary`. */
const CHATROOM_COLOR_UTILITY =
  /\b(?:text|bg|border|ring|from|to|via|fill|stroke|shadow|outline|divide|placeholder|decoration|accent|caret)-(chatroom-[a-z0-9-]+)\b/g;

/** A literal copy of `chatroomLabelClassName`, spelled with the old 10px arbitrary size. */
const LITERAL_LABEL_RECIPE = /text-\[10px\]\s+font-bold\s+uppercase\s+tracking-wider/g;

const MICRO_TEXT_8PX = /text-\[8px\]/g;

const BELOW_LABEL_TEXT = /text-\[(?:7|9)px\]/g;

/** Sub-10px text is micro mono text only. `font-mono` must sit on the same line. */
function belowLabelWithoutMono(line: string): string[] {
  const matches = matchesIn(line, BELOW_LABEL_TEXT);
  return matches.length > 0 && !line.includes('font-mono') ? matches : [];
}

/**
 * A shadcn neutral color utility removed with the neutral token family. The
 * lookbehind keeps `text-chatroom-text-primary` and the `bg-chatroom-*` family safe.
 */
const NEUTRAL_COLOR_UTILITY =
  /(?<![-a-z])(?:bg|text|border|divide|ring-offset|ring|outline|fill|stroke|from|via|to|placeholder|decoration|accent|caret)(?:-[trblxyse])?-(?:background|foreground|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|muted|muted-foreground|accent|accent-foreground|destructive|destructive-foreground|border|input|ring|chart-[1-5]|sidebar[a-z-]*)(?![-a-z])/g;

/** Every radius utility except `rounded-none`, including bracket and parenthesis values. */
const NON_NONE_RADIUS_UTILITY =
  /(?<![\w-])rounded(?!-none)(?:-[a-z0-9]+(?:-[a-z0-9]+)?|-[a-z0-9]*(?:\[[^\]]+\]|\([^)]+\)))?(?![\w-])/g;

/** An infinite spin utility needs its reduced-motion stop on the same class string. */
const SPIN_UTILITY = /(?<![\w-])animate-spin(?![\w-])/;
const REDUCED_MOTION_ANIMATE_NONE = /motion-reduce:animate-none/;

function spinWithoutReducedMotion(line: string): string[] {
  if (!SPIN_UTILITY.test(line) || REDUCED_MOTION_ANIMATE_NONE.test(line)) return [];
  return ['animate-spin'];
}

function toSrcPath(filePath: string): string {
  return path.relative(SRC_ROOT, filePath).split(path.sep).join('/');
}

function isScanned(srcPath: string): boolean {
  if (!/\.(ts|tsx)$/.test(srcPath)) return false;
  if (/\.(test|spec)\.(ts|tsx)$/.test(srcPath)) return false;
  return !OUT_OF_SCOPE_PATHS.some((prefix) => srcPath === prefix || srcPath.startsWith(prefix));
}

function listScannedSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return listScannedSources(fullPath);
    return isScanned(toSrcPath(fullPath)) ? [fullPath] : [];
  });
}

function matchesIn(source: string, pattern: RegExp): string[] {
  return [...source.matchAll(pattern)].map((match) => match[0]);
}

/** The `--color-*` names that `@theme inline` in globals.css turns into Tailwind utilities. */
function readThemeColors(): Set<string> {
  const css = readFileSync(path.join(SRC_ROOT, 'app/globals.css'), 'utf-8');
  const themeInline = /@theme inline\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  return new Set([...themeInline.matchAll(/--color-([a-z0-9-]+)\s*:/g)].map((match) => match[1]));
}

function undefinedChatroomUtilities(source: string, themeColors: ReadonlySet<string>): string[] {
  return [...source.matchAll(CHATROOM_COLOR_UTILITY)]
    .filter((match) => !themeColors.has(match[1]))
    .map((match) => match[0]);
}

/** Each violation as `path:line: text`, so a failure names the file and the line. */
function findViolations(
  sources: readonly string[],
  violationsIn: (line: string) => string[]
): string[] {
  return sources.flatMap((filePath) =>
    readFileSync(filePath, 'utf-8')
      .split('\n')
      .flatMap((line, index) =>
        violationsIn(line).map((match) => `${toSrcPath(filePath)}:${index + 1}: ${match}`)
      )
  );
}

const SCANNED_SOURCES = listScannedSources(SRC_ROOT);
const THEME_COLORS = readThemeColors();

describe('design system utilities in the production source', () => {
  it('scans the production source and skips the out-of-scope paths', () => {
    const scannedPaths = SCANNED_SOURCES.map(toSrcPath);
    expect(scannedPaths).toContain('app/layout.tsx');
    expect(scannedPaths).toContain('modules/chatroom/components/WorkingIndicator.tsx');
    expect(scannedPaths.filter((srcPath) => srcPath.startsWith('app/dev/'))).toEqual([]);
    expect(scannedPaths).not.toContain('app/page.tsx');
  });

  it('detects a palette utility and ignores a chatroom token', () => {
    expect(
      matchesIn(
        'className="bg-zinc-900 text-red-500 border-chatroom-status-error"',
        PALETTE_UTILITY
      )
    ).toEqual(['bg-zinc-900', 'text-red-500']);
  });

  it('uses no Tailwind palette utility on production surfaces', () => {
    expect(findViolations(SCANNED_SOURCES, (line) => matchesIn(line, PALETTE_UTILITY))).toEqual([]);
  });

  it('names only theme colors in chatroom utilities', () => {
    expect(THEME_COLORS.has('chatroom-text-primary')).toBe(true);
    expect(
      undefinedChatroomUtilities('text-chatroom-text text-chatroom-text-primary', THEME_COLORS)
    ).toEqual(['text-chatroom-text']);
    expect(
      findViolations(SCANNED_SOURCES, (line) => undefinedChatroomUtilities(line, THEME_COLORS))
    ).toEqual([]);
  });

  it('spells every 10px label through chatroomLabelClassName', () => {
    expect(
      findViolations(SCANNED_SOURCES, (line) => matchesIn(line, LITERAL_LABEL_RECIPE))
    ).toEqual([]);
  });

  it('has no 8px text on production surfaces', () => {
    expect(findViolations(SCANNED_SOURCES, (line) => matchesIn(line, MICRO_TEXT_8PX))).toEqual([]);
  });

  it('uses 9px and 7px text only with font-mono', () => {
    expect(findViolations(SCANNED_SOURCES, (line) => belowLabelWithoutMono(line))).toEqual([]);
    expect(belowLabelWithoutMono('<span className="text-[9px] font-mono">id</span>')).toEqual([]);
    expect(
      belowLabelWithoutMono('<span className="text-[9px] font-bold uppercase">Done</span>')
    ).toEqual(['text-[9px]']);
  });

  it('detects a neutral color utility and ignores a chatroom token', () => {
    expect(
      matchesIn(
        'className="bg-muted text-muted-foreground bg-border border-t-primary divide-border ring-ring text-primary-foreground text-chatroom-text-primary bg-chatroom-bg-primary"',
        NEUTRAL_COLOR_UTILITY
      )
    ).toEqual([
      'bg-muted',
      'text-muted-foreground',
      'bg-border',
      'border-t-primary',
      'divide-border',
      'ring-ring',
      'text-primary-foreground',
    ]);
  });

  it('uses no shadcn neutral utility on production surfaces', () => {
    expect(
      findViolations(SCANNED_SOURCES, (line) => matchesIn(line, NEUTRAL_COLOR_UTILITY))
    ).toEqual([]);
  });

  it('detects a radius utility other than rounded-none', () => {
    expect(
      matchesIn(
        'className="rounded-none rounded-md rounded-[inherit] rounded-(--cell-radius) rounded rounded-full rounded-t-xl rounded-4xl"',
        NON_NONE_RADIUS_UTILITY
      )
    ).toEqual([
      'rounded-md',
      'rounded-[inherit]',
      'rounded-(--cell-radius)',
      'rounded',
      'rounded-full',
      'rounded-t-xl',
      'rounded-4xl',
    ]);
  });

  it('uses only rounded-none on production surfaces', () => {
    expect(
      findViolations(SCANNED_SOURCES, (line) => matchesIn(line, NON_NONE_RADIUS_UTILITY))
    ).toEqual([]);
  });

  it('detects an animate-spin utility without reduced-motion handling', () => {
    expect(spinWithoutReducedMotion('className="animate-spin"')).toEqual(['animate-spin']);
    expect(spinWithoutReducedMotion('className="animate-spin motion-reduce:animate-none"')).toEqual(
      []
    );
  });

  it('stops every animate-spin under prefers-reduced-motion', () => {
    expect(findViolations(SCANNED_SOURCES, spinWithoutReducedMotion)).toEqual([]);
  });
});
