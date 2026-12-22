/**
 * Static guard for the role-scoped daemon state inventory.
 *
 * Scans every owned service file for state declarations (`new Map`, `new Set`,
 * `Ref.make`, timer variables and timer calls) and fails when a declaration is
 * not classified in `ROLE_STATE_INVENTORY`. A new state holder must be given
 * a role-scoped reset method or an explicit `survives` reason.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  findStateDeclarationHolders,
  findUnclassifiedStateDeclarations,
  OWNED_STATE_FILE_LIST,
  ROLE_STATE_INVENTORY,
} from './test-fixtures/role-state-inventory.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../../../../', import.meta.url));

function readOwnedSources(): Record<string, string> {
  const sources: Record<string, string> = {};
  for (const file of OWNED_STATE_FILE_LIST) {
    sources[file] = readFileSync(`${REPO_ROOT}${file}`, 'utf8');
  }
  return sources;
}

describe('role state inventory', () => {
  test('every owned service file exists and declares state', () => {
    const sources = readOwnedSources();
    expect(Object.keys(sources)).toHaveLength(OWNED_STATE_FILE_LIST.length);
    for (const [file, source] of Object.entries(sources)) {
      expect(source.length, file).toBeGreaterThan(0);
      expect(findStateDeclarationHolders(source).length, file).toBeGreaterThan(0);
    }
  });

  test('classifies every state declaration in an owned service file', () => {
    expect(findUnclassifiedStateDeclarations(readOwnedSources())).toEqual([]);
  });

  test('fails when a new map, set, or timer declaration is not classified', () => {
    const sources = readOwnedSources();
    const file = OWNED_STATE_FILE_LIST[0];
    const source = sources[file];
    if (!source) throw new Error('owned source missing');
    sources[file] = `${source}
const sneakyRoleState = new Map<string, string>();
private readonly sneakyRoleSet = new Set<string>();
let sneakyRoleTimer: ReturnType<typeof setTimeout> | undefined;
const sneakyInterval = setInterval(() => undefined, 1000);
`;

    expect(findUnclassifiedStateDeclarations(sources)).toEqual([
      { file, holder: 'sneakyInterval' },
      { file, holder: 'sneakyRoleSet' },
      { file, holder: 'sneakyRoleState' },
      { file, holder: 'sneakyRoleTimer' },
    ]);
  });

  test('every surviving holder states why it survives', () => {
    const missingReasons = ROLE_STATE_INVENTORY.filter(
      (entry) => entry.reset === 'survives' && !entry.reason.trim()
    );
    expect(missingReasons).toEqual([]);
  });

  test('covers both reset paths and the surviving stores', () => {
    const resets = new Set(ROLE_STATE_INVENTORY.map((entry) => entry.reset));
    expect(resets).toEqual(
      new Set([
        'clearRoleDeliveryState',
        'resetRole',
        'apm.reset',
        'resetDeliveryState',
        'survives',
      ])
    );
    const services = new Set(ROLE_STATE_INVENTORY.map((entry) => entry.service));
    expect(services).toEqual(
      new Set([
        'TaskService',
        'AgentWorkManager',
        'AgentProcessManager',
        'RoleDeliveryState',
        'TaskHandoffRepository',
        'TaskStateRepository',
        'MachineActionStream',
      ])
    );
  });
});
