import { describe, expect, it } from 'vitest';

import {
  AUTH_LOGIN_HINT,
  MACHINE_DAEMON_START_HINT,
  formatAuthLoginCommand,
  formatMachineDaemonStartCommand,
} from './cli-command-formatting.js';

const PRODUCTION_URL = 'https://chatroom-cloud.duskfare.com';
const LOCAL_CONVEX_URL = 'http://127.0.0.1:3210';
const LOCAL_WEB_URL = 'http://localhost:6249';
const OWNER = 'user-1';

describe('formatAuthLoginCommand', () => {
  it('returns bare command for production Convex URL', () => {
    expect(formatAuthLoginCommand(PRODUCTION_URL, OWNER, {})).toBe(
      'chatroom auth login --owner-user-id user-1'
    );
  });

  it('includes CHATROOM_CONVEX_URL for non-production without web URL', () => {
    expect(formatAuthLoginCommand(LOCAL_CONVEX_URL, OWNER, {})).toBe(
      `CHATROOM_CONVEX_URL=${LOCAL_CONVEX_URL} chatroom auth login --owner-user-id user-1`
    );
  });

  it('includes both env vars when CHATROOM_WEB_URL is set', () => {
    const cmd = formatAuthLoginCommand(LOCAL_CONVEX_URL, OWNER, {
      CHATROOM_WEB_URL: LOCAL_WEB_URL,
    });
    expect(cmd).toBe(
      `CHATROOM_WEB_URL=${LOCAL_WEB_URL} CHATROOM_CONVEX_URL=${LOCAL_CONVEX_URL} chatroom auth login --owner-user-id user-1`
    );
  });
});

describe('daemon start command formatting', () => {
  it('formats the command with the owner user ID', () => {
    expect(formatMachineDaemonStartCommand(OWNER)).toBe(
      'chatroom machine daemon start --owner-user-id user-1'
    );
  });

  it('defines hints with the owner placeholder', () => {
    expect(MACHINE_DAEMON_START_HINT).toBe(
      'chatroom machine daemon start --owner-user-id <userId>'
    );
    expect(AUTH_LOGIN_HINT).toBe('chatroom auth login --owner-user-id <userId>');
  });
});
