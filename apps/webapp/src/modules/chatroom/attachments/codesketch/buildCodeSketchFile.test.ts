import { describe, expect, test } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';

import { buildCodeSketchZip, codeSketchDownloadName } from './buildCodeSketchFile';

describe('buildCodeSketchZip', () => {
  test('unzips to both paths with contents', () => {
    const bytes = buildCodeSketchZip([
      { path: 'src/auth/login.ts', content: 'export function login() {}' },
      { path: 'src/auth/session.ts', content: 'export const TTL = 60;' },
    ]);
    const out = unzipSync(bytes);
    expect(Object.keys(out).sort()).toEqual(['src/auth/login.ts', 'src/auth/session.ts']);
    expect(strFromU8(out['src/auth/login.ts']!)).toBe('export function login() {}');
    expect(strFromU8(out['src/auth/session.ts']!)).toBe('export const TTL = 60;');
  });
  test('download name ends with .codesketch', () => {
    expect(codeSketchDownloadName('Auth redesign').endsWith('.codesketch')).toBe(true);
    expect(codeSketchDownloadName('').endsWith('.codesketch')).toBe(true);
  });
});
