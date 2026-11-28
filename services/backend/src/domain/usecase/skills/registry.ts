/**
 * Skill Module Registry
 *
 * Defines the SkillModule interface and the SKILLS_REGISTRY constant.
 * To add a new skill: create a module in ./modules/<skill-id>/index.ts
 * and add it to SKILLS_REGISTRY below. No Convex changes needed.
 */

import { backlogSkill } from './modules/backlog/index';
import { codeReviewSkill } from './modules/code-review/index';
import { dataDesignSkill } from './modules/data-design/index';
import { defragmentationSkill } from './modules/defragmentation/index';
import { gameAsset2dAiSkill } from './modules/game-asset-2d-ai/index';
import { gameAsset3dAiSkill } from './modules/game-asset-3d-ai/index';
import { gameAsset3dProceduralSkill } from './modules/game-asset-3d-procedural/index';
import { userCentricitySkill } from './modules/user-centricity/index';
import type { CommandSurface } from '../../../../prompts/cli/command-surface';
import type { SkillId } from '../../types/skills';

export interface SkillPromptContext {
  /** Resolved invocation for real commands; may carry the local Convex env prefix. */
  cli: string;
  /** Surface the placeholder examples resolve from (default `main`); examples never carry the env prefix. */
  commandSurface?: CommandSurface | undefined;
  chatroomId?: string | undefined;
  role?: string | undefined;
}

export interface SkillModule {
  skillId: SkillId;
  name: string;
  description: string;
  getPrompt(ctx: SkillPromptContext): string;
}

export const SKILLS_REGISTRY: readonly SkillModule[] = [
  backlogSkill,
  codeReviewSkill,
  defragmentationSkill,
  userCentricitySkill,
  dataDesignSkill,
  gameAsset3dAiSkill,
  gameAsset2dAiSkill,
  gameAsset3dProceduralSkill,
];
