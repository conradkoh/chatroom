import { ConvexError } from 'convex/values';
import { describe, expect, it } from 'vitest';

import {
  blockedReasonCopy,
  breakoutClaimLabel,
  breakoutErrorCode,
  cannotSendCopy,
  CHECKING_AVAILABILITY_REASON,
  createDisabledReason,
  createErrorCopy,
  CREATE_ERROR_FALLBACK,
  providerCredentialLines,
  dockerShortReason,
  featureNoticeCopy,
  lifecycleErrorCopy,
  LIFECYCLE_ERROR_FALLBACK,
  MACHINE_NOT_SEED_MACHINE_REASON,
  provisioningStepCopy,
  restartDisabledReason,
  restartErrorCopy,
  RESTART_ERROR_FALLBACK,
  retiredReasonCopy,
} from './breakoutCopy';
import type { BreakoutAvailability, BreakoutRoomRow } from './breakoutCopy';

const MACHINE = 'laptop-m2';
const CAP_INPUT = {
  machineName: MACHINE,
  runningRoomNames: ['Breakout 1', 'Breakout 2', 'Breakout 3'],
  runningCap: 3,
};

function availability(overrides: Partial<BreakoutAvailability> = {}): BreakoutAvailability {
  return {
    parentChatroomId: 'parent-1' as never,
    machineId: MACHINE,
    machineName: MACHINE,
    dockerState: 'ready',
    machineOnline: true,
    runningCount: 0,
    runningCap: 3,
    runningRoomNames: [],
    activeCount: 0,
    activeCap: 20,
    canCreate: true,
    credentials: {
      anthropic: { configured: true },
      opencode: { configured: false },
    },
    credentialCommands: {
      anthropic: 'chatroom machine breakout-credential set',
      opencode: 'chatroom machine breakout-credential set --provider opencode',
    },
    ...overrides,
  };
}

describe('blockedReasonCopy', () => {
  it('renders the exact copy for all nine blocked reasons', () => {
    expect(blockedReasonCopy('parent_no_primary_workspace', CAP_INPUT)).toBe(
      'This chatroom has no primary workspace. Select a workspace first.'
    );
    expect(blockedReasonCopy('parent_archived', CAP_INPUT)).toBe(
      'This chatroom is archived, so new breakout rooms cannot be created. Existing rooms stay readable.'
    );
    expect(blockedReasonCopy('machine_offline', CAP_INPUT)).toBe(
      'laptop-m2 is offline. Rooms can be created when it reconnects.'
    );
    expect(blockedReasonCopy('docker_not_installed', CAP_INPUT)).toBe(
      'Docker is not installed on laptop-m2. Install Docker, then refresh.'
    );
    expect(blockedReasonCopy('docker_engine_down', CAP_INPUT)).toBe(
      'Docker is installed on laptop-m2, but its engine is not responding. Start Docker, then refresh.'
    );
    expect(blockedReasonCopy('docker_unknown', CAP_INPUT)).toBe(
      "Docker status on laptop-m2 is not known yet. Refresh the machine's capabilities."
    );
    expect(blockedReasonCopy('no_breakout_credential', CAP_INPUT)).toBe(
      'No breakout credential is stored on laptop-m2. Store a Claude token or an OpenCode key.'
    );
    expect(blockedReasonCopy('running_cap_reached', CAP_INPUT)).toBe(
      'laptop-m2 already runs 3 breakout rooms: Breakout 1, Breakout 2, Breakout 3. Stop or retire one to create another.'
    );
    expect(blockedReasonCopy('active_cap_reached', CAP_INPUT)).toBe(
      'This chatroom already has 20 active breakout rooms. Retire one to create another.'
    );
  });
});

describe('createDisabledReason', () => {
  it('is null exactly when canCreate is true', () => {
    expect(createDisabledReason(availability())).toBeNull();
  });

  it('renders the blocked-reason copy when a reason is present', () => {
    expect(
      createDisabledReason(availability({ canCreate: false, blockedReason: 'docker_engine_down' }))
    ).toBe(
      'Docker is installed on laptop-m2, but its engine is not responding. Start Docker, then refresh.'
    );
  });

  it('falls back to the create error copy when canCreate is false with no reason', () => {
    expect(createDisabledReason(availability({ canCreate: false }))).toBe(CREATE_ERROR_FALLBACK);
  });
});

function roomRow(machineId = MACHINE): BreakoutRoomRow {
  return {
    chatroomId: 'room-1' as never,
    name: 'Breakout 1',
    teamStructureId: 'duo',
    teamName: 'duo',
    machineId,
    machineName: 'laptop-m2',
    machineOnline: true,
    lifecycle: 'stopped',
    displayStatus: 'stopped',
    needsUser: false,
    attentionReasons: [],
    createdAt: 1,
    lifecycleUpdatedAt: 1,
  };
}

describe('restartDisabledReason', () => {
  it('refuses a room whose machine is not the parent seed machine', () => {
    expect(restartDisabledReason(roomRow('machine-2'), availability())).toBe(
      MACHINE_NOT_SEED_MACHINE_REASON
    );
  });

  it('allows a room on the seed machine when the parent is ready', () => {
    expect(restartDisabledReason(roomRow(), availability())).toBeNull();
  });

  it('keeps the parent-level reason for every other blocker', () => {
    expect(
      restartDisabledReason(
        roomRow(),
        availability({ canCreate: false, blockedReason: 'machine_offline' })
      )
    ).toBe('laptop-m2 is offline. Rooms can be created when it reconnects.');
  });

  it('does not disable a restart at the active cap, which gates creation only', () => {
    expect(
      restartDisabledReason(
        roomRow(),
        availability({ canCreate: false, blockedReason: 'active_cap_reached' })
      )
    ).toBeNull();
  });

  it('waits for availability', () => {
    expect(restartDisabledReason(roomRow(), undefined)).toBe(CHECKING_AVAILABILITY_REASON);
  });
});

describe('cannotSendCopy', () => {
  it('renders the exact copy for each reason', () => {
    expect(cannotSendCopy('retired', null)).toBe(
      'This room is retired and read-only. Its history is kept.'
    );
    expect(cannotSendCopy('parent_archived', null)).toBe(
      'The parent chatroom is archived. This room is read-only.'
    );
    expect(cannotSendCopy('machine_offline', 'laptop-m2')).toBe(
      'laptop-m2 is offline. Messages can be sent when it reconnects.'
    );
    expect(cannotSendCopy('machine_offline', null)).toBe(
      'This machine is offline. Messages can be sent when it reconnects.'
    );
    expect(cannotSendCopy('starting', null)).toBe(
      'This room is starting. You can send messages once it is running.'
    );
  });
});

describe('lifecycleErrorCopy', () => {
  it('maps each designed lifecycle code', () => {
    expect(lifecycleErrorCopy('BREAKOUT_SEED_FAILED')).toBe(
      'Could not copy the parent workspace. Restart the room to try again.'
    );
    expect(lifecycleErrorCopy('BREAKOUT_IMAGE_UNAVAILABLE')).toBe(
      'The runtime image could not be pulled. Check Docker and your network, then restart the room.'
    );
    expect(lifecycleErrorCopy('BREAKOUT_CONTAINER_START_FAILED')).toBe(
      'The container did not start. Restart the room to try again.'
    );
    expect(lifecycleErrorCopy('BREAKOUT_CONTAINER_NAME_CONFLICT')).toBe(
      "Another container already uses this room's name. Remove it in Docker, then restart the room."
    );
  });

  it('uses the documented default for an unknown code, undefined, and the gateway code', () => {
    expect(lifecycleErrorCopy('BREAKOUT_GATEWAY_UNAVAILABLE')).toBe(LIFECYCLE_ERROR_FALLBACK);
    expect(lifecycleErrorCopy('SOMETHING_ELSE')).toBe(LIFECYCLE_ERROR_FALLBACK);
    expect(lifecycleErrorCopy(undefined)).toBe(LIFECYCLE_ERROR_FALLBACK);
  });
});

describe('provisioningStepCopy', () => {
  it('renders every step and the starting default', () => {
    expect(provisioningStepCopy('seeding')).toBe('Copying workspace…');
    expect(provisioningStepCopy('pulling_image')).toBe('Pulling runtime image…');
    expect(provisioningStepCopy('starting_container')).toBe('Starting container…');
    expect(provisioningStepCopy(undefined)).toBe('Starting…');
  });
});

describe('dockerShortReason', () => {
  it('renders every docker state', () => {
    expect(dockerShortReason('not_installed')).toBe('Docker not installed');
    expect(dockerShortReason('engine_down')).toBe('Docker engine not responding');
    expect(dockerShortReason('unknown')).toBe('Docker status unknown');
    expect(dockerShortReason('ready')).toBe('Docker ready');
  });
});

describe('restartErrorCopy', () => {
  it('maps credential and cap refusals and defaults otherwise', () => {
    expect(restartErrorCopy('BREAKOUT_HARNESS_CREDENTIAL_MISSING')).toBe(
      'This harness has no stored credential on the machine. Store one with `chatroom machine breakout-credential set`.'
    );
    expect(restartErrorCopy('BREAKOUT_UNKNOWN_CODE')).toBe(RESTART_ERROR_FALLBACK);
    expect(restartErrorCopy('BREAKOUT_RUNNING_CAP_REACHED')).toBe(
      'This machine already runs the maximum number of breakout rooms. Stop or retire one to create another.'
    );
    expect(restartErrorCopy('BREAKOUT_ROOM_RETIRED')).toBe(RESTART_ERROR_FALLBACK);
    expect(restartErrorCopy(undefined)).toBe(RESTART_ERROR_FALLBACK);
    expect(restartErrorCopy('BREAKOUT_MACHINE_NOT_SEED_MACHINE')).toBe(
      MACHINE_NOT_SEED_MACHINE_REASON
    );
  });

  it('maps the room-image harness refusal', () => {
    expect(restartErrorCopy('BREAKOUT_HARNESS_UNSUPPORTED')).toBe(
      'The room image on this machine cannot run the chosen harness. Retire the room and create it again.'
    );
  });
});

describe('createErrorCopy', () => {
  it('maps every create-refusal code and the default', () => {
    expect(createErrorCopy('BREAKOUT_DOCKER_NOT_READY')).toBe(
      'Docker is not ready on this machine. Check the notice above.'
    );
    expect(createErrorCopy('BREAKOUT_HARNESS_CREDENTIAL_MISSING')).toBe(
      'This harness has no stored credential on the machine. Store one with `chatroom machine breakout-credential set`.'
    );
    expect(createErrorCopy('BREAKOUT_UNKNOWN_CODE')).toBe(CREATE_ERROR_FALLBACK);
    expect(createErrorCopy('BREAKOUT_RUNNING_CAP_REACHED')).toBe(
      'This machine already runs the maximum number of breakout rooms. Stop or retire one to create another.'
    );
    expect(createErrorCopy('BREAKOUT_ACTIVE_CAP_REACHED')).toBe(
      'This chatroom already has 20 active breakout rooms. Retire one to create another.'
    );
    expect(createErrorCopy('BREAKOUT_PARENT_NO_PRIMARY_WORKSPACE')).toBe(
      'This chatroom has no primary workspace. Select a workspace first.'
    );
    expect(createErrorCopy('BREAKOUT_MACHINE_OFFLINE')).toBe(
      'The machine is offline. Try again when it reconnects.'
    );
    expect(createErrorCopy('BREAKOUT_PARENT_ARCHIVED')).toBe(
      'This chatroom is archived, so new breakout rooms cannot be created.'
    );
    expect(createErrorCopy('SOMETHING_ELSE')).toBe(CREATE_ERROR_FALLBACK);
    expect(createErrorCopy(undefined)).toBe(CREATE_ERROR_FALLBACK);
  });

  it('maps the room-image harness refusal', () => {
    expect(createErrorCopy('BREAKOUT_HARNESS_UNSUPPORTED')).toBe(
      'The room image on this machine cannot run the chosen harness. Retire the room and create it again.'
    );
  });

  it('has copy for every refusal the room start path can produce', () => {
    for (const code of [
      'BREAKOUT_DOCKER_NOT_READY',
      'BREAKOUT_HARNESS_CREDENTIAL_MISSING',
      'BREAKOUT_HARNESS_UNSUPPORTED',
      'BREAKOUT_RUNNING_CAP_REACHED',
      'BREAKOUT_ACTIVE_CAP_REACHED',
      'BREAKOUT_PARENT_NO_PRIMARY_WORKSPACE',
      'BREAKOUT_MACHINE_OFFLINE',
      'BREAKOUT_PARENT_ARCHIVED',
    ]) {
      expect(createErrorCopy(code)).not.toBe(CREATE_ERROR_FALLBACK);
    }
    for (const code of [
      'BREAKOUT_HARNESS_CREDENTIAL_MISSING',
      'BREAKOUT_HARNESS_UNSUPPORTED',
      'BREAKOUT_RUNNING_CAP_REACHED',
      'BREAKOUT_MACHINE_NOT_SEED_MACHINE',
    ]) {
      expect(restartErrorCopy(code)).not.toBe(RESTART_ERROR_FALLBACK);
    }
  });
});

describe('breakoutErrorCode', () => {
  it('reads the code from a ConvexError payload and ignores anything else', () => {
    expect(
      breakoutErrorCode(new ConvexError({ code: 'BREAKOUT_DOCKER_NOT_READY', message: 'x' }))
    ).toBe('BREAKOUT_DOCKER_NOT_READY');
    expect(breakoutErrorCode(new Error('boom'))).toBeUndefined();
    expect(breakoutErrorCode(undefined)).toBeUndefined();
  });
});

describe('retiredReasonCopy and featureNoticeCopy', () => {
  it('renders the retired reason and the two feature notices', () => {
    expect(retiredReasonCopy('user')).toBe('retired');
    expect(retiredReasonCopy('machine_deleted')).toBe('retired with its machine');
    expect(featureNoticeCopy('processes')).toBe(
      "Commands can't run in breakout rooms. Run them in the parent chatroom."
    );
    expect(featureNoticeCopy('agentic')).toBe(
      "Agentic queries aren't available in breakout rooms."
    );
  });
});

describe('deploy claim copy', () => {
  it('builds the parent backlog claim label from the stored room name', () => {
    expect(breakoutClaimLabel('Breakout 1')).toBe('In breakout: Breakout 1');
  });

  it('maps the deploy refusal codes', () => {
    expect(createErrorCopy('BACKLOG_ITEM_ALREADY_CLAIMED')).toBe(
      'This backlog item is already deployed in a breakout room.'
    );
    expect(createErrorCopy('INVALID_ITEM_STATUS')).toBe(
      'Only an item in the backlog can be deployed.'
    );
    expect(createErrorCopy('CONTENT_EMPTY')).toBe(
      'This backlog item has no content to send to the room.'
    );
    expect(createErrorCopy('CHATROOM_NOT_ACTIVE')).toBe(
      'The room is not active, so the backlog item could not be sent.'
    );
  });
});

describe('providerCredentialLines', () => {
  const NONE = { configured: false };
  it('lists both providers, in provider order, when both are stored', () => {
    expect(
      providerCredentialLines(
        { anthropic: { configured: true }, opencode: { configured: true } },
        'laptop-m2'
      )
    ).toEqual([
      { provider: 'anthropic', text: 'Claude token: stored on laptop-m2' },
      { provider: 'opencode', text: 'OpenCode key: stored on laptop-m2' },
    ]);
  });

  it('lists only the OpenCode key on an OpenCode-only machine', () => {
    expect(
      providerCredentialLines({ anthropic: NONE, opencode: { configured: true } }, 'laptop-m2')
    ).toEqual([{ provider: 'opencode', text: 'OpenCode key: stored on laptop-m2' }]);
  });

  it('is empty when neither provider is stored', () => {
    expect(providerCredentialLines({ anthropic: NONE, opencode: NONE }, 'laptop-m2')).toEqual([]);
  });

  it('names this machine when the machine name is unknown', () => {
    expect(
      providerCredentialLines({ anthropic: { configured: true }, opencode: NONE }, null)
    ).toEqual([{ provider: 'anthropic', text: 'Claude token: stored on this machine' }]);
  });
});
