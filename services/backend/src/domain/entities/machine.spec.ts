/**
 * Machine entity — unit tests.
 *
 * The validators are schema boundaries, so a value in the tuple and a value in
 * the stored row must agree. Each test pins the expected literals by hand, so an
 * edit to the tuple alone fails the test.
 */

import { describe, expect, test } from 'vitest';

import {
  ephemeralFleetStateValidator,
  isValidFleetCreatedAt,
  isValidFleetImage,
  isValidMachineId,
  machineTypeValidator,
  normalizeMachineType,
} from './machine';

describe('machineTypeValidator', () => {
  test('members match the documented machine kinds', () => {
    const members = machineTypeValidator.members as readonly { value: string }[];
    expect(members.map((member) => member.value)).toEqual(['registered', 'ephemeral']);
  });
});

describe('ephemeralFleetStateValidator', () => {
  test('members match the documented fleet states', () => {
    const members = ephemeralFleetStateValidator.members as readonly { value: string }[];
    expect(members.map((member) => member.value)).toEqual(['running', 'stopped']);
  });
});

describe('normalizeMachineType', () => {
  test('reads an untyped row as registered', () => {
    expect(normalizeMachineType(undefined)).toBe('registered');
  });

  test('keeps a stored ephemeral kind', () => {
    expect(normalizeMachineType('ephemeral')).toBe('ephemeral');
  });
});

describe('isValidMachineId', () => {
  test('accepts one character and 128 characters', () => {
    expect(isValidMachineId('m')).toBe(true);
    expect(isValidMachineId('m'.repeat(128))).toBe(true);
  });

  test('refuses an empty id and 129 characters', () => {
    expect(isValidMachineId('')).toBe(false);
    expect(isValidMachineId('m'.repeat(129))).toBe(false);
  });
});

describe('isValidFleetImage', () => {
  test('accepts one character and 512 characters', () => {
    expect(isValidFleetImage('i')).toBe(true);
    expect(isValidFleetImage('i'.repeat(512))).toBe(true);
  });

  test('refuses an empty image and 513 characters', () => {
    expect(isValidFleetImage('')).toBe(false);
    expect(isValidFleetImage('i'.repeat(513))).toBe(false);
  });
});

describe('isValidFleetCreatedAt', () => {
  const now = Date.UTC(2026, 11, 10, 12);

  test('accepts a positive integer at or before now', () => {
    expect(isValidFleetCreatedAt(now - 60_000, now)).toBe(true);
    expect(isValidFleetCreatedAt(now, now)).toBe(true);
  });

  test('accepts five minutes ahead and refuses six', () => {
    expect(isValidFleetCreatedAt(now + 5 * 60_000, now)).toBe(true);
    expect(isValidFleetCreatedAt(now + 6 * 60_000, now)).toBe(false);
  });

  test('refuses zero, a negative value and a fractional value', () => {
    expect(isValidFleetCreatedAt(0, now)).toBe(false);
    expect(isValidFleetCreatedAt(-1, now)).toBe(false);
    expect(isValidFleetCreatedAt(now - 0.5, now)).toBe(false);
  });
});
