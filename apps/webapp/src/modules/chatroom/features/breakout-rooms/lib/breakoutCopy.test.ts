import { BREAKOUT_LIFECYCLE_ERROR_CODES } from '@workspace/backend/src/domain/entities/breakout-room';
import { ConvexError } from 'convex/values';
import { describe, expect, it } from 'vitest';

import {
  blockedReasonCopy,
  breakoutSetupHeadline,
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
  lifecycleErrorRemedy,
  LIFECYCLE_ERROR_FALLBACK,
  MACHINE_NOT_SEED_MACHINE_REASON,
  provisioningStepCopy,
  restartDisabledReason,
  restartErrorCopy,
  RESTART_ERROR_FALLBACK,
  retiredReasonCopy,
  failedDuringStageCopy,
  stageElapsedCopy,
  stalledReasonCopy,
} from './breakoutCopy';
import type {
  BreakoutAvailability,
  BreakoutLifecycleRemedy,
  BreakoutRoomRow,
} from './breakoutCopy';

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

  it('lists no more room names than the running cap', () => {
    expect(
      blockedReasonCopy('running_cap_reached', {
        machineName: MACHINE,
        runningRoomNames: ['a', 'b', 'c', 'd'],
        runningCap: 3,
      })
    ).toBe(
      'laptop-m2 already runs 3 breakout rooms: a, b, c. Stop or retire one to create another.'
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

  it('subtracts a provisioning room from a full running cap', () => {
    const full = availability({
      canCreate: false,
      blockedReason: 'running_cap_reached',
      runningCount: 3,
      runningCap: 3,
    });
    expect(
      restartDisabledReason({ machineId: MACHINE, lifecycle: 'provisioning' }, full)
    ).toBeNull();
    expect(restartDisabledReason({ machineId: MACHINE, lifecycle: 'failed' }, full)).toBe(
      blockedReasonCopy('running_cap_reached', {
        machineName: MACHINE,
        runningRoomNames: [],
        runningCap: 3,
      })
    );
    expect(
      restartDisabledReason(
        { machineId: MACHINE, lifecycle: 'provisioning' },
        { ...full, runningCount: 4 }
      )
    ).not.toBeNull();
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

  it('shows actionable admission refusal copy', () => {
    expect(lifecycleErrorCopy('BREAKOUT_DOCKER_NOT_READY')).toBe(
      "Docker is not ready on the room's machine. Start Docker. Refresh the machine's capabilities. Restart the room."
    );
    expect(lifecycleErrorCopy('BREAKOUT_HARNESS_CREDENTIAL_MISSING')).toBe(
      "The room has no stored harness credential. Run the command below on the room's machine. Refresh the machine's capabilities. Restart the room."
    );
    expect(lifecycleErrorCopy('BREAKOUT_RUNNING_CAP_REACHED')).toBe(
      "The room's machine already runs its maximum number of breakout rooms. Stop or retire a room in the parent chatroom. Restart this room."
    );
  });
});

describe('setup copy', () => {
  const EXPECTED_REMEDY: Record<
    (typeof BREAKOUT_LIFECYCLE_ERROR_CODES)[number],
    BreakoutLifecycleRemedy
  > = {
    BREAKOUT_SEED_FAILED: 'retry',
    BREAKOUT_IMAGE_UNAVAILABLE: 'check_image',
    BREAKOUT_CONTAINER_START_FAILED: 'retry',
    BREAKOUT_CONTAINER_NAME_CONFLICT: 'remove_container',
    BREAKOUT_GATEWAY_UNAVAILABLE: 'retry',
    BREAKOUT_DOCKER_NOT_READY: 'fix_docker',
    BREAKOUT_HARNESS_CREDENTIAL_MISSING: 'store_credential',
    BREAKOUT_RUNNING_CAP_REACHED: 'free_capacity',
  };

  const FALLBACK_COPY_CODES: readonly string[] = [
    'BREAKOUT_GATEWAY_UNAVAILABLE', // The design keeps gateway and future codes on retry fallback copy.
  ];

  it('maps every lifecycle code to a remedy and copy', () => {
    for (const code of BREAKOUT_LIFECYCLE_ERROR_CODES) {
      expect(lifecycleErrorRemedy(code)).toBe(EXPECTED_REMEDY[code]);
      if (!FALLBACK_COPY_CODES.includes(code)) {
        expect(lifecycleErrorCopy(code)).not.toBe(LIFECYCLE_ERROR_FALLBACK);
      }
    }
    expect(lifecycleErrorRemedy(undefined)).toBe('retry');
    expect(lifecycleErrorRemedy('UNKNOWN')).toBe('retry');
  });

  it('renders headline and failure-stage copy', () => {
    expect(breakoutSetupHeadline('fix_docker')).toBe('Docker is not ready');
    expect(breakoutSetupHeadline('store_credential')).toBe('A harness credential is missing');
    expect(breakoutSetupHeadline('free_capacity')).toBe('The machine is at its room limit');
    expect(breakoutSetupHeadline('check_image')).toBe('The runtime image is unavailable');
    expect(breakoutSetupHeadline('remove_container')).toBe(
      'A container name conflict blocks the room'
    );
    expect(breakoutSetupHeadline('retry')).toBe('The room failed to start');
    expect(failedDuringStageCopy('seeding')).toBe('Failed while copying the workspace.');
    expect(failedDuringStageCopy('pulling_image')).toBe('Failed while pulling the runtime image.');
    expect(failedDuringStageCopy('starting_container')).toBe(
      'Failed while starting the container.'
    );
    expect(failedDuringStageCopy(undefined)).toBe('Failed before setup started.');
  });

  it('formats elapsed time at boundaries', () => {
    expect(stageElapsedCopy(9_000)).toBe('In this stage for a few seconds.');
    expect(stageElapsedCopy(10_000)).toBe('In this stage for 10 seconds.');
    expect(stageElapsedCopy(59_000)).toBe('In this stage for 59 seconds.');
    expect(stageElapsedCopy(60_000)).toBe('In this stage for 1 minute.');
    expect(stageElapsedCopy(119_000)).toBe('In this stage for 1 minute.');
    expect(stageElapsedCopy(120_000)).toBe('In this stage for 2 minutes.');
    expect(stageElapsedCopy(3_600_000)).toBe('In this stage for 1 hour.');
    expect(stageElapsedCopy(7_200_000)).toBe('In this stage for 2 hours.');
    expect(stageElapsedCopy(-1)).toBe('In this stage for a few seconds.');
  });

  it('explains pending and stepped stalls', () => {
    expect(stalledReasonCopy(undefined, 'laptop-m2')).toBe(
      'The daemon on laptop-m2 has not started the setup. Check that the daemon runs, then restart the room.'
    );
    expect(stalledReasonCopy('seeding', 'laptop-m2')).toBe(
      'The room has not reported progress for longer than this stage allows. Restart the room to try again.'
    );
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
