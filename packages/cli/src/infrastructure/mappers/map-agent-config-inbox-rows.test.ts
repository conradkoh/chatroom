import { describe, expect, test } from 'vitest';

import {
  mapAgentConfigInboxRows,
  mapAgentConfigStreamRows,
} from './map-agent-config-inbox-rows.js';

describe('mapAgentConfigInboxRows', () => {
  test('accepts a Convex document including system creation time', () => {
    expect(
      mapAgentConfigInboxRows([
        {
          _id: 'event-1',
          _creationTime: 123,
          machineId: 'machine-1',
          chatroomId: 'room-1',
          role: 'builder',
          agentType: 'remote',
          agentHarness: 'codex-sdk',
          model: 'model-1',
          workingDir: '/workspace',
          status: 'pending',
          createdAt: 456,
        },
      ])
    ).toEqual([
      {
        eventId: 'event-1',
        _creationTime: 123,
        machineId: 'machine-1',
        chatroomId: 'room-1',
        role: 'builder',
        agentType: 'remote',
        agentHarness: 'codex-sdk',
        model: 'model-1',
        workingDir: '/workspace',
        status: 'pending',
        createdAt: 456,
      },
    ]);
  });

  test('accepts processed rows without leaking transport bookkeeping', () => {
    expect(
      mapAgentConfigInboxRows([
        {
          _id: 'event-1',
          _creationTime: 123,
          machineId: 'machine-1',
          chatroomId: 'room-1',
          role: 'builder',
          agentType: 'remote',
          agentHarness: 'codex-sdk',
          model: 'model-1',
          workingDir: '/workspace',
          status: 'processed',
          createdAt: 456,
          processedAt: 900,
        },
      ])
    ).toEqual([
      {
        eventId: 'event-1',
        _creationTime: 123,
        machineId: 'machine-1',
        chatroomId: 'room-1',
        role: 'builder',
        agentType: 'remote',
        agentHarness: 'codex-sdk',
        model: 'model-1',
        workingDir: '/workspace',
        status: 'processed',
        createdAt: 456,
      },
    ]);
  });

  test('keeps the stream position when the row carries a seq', () => {
    expect(
      mapAgentConfigInboxRows([
        {
          _id: 'event-1',
          _creationTime: 123,
          machineId: 'machine-1',
          chatroomId: 'room-1',
          role: 'builder',
          agentType: 'remote',
          agentHarness: 'codex-sdk',
          model: 'model-1',
          workingDir: '/workspace',
          status: 'pending',
          createdAt: 456,
          seq: 7,
        },
      ])
    ).toMatchObject([{ eventId: 'event-1', seq: 7 }]);
  });

  test('rejects genuinely unknown fields', () => {
    expect(() =>
      mapAgentConfigInboxRows([
        {
          _id: 'event-1',
          _creationTime: 123,
          machineId: 'machine-1',
          chatroomId: 'room-1',
          role: 'builder',
          agentType: 'remote',
          agentHarness: 'codex-sdk',
          model: 'model-1',
          workingDir: '/workspace',
          status: 'pending',
          createdAt: 456,
          unexpectedField: true,
        },
      ])
    ).toThrow(/unexpectedField/);
  });
});

describe('mapAgentConfigStreamRows', () => {
  test('maps cursor rows with their stream position', () => {
    expect(
      mapAgentConfigStreamRows([
        {
          _id: 'event-1',
          _creationTime: 123,
          machineId: 'machine-1',
          chatroomId: 'room-1',
          role: 'builder',
          agentType: 'remote',
          agentHarness: 'codex-sdk',
          model: 'model-1',
          workingDir: '/workspace',
          status: 'processed',
          createdAt: 456,
          seq: 7,
          processedAt: 900,
        },
      ])
    ).toEqual([
      {
        eventId: 'event-1',
        _creationTime: 123,
        machineId: 'machine-1',
        chatroomId: 'room-1',
        role: 'builder',
        agentType: 'remote',
        agentHarness: 'codex-sdk',
        model: 'model-1',
        workingDir: '/workspace',
        status: 'processed',
        createdAt: 456,
        seq: 7,
      },
    ]);
  });

  test('fails when a cursor row carries no stream position', () => {
    expect(() =>
      mapAgentConfigStreamRows([
        {
          _id: 'event-1',
          _creationTime: 123,
          machineId: 'machine-1',
          chatroomId: 'room-1',
          role: 'builder',
          agentType: 'remote',
          agentHarness: 'codex-sdk',
          model: 'model-1',
          workingDir: '/workspace',
          status: 'pending',
          createdAt: 456,
        },
      ])
    ).toThrow();
  });
});
