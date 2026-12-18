import { AgentRoleLifecycleTag as WorkspaceTaskAssigneeType } from '@workspace/shared/domain/agent-role';

export enum WorkspaceTaskInboxEventType {
  TaskAssigned = 'task_assigned',
  TaskUpdated = 'task_updated',
  TaskDeleted = 'task_deleted',
}

export { WorkspaceTaskAssigneeType };
