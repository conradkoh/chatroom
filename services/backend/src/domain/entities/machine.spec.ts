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
