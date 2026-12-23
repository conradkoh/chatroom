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

function page(overrides: Record<string, unknown> = {}) {
  return {
    streamId: 'stream-1',
    entries: [{ seq: 7, kind: 'agent_config', event: configRow() }],
    hasMore: true,
    ...overrides,
  };
}

describe('mapMachineActionStreamPage', () => {
  test('maps one configuration entry to the daemon contract fields', () => {
    expect(mapMachineActionStreamPage(page())).toEqual({
      streamId: 'stream-1',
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

  test('accepts a null stream identity for a backend with no stream head', () => {
    expect(
      mapMachineActionStreamPage(page({ streamId: null, entries: [], hasMore: false }))
    ).toEqual({
      streamId: null,
      entries: [],
      hasMore: false,
    });
  });

  test('rejects a missing, empty, or non-string stream identity', () => {
    const { streamId: _streamId, ...withoutStreamId } = page();
    expect(() => mapMachineActionStreamPage(withoutStreamId)).toThrow();
    expect(() => mapMachineActionStreamPage(page({ streamId: '' }))).toThrow();
    expect(() => mapMachineActionStreamPage(page({ streamId: 7 }))).toThrow();
  });

  test('fails when a configuration entry carries no stream position', () => {
    const { seq: _seq, ...withoutSeq } = configRow();
    expect(() =>
      mapMachineActionStreamPage(
        page({ entries: [{ seq: 7, kind: 'agent_config', event: withoutSeq }] })
      )
    ).toThrow();
  });

  test('fails when the entry position disagrees with its event position', () => {
    expect(() =>
      mapMachineActionStreamPage(
        page({ entries: [{ seq: 7, kind: 'agent_config', event: configRow({ seq: 8 }) }] })
      )
    ).toThrow(/does not match event seq/);
  });

  test('fails when an event position is not a non-negative integer', () => {
    expect(() =>
      mapMachineActionStreamPage(
        page({ entries: [{ seq: 7, kind: 'agent_config', event: configRow({ seq: 7.5 }) }] })
      )
    ).toThrow(/seq/);
  });

  test('rejects an unknown entry kind', () => {
    expect(() =>
      mapMachineActionStreamPage(
        page({ entries: [{ seq: 7, kind: 'agent_command', event: configRow() }] })
      )
    ).toThrow();
  });

  test('rejects unknown event fields and unknown page fields', () => {
    expect(() =>
      mapMachineActionStreamPage(
        page({
          entries: [{ seq: 7, kind: 'agent_config', event: configRow({ unexpected: true }) }],
        })
      )
    ).toThrow();
    expect(() =>
      mapMachineActionStreamPage(page({ entries: [], hasMore: false, unexpected: true }))
    ).toThrow();
  });
});

describe('mapMachineActionStreamHead and acknowledgement', () => {
  test('parses the head and acknowledgement payloads with a stream identity', () => {
    expect(
      mapMachineActionStreamHead({ streamId: 'stream-1', seq: 7, acknowledgedSeq: 5 })
    ).toEqual({
      streamId: 'stream-1',
      seq: 7,
      acknowledgedSeq: 5,
    });
    expect(mapMachineActionStreamHead({ streamId: null, seq: 0, acknowledgedSeq: 0 })).toEqual({
      streamId: null,
      seq: 0,
      acknowledgedSeq: 0,
    });
    expect(mapMachineActionStreamAck({ streamId: 'stream-1', acknowledgedSeq: 5 })).toEqual({
      streamId: 'stream-1',
      acknowledgedSeq: 5,
    });
    expect(mapMachineActionStreamAck({ streamId: null, acknowledgedSeq: 0 })).toEqual({
      streamId: null,
      acknowledgedSeq: 0,
    });
  });

  test('rejects a missing, empty, or non-string stream identity', () => {
    expect(() => mapMachineActionStreamHead({ seq: 7, acknowledgedSeq: 5 })).toThrow();
    expect(() =>
      mapMachineActionStreamHead({ streamId: '', seq: 7, acknowledgedSeq: 5 })
    ).toThrow();
    expect(() => mapMachineActionStreamHead({ streamId: 7, seq: 7, acknowledgedSeq: 5 })).toThrow();
    expect(() => mapMachineActionStreamAck({ acknowledgedSeq: 5 })).toThrow();
    expect(() => mapMachineActionStreamAck({ streamId: '', acknowledgedSeq: 5 })).toThrow();
    expect(() => mapMachineActionStreamAck({ streamId: 7, acknowledgedSeq: 5 })).toThrow();
  });

  test('rejects a negative or non-numeric position', () => {
    expect(() =>
      mapMachineActionStreamHead({ streamId: 'stream-1', seq: -1, acknowledgedSeq: 0 })
    ).toThrow();
    expect(() =>
      mapMachineActionStreamAck({ streamId: 'stream-1', acknowledgedSeq: 'five' })
    ).toThrow();
  });
});
