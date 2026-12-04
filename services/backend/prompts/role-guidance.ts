/**
 * Role guidance composer — shared by native init and get-role-guidance CLI.
 */

import { buildSelectorContext, getRoleGuidanceSection } from './sections/role-guidance';
import type { InitPromptInput } from './types/init-prompt';
import { isNativeHarness } from '../src/domain/entities/harness/types';

/** Compose role-specific operating-model guidance for the given harness context. */
export function composeRoleGuidance(input: InitPromptInput): string {
  const {
    chatroomId,
    role,
    teamId,
    teamName,
    teamRoles,
    teamEntryPoint,
    convexUrl,
    commandSurface,
  } = input;
  const nativeIntegration = isNativeHarness(input.agentHarness);

  const selectorCtx = buildSelectorContext({
    role,
    teamRoles,
    teamId,
    teamName,
    teamEntryPoint,
    convexUrl,
    commandSurface,
    chatroomId,
    agentType: input.agentType,
    nativeIntegration,
  });

  return getRoleGuidanceSection(selectorCtx).content;
}
