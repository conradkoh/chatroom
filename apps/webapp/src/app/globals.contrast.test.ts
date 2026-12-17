import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Contrast contract for the chatroom tokens in globals.css.
 *
 * The test reads the hex values from the source of truth, so a token edit that
 * drops below the WCAG ratio fails here.
 */

const GLOBALS_CSS_PATH = path.resolve(__dirname, 'globals.css');

type Rgb = readonly [number, number, number];

interface Theme {
  readonly name: string;
  readonly selector: ':root' | '.dark';
}

const THEMES: readonly Theme[] = [
  { name: 'light', selector: ':root' },
  { name: 'dark', selector: '.dark' },
];

const TEXT_BACKGROUND_TOKENS = [
  '--chatroom-bg-primary',
  '--chatroom-bg-tertiary',
  '--chatroom-bg-hover',
] as const;

function readChatroomTokens(selector: Theme['selector']): Record<string, string> {
  const css = readFileSync(GLOBALS_CSS_PATH, 'utf-8');
  const escapedSelector = selector.replace('.', '\\.');
  const blockPattern = new RegExp(`(?:^|\\n)${escapedSelector}\\s*\\{([^}]*)\\}`, 'g');
  for (const match of css.matchAll(blockPattern)) {
    const body = match[1];
    if (!body.includes('--chatroom-bg-primary')) continue;
    const tokens: Record<string, string> = {};
    for (const declaration of body.matchAll(/(--chatroom-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
      tokens[declaration[1]] = declaration[2].trim();
    }
    return tokens;
  }
  throw new Error(`Missing ${selector} chatroom token block in globals.css`);
}

function requiredToken(tokens: Record<string, string>, name: string): string {
  const value = tokens[name];
  if (value === undefined) throw new Error(`Missing ${name} in globals.css`);
  return value;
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

describe('chatroom token contrast in globals.css', () => {
  it.each(THEMES)(
    'keeps --chatroom-text-muted at WCAG AA 4.5:1 on every chatroom background ($name)',
    ({ selector }) => {
      const tokens = readChatroomTokens(selector);
      const muted = requiredToken(tokens, '--chatroom-text-muted');

      for (const backgroundToken of TEXT_BACKGROUND_TOKENS) {
        const background = requiredToken(tokens, backgroundToken);
        const ratio = contrastRatio(muted, background);
        expect(
          ratio,
          `${muted} on ${backgroundToken} (${background}) is ${ratio.toFixed(2)}:1`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  );

  it.each(THEMES)(
    'keeps --chatroom-status-info at WCAG non-text 3:1 against --chatroom-bg-primary ($name)',
    ({ selector }) => {
      const tokens = readChatroomTokens(selector);
      const ratio = contrastRatio(
        requiredToken(tokens, '--chatroom-status-info'),
        requiredToken(tokens, '--chatroom-bg-primary')
      );
      expect(ratio).toBeGreaterThanOrEqual(3);
    }
  );
});
