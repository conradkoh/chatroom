import { describe, expect, test } from 'vitest';

import { countRoleKeys, rolesInRoleKeys } from './role-scoped-keys.js';

describe('rolesInRoleKeys', () => {
  test('reads lowercased role names for one chatroom from both key shapes', () => {
    const keys = [
      'room-1:Planner',
      'room-1:planner:task-1',
      'room-1:builder:task-2',
      'room-2:reviewer',
      'room-10:tester',
    ];
    expect([...rolesInRoleKeys('room-1', keys)].sort()).toEqual(['builder', 'planner']);
  });

  test('returns no role for an empty key set', () => {
    expect([...rolesInRoleKeys('room-1', [])]).toEqual([]);
  });
});

describe('countRoleKeys', () => {
  const keys = [
    'room-1:planner',
    'room-1:planner:task-1',
    'room-1:planner:task-2',
    'room-1:planner2:task-1',
    'room-1:builder:task-1',
    'room-2:planner:task-1',
  ];

  test('counts the exact role key and its task-suffixed keys only', () => {
    expect(countRoleKeys('room-1', 'PLANNER', keys)).toBe(3);
  });

  test('does not count a longer role name with the same prefix', () => {
    expect(countRoleKeys('room-1', 'planner2', keys)).toBe(1);
    expect(countRoleKeys('room-1', 'builder', keys)).toBe(1);
  });

  test('returns zero when the role has no entries', () => {
    expect(countRoleKeys('room-1', 'reviewer', keys)).toBe(0);
  });
});
