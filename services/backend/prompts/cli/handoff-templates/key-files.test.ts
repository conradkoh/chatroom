/**
 * Key-file invariant: every role pair has one body file named
 * `<from>-<to>-code.ts` in its team's handoff-templates directory.
 *
 * The pair list comes from the role-owned catalogs, so this test cannot drift
 * from the contracts. The team is the directory, so a pair name never carries
 * the team.
 */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { listHandoffTemplatePairs } from './index';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const TEAMS_DIR = join(__dirname, '..', '..', 'teams');
const TEAMS = ['duo', 'solo', 'trio'] as const;

describe('handoff template key files', () => {
  for (const team of TEAMS) {
    for (const pair of listHandoffTemplatePairs(team)) {
      const file = `${pair.fromRole}-${pair.toRole}-code.ts`;
      test(`${team}: ${pair.fromRole} → ${pair.toRole} has one template`, () => {
        const path =
          pair.toRole === 'user'
            ? join(__dirname, '..', '..', 'utils', 'user-reply-template.ts')
            : join(TEAMS_DIR, team, 'handoff-templates', file);
        expect(existsSync(path)).toBe(true);
      });
    }
  }
});
