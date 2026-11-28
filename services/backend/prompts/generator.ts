/**
 * Prompt Generator
 *
 * Architecture:
 *
 * LOW-LEVEL GENERATORS (building blocks):
 *   - generateGeneralInstructions() — general behavioral instructions
 *     (future: customizable per chatroom / user level)
 *     Currently used by the CLI envelope (get-next-task.ts) for the init header.
 *   - generateRolePrompt() — role-specific identity, guidance, workflow, and commands
 *     (used on every get-next-task message to combat context rot)
 *
 * FINAL OUTPUT COMPOSERS (compose low-level generators for specific delivery modes):
 *   - composeSystemPrompt() — full agent setup prompt (role identity, getting started,
 *     classification guide, workflow guidance, commands, next steps).
 *     For harnesses that allow specifying the system prompt.
 *   - composeInitMessage() — first user message (reserved for future use)
 *   - composeInitPrompt() — returns all three forms so the caller can choose
 *
 * Note: General instructions (get-next-task guidance) are provided by the CLI
 * envelope (get-next-task.ts), NOT embedded in server-side prompts, to avoid
 * duplication.
 */

import { type CommandSurface, getCliInvocation } from './cli/command-surface';
import { getNextTaskCommand } from './cli/get-next-task/command';
import { getNextTaskGuidance } from './cli/get-next-task/reminder';
import { getEnforcedHandoffTargets } from './cli/handoff-templates';
import {
  getHandoffTurnEndGuidance,
  getNativeHandoffTurnEndGuidance,
} from './native/session-continuity';
import { composeNativeSystemPrompt } from './native/system-prompt';
import { getClassificationGuideSection } from './sections/classification-guide';
import { getCommandsReferenceSection } from './sections/commands-reference';
import { getGeneralKnowledgeSections } from './sections/general-knowledge';
import { getGettingStartedSection } from './sections/getting-started';
import { getHandoffOptionsSection } from './sections/handoff-options';
import { getNextStepSection } from './sections/next-step';
import { getRoleGuidanceSection } from './sections/role-guidance';
import {
  getTeamHeaderSection,
  getRoleTitleSection,
  getRoleDescriptionSection,
} from './sections/role-identity';
import { getSessionVsChatroomTaskSection } from './sections/session-vs-chatroom-task';
import { buildSelectorContext } from './selector-context';
import type {
  ActivatedSkillSnapshot,
  ComposedInitPrompt,
  InitPromptInput,
} from './types/init-prompt';
import type { SelectorContext, PromptSection } from './types/sections';
import { composeSections } from './types/sections';
import { isNativeHarness } from '../src/domain/entities/harness/types';

// Guidelines and policies are exported for external use
// They can be included in review prompts as needed
export { getReviewGuidelines } from './review-guidelines';
export { getSecurityPolicy } from './policies/security';
export { getDesignPolicy } from './policies/design';
export { getPerformancePolicy } from './policies/performance';

// =============================================================================
// LOW-LEVEL GENERATORS
// =============================================================================

export interface GeneralInstructionsInput {
  /** Chatroom-level custom instructions (future: user-configurable) */
  chatroomInstructions?: string | undefined;
}

/**
 * Generate general behavioral instructions for agents.
 *
 * This is the lowest-level prompt building block — it provides general
 * behavioral directives that apply regardless of the agent's role.
 *
 * Future: This will be customizable at the chatroom and user level.
 */
export function generateGeneralInstructions(_input?: GeneralInstructionsInput): string {
  // Currently returns the get-next-task guidance as the core general instruction.
  // Future: merge with chatroom-level and user-level custom instructions.
  const sections: string[] = [];

  sections.push(getNextTaskGuidance());

  return sections.join('\n\n');
}

// =============================================================================
// SELECTOR-CONTEXT (defined in selector-context.ts)
// =============================================================================

// =============================================================================
// ROLE PROMPT GENERATION
// =============================================================================

export interface RolePromptContext {
  chatroomId: string;
  role: string;
  teamId?: string | undefined;
  teamName: string;
  teamRoles: string[];
  teamEntryPoint?: string | undefined;
  availableHandoffRoles: string[];
  convexUrl: string; // Required Convex URL for env var prefix generation
  /** Which CLI surface this render targets (`main` or `breakout`) */
  commandSurface: CommandSurface;
  activatedSkills?: ActivatedSkillSnapshot[] | undefined;
}

/**
 * Generate a role-specific prompt for the given context.
 *
 * Kept as the public composer that the role-prompt characterisation snapshots
 * render. The former per-message role-prompt endpoint was removed, so no
 * production caller remains.
 */
// fallow-ignore-next-line unused-export
export function generateRolePrompt(ctx: RolePromptContext): string {
  // Build SelectorContext for unified dispatching
  const selectorCtx = buildSelectorContext({
    role: ctx.role,
    teamRoles: ctx.teamRoles,
    teamId: ctx.teamId,
    teamName: ctx.teamName,
    teamEntryPoint: ctx.teamEntryPoint,
    convexUrl: ctx.convexUrl,
    commandSurface: ctx.commandSurface,
    chatroomId: ctx.chatroomId,
  });
  const { cli } = selectorCtx;

  const sections: PromptSection[] = [];

  // Role identity
  sections.push(getRoleTitleSection(selectorCtx));
  sections.push(getRoleDescriptionSection(selectorCtx));
  sections.push(
    ...getGeneralKnowledgeSections({
      cli,
      chatroomId: ctx.chatroomId,
      role: ctx.role,
      activatedSkills: ctx.activatedSkills,
    })
  );

  // Role-specific guidance (team-aware)
  sections.push(getRoleGuidanceSection(selectorCtx));

  // Available handoff options
  sections.push(
    getHandoffOptionsSection({
      availableHandoffRoles: ctx.availableHandoffRoles,
    })
  );

  // Commands reference
  sections.push(
    getCommandsReferenceSection({
      chatroomId: ctx.chatroomId,
      role: ctx.role,
      cli,
    })
  );

  return composeSections(sections);
}

// Note: getClassificationContext, getHandoffSection, and getCommandsSection were
// replaced by PromptSection-producing functions in sections/ directory.
// See sections/handoff-options.ts and sections/commands-reference.ts

// =============================================================================
// FINAL OUTPUT COMPOSERS
// =============================================================================

export type { ComposedInitPrompt, InitPromptInput } from './types/init-prompt';

/**
 * Compose a system prompt for harnesses that support setting the system prompt.
 *
 * Contains the full agent setup: team header, role identity, context-gaining
 * instructions (Getting Started), task classification guide, role guidance,
 * and CLI commands. This matches the original init prompt structure.
 *
 * Note: General instructions (get-next-task guidance) are NOT included here
 * because the CLI envelope (get-next-task.ts) already provides them in the
 * initialization header. Including them here would cause duplication.
 */
function buildInitPromptSections(
  input: InitPromptInput,
  selectorCtx: SelectorContext
): PromptSection[] {
  const { chatroomId, role, teamRoles } = input;
  const { cli } = selectorCtx;
  const otherRoles = teamRoles.filter((r) => r.toLowerCase() !== role.toLowerCase());
  // Enforced teams (trio) advertise exactly their contract targets; advisory
  // teams keep the configured-membership plus `user` list.
  const enforcedTargets = getEnforcedHandoffTargets(input.teamId, role);
  const handoffTargets = enforcedTargets
    ? [...enforcedTargets]
    : [...new Set([...otherRoles, 'user'])];

  const sections: PromptSection[] = [
    getTeamHeaderSection(input.teamName),
    getRoleTitleSection(selectorCtx),
    getRoleDescriptionSection(selectorCtx),
    ...getGeneralKnowledgeSections({
      cli,
      chatroomId,
      role,
      activatedSkills: input.activatedSkills,
    }),
    getSessionVsChatroomTaskSection(),
    getGettingStartedSection(selectorCtx),
    getClassificationGuideSection(selectorCtx),
    getRoleGuidanceSection(selectorCtx),
    getHandoffOptionsSection({ availableHandoffRoles: handoffTargets }),
    getCommandsReferenceSection({ chatroomId, role, cli }),
    getNextStepSection({ chatroomId, role, cli }),
  ];

  return sections;
}

export function composeSystemPrompt(input: InitPromptInput): string {
  if (isNativeHarness(input.agentHarness)) {
    return composeNativeSystemPrompt(input);
  }

  const { chatroomId, role, teamEntryPoint, convexUrl, teamId, teamName, teamRoles } = input;

  const selectorCtx = buildSelectorContext({
    role,
    teamRoles,
    teamId,
    teamName,
    teamEntryPoint,
    convexUrl,
    commandSurface: input.commandSurface,
    chatroomId,
    agentType: input.agentType,
    nativeIntegration: false,
  });

  return composeSections(buildInitPromptSections(input, selectorCtx));
}

/**
 * Generate the output shown after a successful handoff command.
 *
 * This is the prompt the agent sees after running `chatroom handoff`.
 * It confirms the handoff, preserves standard CLI continuation guidance, and
 * ends with deterministic turn-ending guidance for both delivery modes.
 */
export function generateHandoffOutput(params: {
  role: string;
  nextRole: string;
  chatroomId: string;
  convexUrl?: string | undefined;
  commandSurface: CommandSurface;
  supportsNativeIntegration?: boolean | undefined;
}): string {
  const { role, nextRole, chatroomId, convexUrl, commandSurface, supportsNativeIntegration } =
    params;
  const cli = getCliInvocation({ surface: commandSurface, convexUrl });

  const lines: string[] = [`✅ Chatroom task completed and handed off to ${nextRole}`];

  if (supportsNativeIntegration) {
    lines.push(getNativeHandoffTurnEndGuidance(nextRole));
  } else {
    lines.push('');
    lines.push('✅ Chatroom task complete (handoff sent).');
    lines.push(getHandoffTurnEndGuidance(nextRole, false));
    lines.push('');
    lines.push(`\`${getNextTaskCommand({ chatroomId, role, cli })}\``);
  }

  return lines.join('\n');
}

/**
 * Compose an init message — the first user message sent to the agent.
 *
 * For the combined init prompt (harnesses without system prompt support),
 * this is appended after the system prompt. Currently empty since all
 * content is in the system prompt, but exists as an extension point for
 * future use (e.g., task-specific first messages).
 */
export function composeInitMessage(_input: InitPromptInput): string {
  // All initialization content is now in the system prompt.
  // The init message is reserved for future use (e.g., task-specific first messages).
  return '';
}

/**
 * Compose the full init prompt for agent initialization.
 *
 * Returns all three forms so the caller can choose based on harness capability:
 *   - `systemPrompt` — for harnesses that support system prompt (general instructions + role)
 *   - `initMessage` — first user message (context-gaining, classify, next steps)
 *   - `initPrompt` — combined single message (for harnesses without system prompt support)
 */
export function composeInitPrompt(input: InitPromptInput): ComposedInitPrompt {
  const systemPrompt = composeSystemPrompt(input);
  const initMessage = composeInitMessage(input);
  // Combined prompt: system prompt + init message (if non-empty)
  const initPrompt = initMessage ? `${systemPrompt}\n\n${initMessage}` : systemPrompt;

  return { systemPrompt, initMessage, initPrompt };
}
