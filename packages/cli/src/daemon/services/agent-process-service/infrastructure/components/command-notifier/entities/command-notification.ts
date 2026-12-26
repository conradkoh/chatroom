export type CommandNotificationStatus = 'succeeded' | 'failed' | 'cancelled';

/** Event emitted after a queue message has finished an execution attempt. */
export interface CommandNotification<T = unknown, TResult = unknown> {
  eventId: string;
  operationId: string;
  messageId: string;
  messageGroupId: string;
  body: T;
  status: CommandNotificationStatus;
  completedAt: number;
  receiveCount: number;
  error?: unknown;
  readonly result?: TResult | undefined;
}

export interface CommandNotificationFilter {
  messageId?: string;
  messageGroupId?: string;
  status?: CommandNotificationStatus;
}
