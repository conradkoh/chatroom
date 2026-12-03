/**
 * Every Convex function a `chatroom breakout` command calls.
 *
 * Derived by tracing the agent command implementations (`packages/cli/src/commands/*`) that
 * `registerAgentCommands` exposes: get-next-task, handoff, notify-user, plan, grounding,
 * backlog, task, skill, messages pages/download/send, get-system-prompt, get-role-guidance,
 * document, prompt-record capture (the producers that run through `chatroom breakout`), and
 * handoff file attachments. Only `artifacts.getVersions` still has a webapp caller
 * (the version-chain read); `artifacts.get`, `getMany` and `listByChatroom` remain for the reserved
 * `attachedArtifactIds` path, which has no renderer. The `artifact` CLI group no longer exists.
 *
 * Every entry here must accept a breakout session on its own room and reject one on any other
 * room. `messages.handoff`, `messages.notifyUser`, `plans.publish`, `groundings.publish`,
 * `documents.publish` and `documents.revise` use the stricter `'agent'` policy (they are
 * agent-authored writes and must not come from a plain CLI session on a breakout room); the rest
 * use `'shared'`.
 */
export const BREAKOUT_SESSION_FUNCTIONS: readonly string[] = [
  // get-next-task
  'agents.getLastSentLaunchRequest',
  'chatrooms.get',
  'connections.confirmConnectionClosed',
  'messages.claimMessage',
  'messages.getInitPrompt',
  'messages.getTaskDeliveryPrompt',
  'messages.getContextForRole',
  'participants.join',
  'participants.leave',
  'taskDeliveryReceipts.record',
  'tasks.claimTask',
  'tasks.getPendingTasksForRole',
  // handoff / notify-user (policy: 'agent')
  'messages.handoff',
  'messages.notifyUser',
  // prompt-record capture (producers run through `chatroom breakout` in a breakout room)
  'promptRecords.writeSystemPrompt',
  'promptRecords.writeDeliveredPrompt',
  // handoff --attach-file (upload reservation; the upload POST is authorized against the row's room)
  'fileAttachments.beginUpload',
  // prompt fetch (read the room's prompt and skill customization)
  'prompts.webapp.getAgentPrompt',
  'prompts.webapp.getRoleGuidance',
  // plan / grounding
  'plans.get',
  'plans.publish',
  'groundings.get',
  'groundings.publish',
  // backlog (shared with the parent room)
  'backlog.listBacklogItems',
  'backlog.createBacklogItem',
  'backlog.updateBacklogItem',
  'backlog.patchBacklogItem',
  'backlog.closeBacklogItem',
  'backlog.deleteBacklogItem',
  'backlog.completeBacklogItem',
  'backlog.reopenBacklogItem',
  'backlog.markBacklogItemForReview',
  'backlog.getBacklogItemsByIds',
  // task
  'tasks.readTask',
  'tasks.listHistoricalTasks',
  // skill
  'skills.list',
  'skills.activate',
  // messages pages / download / send
  'conversation.listPages',
  'conversation.listPageMessages',
  'messages.sendMessage',
  // documents (publish / revise are 'agent'; get / list are 'shared')
  'documents.publish',
  'documents.revise',
  'documents.get',
  'documents.list',
  // artifacts (reads retained for the webapp path; the `artifact` CLI group no longer exists); these resolve the room from the row
  'artifacts.get',
  'artifacts.getMany',
  'artifacts.listByChatroom',
  'artifacts.getVersions',
  'artifacts.validateArtifactIds',
];

/** The subset that uses the `'agent'` policy rather than `'shared'`. */
export const BREAKOUT_AGENT_POLICY_FUNCTIONS: readonly string[] = [
  'messages.handoff',
  'messages.notifyUser',
  'plans.publish',
  'groundings.publish',
  'documents.publish',
  'documents.revise',
];
