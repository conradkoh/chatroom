import { beforeEach, describe, expect, test } from 'vitest';

import {
  createRestartOrchestratorInFlight,
  type RestartOrchestratorInFlight,
} from './restart-orchestrator.js';

describe('restart-orchestrator-in-flight', () => {
  let inFlight: RestartOrchestratorInFlight;

  beforeEach(() => {
    inFlight = createRestartOrchestratorInFlight();
  });

  test('mark sets in-flight for role', () => {
    inFlight.mark('room_1', 'builder', 'corr-1');
    expect(inFlight.isInFlight('room_1', 'builder')).toBe(true);
  });

  test('clear removes in-flight for role', () => {
    inFlight.mark('room_1', 'builder', 'corr-1');
    inFlight.clear('room_1', 'builder', 'corr-1');
    expect(inFlight.isInFlight('room_1', 'builder')).toBe(false);
  });

  test('clear with wrong correlationId does not clear', () => {
    inFlight.mark('room_1', 'builder', 'corr-1');
    inFlight.clear('room_1', 'builder', 'wrong-corr');
    expect(inFlight.isInFlight('room_1', 'builder')).toBe(true);
  });

  test('clear without correlationId always clears', () => {
    inFlight.mark('room_1', 'builder', 'corr-1');
    inFlight.clear('room_1', 'builder');
    expect(inFlight.isInFlight('room_1', 'builder')).toBe(false);
  });

  test('is case-insensitive for role', () => {
    inFlight.mark('room_1', 'Builder', 'corr-1');
    expect(inFlight.isInFlight('room_1', 'builder')).toBe(true);
    expect(inFlight.isInFlight('room_1', 'BUILDER')).toBe(true);
  });

  test('different role is not in-flight', () => {
    inFlight.mark('room_1', 'builder', 'corr-1');
    expect(inFlight.isInFlight('room_1', 'planner')).toBe(false);
  });

  test('separate instances do not share state', () => {
    inFlight.mark('room_1', 'builder', 'corr-1');
    expect(createRestartOrchestratorInFlight().isInFlight('room_1', 'builder')).toBe(false);
  });
});
