/**
 * Agent model preset public API.
 *
 * Seven thin handlers over the use cases in
 * `services/backend/src/domain/usecase/agent/`. Every handler authenticates the
 * session; every handler except the ephemeral create options read requires
 * chatroom access. The use cases own scope, ownership and the reviewed apply.
 * Listing and previewing never read the status read model.
 */

import { v } from 'convex/values';
import { SessionIdArg } from 'convex-helpers/server/sessions';

import { mutation, query } from './_generated/server';
import { requireChatroomAccess } from './auth/chatroomAccess';
import { requireSession } from './auth/session';
import {
  deleteAgentModelPreset as deleteAgentModelPresetUseCase,
  getAgentModelPresetApplyPlan as getAgentModelPresetApplyPlanUseCase,
  getAgentModelPresetEditorSeeds as getAgentModelPresetEditorSeedsUseCase,
  listAgentModelPresets as listAgentModelPresetsUseCase,
  listEphemeralCreatePresetOptions as listEphemeralCreatePresetOptionsUseCase,
  writeAgentModelPreset as writeAgentModelPresetUseCase,
} from '../src/domain/usecase/agent/agent-model-presets';
import { applyAgentModelPreset as applyAgentModelPresetUseCase } from '../src/domain/usecase/agent/apply-agent-model-preset';

const agentModelPresetEntryInputValidator = v.object({
  role: v.string(),
  agentHarness: v.string(),
  model: v.string(),
});

const agentModelPresetEditTargetValidator = v.object({
  presetId: v.id('chatroom_agentModelPresets'),
  expectedUpdatedAt: v.number(),
});

const assignmentTokenValidator = v.object({
  teamStructureId: v.string(),
  updatedAt: v.number(),
});

export const listAgentModelPresets = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    workspaceId: v.id('chatroom_workspaces'),
  },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return listAgentModelPresetsUseCase(ctx, {
      chatroomId: args.chatroomId,
      workspaceId: args.workspaceId,
      requestedBy: session.userId,
    });
  },
});

export const listEphemeralCreatePresetOptions = query({
  args: {
    ...SessionIdArg,
    parentChatroomId: v.id('chatroom_rooms'),
    teamPresetId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const auth = await requireSession(ctx, args.sessionId);
    return listEphemeralCreatePresetOptionsUseCase(ctx, {
      parentChatroomId: args.parentChatroomId,
      ...(args.teamPresetId === undefined ? {} : { teamPresetId: args.teamPresetId }),
      requestedBy: auth.userId,
    });
  },
});

export const getAgentModelPresetApplyPlan = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    workspaceId: v.id('chatroom_workspaces'),
    presetId: v.id('chatroom_agentModelPresets'),
  },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return getAgentModelPresetApplyPlanUseCase(ctx, {
      chatroomId: args.chatroomId,
      workspaceId: args.workspaceId,
      presetId: args.presetId,
      requestedBy: session.userId,
    });
  },
});

export const getAgentModelPresetEditorSeeds = query({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    workspaceId: v.id('chatroom_workspaces'),
    presetId: v.optional(v.id('chatroom_agentModelPresets')),
    /** true: seed the live configuration; the preset revision stays in the result. */
    seedFromCurrent: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return getAgentModelPresetEditorSeedsUseCase(ctx, {
      chatroomId: args.chatroomId,
      workspaceId: args.workspaceId,
      ...(args.presetId === undefined ? {} : { presetId: args.presetId }),
      ...(args.seedFromCurrent === undefined ? {} : { seedFromCurrent: args.seedFromCurrent }),
      requestedBy: session.userId,
    });
  },
});

export const writeAgentModelPreset = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    workspaceId: v.id('chatroom_workspaces'),
    name: v.string(),
    entries: v.optional(v.array(agentModelPresetEntryInputValidator)),
    edit: v.optional(agentModelPresetEditTargetValidator),
  },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return writeAgentModelPresetUseCase(ctx, {
      chatroomId: args.chatroomId,
      workspaceId: args.workspaceId,
      name: args.name,
      entries: args.entries,
      edit: args.edit,
      requestedBy: session.userId,
    });
  },
});

export const applyAgentModelPreset = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    workspaceId: v.id('chatroom_workspaces'),
    presetId: v.id('chatroom_agentModelPresets'),
    expectedTeam: assignmentTokenValidator,
    expectedPresetUpdatedAt: v.number(),
  },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return applyAgentModelPresetUseCase(ctx, {
      chatroomId: args.chatroomId,
      workspaceId: args.workspaceId,
      presetId: args.presetId,
      expectedTeam: args.expectedTeam,
      expectedPresetUpdatedAt: args.expectedPresetUpdatedAt,
      requestedBy: session.userId,
    });
  },
});

export const deleteAgentModelPreset = mutation({
  args: {
    ...SessionIdArg,
    chatroomId: v.id('chatroom_rooms'),
    presetId: v.id('chatroom_agentModelPresets'),
  },
  handler: async (ctx, args) => {
    const { session } = await requireChatroomAccess(ctx, args.sessionId, args.chatroomId);
    return deleteAgentModelPresetUseCase(ctx, {
      presetId: args.presetId,
      requestedBy: session.userId,
    });
  },
});
