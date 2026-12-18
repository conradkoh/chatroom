import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildMarkdownExportDom } from '@/modules/chatroom/lib/messageExport/buildMarkdownExportDom';
import { UI_SCALE_PRESETS } from '@/modules/ui-scale/ui-scale-utils';

/**
 * Contracts for the chatroom tokens in globals.css.
 *
 * The test reads every value from the source of truth, so a token edit that
 * breaks a contrast floor or drifts from the markdown export fails here.
 */

const GLOBALS_CSS_PATH = path.resolve(__dirname, 'globals.css');

/** The opaque surfaces that chatroom text and focus outlines are drawn on. */
const CHATROOM_BACKGROUND_TOKENS = [
  '--chatroom-bg-primary',
  '--chatroom-bg-tertiary',
  '--chatroom-bg-hover',
] as const;

type Rgb = readonly [number, number, number];

interface Theme {
  readonly name: 'light' | 'dark';
  /** Matches every block for this theme; the chatroom block is the one that declares the backgrounds. */
  readonly blockPattern: RegExp;
}

const LIGHT_THEME: Theme = { name: 'light', blockPattern: /^:root\s*\{([^}]*)\}/gm };
const DARK_THEME: Theme = { name: 'dark', blockPattern: /^\.dark\s*\{([^}]*)\}/gm };

const THEMES: readonly Theme[] = [LIGHT_THEME, DARK_THEME];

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

function hexToRgb(hex: string): Rgb {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) throw new Error(`Expected a 6-digit hex color, received: ${hex}`);
  const value = Number.parseInt(match[1], 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function toLinearChannel(channel: number): number {
  const normalized = channel / 255;
  return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance([red, green, blue]: Rgb): number {
  return (
    0.2126 * toLinearChannel(red) + 0.7152 * toLinearChannel(green) + 0.0722 * toLinearChannel(blue)
  );
}

function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const foreground = relativeLuminance(hexToRgb(foregroundHex));
  const background = relativeLuminance(hexToRgb(backgroundHex));
  const lighter = Math.max(foreground, background);
  const darker = Math.min(foreground, background);
  return (lighter + 0.05) / (darker + 0.05);
}

function ratioMessage(
  foreground: string,
  backgroundToken: string,
  background: string,
  ratio: number
): string {
  return `${foreground} on ${backgroundToken} (${background}) is ${ratio.toFixed(2)}:1`;
}

describe('chatroom token contrast in globals.css', () => {
  it.each(THEMES)(
    'keeps --chatroom-text-muted at WCAG AA 4.5:1 on every chatroom background ($name)',
    (theme) => {
      const tokens = readThemeTokens(theme);
      const muted = requiredToken(tokens, '--chatroom-text-muted');

      for (const backgroundToken of CHATROOM_BACKGROUND_TOKENS) {
        const background = requiredToken(tokens, backgroundToken);
        const ratio = contrastRatio(muted, background);
        expect(
          ratio,
          ratioMessage(muted, backgroundToken, background, ratio)
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  );

  it.each(THEMES)(
    'keeps --chatroom-status-info at WCAG non-text 3:1 on every chatroom background ($name)',
    (theme) => {
      const tokens = readThemeTokens(theme);
      const statusInfo = requiredToken(tokens, '--chatroom-status-info');

      for (const backgroundToken of CHATROOM_BACKGROUND_TOKENS) {
        const background = requiredToken(tokens, backgroundToken);
        const ratio = contrastRatio(statusInfo, background);
        expect(
          ratio,
          ratioMessage(statusInfo, backgroundToken, background, ratio)
        ).toBeGreaterThanOrEqual(3);
      }
    }
  );
});

describe('type scale tokens in globals.css', () => {
  it('defines --text-label as 0.625rem in @theme inline', () => {
    const css = readFileSync(GLOBALS_CSS_PATH, 'utf-8');
    const themeInline = /@theme inline\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(themeInline).toContain('--text-label: 0.625rem;');
  });

  it('keeps the label below the section header at every Display Size preset', () => {
    const css = readFileSync(GLOBALS_CSS_PATH, 'utf-8');
    const labelRem = Number(/--text-label:\s*([0-9.]+)rem;/.exec(css)?.[1]);
    const headerRem = Number(/--text-sm:\s*([0-9.]+)rem;/.exec(css)?.[1]);
    expect(headerRem / labelRem).toBeGreaterThanOrEqual(1.4);
    for (const preset of UI_SCALE_PRESETS) {
      const rootPx = 16 * (preset / 100);
      const headerPx = headerRem * rootPx;
      const labelPx = labelRem * rootPx;
      expect(headerPx).toBeGreaterThan(labelPx);
      expect(headerPx / labelPx).toBeCloseTo(1.4, 6);
    }
  });

  it('keeps --text-xs at 12px because no 640px media query overrides the type scale', () => {
    const css = readFileSync(GLOBALS_CSS_PATH, 'utf-8');
    const mobileBlocks = [...css.matchAll(/@media\s*\(max-width:\s*640px\)\s*\{([\s\S]*?)\n\}/g)]
      .map((match) => match[1])
      .join('\n');
    expect(mobileBlocks).not.toContain('--text-');
    expect(/--text-xs:\s*([^;]+);/.exec(css)?.[1]?.trim()).toBe('0.75rem');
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
