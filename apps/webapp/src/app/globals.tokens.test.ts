import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildMarkdownExportDom } from '@/modules/chatroom/lib/messageExport/buildMarkdownExportDom';

/**
 * Contracts for the chatroom tokens in globals.css.
 *
 * The test reads every value from the source of truth, so a token edit that
 * drifts from the markdown export or the type scale fails here.
 */

const GLOBALS_CSS_PATH = path.resolve(__dirname, 'globals.css');

interface Theme {
  readonly name: 'light' | 'dark';
  /** Matches every block for this theme; the chatroom block is the one that declares the backgrounds. */
  readonly blockPattern: RegExp;
}

const LIGHT_THEME: Theme = { name: 'light', blockPattern: /^:root\s*\{([^}]*)\}/gm };
const DARK_THEME: Theme = { name: 'dark', blockPattern: /^\.dark\s*\{([^}]*)\}/gm };

function readThemeTokens(theme: Theme): Record<string, string> {
  const css = readFileSync(GLOBALS_CSS_PATH, 'utf-8');
  for (const [, body] of css.matchAll(theme.blockPattern)) {
    if (!body.includes('--chatroom-bg-primary')) continue;
    const tokens: Record<string, string> = {};
    for (const [, name, value] of body.matchAll(/(--chatroom-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
      tokens[name] = value.trim();
    }
    return tokens;
  }
  throw new Error(`Missing the chatroom ${theme.name} token block in globals.css`);
}

function requiredToken(tokens: Record<string, string>, name: string): string {
  const value = tokens[name];
  if (value === undefined) throw new Error(`Missing ${name} in globals.css`);
  return value;
}

/** Read the custom properties out of a rendered inline style attribute. */
function readDeclaredCustomProperties(inlineStyle: string): Map<string, string> {
  const declared = new Map<string, string>();
  for (const [, name, value] of inlineStyle.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+)/g)) {
    declared.set(name, value.trim());
  }
  return declared;
}

describe('type scale tokens in globals.css', () => {
  const css = readFileSync(GLOBALS_CSS_PATH, 'utf-8');

  it('shrinks the --text-* tokens inside the 640px media query', () => {
    const mobileBlocks = [...css.matchAll(/@media\s*\(max-width:\s*640px\)\s*\{([\s\S]*?)\n\}/g)]
      .map((match) => match[1])
      .join('\n');
    expect(mobileBlocks).toContain('--text-xs: 0.625rem;');
    expect(mobileBlocks).toContain('--text-sm: 0.75rem;');
    expect(mobileBlocks).toContain('--text-base: 0.875rem;');
    expect(mobileBlocks).toContain('--text-lg: 1rem;');
    expect(mobileBlocks).toContain('--text-xl: 1.125rem;');
    expect(mobileBlocks).toContain('--text-2xl: 1.25rem;');
    expect(mobileBlocks).toContain('--text-3xl: 1.5rem;');
  });

  it('keeps the desktop --text-* tokens at their default sizes', () => {
    const desktop = css.split('@media (max-width: 640px)')[0];
    expect(desktop).toContain('--text-xs: 0.75rem;');
    expect(desktop).toContain('--text-sm: 0.875rem;');
    expect(desktop).toContain('--text-base: 1rem;');
  });

  it('defines no --text-label token in @theme inline', () => {
    const themeInline = /@theme inline\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(themeInline).not.toContain('--text-label');
  });
});

describe('corner radius tokens in globals.css', () => {
  it('pins --radius and the four derived radius tokens to 0px', () => {
    const css = readFileSync(GLOBALS_CSS_PATH, 'utf-8');
    const themeInline = /@theme inline\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';

    for (const token of ['--radius-sm', '--radius-md', '--radius-lg', '--radius-xl']) {
      const declared = new RegExp(`${token}:\\s*([^;]+);`).exec(themeInline)?.[1];
      expect(declared?.trim(), `${token} in @theme inline`).toBe('0px');
    }

    const rootRadius = /^:root\s*\{[^}]*--radius:\s*([^;]+);/m.exec(css)?.[1];
    expect(rootRadius?.trim(), '--radius in :root').toBe('0px');
  });
});

/** A shadcn neutral custom property declared in a theme block or mapped in `@theme inline`. */
const NEUTRAL_COLOR_VARIABLE =
  /--(?:background|foreground|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|muted|muted-foreground|accent|accent-foreground|destructive|destructive-foreground|border|input|ring|chart-[1-5]|sidebar[a-z-]*)\s*:/;

const NEUTRAL_THEME_COLOR_ENTRY =
  /--color-(?:background|foreground|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|muted|muted-foreground|accent|accent-foreground|destructive|destructive-foreground|border|input|ring|chart-[1-5]|sidebar[a-z-]*)\s*:/;

describe('token family in globals.css', () => {
  it('detects a neutral color variable and ignores a chatroom variable', () => {
    expect('  --border: oklch(0.922 0 0);').toMatch(NEUTRAL_COLOR_VARIABLE);
    expect('  --sidebar-ring: oklch(0.708 0 0);').toMatch(NEUTRAL_COLOR_VARIABLE);
    expect('  --chatroom-border: rgba(23, 23, 23, 0.1);').not.toMatch(NEUTRAL_COLOR_VARIABLE);
  });

  it('declares no shadcn neutral color variable', () => {
    const css = readFileSync(GLOBALS_CSS_PATH, 'utf-8');
    expect(css).not.toMatch(NEUTRAL_COLOR_VARIABLE);
  });

  it('detects a neutral theme color entry and ignores a chatroom entry', () => {
    expect('  --color-border: var(--border);').toMatch(NEUTRAL_THEME_COLOR_ENTRY);
    expect('  --color-chatroom-border: var(--chatroom-border);').not.toMatch(
      NEUTRAL_THEME_COLOR_ENTRY
    );
  });

  it('maps no shadcn neutral color entry in @theme inline', () => {
    const css = readFileSync(GLOBALS_CSS_PATH, 'utf-8');
    const themeInline = /@theme inline\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(themeInline).not.toMatch(NEUTRAL_THEME_COLOR_ENTRY);
  });
});

/** The smallest channel gap (0-255) that reads as a separate background tint. */
const MIN_TINT_GAP = 8;

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface Tint extends Rgb {
  readonly alpha: number;
}

function readTint(value: string): Tint {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const channels = Number.parseInt(hex[1], 16);
    return { r: (channels >> 16) & 255, g: (channels >> 8) & 255, b: channels & 255, alpha: 1 };
  }
  const rgba = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/.exec(value);
  if (!rgba) throw new Error(`Unsupported color value: ${value}`);
  return { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]), alpha: Number(rgba[4]) };
}

/** Paint `top` over `base`, giving the flat color a reader sees on screen. */
function paintOver(top: Tint, base: Rgb): Rgb {
  return {
    r: top.r * top.alpha + base.r * (1 - top.alpha),
    g: top.g * top.alpha + base.g * (1 - top.alpha),
    b: top.b * top.alpha + base.b * (1 - top.alpha),
  };
}

function maxChannelGap(a: Rgb, b: Rgb): number {
  return Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
}

function meanChannel(color: Rgb): number {
  return (color.r + color.g + color.b) / 3;
}

describe('ephemeral row background token in globals.css', () => {
  it.each([
    ['light', LIGHT_THEME],
    ['dark', DARK_THEME],
  ] as const)('gives the %s theme a distinct resting tint', (_name, theme) => {
    const tokens = readThemeTokens(theme);
    const page = readTint(requiredToken(tokens, '--chatroom-bg-primary'));
    const surface = paintOver(readTint(requiredToken(tokens, '--chatroom-bg-surface')), page);
    const ephemeral = readTint(requiredToken(tokens, '--chatroom-bg-ephemeral'));
    const hover = paintOver(readTint(requiredToken(tokens, '--chatroom-bg-hover')), page);

    expect(maxChannelGap(paintOver(ephemeral, surface), surface)).toBeGreaterThanOrEqual(
      MIN_TINT_GAP
    );
    expect(maxChannelGap(paintOver(ephemeral, page), page)).toBeGreaterThanOrEqual(MIN_TINT_GAP);
    expect(maxChannelGap(paintOver(ephemeral, surface), hover)).toBeGreaterThanOrEqual(
      MIN_TINT_GAP
    );
  });

  it.each([
    ['light', LIGHT_THEME, 'darker'],
    ['dark', DARK_THEME, 'lighter'],
  ] as const)('gives the %s theme an overlay %s than its page', (_name, theme, direction) => {
    const tokens = readThemeTokens(theme);
    const page = readTint(requiredToken(tokens, '--chatroom-bg-primary'));
    const tint = readTint(requiredToken(tokens, '--chatroom-bg-ephemeral'));

    if (direction === 'darker') {
      expect(meanChannel(tint)).toBeLessThan(meanChannel(page));
    } else {
      expect(meanChannel(tint)).toBeGreaterThan(meanChannel(page));
    }
  });

  it('maps --chatroom-bg-ephemeral to a background utility in @theme inline', () => {
    const css = readFileSync(GLOBALS_CSS_PATH, 'utf-8');
    const themeInline = /@theme inline\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';

    expect(themeInline).toContain('--color-chatroom-bg-ephemeral: var(--chatroom-bg-ephemeral);');
  });
});

describe('markdown export light theme tokens', () => {
  it('declares every exported --chatroom-* token with its globals.css light value', async () => {
    const lightTokens = readThemeTokens(LIGHT_THEME);
    const { root } = await buildMarkdownExportDom({ markdown: 'Body' }, '');
    const exported = readDeclaredCustomProperties(root.getAttribute('style') ?? '');

    const chatroomExports = [...exported].filter(([name]) => name.startsWith('--chatroom-'));
    expect(chatroomExports.length).toBeGreaterThan(0);
    for (const [name, value] of chatroomExports) {
      expect(value, `${name} in the markdown export`).toBe(requiredToken(lightTokens, name));
    }
  });

  it('includes --chatroom-status-slow in the export token map', async () => {
    const lightTokens = readThemeTokens(LIGHT_THEME);
    const { root } = await buildMarkdownExportDom({ markdown: 'Body' }, '');
    const exported = readDeclaredCustomProperties(root.getAttribute('style') ?? '');

    expect(exported.get('--chatroom-status-slow')).toBe(
      requiredToken(lightTokens, '--chatroom-status-slow')
    );
  });
});
