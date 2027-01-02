import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { headerIconButtonClassName } from './headerIconButtonStyles';

const SRC_ROOT = path.resolve(__dirname, '../..');
const SHARED_STYLES_PATH = 'components/ui/headerIconButtonStyles.ts';
const HEADER_ICON_GEOMETRY =
  'w-8 h-8 flex items-center justify-center cursor-pointer transition-all duration-100';

function listProductionSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return listProductionSources(fullPath);
    if (!/\.(ts|tsx)$/.test(entry.name)) return [];
    if (/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) return [];
    return [fullPath];
  });
}

describe('headerIconButtonStyles', () => {
  it('includes the header geometry and the selection guard', () => {
    expect(headerIconButtonClassName).toContain(HEADER_ICON_GEOMETRY);
    expect(headerIconButtonClassName).toContain('select-none');
    expect(headerIconButtonClassName).toContain('[-webkit-touch-callout:none]');
  });

  it('is the only file that defines the header icon geometry', () => {
    const definingFiles = listProductionSources(SRC_ROOT)
      .filter((filePath) => readFileSync(filePath, 'utf-8').includes(HEADER_ICON_GEOMETRY))
      .map((filePath) => path.relative(SRC_ROOT, filePath).split(path.sep).join('/'));

    expect(definingFiles).toEqual([SHARED_STYLES_PATH]);
  });
});
