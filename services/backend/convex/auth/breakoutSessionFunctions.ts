/**
 * Every Convex function a `chatroom breakout` command calls.
 *
 * Derived by tracing the agent command implementations (`packages/cli/src/commands/*`) that
 * `registerAgentCommands` exposes: get-next-task, handoff, notify-user, plan, grounding,
 * backlog, task, skill, messages pages/download/send, get-system-prompt, get-role-guidance,
 * artifact, and handoff file attachments.
 *
 * Every entry here must accept a breakout session on its own room and reject one on any other
 * room. `messages.handoff`, `messages.notifyUser`, `plans.publish` and `groundings.publish` use
 * the stricter `'agent'` policy (they are agent-authored writes and must not come from a plain
 * CLI session on a breakout room); the rest use `'shared'`.
 *
 * Not listed: `prompts.webapp.getAgentPrompt` / `getRoleGuidance` take no session id and are
 * reached only after `chatrooms.get` has authorised the room.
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
  // handoff --attach-file (upload reservation; the upload POST is authorized against the row's room)
  'fileAttachments.beginUpload',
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
  // artifact (create / view name their room; update / history / validation resolve it from the row)
  'artifacts.create',
  'artifacts.get',
  'artifacts.getMany',
  'artifacts.update',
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
];
