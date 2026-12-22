import { describe, expect, test } from 'vitest';

import {
  mapMachineActionStreamAck,
  mapMachineActionStreamHead,
  mapMachineActionStreamPage,
} from './map-machine-action-stream.js';

function configRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'event-1',
    _creationTime: 123,
    machineId: 'machine-1',
    chatroomId: 'room-1',
    role: 'builder',
    agentType: 'remote',
    agentHarness: 'opencode-sdk',
    model: 'model-a',
    workingDir: '/repo/a',
    status: 'processed',
    createdAt: 456,
    seq: 7,
    processedAt: 900,
    ...overrides,
  };
}

describe('mapMachineActionStreamPage', () => {
  test('maps one configuration entry to the daemon contract fields', () => {
    expect(
      mapMachineActionStreamPage({
        entries: [{ seq: 7, kind: 'agent_config', event: configRow() }],
        hasMore: true,
      })
    ).toEqual({
      entries: [
        {
          seq: 7,
          kind: 'agent_config',
          event: {
            eventId: 'event-1',
            seq: 7,
            _creationTime: 123,
            machineId: 'machine-1',
            chatroomId: 'room-1',
            role: 'builder',
            agentType: 'remote',
            agentHarness: 'opencode-sdk',
            model: 'model-a',
            workingDir: '/repo/a',
          },
        },
      ],
      hasMore: true,
    });
  });

  test('fails when a configuration entry carries no stream position', () => {
    const { seq: _seq, ...withoutSeq } = configRow();
    expect(() =>
      mapMachineActionStreamPage({
        entries: [{ seq: 7, kind: 'agent_config', event: withoutSeq }],
        hasMore: false,
      })
    ).toThrow();
  });

  test('fails when the entry position disagrees with its event position', () => {
    expect(() =>
      mapMachineActionStreamPage({
        entries: [{ seq: 7, kind: 'agent_config', event: configRow({ seq: 8 }) }],
        hasMore: false,
      })
    ).toThrow(/does not match event seq/);
  });

  test('fails when an event position is not a non-negative integer', () => {
    expect(() =>
      mapMachineActionStreamPage({
        entries: [{ seq: 7, kind: 'agent_config', event: configRow({ seq: 7.5 }) }],
        hasMore: false,
      })
    ).toThrow(/seq/);
  });

  test('rejects an unknown entry kind', () => {
    expect(() =>
      mapMachineActionStreamPage({
        entries: [{ seq: 7, kind: 'agent_command', event: configRow() }],
        hasMore: false,
      })
    ).toThrow();
  });

  test('rejects unknown event fields and unknown page fields', () => {
    expect(() =>
      mapMachineActionStreamPage({
        entries: [{ seq: 7, kind: 'agent_config', event: configRow({ unexpected: true }) }],
        hasMore: false,
      })
    ).toThrow();
    expect(() =>
      mapMachineActionStreamPage({
        entries: [],
        hasMore: false,
        unexpected: true,
      })
    ).toThrow();
  });
});

describe('mapMachineActionStreamHead and acknowledgement', () => {
  test('parses the head and acknowledgement payloads', () => {
    expect(mapMachineActionStreamHead({ seq: 7, acknowledgedSeq: 5 })).toEqual({
      seq: 7,
      acknowledgedSeq: 5,
    });
    expect(mapMachineActionStreamAck({ acknowledgedSeq: 5 })).toEqual({ acknowledgedSeq: 5 });
  });

  test('rejects a negative or non-numeric position', () => {
    expect(() => mapMachineActionStreamHead({ seq: -1, acknowledgedSeq: 0 })).toThrow();
    expect(() => mapMachineActionStreamAck({ acknowledgedSeq: 'five' })).toThrow();
  });
});
