/**
 * Shared types for prompt generation
 */

import type { CommandSurface } from '../cli/command-surface';

export interface RolePromptContext {
  chatroomId: string;
  role: string;
  teamRoles: string[];
  isEntryPoint: boolean;
  availableHandoffRoles: string[];
  cli?: string | undefined;
}

export interface InitPromptInput {
  chatroomId: string;
  role: string;
  teamId?: string | undefined;
  teamName: string;
  teamRoles: string[];
  teamEntryPoint?: string | undefined;
  commandSurface: CommandSurface;
}
