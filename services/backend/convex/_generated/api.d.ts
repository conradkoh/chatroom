/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as admin_invites from "../admin/invites.js";
import type * as admin_users from "../admin/users.js";
import type * as agentModelPresets from "../agentModelPresets.js";
import type * as agentWorkspaces from "../agentWorkspaces.js";
import type * as agenticQueryCleanup from "../agenticQueryCleanup.js";
import type * as agents from "../agents.js";
import type * as api_agenticQueryHelpers from "../api/agenticQueryHelpers.js";
import type * as api_harnessChunkAggregate from "../api/harnessChunkAggregate.js";
import type * as api_harnessTurnViewHelpers from "../api/harnessTurnViewHelpers.js";
import type * as appinfo from "../appinfo.js";
import type * as applyToMachine from "../applyToMachine.js";
import type * as artifacts from "../artifacts.js";
import type * as attendance from "../attendance.js";
import type * as auth from "../auth.js";
import type * as auth_chatroomAccess from "../auth/chatroomAccess.js";
import type * as auth_cli_machineAccess from "../auth/cli/machineAccess.js";
import type * as auth_cli_workspaceAccess from "../auth/cli/workspaceAccess.js";
import type * as auth_google from "../auth/google.js";
import type * as auth_session from "../auth/session.js";
import type * as auth_sessionValidation from "../auth/sessionValidation.js";
import type * as auth_webSession from "../auth/webSession.js";
import type * as backlog from "../backlog.js";
import type * as capabilitiesRefreshCron from "../capabilitiesRefreshCron.js";
import type * as chatroomCleanup from "../chatroomCleanup.js";
import type * as chatroomExport from "../chatroomExport.js";
import type * as chatroomImport from "../chatroomImport.js";
import type * as chatroomSkillCustomizations from "../chatroomSkillCustomizations.js";
import type * as chatrooms from "../chatrooms.js";
import type * as checklists from "../checklists.js";
import type * as cleanupTasks from "../cleanupTasks.js";
import type * as cliAuth from "../cliAuth.js";
import type * as commands from "../commands.js";
import type * as commands_fsm from "../commands/fsm.js";
import type * as commands_mutations from "../commands/mutations.js";
import type * as commands_process_run_status from "../commands/process/run_status.js";
import type * as commands_process_state from "../commands/process/state.js";
import type * as commands_process_sync from "../commands/process/sync.js";
import type * as commands_queries from "../commands/queries.js";
import type * as commands_tail from "../commands/tail.js";
import type * as commands_types from "../commands/types.js";
import type * as connectionCleanup from "../connectionCleanup.js";
import type * as connections from "../connections.js";
import type * as contexts from "../contexts.js";
import type * as conversation from "../conversation.js";
import type * as crons from "../crons.js";
import type * as crypto from "../crypto.js";
import type * as daemon_agentConfigInbox from "../daemon/agentConfigInbox.js";
import type * as daemon_agentEvents from "../daemon/agentEvents.js";
import type * as daemon_agentStop from "../daemon/agentStop.js";
import type * as daemon_agenticQuery_index from "../daemon/agenticQuery/index.js";
import type * as daemon_agenticQuery_insertUserTurn from "../daemon/agenticQuery/insertUserTurn.js";
import type * as daemon_agenticQuery_messages from "../daemon/agenticQuery/messages.js";
import type * as daemon_agenticQuery_queue from "../daemon/agenticQuery/queue.js";
import type * as daemon_agenticQuery_runs from "../daemon/agenticQuery/runs.js";
import type * as daemon_agenticQuery_syncFromRunTurn from "../daemon/agenticQuery/syncFromRunTurn.js";
import type * as daemon_agenticQuery_turns from "../daemon/agenticQuery/turns.js";
import type * as daemon_chatroom from "../daemon/chatroom.js";
import type * as daemon_commands from "../daemon/commands.js";
import type * as daemon_harnessCapabilities_capabilities from "../daemon/harnessCapabilities/capabilities.js";
import type * as daemon_machineActionStream from "../daemon/machineActionStream.js";
import type * as daemon_machineCommandInbox from "../daemon/machineCommandInbox.js";
import type * as daemon_machineWorkspaces from "../daemon/machineWorkspaces.js";
import type * as daemon_taskProjection from "../daemon/taskProjection.js";
import type * as daemon_taskStatus from "../daemon/taskStatus.js";
import type * as dev from "../dev.js";
import type * as discussions from "../discussions.js";
import type * as documents from "../documents.js";
import type * as e2e from "../e2e.js";
import type * as ephemeralDeletes from "../ephemeralDeletes.js";
import type * as ephemeralRuns from "../ephemeralRuns.js";
import type * as ephemeralStarts from "../ephemeralStarts.js";
import type * as fileAttachments from "../fileAttachments.js";
import type * as fileStorageSettings from "../fileStorageSettings.js";
import type * as folderBrowse from "../folderBrowse.js";
import type * as gitCloneRequests from "../gitCloneRequests.js";
import type * as groundings from "../groundings.js";
import type * as guidelines from "../guidelines.js";
import type * as harnesses_claudeSdk from "../harnesses/claudeSdk.js";
import type * as harnesses_codexSdk from "../harnesses/codexSdk.js";
import type * as harnesses_lib from "../harnesses/lib.js";
import type * as http from "../http.js";
import type * as integrations from "../integrations.js";
import type * as integrations_index from "../integrations/index.js";
import type * as integrations_telegram_actions from "../integrations/telegram/actions.js";
import type * as integrations_telegram_api from "../integrations/telegram/api.js";
import type * as integrations_telegram_index from "../integrations/telegram/index.js";
import type * as integrations_telegram_internal from "../integrations/telegram/internal.js";
import type * as integrations_telegram_types from "../integrations/telegram/types.js";
import type * as integrations_types from "../integrations/types.js";
import type * as lib_backlogStateMachine from "../lib/backlogStateMachine.js";
import type * as lib_chatroomTeam from "../lib/chatroomTeam.js";
import type * as lib_chatroomUtils from "../lib/chatroomUtils.js";
import type * as lib_enhancedModeRetirement from "../lib/enhancedModeRetirement.js";
import type * as lib_fileTreeDeltaOps from "../lib/fileTreeDeltaOps.js";
import type * as lib_handoffRoles from "../lib/handoffRoles.js";
import type * as lib_hierarchy from "../lib/hierarchy.js";
import type * as lib_lastAtProjections from "../lib/lastAtProjections.js";
import type * as lib_omitUndefined from "../lib/omitUndefined.js";
import type * as lib_promoteNextTaskDeps from "../lib/promoteNextTaskDeps.js";
import type * as lib_retiredHarnesses from "../lib/retiredHarnesses.js";
import type * as lib_stdinDecoder from "../lib/stdinDecoder.js";
import type * as lib_taskDeliveryPrompt from "../lib/taskDeliveryPrompt.js";
import type * as lib_taskEnvelope from "../lib/taskEnvelope.js";
import type * as lib_taskStateMachine from "../lib/taskStateMachine.js";
import type * as lib_taskWorkflows from "../lib/taskWorkflows.js";
import type * as machineBackups from "../machineBackups.js";
import type * as machineCommandCleanup from "../machineCommandCleanup.js";
import type * as machineConfigFavorites from "../machineConfigFavorites.js";
import type * as machineDeletion from "../machineDeletion.js";
import type * as machineProjectRoots from "../machineProjectRoots.js";
import type * as machineStatusCron from "../machineStatusCron.js";
import type * as machines from "../machines.js";
import type * as messages from "../messages.js";
import type * as migrations from "../migrations.js";
import type * as participants from "../participants.js";
import type * as plans from "../plans.js";
import type * as presentations from "../presentations.js";
import type * as promptRecords from "../promptRecords.js";
import type * as prompts_templates from "../prompts/templates.js";
import type * as prompts_webapp from "../prompts/webapp.js";
import type * as repositoryLedger from "../repositoryLedger.js";
import type * as savedCommandValidation from "../savedCommandValidation.js";
import type * as savedCommands from "../savedCommands.js";
import type * as savedCommandsAuth from "../savedCommandsAuth.js";
import type * as scheduledPrompts from "../scheduledPrompts.js";
import type * as searchConfigFavorites from "../searchConfigFavorites.js";
import type * as serviceDesk from "../serviceDesk.js";
import type * as sessions from "../sessions.js";
import type * as skills from "../skills.js";
import type * as standingInstructions from "../standingInstructions.js";
import type * as storageCleanup from "../storageCleanup.js";
import type * as system_auth_google from "../system/auth/google.js";
import type * as taskDeliveryReceipts from "../taskDeliveryReceipts.js";
import type * as tasks from "../tasks.js";
import type * as utils_machineFavoriteScopeKey from "../utils/machineFavoriteScopeKey.js";
import type * as utils_teamRoleKey from "../utils/teamRoleKey.js";
import type * as utils_types from "../utils/types.js";
import type * as validators_agent_lifecycle_fact from "../validators/agent_lifecycle_fact.js";
import type * as web_agenticQuery_completeLogic from "../web/agenticQuery/completeLogic.js";
import type * as web_agenticQuery_index from "../web/agenticQuery/index.js";
import type * as web_agenticQuery_internal from "../web/agenticQuery/internal.js";
import type * as web_agenticQuery_mutations from "../web/agenticQuery/mutations.js";
import type * as web_agenticQuery_queries from "../web/agenticQuery/queries.js";
import type * as web_agenticQuery_runTurns from "../web/agenticQuery/runTurns.js";
import type * as web_conversationModePreferences from "../web/conversationModePreferences.js";
import type * as web_harnessCapabilities_capabilities from "../web/harnessCapabilities/capabilities.js";
import type * as web_harnessCapabilities_commands from "../web/harnessCapabilities/commands.js";
import type * as workspaceFileTree_access from "../workspaceFileTree/access.js";
import type * as workspaceFileTree_repositories_blobSnapshotRepository from "../workspaceFileTree/repositories/blobSnapshotRepository.js";
import type * as workspaceFileTree_repositories_checkpointRepository from "../workspaceFileTree/repositories/checkpointRepository.js";
import type * as workspaceFileTree_repositories_deltaRepository from "../workspaceFileTree/repositories/deltaRepository.js";
import type * as workspaceFileTree_repositories_shardedSnapshotRepository from "../workspaceFileTree/repositories/shardedSnapshotRepository.js";
import type * as workspaceFileTree_services_checkpointPublishService from "../workspaceFileTree/services/checkpointPublishService.js";
import type * as workspaceFileTree_services_checkpointQueryService from "../workspaceFileTree/services/checkpointQueryService.js";
import type * as workspaceFileTree_services_deltaApplyService from "../workspaceFileTree/services/deltaApplyService.js";
import type * as workspaceFileTree_services_deltaQueryService from "../workspaceFileTree/services/deltaQueryService.js";
import type * as workspaceFileTree_types from "../workspaceFileTree/types.js";
import type * as workspaceFileTree_validation from "../workspaceFileTree/validation.js";
import type * as workspaceFileTreeWatchCron from "../workspaceFileTreeWatchCron.js";
import type * as workspaceFiles from "../workspaceFiles.js";
import type * as workspacePathSecurity from "../workspacePathSecurity.js";
import type * as workspaceUploadCleanup from "../workspaceUploadCleanup.js";
import type * as workspaces from "../workspaces.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "admin/invites": typeof admin_invites;
  "admin/users": typeof admin_users;
  agentModelPresets: typeof agentModelPresets;
  agentWorkspaces: typeof agentWorkspaces;
  agenticQueryCleanup: typeof agenticQueryCleanup;
  agents: typeof agents;
  "api/agenticQueryHelpers": typeof api_agenticQueryHelpers;
  "api/harnessChunkAggregate": typeof api_harnessChunkAggregate;
  "api/harnessTurnViewHelpers": typeof api_harnessTurnViewHelpers;
  appinfo: typeof appinfo;
  applyToMachine: typeof applyToMachine;
  artifacts: typeof artifacts;
  attendance: typeof attendance;
  auth: typeof auth;
  "auth/chatroomAccess": typeof auth_chatroomAccess;
  "auth/cli/machineAccess": typeof auth_cli_machineAccess;
  "auth/cli/workspaceAccess": typeof auth_cli_workspaceAccess;
  "auth/google": typeof auth_google;
  "auth/session": typeof auth_session;
  "auth/sessionValidation": typeof auth_sessionValidation;
  "auth/webSession": typeof auth_webSession;
  backlog: typeof backlog;
  capabilitiesRefreshCron: typeof capabilitiesRefreshCron;
  chatroomCleanup: typeof chatroomCleanup;
  chatroomExport: typeof chatroomExport;
  chatroomImport: typeof chatroomImport;
  chatroomSkillCustomizations: typeof chatroomSkillCustomizations;
  chatrooms: typeof chatrooms;
  checklists: typeof checklists;
  cleanupTasks: typeof cleanupTasks;
  cliAuth: typeof cliAuth;
  commands: typeof commands;
  "commands/fsm": typeof commands_fsm;
  "commands/mutations": typeof commands_mutations;
  "commands/process/run_status": typeof commands_process_run_status;
  "commands/process/state": typeof commands_process_state;
  "commands/process/sync": typeof commands_process_sync;
  "commands/queries": typeof commands_queries;
  "commands/tail": typeof commands_tail;
  "commands/types": typeof commands_types;
  connectionCleanup: typeof connectionCleanup;
  connections: typeof connections;
  contexts: typeof contexts;
  conversation: typeof conversation;
  crons: typeof crons;
  crypto: typeof crypto;
  "daemon/agentConfigInbox": typeof daemon_agentConfigInbox;
  "daemon/agentEvents": typeof daemon_agentEvents;
  "daemon/agentStop": typeof daemon_agentStop;
  "daemon/agenticQuery/index": typeof daemon_agenticQuery_index;
  "daemon/agenticQuery/insertUserTurn": typeof daemon_agenticQuery_insertUserTurn;
  "daemon/agenticQuery/messages": typeof daemon_agenticQuery_messages;
  "daemon/agenticQuery/queue": typeof daemon_agenticQuery_queue;
  "daemon/agenticQuery/runs": typeof daemon_agenticQuery_runs;
  "daemon/agenticQuery/syncFromRunTurn": typeof daemon_agenticQuery_syncFromRunTurn;
  "daemon/agenticQuery/turns": typeof daemon_agenticQuery_turns;
  "daemon/chatroom": typeof daemon_chatroom;
  "daemon/commands": typeof daemon_commands;
  "daemon/harnessCapabilities/capabilities": typeof daemon_harnessCapabilities_capabilities;
  "daemon/machineActionStream": typeof daemon_machineActionStream;
  "daemon/machineCommandInbox": typeof daemon_machineCommandInbox;
  "daemon/machineWorkspaces": typeof daemon_machineWorkspaces;
  "daemon/taskProjection": typeof daemon_taskProjection;
  "daemon/taskStatus": typeof daemon_taskStatus;
  dev: typeof dev;
  discussions: typeof discussions;
  documents: typeof documents;
  e2e: typeof e2e;
  ephemeralDeletes: typeof ephemeralDeletes;
  ephemeralRuns: typeof ephemeralRuns;
  ephemeralStarts: typeof ephemeralStarts;
  fileAttachments: typeof fileAttachments;
  fileStorageSettings: typeof fileStorageSettings;
  folderBrowse: typeof folderBrowse;
  gitCloneRequests: typeof gitCloneRequests;
  groundings: typeof groundings;
  guidelines: typeof guidelines;
  "harnesses/claudeSdk": typeof harnesses_claudeSdk;
  "harnesses/codexSdk": typeof harnesses_codexSdk;
  "harnesses/lib": typeof harnesses_lib;
  http: typeof http;
  integrations: typeof integrations;
  "integrations/index": typeof integrations_index;
  "integrations/telegram/actions": typeof integrations_telegram_actions;
  "integrations/telegram/api": typeof integrations_telegram_api;
  "integrations/telegram/index": typeof integrations_telegram_index;
  "integrations/telegram/internal": typeof integrations_telegram_internal;
  "integrations/telegram/types": typeof integrations_telegram_types;
  "integrations/types": typeof integrations_types;
  "lib/backlogStateMachine": typeof lib_backlogStateMachine;
  "lib/chatroomTeam": typeof lib_chatroomTeam;
  "lib/chatroomUtils": typeof lib_chatroomUtils;
  "lib/enhancedModeRetirement": typeof lib_enhancedModeRetirement;
  "lib/fileTreeDeltaOps": typeof lib_fileTreeDeltaOps;
  "lib/handoffRoles": typeof lib_handoffRoles;
  "lib/hierarchy": typeof lib_hierarchy;
  "lib/lastAtProjections": typeof lib_lastAtProjections;
  "lib/omitUndefined": typeof lib_omitUndefined;
  "lib/promoteNextTaskDeps": typeof lib_promoteNextTaskDeps;
  "lib/retiredHarnesses": typeof lib_retiredHarnesses;
  "lib/stdinDecoder": typeof lib_stdinDecoder;
  "lib/taskDeliveryPrompt": typeof lib_taskDeliveryPrompt;
  "lib/taskEnvelope": typeof lib_taskEnvelope;
  "lib/taskStateMachine": typeof lib_taskStateMachine;
  "lib/taskWorkflows": typeof lib_taskWorkflows;
  machineBackups: typeof machineBackups;
  machineCommandCleanup: typeof machineCommandCleanup;
  machineConfigFavorites: typeof machineConfigFavorites;
  machineDeletion: typeof machineDeletion;
  machineProjectRoots: typeof machineProjectRoots;
  machineStatusCron: typeof machineStatusCron;
  machines: typeof machines;
  messages: typeof messages;
  migrations: typeof migrations;
  participants: typeof participants;
  plans: typeof plans;
  presentations: typeof presentations;
  promptRecords: typeof promptRecords;
  "prompts/templates": typeof prompts_templates;
  "prompts/webapp": typeof prompts_webapp;
  repositoryLedger: typeof repositoryLedger;
  savedCommandValidation: typeof savedCommandValidation;
  savedCommands: typeof savedCommands;
  savedCommandsAuth: typeof savedCommandsAuth;
  scheduledPrompts: typeof scheduledPrompts;
  searchConfigFavorites: typeof searchConfigFavorites;
  serviceDesk: typeof serviceDesk;
  sessions: typeof sessions;
  skills: typeof skills;
  standingInstructions: typeof standingInstructions;
  storageCleanup: typeof storageCleanup;
  "system/auth/google": typeof system_auth_google;
  taskDeliveryReceipts: typeof taskDeliveryReceipts;
  tasks: typeof tasks;
  "utils/machineFavoriteScopeKey": typeof utils_machineFavoriteScopeKey;
  "utils/teamRoleKey": typeof utils_teamRoleKey;
  "utils/types": typeof utils_types;
  "validators/agent_lifecycle_fact": typeof validators_agent_lifecycle_fact;
  "web/agenticQuery/completeLogic": typeof web_agenticQuery_completeLogic;
  "web/agenticQuery/index": typeof web_agenticQuery_index;
  "web/agenticQuery/internal": typeof web_agenticQuery_internal;
  "web/agenticQuery/mutations": typeof web_agenticQuery_mutations;
  "web/agenticQuery/queries": typeof web_agenticQuery_queries;
  "web/agenticQuery/runTurns": typeof web_agenticQuery_runTurns;
  "web/conversationModePreferences": typeof web_conversationModePreferences;
  "web/harnessCapabilities/capabilities": typeof web_harnessCapabilities_capabilities;
  "web/harnessCapabilities/commands": typeof web_harnessCapabilities_commands;
  "workspaceFileTree/access": typeof workspaceFileTree_access;
  "workspaceFileTree/repositories/blobSnapshotRepository": typeof workspaceFileTree_repositories_blobSnapshotRepository;
  "workspaceFileTree/repositories/checkpointRepository": typeof workspaceFileTree_repositories_checkpointRepository;
  "workspaceFileTree/repositories/deltaRepository": typeof workspaceFileTree_repositories_deltaRepository;
  "workspaceFileTree/repositories/shardedSnapshotRepository": typeof workspaceFileTree_repositories_shardedSnapshotRepository;
  "workspaceFileTree/services/checkpointPublishService": typeof workspaceFileTree_services_checkpointPublishService;
  "workspaceFileTree/services/checkpointQueryService": typeof workspaceFileTree_services_checkpointQueryService;
  "workspaceFileTree/services/deltaApplyService": typeof workspaceFileTree_services_deltaApplyService;
  "workspaceFileTree/services/deltaQueryService": typeof workspaceFileTree_services_deltaQueryService;
  "workspaceFileTree/types": typeof workspaceFileTree_types;
  "workspaceFileTree/validation": typeof workspaceFileTree_validation;
  workspaceFileTreeWatchCron: typeof workspaceFileTreeWatchCron;
  workspaceFiles: typeof workspaceFiles;
  workspacePathSecurity: typeof workspacePathSecurity;
  workspaceUploadCleanup: typeof workspaceUploadCleanup;
  workspaces: typeof workspaces;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  aggregate: import("@convex-dev/aggregate/_generated/component.js").ComponentApi<"aggregate">;
  migrations: import("@convex-dev/migrations/_generated/component.js").ComponentApi<"migrations">;
};
