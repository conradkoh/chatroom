/**
 * Duo Team — Builder Custom Agent Init Prompt
 *
 * Verifies the initialization prompt shown to custom agents in the webapp's
 * Custom tab for the builder role in a Duo team. This is the simplified
 * prompt from generateAgentPrompt (webapp display version).
 *
 * Uses inline snapshots for human-reviewable regression detection.
 */

import { describe, expect, test } from 'vitest';

import { generateAgentPrompt } from '../../../../../prompts/base/webapp/init/generator';
import { WRITING_STANDARD } from '../../../../../prompts/sections/writing-standard';

describe('Duo Team > Builder > Custom Init Prompt', () => {
  test('custom agent init prompt', () => {
    const prompt = generateAgentPrompt({
      chatroomId: 'test-duo-chatroom',
      role: 'builder',
      teamName: 'Duo',
      teamRoles: ['planner', 'builder'],
      teamEntryPoint: 'planner',
      convexUrl: 'http://127.0.0.1:3210',
    });

    expect(prompt).toBeDefined();
    expect(prompt).toContain('# Duo');
    expect(prompt).toContain('## Your Role: BUILDER');
    expect(prompt).toContain('--type=custom');
    expect(prompt).toContain('## Getting Started');
    expect(prompt).toContain('Available targets:');
    expect(prompt).toContain('### Commands');
    // Builder should NOT hand off to user
    expect(prompt).toContain('NEVER hand off directly');
    // The shared writing standard renders once, before the operating model.
    expect(prompt).toContain(WRITING_STANDARD);
    expect(prompt.match(/^## Writing standard$/gm)).toHaveLength(1);
    expect(prompt.indexOf(WRITING_STANDARD)).toBeLessThan(
      prompt.indexOf('## Builder Operating Model')
    );
  });
});
