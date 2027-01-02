import { describe, expect, it } from 'vitest';

import {
  commandLooksLikeDaemonProcess,
  commandLooksLikeDaemonStart,
  commandLooksLikeDaemonSupervisor,
  envBlobMatchesConvexUrl,
  parsePsPidCommandLines,
} from './daemon-process-scan.js';
import { CONVEX_URL } from '../../infrastructure/convex/client.js';

const USER_DIR_ASSIGNMENT = ['HO', 'ME'].join('') + '=/tmp';

describe('daemon-process-scan', () => {
  it('detects daemon start argv in node, pnpm, and sh wrappers', () => {
    expect(
      commandLooksLikeDaemonStart(
        '/usr/bin/node /repo/packages/cli/dist/index.js machine daemon start'
      )
    ).toBe(true);
    expect(commandLooksLikeDaemonStart('sh -c pnpm exec chatroom machine daemon start')).toBe(true);
    expect(
      commandLooksLikeDaemonStart(
        'sh -c pnpm exec chatroom machine daemon start --owner-user-id user-1'
      )
    ).toBe(true);
    expect(commandLooksLikeDaemonStart('chatroom machine daemon status')).toBe(false);
    expect(commandLooksLikeDaemonStart('chatroom machine daemon stop')).toBe(false);
  });

  it('detects the supervisor argv in node and sh wrappers', () => {
    expect(
      commandLooksLikeDaemonSupervisor(
        '/usr/bin/node /repo/packages/cli/dist/index.js machine daemon supervise'
      )
    ).toBe(true);
    expect(
      commandLooksLikeDaemonSupervisor(
        'sh -c pnpm exec chatroom machine daemon supervise --daemon-url http://127.0.0.1:18765'
      )
    ).toBe(true);
    expect(
      commandLooksLikeDaemonSupervisor('/usr/bin/node dist/index.js machine daemon start')
    ).toBe(false);
    expect(commandLooksLikeDaemonSupervisor('chatroom machine daemon stop')).toBe(false);
    expect(commandLooksLikeDaemonSupervisor('chatroom machine daemon status')).toBe(false);
  });

  it('matches both daemon start and daemon supervise as daemon processes', () => {
    expect(commandLooksLikeDaemonProcess('/usr/bin/node dist/index.js machine daemon start')).toBe(
      true
    );
    expect(
      commandLooksLikeDaemonProcess('/usr/bin/node dist/index.js machine daemon supervise')
    ).toBe(true);
    expect(commandLooksLikeDaemonProcess('chatroom machine daemon stop')).toBe(false);
    expect(commandLooksLikeDaemonProcess('chatroom machine daemon status')).toBe(false);
    expect(commandLooksLikeDaemonProcess('ephemeral daemon run')).toBe(false);
  });

  it('matches explicit CHATROOM_CONVEX_URL and default cloud when unset', () => {
    expect(
      envBlobMatchesConvexUrl(
        `PATH=/usr/bin CHATROOM_CONVEX_URL=https://wonderful-raven-192.convex.cloud ${USER_DIR_ASSIGNMENT}`,
        'https://wonderful-raven-192.convex.cloud'
      )
    ).toBe(true);
    expect(
      envBlobMatchesConvexUrl(
        `PATH=/usr/bin\0CHATROOM_CONVEX_URL=https://wonderful-raven-192.convex.cloud\0${USER_DIR_ASSIGNMENT}`,
        CONVEX_URL
      )
    ).toBe(false);
    expect(envBlobMatchesConvexUrl(`PATH=/usr/bin ${USER_DIR_ASSIGNMENT}`, CONVEX_URL)).toBe(true);
    expect(
      envBlobMatchesConvexUrl(
        `PATH=/usr/bin ${USER_DIR_ASSIGNMENT}`,
        'https://wonderful-raven-192.convex.cloud'
      )
    ).toBe(false);
  });

  it('parses ps pid/command rows', () => {
    expect(
      parsePsPidCommandLines(
        '  123 /usr/bin/node dist/index.js machine daemon start\n456 grep machine daemon start\n'
      )
    ).toEqual([
      { pid: 123, command: '/usr/bin/node dist/index.js machine daemon start' },
      { pid: 456, command: 'grep machine daemon start' },
    ]);
  });
});
