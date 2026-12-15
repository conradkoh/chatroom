import { describe, expect, it } from 'vitest';

import { resolveAiGatewayPort } from './port.js';

describe('resolveAiGatewayPort', () => {
  it('defaults to an ephemeral port when no option or environment value exists', () => {
    expect(resolveAiGatewayPort(undefined, {})).toBe(0);
    expect(resolveAiGatewayPort(undefined, { CHATROOM_AI_GATEWAY_PORT: '   ' })).toBe(0);
  });

  it('reads CHATROOM_AI_GATEWAY_PORT and prefers an explicit option', () => {
    expect(resolveAiGatewayPort(undefined, { CHATROOM_AI_GATEWAY_PORT: ' 4567 ' })).toBe(4567);
    expect(resolveAiGatewayPort(0, { CHATROOM_AI_GATEWAY_PORT: '4567' })).toBe(0);
  });

  it('rejects invalid environment values and invalid explicit ports', () => {
    for (const value of ['abc', '-1', '65536', '12.5', '0x10']) {
      expect(() => resolveAiGatewayPort(undefined, { CHATROOM_AI_GATEWAY_PORT: value })).toThrow(
        'Invalid CHATROOM_AI_GATEWAY_PORT value'
      );
    }
    for (const value of [-1, 65536, 12.5, Number.NaN]) {
      expect(() => resolveAiGatewayPort(value, {})).toThrow('Invalid AI Gateway port');
    }
    expect(resolveAiGatewayPort(65535, {})).toBe(65535);
  });
});
