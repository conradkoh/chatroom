/**
 * Handoff Command Prompt Tests
 *
 * Tests for handoff command generator to ensure it produces
 * concise, properly formatted output with correct variable injection.
 */

import { describe, expect, test } from 'vitest';

import { getCliInvocation } from '../../../prompts/cli/command-surface';
import { handoffCommand } from '../../../prompts/cli/handoff/command';
import { HANDOFF_STDIN_DELIMITER } from '../../../prompts/cli/stdin-heredoc';

// Test URLs for different environments
const TEST_LOCAL_CONVEX_URL = 'http://127.0.0.1:3210';
const TEST_PRODUCTION_CONVEX_URL = 'https://chatroom-cloud.duskfare.com';

describe('Handoff Command', () => {
  test('generates handoff command with placeholders when minimal params provided', () => {
    // Use production URL which returns empty prefix
    const cli = getCliInvocation({ surface: 'main', convexUrl: TEST_PRODUCTION_CONVEX_URL });
    const command = handoffCommand({ cli });

    // Should use placeholder values
    expect(command).toContain('<chatroom-id>');
    expect(command).toContain('--role="<role>"');
    expect(command).toContain('--next-role="<target>"');

    // Should use HERE document format
    expect(command).toContain(`<< '${HANDOFF_STDIN_DELIMITER}'`);
    expect(command).toContain('[Your message here]');
    expect(command).toContain(HANDOFF_STDIN_DELIMITER);
    expect(command).not.toContain("<< 'EOF'");
  });

  test('generates handoff command with injected values', () => {
    // Use local URL which returns the env prefix
    const cli = getCliInvocation({ surface: 'main', convexUrl: TEST_LOCAL_CONVEX_URL });
    const command = handoffCommand({
      chatroomId: 'my-chatroom-456',
      role: 'builder',
      nextRole: 'planner',
      cli,
    });

    // Should inject CHATROOM_CONVEX_URL prefix
    expect(command).toContain('CHATROOM_CONVEX_URL=http://127.0.0.1:3210');

    // Should inject chatroom ID
    expect(command).toContain('--chatroom-id="my-chatroom-456"');

    // Should inject role
    expect(command).toContain('--role="builder"');

    // Should inject next role
    expect(command).toContain('--next-role="planner"');

    // Should still use HERE document format
    expect(command).toContain(`<< '${HANDOFF_STDIN_DELIMITER}'`);
  });

  test('uses stdin HERE document format (not file-based)', () => {
    // Use production URL which returns empty prefix
    const cli = getCliInvocation({ surface: 'main', convexUrl: TEST_PRODUCTION_CONVEX_URL });
    const command = handoffCommand({
      chatroomId: 'test-123',
      role: 'planner',
      nextRole: 'user',
      cli,
    });

    // Should use HERE document, not file path
    expect(command).toContain(`<< '${HANDOFF_STDIN_DELIMITER}'`);
    expect(command).not.toContain('--file=');
    expect(command).not.toContain('.md');
  });
});
