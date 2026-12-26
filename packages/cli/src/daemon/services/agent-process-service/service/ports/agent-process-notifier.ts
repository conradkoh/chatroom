export type AgentProcessNotificationStatus = 'succeeded' | 'failed' | 'cancelled';

export interface AgentProcessNotification<T = unknown, TResult = unknown> {
  readonly eventId: string;
  readonly operationId: string;
  readonly messageId: string;
  readonly messageGroupId: string;
  readonly body: T;
  readonly status: AgentProcessNotificationStatus;
  readonly completedAt: number;
  readonly receiveCount: number;
  readonly error?: unknown;
  readonly result?: TResult | undefined;
}

export interface AgentProcessNotificationFilter {
  readonly messageId?: string;
  readonly messageGroupId?: string;
  readonly status?: AgentProcessNotificationStatus;
}

export type AgentProcessNotificationListener<T, TResult = unknown> = (
  event: AgentProcessNotification<T, TResult>
) => void | Promise<void>;

export interface AgentProcessNotifier<T = unknown, TResult = unknown> {
  publish(event: AgentProcessNotification<T, TResult>): void;
  subscribe(
    filter: AgentProcessNotificationFilter,
    listener: AgentProcessNotificationListener<T, TResult>
  ): () => void;
}
