import { describe, expect, it } from 'vitest';

import {
  filterRowsByRoleSearch,
  normalizeAgentRoleSearch,
  sectionRowsForSidebarOrder,
} from './presetEditorRows';
import type { PresetEditorSeedRow } from '../types/modelPresets';

const remote = (role: string, optional = false): PresetEditorSeedRow => ({
  role,
  agentType: 'remote',
  agentHarness: 'pi-sdk',
  model: 'provider/model-a',
  optional,
});

const roles = (rows: readonly PresetEditorSeedRow[]) => rows.map((row) => row.role);

describe('sectionRowsForSidebarOrder', () => {
  it('keeps permanent rows in authored order and orders ephemeral rows by sidebar class', () => {
    const { permanentRows, ephemeralRows } = sectionRowsForSidebarOrder([
      remote('prompt-engineer', true),
      remote('prime'),
      remote('reviewer', true),
      remote('coordinator'),
      remote('architect', true),
      remote('researcher', true),
    ]);

    expect(roles(permanentRows)).toEqual(['prime', 'coordinator']);
    expect(roles(ephemeralRows)).toEqual([
      'architect',
      'researcher',
      'reviewer',
      'prompt-engineer',
    ]);
  });

  it('returns an empty ephemeral section when no row is optional', () => {
    const { permanentRows, ephemeralRows } = sectionRowsForSidebarOrder([
      remote('coordinator'),
      remote('prime'),
    ]);

    expect(roles(permanentRows)).toEqual(['coordinator', 'prime']);
    expect(ephemeralRows).toEqual([]);
  });

  it('returns an empty permanent section when every row is optional', () => {
    const { permanentRows, ephemeralRows } = sectionRowsForSidebarOrder([
      remote('reviewer', true),
      remote('architect', true),
    ]);

    expect(permanentRows).toEqual([]);
    expect(roles(ephemeralRows)).toEqual(['architect', 'reviewer']);
  });

  it('returns two empty sections for no rows', () => {
    expect(sectionRowsForSidebarOrder([])).toEqual({ permanentRows: [], ephemeralRows: [] });
  });
});

describe('normalizeAgentRoleSearch', () => {
  it('trims surrounding whitespace and lowercases', () => {
    expect(normalizeAgentRoleSearch('  PRIM ')).toBe('prim');
  });

  it('normalizes a whitespace-only search to empty', () => {
    expect(normalizeAgentRoleSearch('   ')).toBe('');
    expect(normalizeAgentRoleSearch('')).toBe('');
  });
});

describe('filterRowsByRoleSearch', () => {
  const rows = [remote('coordinator'), remote('prime'), remote('architect', true)];

  it('returns every row for an empty normalized query', () => {
    expect(roles(filterRowsByRoleSearch(rows, ''))).toEqual(['coordinator', 'prime', 'architect']);
  });

  it('matches a case-insensitive role substring and keeps authored order', () => {
    expect(roles(filterRowsByRoleSearch(rows, 'prim'))).toEqual(['prime']);
    expect(roles(filterRowsByRoleSearch(rows, 'o'))).toEqual(['coordinator']);
  });

  it('matches ephemeral rows by role as well', () => {
    expect(filterRowsByRoleSearch(rows, 'arch')).toEqual([rows[2]]);
  });

  it('returns no rows when no role contains the query', () => {
    expect(filterRowsByRoleSearch(rows, 'zzz')).toEqual([]);
  });

  it('does not mutate or reorder the input rows', () => {
    filterRowsByRoleSearch(rows, 'prim');
    expect(roles(rows)).toEqual(['coordinator', 'prime', 'architect']);
  });
});
