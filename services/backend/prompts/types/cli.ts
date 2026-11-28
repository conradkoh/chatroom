/**
 * Types for CLI command generators.
 *
 * Command generators accept parameters with optional values.
 * When a value is not provided, a placeholder like <chatroom-id> is used.
 */

import type { TeamPresetId } from '@workspace/shared/domain/team-kind';

import type { CommandSurface } from '../cli/command-surface';

/**
 * Base interface for all prompt parameters that involve CLI command generation.
 * Ensures convexUrl is always provided for proper environment variable prefix handling.
 */
export interface BasePromptParams {
  /** Required Convex URL for generating correct environment variable prefix */
  convexUrl: string;
  /** Which CLI surface this render targets (`main` or `breakout`) */
  commandSurface: CommandSurface;
}

/**
 * Base context shared by all command params.
 * cli is required so every command is built from the surface resolved at the composition boundary.
 */
export interface CommandContext {
  /** Resolved CLI invocation: `chatroom` or `chatroom breakout` (may carry the env prefix) */
  cli: string;
}

// ============================================================================
// handoff command types
// ============================================================================

export interface HandoffParams extends CommandContext {
  chatroomId?: string | undefined;
  role?: string | undefined;
  nextRole?: string | undefined;
  /** Placeholder text inside the heredoc body (default: [Your message here]). */
  messagePlaceholder?: string | undefined;
}

// ============================================================================
// notify-user command types
// ============================================================================

export interface NotifyUserParams extends CommandContext {
  chatroomId?: string | undefined;
  role?: string | undefined;
  /** Placeholder text inside the heredoc body (default: [Your update for the user]). */
  messagePlaceholder?: string | undefined;
}

// ============================================================================
// plan command types
// ============================================================================

export interface PlanPublishParams extends CommandContext {
  chatroomId?: string | undefined;
  role?: string | undefined;
  /** Surface for the placeholder example in the body, which never carries the env prefix (default `main`). */
  commandSurface?: CommandSurface | undefined;
}

export interface PlanReadParams extends CommandContext {
  chatroomId?: string | undefined;
  role?: string | undefined;
  planId?: string | undefined;
  /** Phase id to project (e.g. P2); omitted reads the whole plan. */
  phase?: string | undefined;
}

// ============================================================================
// grounding command types
// ============================================================================

export interface GroundingPublishParams extends CommandContext {
  chatroomId?: string | undefined;
  role?: string | undefined;
  /** Surface for the placeholder example in the body, which never carries the env prefix (default `main`). */
  commandSurface?: CommandSurface | undefined;
}

export interface GroundingReadParams extends CommandContext {
  chatroomId?: string | undefined;
  role?: string | undefined;
  groundingId?: string | undefined;
}

// ============================================================================
// get-next-task command types
// ============================================================================

export interface GetNextTaskParams extends CommandContext {
  chatroomId?: string | undefined;
  role?: string | undefined;
}

/** @deprecated Use GetNextTaskParams instead */
export type WaitForTaskParams = GetNextTaskParams;

// ============================================================================
// Role guidance parameter types
// ============================================================================

/**
 * Parameters for builder guidance generation
 */
export interface BuilderGuidanceParams extends BasePromptParams {
  role: string;
  teamRoles: string[];
  isEntryPoint: boolean;
  /** Override the default question/simple-task handoff target (default: 'user') */
  questionTarget?: string | undefined;
  /**
   * Handoff target after code changes, taken from the team contract (the duo
   * builder returns to `planner`). Required: no silent default.
   */
  codeChangesTarget: string;
  /** True when harness uses native task injection instead of get-next-task */
  nativeIntegration?: boolean | undefined;
  /** Handoff-template discovery team; default 'duo'. */
  teamId?: TeamPresetId | undefined;
}

/**
 * Parameters for planner guidance generation
 */
export interface PlannerGuidanceParams extends BasePromptParams {
  role: string;
  teamRoles: string[];
  isEntryPoint: boolean;
  /** Chatroom ID for generating exact CLI commands */
  chatroomId?: string | undefined;
  /** True when harness uses native task injection instead of get-next-task */
  nativeIntegration?: boolean | undefined;
}

/**
 * Parameters for context-gaining guidance
 */
export interface ContextGainingParams extends BasePromptParams {
  chatroomId: string;
  role: string;
  /** When set, the register-agent command uses this fixed type; 'unset' produces `<remote|custom>` placeholder */
  agentType: 'remote' | 'custom' | 'unset';
}
