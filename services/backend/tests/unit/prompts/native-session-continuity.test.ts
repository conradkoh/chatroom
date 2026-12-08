import { describe, expect, test } from 'vitest';

import { getBuilderGuidance } from '../../../prompts/cli/roles/builder';
import { getPlannerGuidance } from '../../../prompts/cli/roles/planner';
import { composeSystemPrompt } from '../../../prompts/generator';
import {
  getHandoffContinuityRule,
  getNativeHandoffTurnEndGuidance,
  getNativePlannerDelegationWaitNote,
  getSessionContinuityLine,
  getOperatingModelLoopFooter,
} from '../../../prompts/native/session-continuity';
import { getDuoDelegationGuidelines } from '../../../prompts/teams/duo/prompts/delegation';
import { getSoloGuidance } from '../../../prompts/teams/solo/prompts/solo';
import { NATIVE_AGENT_HARNESSES } from '../../helpers/native-harnesses';
import { assertNativeInitContract } from '../../helpers/native-init-contract';

describe('native session continuity', () => {
  test('native mode omits CLI listen-loop language from continuity helpers', () => {
    expect(getSessionContinuityLine(true)).toBe('');
    expect(getHandoffContinuityRule(true)).toBe('');
    expect(getOperatingModelLoopFooter(true)).toBe('Hand off when complete');
    expect(getOperatingModelLoopFooter(true)).not.toContain('get-next-task');
  });

  test('CLI mode retains get-next-task language', () => {
    expect(getSessionContinuityLine(false)).toContain('get-next-task');
    expect(getHandoffContinuityRule(false)).toContain('get-next-task');
    expect(getOperatingModelLoopFooter(false)).toContain('get-next-task');
  });

  test('planner guidance with nativeIntegration=true omits get-next-task', () => {
    const guidance = getPlannerGuidance({
      role: 'planner',
      teamRoles: ['planner', 'builder'],
      isEntryPoint: true,
      convexUrl: 'http://127.0.0.1:3210',
      chatroomId: 'test-room',
      nativeIntegration: true,
    });

    expect(guidance).not.toMatch(/get-next-task/i);
    expect(guidance).not.toContain('task injection');
    expect(guidance).not.toMatch(/task read --chatroom-id/i);
    expect(guidance).toMatch(/end your turn/i);
    expect(guidance).toContain('messages download');
  });

  test('builder guidance with nativeIntegration=true omits get-next-task and Level A/B', () => {
    const guidance = getBuilderGuidance({
      role: 'builder',
      teamRoles: ['planner', 'builder'],
      isEntryPoint: false,
      convexUrl: 'http://127.0.0.1:3210',
      codeChangesTarget: 'planner',
      questionTarget: 'planner',
      nativeIntegration: true,
    });

    expect(guidance).not.toMatch(/get-next-task/i);
    expect(guidance).not.toContain('Level A');
    expect(guidance).not.toContain('Level B');
    expect(guidance).not.toMatch(/task read/i);
  });

  test('solo guidance with nativeIntegration=true omits get-next-task and task read', () => {
    const guidance = getSoloGuidance({
      role: 'solo',
      teamRoles: ['solo'],
      isEntryPoint: true,
      convexUrl: 'http://127.0.0.1:3210',
      chatroomId: 'test-room',
      nativeIntegration: true,
    });

    expect(guidance).not.toMatch(/get-next-task/i);
    expect(guidance).not.toMatch(/task read/i);
    expect(guidance).not.toContain('Classification (Entry Point Role)');
  });

  test('composeSystemPrompt native duo planner has no CLI listen loop or session model', () => {
    const prompt = composeSystemPrompt({
      chatroomId: 'test-room',
      role: 'planner',
      teamId: 'duo',
      teamName: 'Duo Team',
      teamRoles: ['planner', 'builder'],
      teamEntryPoint: 'planner',
      convexUrl: 'http://127.0.0.1:3210',
      agentHarness: 'cursor-sdk',
    });

    expect(prompt).not.toMatch(/get-next-task/i);
    expect(prompt).not.toContain('task injection');
    expect(prompt).not.toContain('Level A');
    expect(prompt).not.toContain('Level B');
    expect(prompt).not.toContain('Two-Level Model');
    expect(prompt).not.toContain('## Getting Started');
    expect(prompt).not.toContain('## Begin With the End in Mind');
    expect(prompt).toMatch(/do not run `register-agent`/i);
  });

  test('composeSystemPrompt native duo builder has no CLI listen loop', () => {
    const prompt = composeSystemPrompt({
      chatroomId: 'test-room',
      role: 'builder',
      teamId: 'duo',
      teamName: 'Duo Team',
      teamRoles: ['planner', 'builder'],
      teamEntryPoint: 'planner',
      convexUrl: 'http://127.0.0.1:3210',
      agentHarness: 'opencode-sdk',
    });

    expect(prompt).not.toMatch(/get-next-task/i);
    expect(prompt).not.toContain('task injection');
  });

  for (const agentHarness of NATIVE_AGENT_HARNESSES) {
    test(`composeSystemPrompt native solo (${agentHarness}) matches init contract`, () => {
      const prompt = composeSystemPrompt({
        chatroomId: 'test-room',
        role: 'solo',
        teamId: 'solo',
        teamName: 'Solo Team',
        teamRoles: ['solo'],
        teamEntryPoint: 'solo',
        convexUrl: 'http://127.0.0.1:3210',
        agentHarness,
      });

      assertNativeInitContract(prompt, {
        entryPoint: true,
        soloTeam: true,
        noTaskRead: true,
      });
    });
  }

  test('getNativeHandoffTurnEndGuidance for agent handoff', () => {
    expect(getNativeHandoffTurnEndGuidance('builder')).toContain('Handoff complete');
    expect(getNativeHandoffTurnEndGuidance('builder')).toContain('End your turn now');
    expect(getNativeHandoffTurnEndGuidance('builder')).toContain('builder');
    expect(getNativeHandoffTurnEndGuidance('builder')).toContain(
      'After a successful handoff, do not run `handoff` or `notify-user` again for this task'
    );
    expect(getNativeHandoffTurnEndGuidance('builder')).toContain('messages download');
  });

  test('getNativeHandoffTurnEndGuidance for user handoff', () => {
    expect(getNativeHandoffTurnEndGuidance('user')).toContain('End your turn now');
    expect(getNativeHandoffTurnEndGuidance('user')).toContain(
      'After a successful handoff, do not run `handoff` or `notify-user` again for this task'
    );
    expect(getNativeHandoffTurnEndGuidance('user')).not.toContain('messages download');
  });

  test('getNativePlannerDelegationWaitNote interpolates its implementation role', () => {
    expect(getNativePlannerDelegationWaitNote('builder')).toMatch(/last action/i);
    expect(getNativePlannerDelegationWaitNote('builder')).toContain('messages download');
    expect(getNativePlannerDelegationWaitNote('builder')).toContain('delegating to the builder');
    expect(getNativePlannerDelegationWaitNote('builder')).toContain('waiting for builder handback');

    const forSpecifier = getNativePlannerDelegationWaitNote('specifier');
    expect(forSpecifier).toContain('delegating to the specifier');
    expect(forSpecifier).toContain('waiting for specifier handback');
    expect(forSpecifier).not.toContain('builder');
  });
});

describe('completion-gates guidance', () => {
  const builderParams = {
    role: 'builder',
    teamRoles: ['planner', 'builder'],
    isEntryPoint: false,
    convexUrl: 'http://127.0.0.1:3210',
    codeChangesTarget: 'planner',
    questionTarget: 'planner',
  } as const;

  const _plannerParams = {
    role: 'planner',
    teamRoles: ['planner', 'builder'],
    isEntryPoint: true,
    convexUrl: 'http://127.0.0.1:3210',
    chatroomId: 'test-room',
  } as const;

  test('builder guidance includes completion gates', () => {
    const guidance = getBuilderGuidance(builderParams);
    expect(guidance).toContain('Completion gates');
    expect(guidance).toContain('verified as the brief');
    expect(guidance).toContain('mark-for-review');
  });

  test('planner guidance includes partial-work handback rule', () => {
    const guidance = getPlannerGuidance({
      role: 'planner',
      teamRoles: ['planner', 'builder'],
      isEntryPoint: true,
      convexUrl: 'http://127.0.0.1:3210',
      chatroomId: 'test-room',
    });
    expect(guidance).toContain('partial work');
    expect(guidance).not.toContain('Partial implementation is an automatic handback');
    expect(guidance).not.toContain('deliver partial results');
  });

  test('delegation guidelines define shippable slice', () => {
    const section = getDuoDelegationGuidelines();
    expect(section).toContain('verified end-to-end');
    expect(section).not.toContain('deliver partial results');
  });
});
